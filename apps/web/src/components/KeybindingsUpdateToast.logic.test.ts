import type { ServerConfigStreamEvent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createKeybindingsUpdateToastController,
  KEYBINDINGS_SUCCESS_TOAST_COOLDOWN_MS,
} from "./KeybindingsUpdateToast.logic";

function keybindingsEvent(
  overrides: Partial<Extract<ServerConfigStreamEvent, { type: "keybindingsUpdated" }>> = {},
): Extract<ServerConfigStreamEvent, { type: "keybindingsUpdated" }> {
  return {
    version: 1,
    type: "keybindingsUpdated",
    payload: {
      keybindings: [],
      issues: [],
    },
    ...overrides,
  };
}

describe("keybindings update toast policy", () => {
  it("coalesces repeated successful reload notifications during the cooldown", () => {
    let now = 1_000;
    const controller = createKeybindingsUpdateToastController({
      now: () => now,
    });

    expect(controller.handle(keybindingsEvent())).toEqual({ _tag: "Success" });

    now += KEYBINDINGS_SUCCESS_TOAST_COOLDOWN_MS - 1;
    expect(controller.handle(keybindingsEvent())).toBeNull();

    now += 1;
    expect(controller.handle(keybindingsEvent())).toEqual({ _tag: "Success" });
  });

  it("surfaces keybinding configuration issues", () => {
    const controller = createKeybindingsUpdateToastController({});

    expect(
      controller.handle(
        keybindingsEvent({
          payload: {
            keybindings: [],
            issues: [
              {
                kind: "keybindings.malformed-config",
                message: "Expected JSON array",
              },
            ],
          },
        }),
      ),
    ).toEqual({
      _tag: "InvalidConfiguration",
      message: "Expected JSON array",
    });
  });

  it("ignores unrelated server config notifications", () => {
    const controller = createKeybindingsUpdateToastController({});

    expect(
      controller.handle({
        version: 1,
        type: "settingsUpdated",
        payload: { settings: {} as never },
      }),
    ).toBeNull();
  });

  it("warns once per distinct invalid file reported in connection snapshots", () => {
    let currentTime = 0;
    const controller = createKeybindingsUpdateToastController({
      now: () => (currentTime += 60_000),
    });
    const snapshot = (issueMessages: ReadonlyArray<string>): ServerConfigStreamEvent =>
      ({
        version: 1,
        type: "snapshot",
        config: {
          issues: issueMessages.map((message, index) => ({
            kind: "keybindings.invalid-entry",
            message,
            index,
          })),
        },
      }) as never;

    expect(controller.handle(snapshot(["unknown command"]))).toEqual({
      _tag: "InvalidConfiguration",
      message: "unknown command",
    });
    // A reconnect re-sends the same snapshot.
    expect(controller.handle(snapshot(["unknown command"]))).toBeNull();
    expect(
      controller.handle(
        keybindingsEvent({
          payload: {
            keybindings: [],
            issues: [{ kind: "keybindings.invalid-entry", message: "bad shortcut", index: 0 }],
          },
        }),
      ),
    ).toEqual({
      _tag: "InvalidConfiguration",
      message: "bad shortcut",
    });
    expect(controller.handle(snapshot(["bad shortcut"]))).toBeNull();
    expect(controller.handle(snapshot([]))).toBeNull();
    expect(controller.handle(snapshot(["bad shortcut"]))).toEqual({
      _tag: "InvalidConfiguration",
      message: "bad shortcut",
    });
  });
});
