import {
  DEFAULT_SERVER_SETTINGS,
  diffServerSettingsWire,
  encodeSparseServerSettings,
  ServerSettings,
  type ServerConfigStreamEvent,
} from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  applyServerConfigProjection,
  expandServerConfigStreamEvent,
  reuseUnchanged,
} from "./serverConfigProjection.ts";

const encodeSettings = Schema.encodeSync(ServerSettings);
const decodeSettings = Schema.decodeSync(ServerSettings);

describe("reuseUnchanged", () => {
  it("keeps equal settings instances including decoded Durations", () => {
    const first = decodeSettings({});
    const second = decodeSettings(encodeSettings(first));
    expect(reuseUnchanged(first, second)).toBe(first);
  });
});

describe("expandServerConfigStreamEvent", () => {
  it("puts profiled option descriptors back on a compact snapshot and a provider delta", () => {
    const effort = [{ id: "effort", label: "Effort", type: "boolean" }];
    const providers = [
      {
        instanceId: "claude",
        models: ["opus", "sonnet"].map((slug) => ({
          slug,
          capabilities: { optionProfileId: "p0" },
        })),
      },
    ];
    const modelCapabilityProfiles = { p0: effort };
    const expected = [
      {
        instanceId: "claude",
        models: ["opus", "sonnet"].map((slug) => ({
          slug,
          capabilities: { optionDescriptors: effort },
        })),
      },
    ];

    const snapshot = expandServerConfigStreamEvent({
      version: 1,
      type: "compactSnapshot",
      config: { providers, modelCapabilityProfiles, settings: DEFAULT_SERVER_SETTINGS },
    } as unknown as ServerConfigStreamEvent);
    expect(snapshot).toEqual({
      version: 1,
      type: "snapshot",
      config: { providers: expected, settings: DEFAULT_SERVER_SETTINGS },
    });

    const delta = expandServerConfigStreamEvent({
      version: 1,
      type: "providerStatusDeltas",
      payload: { providers, modelCapabilityProfiles },
    } as unknown as ServerConfigStreamEvent);
    expect(delta).toEqual({
      version: 1,
      type: "providerStatusDeltas",
      payload: { providers: expected },
    });
  });
});

describe("expandServerConfigStreamEvent compact keybindings and sparse settings", () => {
  it("hydrates keybindingsOverridesOnly and sparseSettings on compactSnapshot and patches", () => {
    const customSettings = decodeSettings({ enableProviderUpdateChecks: false });
    const snapshot = expandServerConfigStreamEvent({
      version: 1,
      type: "compactSnapshot",
      config: {
        providers: [],
        keybindings: [],
        keybindingsOverridesOnly: true,
        sparseSettings: encodeSparseServerSettings(customSettings),
      },
    } as unknown as ServerConfigStreamEvent);
    expect(snapshot.type).toBe("snapshot");
    if (snapshot.type === "snapshot") {
      expect(snapshot.config.keybindings).toEqual(DEFAULT_RESOLVED_KEYBINDINGS);
      expect(snapshot.config.settings).toEqual(customSettings);
    }

    const patch = diffServerSettingsWire(customSettings, DEFAULT_SERVER_SETTINGS);
    const patched = expandServerConfigStreamEvent(
      { version: 1, type: "settingsPatched", payload: patch },
      { settings: customSettings },
    );
    expect(patched).toEqual({
      version: 1,
      type: "settingsUpdated",
      payload: { settings: DEFAULT_SERVER_SETTINGS },
    });
  });
});

describe("applyServerConfigProjection discoveryUpdated and checkStampsUpdated", () => {
  it("patches editors and provider check stamps in place without replacing unchanged fields", () => {
    const initial = applyServerConfigProjection(Option.none(), {
      version: 1,
      type: "snapshot",
      config: {
        environment: { capabilities: {} },
        availableEditors: [],
        providers: [
          { instanceId: "codex", checkedAt: "2026-04-10T00:00:00.000Z", models: [] },
          { instanceId: "claudeAgent", checkedAt: "2026-04-10T00:00:00.000Z", models: [] },
        ],
        settings: DEFAULT_SERVER_SETTINGS,
      },
    } as unknown as ServerConfigStreamEvent);
    expect(Option.isSome(initial)).toBe(true);

    const afterDiscovery = applyServerConfigProjection(initial, {
      version: 1,
      type: "discoveryUpdated",
      payload: {
        availableEditors: ["vscode"],
        shellRevealInFileManager: true,
      },
    } as unknown as ServerConfigStreamEvent);
    expect(Option.getOrThrow(afterDiscovery).config.availableEditors).toEqual(["vscode"]);
    expect(Option.getOrThrow(afterDiscovery).config.providers).toBe(
      Option.getOrThrow(initial).config.providers,
    );

    const afterStamps = applyServerConfigProjection(afterDiscovery, {
      version: 1,
      type: "checkStampsUpdated",
      payload: {
        providers: [{ instanceId: "codex", checkedAt: "2026-04-10T00:10:00.000Z" }],
      },
    } as unknown as ServerConfigStreamEvent);
    const providers = Option.getOrThrow(afterStamps).config.providers;
    expect(providers[0]?.checkedAt).toBe("2026-04-10T00:10:00.000Z");
    expect(providers[1]).toBe(Option.getOrThrow(initial).config.providers[1]);
  });
});
