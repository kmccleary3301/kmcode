import {
  EnvironmentId,
  ThreadId,
  TurnItemId,
  type EnvironmentId as EnvironmentIdType,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget, RelayConnectionTarget } from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import {
  ANOTHER_ADDRESS,
  linkableMachines,
  linkRequestAnswerInput,
  linkRequestDisplay,
  linkRequestFailureMessage,
  linkRequestTarget,
  linkRequestTargetName,
  rankMachinesByHint,
  type LinkableMachine,
} from "./linkRequest.ts";

const item = {
  id: TurnItemId.make("turn-item:link-request:1"),
  threadId: ThreadId.make("thread-1"),
};

const machine = (name: string, overrides: Partial<LinkableMachine> = {}): LinkableMachine => ({
  environmentId: EnvironmentId.make(`environment-${name}`),
  label: name,
  machine: "server",
  connected: true,
  linked: false,
  urls: [`https://${name}.example.ts.net`, "http://100.64.0.1:3773"],
  ...overrides,
});

const presentation = (
  id: string,
  label: string,
  httpBaseUrl: string,
): EnvironmentPresentation & { readonly environmentId: EnvironmentIdType } => {
  const environmentId = EnvironmentId.make(id);
  return {
    environmentId,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label,
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl,
      }),
      profile: Option.none(),
      alternateRoutes: [
        {
          target: new RelayConnectionTarget({ environmentId, label }),
          profile: Option.none(),
        },
      ],
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig: null,
  };
};

describe("linkableMachines", () => {
  it("offers only saved direct addresses, never loopback or hosted relay routes", () => {
    const here = presentation("environment-here", "Here", "http://localhost:3773");
    const box = presentation("environment-box", "Box", "https://box.ts.net");
    expect(
      linkableMachines({
        environments: [here, box],
        threadEnvironmentId: here.environmentId,
        links: [{ environmentId: box.environmentId, status: "unreachable" }],
      }),
    ).toEqual([
      {
        environmentId: box.environmentId,
        label: "Box",
        machine: "server",
        connected: true,
        linked: true,
        urls: ["https://box.ts.net"],
      },
    ]);
  });
});

describe("linkRequestTarget", () => {
  const box = machine("box", { urls: ["https://box.ts.net", "http://10.0.0.2:3773"] });

  it("trusts a target only when the asked address matches exactly one saved environment", () => {
    expect(
      linkRequestTarget(
        { url: "https://BOX.ts.net:443/mcp", environmentId: box.environmentId },
        [box],
        null,
      ),
    ).toEqual({
      kind: "machine",
      environmentId: box.environmentId,
      label: "box",
      urls: box.urls,
      linked: false,
    });
    expect(
      linkRequestTarget(
        { url: "https://other.example", environmentId: box.environmentId },
        [box],
        null,
      ),
    ).toEqual({
      kind: "address",
    });
    expect(
      linkRequestTarget(
        { url: "http://10.0.0.2:3773" },
        [box, { ...box, environmentId: EnvironmentId.make("environment-mini") }],
        null,
      ),
    ).toEqual({
      kind: "address",
    });
  });

  it("resolves saved picks and leaves typed-address choices explicit", () => {
    expect(linkRequestTarget({}, [box], box.environmentId)).toMatchObject({
      kind: "machine",
      label: "box",
    });
    expect(linkRequestTarget({}, [box], ANOTHER_ADDRESS)).toEqual({ kind: "address" });
    expect(linkRequestTarget({}, [box], null)).toEqual({ kind: "none" });
    expect(linkRequestTargetName({ url: "https://user@box.ts.net/path" })).toBe(
      "https://box.ts.net",
    );
  });
});

describe("linkRequestAnswerInput", () => {
  const box = machine("box");

  it("trims the one-use code and carries all saved addresses", () => {
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: box,
        access: "read-only",
        pairingCode: "  one-use  ",
      }),
    ).toEqual({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: {
        type: "link",
        environmentId: box.environmentId,
        label: box.label,
        urls: box.urls,
        access: "read-only",
        pairingCode: "one-use",
      },
    });
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: { url: "  https://vm.ts.net  " },
        access: "approval-required",
        pairingCode: "code",
      }),
    ).toMatchObject({ answer: { urls: ["https://vm.ts.net"] } });
    expect(
      linkRequestAnswerInput(item, {
        type: "link",
        target: box,
        access: "read-only",
        pairingCode: "  ",
      }),
    ).toBeNull();
  });
});

describe("link request presentation", () => {
  it("keeps inherited requests read-only and reports the chosen access after linking", () => {
    expect(
      linkRequestDisplay(
        { linkStatus: "pending", url: "https://box.ts.net" },
        "inherited",
        (access) => access,
      ),
    ).toMatchObject({ kind: "pending-elsewhere" });
    expect(
      linkRequestDisplay(
        { linkStatus: "linked", linkedLabel: "Box", linkedAccess: "read-only" },
        "local",
        (access) => access,
      ),
    ).toEqual({ kind: "answered", outcome: "linked", label: "Linked Box · read-only" });
  });

  it("ranks machine hints without changing order within a rank and hides unsafe failure detail", () => {
    const machines = [{ label: "Old VPS box" }, { label: "VPS-2" }, { label: "vps" }];
    expect(rankMachinesByHint(machines, "VPS").map(({ label }) => label)).toEqual([
      "vps",
      "VPS-2",
      "Old VPS box",
    ]);
    expect(linkRequestFailureMessage({ _tag: "SchemaError", message: "secret-code" })).toBe(
      "Could not answer the request. Try again.",
    );
    expect(
      linkRequestFailureMessage({ _tag: "PeerLinkRequestError", message: "Already answered." }),
    ).toBe("Already answered.");
  });
});
