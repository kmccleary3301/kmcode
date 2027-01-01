import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  DeviceId,
  LOCAL_DEVICE_HOST_ID,
  ThreadId,
  type DeviceSummary,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSettings from "../serverSettings.ts";
import * as DeviceHost from "./DeviceHost.ts";
import * as DeviceService from "./DeviceService.ts";
import {
  buildAgentDeviceCommandArgs,
  classifyAgentDeviceResult,
  makeChildProcessAgentDeviceExecutor,
  makeDeviceActionRunner,
  type AgentDeviceCommandExecutor,
  type AgentDeviceCommandInvocation,
} from "./DeviceActionRunner.ts";

const pngChunk = (type: string, length: number) => {
  const chunk = new Uint8Array(12 + length);
  new DataView(chunk.buffer).setUint32(0, length);
  chunk.set(new TextEncoder().encode(type), 4);
  return chunk;
};
const minimalPng = Uint8Array.from([
  137,
  80,
  78,
  71,
  13,
  10,
  26,
  10,
  ...pngChunk("IHDR", 13),
  ...pngChunk("IEND", 0),
]);

const makeStubHost = (input: {
  readonly id: string;
  readonly label: string;
  readonly kind: "local" | "ssh";
  readonly devices: ReadonlyArray<Omit<DeviceSummary, "hostId">>;
  readonly agentDevice: DeviceHost.AgentDeviceEndpoint;
  readonly onScreenshot?: (() => void) | undefined;
}): DeviceHost.DeviceHost["Service"] => {
  const ready: DeviceHost.DeviceHostAgentReady = {
    nodePath: process.execPath,
    hub: { origin: `http://127.0.0.1:${input.kind === "local" ? 41001 : 42001}` },
    agentDevice: input.agentDevice,
    helpers: { serveSimAxSettings: null, serveSimCli: null },
    run: () => Effect.succeed({ stdout: "", stderr: "", code: 0 }),
    devices: {
      list: Effect.succeed({ devices: input.devices, detail: undefined }),
      boot: (device) => Effect.succeed(device.id),
      attach: () => Effect.void,
      shutdown: () => Effect.void,
      screenshot: () =>
        Effect.sync(() => {
          input.onScreenshot?.();
          return minimalPng;
        }),
    },
  };
  return {
    id: input.id,
    label: input.label,
    summary: Effect.succeed({
      id: input.id,
      kind: input.kind,
      label: input.label,
      platforms: [
        { platform: "ios", available: true },
        { platform: "android", available: true },
      ],
      hubInstalled: true,
      agentDeviceInstalled: true,
    }),
    platformAvailability: (platform) => Effect.succeed({ platform, available: true }),
    ensureReady: () => Effect.succeed(ready),
    ensureAgentReady: () => Effect.succeed(ready),
    current: Effect.succeed(ready),
    stopAgent: Effect.void,
    stop: Effect.void,
  };
};

describe("DeviceActionRunner pure command building and outcome classification", () => {
  const targetArgs = [
    "--platform",
    "ios",
    "--udid",
    "UDID-1",
    "--config",
    "/c.json",
    "--session",
    "t3-s",
  ];

  it("translates every supported typed action to canonical agent-device CLI arguments", () => {
    const open = buildAgentDeviceCommandArgs(
      { type: "openApp", app: "com.example.app", relaunch: true, metroPort: 8081 },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(open).toMatchObject({
      ok: true,
      command: "open",
      producesObservation: true,
      args: [
        "open",
        "com.example.app",
        "--relaunch",
        "--metro-port",
        "8081",
        ...targetArgs,
        "--json",
      ],
    });

    const snap = buildAgentDeviceCommandArgs(
      { type: "snapshot", depth: 4, scope: "Login" },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(snap).toMatchObject({
      ok: true,
      command: "snapshot",
      isObservation: true,
      args: ["snapshot", "-i", "--depth", "4", "--scope", "Login", ...targetArgs, "--json"],
    });

    const tapRef = buildAgentDeviceCommandArgs(
      { type: "tap", ref: "@e3", settle: true },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(tapRef).toMatchObject({
      ok: true,
      command: "press",
      args: ["press", "@e3", "--settle", ...targetArgs, "--json"],
    });

    const tapCoords = buildAgentDeviceCommandArgs(
      { type: "tap", x: 120, y: 340, doubleTap: true },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(tapCoords).toMatchObject({
      ok: true,
      command: "press",
      args: ["press", "120", "340", "--double-tap", ...targetArgs, "--json"],
    });

    const fillSensitive = buildAgentDeviceCommandArgs(
      { type: "type", ref: "@e5", text: "s3cr3t-pass", sensitive: true, settle: true },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(fillSensitive).toMatchObject({
      ok: true,
      command: "fill",
      stdin: "s3cr3t-pass",
      selfSensitive: true,
      producesObservation: false,
      args: ["fill", "@e5", "--text-stdin", ...targetArgs, "--json"],
    });
    expect(fillSensitive.ok && fillSensitive.args.includes("s3cr3t-pass")).toBe(false);
    expect(fillSensitive.ok && fillSensitive.args.includes("--settle")).toBe(false);

    const typeLeadingDash = buildAgentDeviceCommandArgs({ type: "type", text: "-42" }, targetArgs, {
      sensitiveLocked: false,
    });
    expect(typeLeadingDash).toMatchObject({
      ok: true,
      command: "type",
      args: ["type", ...targetArgs, "--json", "--", "-42"],
    });

    const keyEnter = buildAgentDeviceCommandArgs({ type: "key", key: "enter" }, targetArgs, {
      sensitiveLocked: false,
    });
    expect(keyEnter).toMatchObject({
      ok: true,
      command: "keyboard enter",
      args: ["keyboard", "enter", ...targetArgs, "--json"],
    });

    const scroll = buildAgentDeviceCommandArgs(
      { type: "scroll", direction: "down", amount: 0.6, until: 'label="Submit"' },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(scroll).toMatchObject({
      ok: true,
      command: "scroll",
      args: ["scroll", "down", "0.6", "--until", 'label="Submit"', ...targetArgs, "--json"],
    });

    const swipe = buildAgentDeviceCommandArgs(
      { type: "swipe", x1: 100, y1: 500, x2: 100, y2: 100, count: 2 },
      targetArgs,
      { sensitiveLocked: false },
    );
    expect(swipe).toMatchObject({
      ok: true,
      command: "swipe",
      args: ["swipe", "100", "500", "100", "100", "--count", "2", ...targetArgs, "--json"],
    });

    expect(
      buildAgentDeviceCommandArgs({ type: "back", mode: "in-app" }, targetArgs, {
        sensitiveLocked: false,
      }),
    ).toMatchObject({
      ok: true,
      command: "back",
      args: ["back", "--in-app", ...targetArgs, "--json"],
    });
    expect(
      buildAgentDeviceCommandArgs({ type: "home" }, targetArgs, { sensitiveLocked: false }),
    ).toMatchObject({
      ok: true,
      command: "home",
      args: ["home", ...targetArgs, "--json"],
    });
    expect(
      buildAgentDeviceCommandArgs({ type: "alert", alertAction: "accept" }, targetArgs, {
        sensitiveLocked: false,
      }),
    ).toMatchObject({
      ok: true,
      command: "alert accept",
      args: ["alert", "accept", ...targetArgs, "--json"],
    });
    expect(
      buildAgentDeviceCommandArgs({ type: "deepLink", url: "myapp://checkout/42" }, targetArgs, {
        sensitiveLocked: false,
      }),
    ).toMatchObject({
      ok: true,
      command: "open",
      args: ["open", "myapp://checkout/42", ...targetArgs, "--json"],
    });
    expect(
      buildAgentDeviceCommandArgs({ type: "wait", text: "Welcome", timeoutMs: 2500 }, targetArgs, {
        sensitiveLocked: false,
      }),
    ).toMatchObject({
      ok: true,
      command: "wait",
      args: ["wait", "text", "Welcome", "2500", ...targetArgs, "--json"],
    });
  });

  it("refuses invalid arguments and unsupported keys before dispatch", () => {
    expect(
      buildAgentDeviceCommandArgs({ type: "tap" }, targetArgs, { sensitiveLocked: false }),
    ).toMatchObject({ ok: false, refusalReason: "invalid_arguments" });
    expect(
      buildAgentDeviceCommandArgs({ type: "tap", x: 10 }, targetArgs, { sensitiveLocked: false }),
    ).toMatchObject({ ok: false, refusalReason: "invalid_arguments" });
    expect(
      buildAgentDeviceCommandArgs({ type: "key", key: "cmd+q" }, targetArgs, {
        sensitiveLocked: false,
      }),
    ).toMatchObject({ ok: false, refusalReason: "unsupported_key" });
    expect(
      buildAgentDeviceCommandArgs({ type: "wait" }, targetArgs, { sensitiveLocked: false }),
    ).toMatchObject({ ok: false, refusalReason: "invalid_arguments" });
  });

  it("maps agent-device JSON responses accurately into the 4-state contract", () => {
    expect(
      classifyAgentDeviceResult("press", "tap", {
        stdout: JSON.stringify({ success: true, data: { tapped: "@e3" } }),
        stderr: "",
        exitCode: 0,
        timedOut: false,
        cancelled: false,
      }),
    ).toMatchObject({
      outcome: "delivered",
      agentDeviceStatus: { command: "press", exitCode: 0, dispatched: "yes" },
    });

    expect(
      classifyAgentDeviceResult("open", "openApp", {
        stdout: JSON.stringify({
          success: true,
          data: { app: "com.example.app", initialSnapshotError: "AX bridge busy" },
        }),
        stderr: "",
        exitCode: 0,
        timedOut: false,
        cancelled: false,
      }),
    ).toMatchObject({
      outcome: "partial",
      agentDeviceStatus: { command: "open", exitCode: 0, dispatched: "yes" },
    });

    expect(
      classifyAgentDeviceResult("press", "tap", {
        stdout: JSON.stringify({
          success: false,
          error: {
            code: "STALE_REF",
            message: "Ref @e3 expired",
            details: { dispatched: "no", reason: "stale_ref" },
          },
        }),
        stderr: "",
        exitCode: 1,
        timedOut: false,
        cancelled: false,
      }),
    ).toMatchObject({
      outcome: "refused",
      refusalReason: "stale_ref",
      agentDeviceStatus: {
        command: "press",
        exitCode: 1,
        dispatched: "no",
        errorCode: "STALE_REF",
      },
    });

    expect(
      classifyAgentDeviceResult("press", "tap", {
        stdout: JSON.stringify({
          success: false,
          error: {
            code: "COMMAND_FAILED",
            message: "Runner main thread timed out",
            details: { dispatched: "unknown", reason: "runner_main_thread_timeout" },
          },
        }),
        stderr: "",
        exitCode: 1,
        timedOut: false,
        cancelled: false,
      }),
    ).toMatchObject({
      outcome: "unknown",
      agentDeviceStatus: {
        command: "press",
        exitCode: 1,
        dispatched: "unknown",
        reason: "runner_main_thread_timeout",
      },
    });
  });
});

describe("DeviceService in-server typed mobile runner (local + remote SSH)", () => {
  const threadId = ThreadId.make("thread-mobile-runner");
  const localDeviceId = DeviceId.make("LOCAL-UDID-1");
  const sshHostId = "mac-mini";
  const sshDeviceId = DeviceId.make("SSH-UDID-9");

  const makeService = (options: {
    readonly executor: AgentDeviceCommandExecutor;
    readonly onScreenshot?: () => void;
    readonly configuredEndpoints?: Array<{
      readonly hostId: string;
      readonly endpoint: DeviceHost.AgentDaemonEndpoint;
    }>;
  }) =>
    Effect.gen(function* () {
      const localHost = makeStubHost({
        id: LOCAL_DEVICE_HOST_ID,
        label: "This machine",
        kind: "local",
        devices: [
          {
            id: localDeviceId,
            platform: "ios",
            name: "iPhone 17 Pro",
            version: "iOS 27.0",
            booted: true,
            physical: false,
          },
        ],
        agentDevice: {
          baseUrl: "http://127.0.0.1:41100",
          token: "local-daemon-token",
          entryPath: "/local/agent-device.mjs",
        },
        onScreenshot: options.onScreenshot,
      });
      const sshHost = makeStubHost({
        id: sshHostId,
        label: "Mac Mini",
        kind: "ssh",
        devices: [
          {
            id: sshDeviceId,
            platform: "ios",
            name: "Remote iPhone 17",
            version: "iOS 27.0",
            booted: true,
            physical: false,
          },
        ],
        agentDevice: {
          baseUrl: "http://127.0.0.1:42200",
          token: "ssh-forwarded-token",
          entryPath: "/remote/agent-device.mjs",
        },
        onScreenshot: options.onScreenshot,
      });
      const hosts = new Map<string, DeviceHost.DeviceHost["Service"]>([
        [localHost.id, localHost],
        [sshHost.id, sshHost],
      ]);
      return yield* DeviceService.makeWithHosts(
        hosts,
        undefined,
        (hostId, endpoint) =>
          Effect.sync(() => {
            options.configuredEndpoints?.push({ hostId, endpoint });
            return `/state/device/hosts/${hostId}.json`;
          }),
        undefined,
        undefined,
        options.executor,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeCrypto.layer,
          ServerSettings.ServerSettingsService.layerTest({
            ...DEFAULT_SERVER_SETTINGS,
            enableDeviceSupport: true,
            enableAgentDeviceAccess: true,
          }),
        ),
      ),
    );

  it.effect(
    "drives local bound session actions, tracks observationRevision, rejects stale refs, and preserves raw evidence",
    () =>
      Effect.gen(function* () {
        const invocations: Array<AgentDeviceCommandInvocation> = [];
        const executor: AgentDeviceCommandExecutor = {
          execute: (invocation) =>
            Effect.sync(() => {
              invocations.push(invocation);
              if (invocation.command === "open") {
                return {
                  stdout: JSON.stringify({
                    success: true,
                    data: {
                      app: "com.example.demo",
                      refsGeneration: 1,
                      nodes: [{ ref: "@e1", label: "Continue" }],
                    },
                  }),
                  stderr: "",
                  exitCode: 0,
                  timedOut: false,
                  cancelled: false,
                };
              }
              if (invocation.command === "snapshot") {
                return {
                  stdout: JSON.stringify({
                    success: true,
                    data: {
                      refsGeneration: 2,
                      nodes: [
                        { ref: "@e3", label: "Email" },
                        { ref: "@e4", label: "Sign in" },
                      ],
                    },
                  }),
                  stderr: "",
                  exitCode: 0,
                  timedOut: false,
                  cancelled: false,
                };
              }
              return {
                stdout: JSON.stringify({ success: true, data: { ok: true } }),
                stderr: "",
                exitCode: 0,
                timedOut: false,
                cancelled: false,
              };
            }),
        };

        const service = yield* makeService({ executor });
        yield* service.open({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          platform: "ios",
        });

        const opened = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          action: { type: "openApp", app: "com.example.demo", relaunch: true },
        });
        expect(opened.outcome).toBe("delivered");
        expect(opened.target).toMatchObject({
          surface: "mobile",
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          controlGeneration: 2,
          observationRevision: 1,
          refsGeneration: 1,
        });
        expect(opened.evidence?.snapshot).toBeDefined();
        expect(opened.evidence?.rawJson).toBeDefined();

        const snap = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          action: { type: "snapshot", interactiveOnly: true },
        });
        expect(snap.outcome).toBe("delivered");
        expect(snap.target.observationRevision).toBe(2);
        expect(snap.target.refsGeneration).toBe(2);
        expect(snap.evidence?.snapshot).toMatchObject({ refsGeneration: 2 });

        // Tap with current observationRevision succeeds.
        const tap = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          expectedControlGeneration: snap.target.controlGeneration,
          expectedObservationRevision: snap.target.observationRevision,
          action: { type: "tap", ref: "@e4" },
        });
        expect(tap.outcome).toBe("delivered");

        // Type into ref succeeds.
        const typed = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          expectedObservationRevision: snap.target.observationRevision,
          action: { type: "type", ref: "@e3", text: "qa@example.com" },
        });
        expect(typed.outcome).toBe("delivered");
        expect(invocations.at(-1)?.command).toBe("fill");

        // Stale observationRevision is refused BEFORE dispatching to agent-device!
        const beforeStaleCount = invocations.length;
        const staleTap = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          expectedObservationRevision: 1,
          action: { type: "tap", ref: "@e1" },
        });
        expect(staleTap.outcome).toBe("refused");
        expect(staleTap.refusalReason).toBe("stale_observation_revision");
        expect(invocations.length).toBe(beforeStaleCount);

        // Closing bumps controlGeneration, so old controlGeneration is refused pre-dispatch.
        yield* service.close({ threadId, hostId: LOCAL_DEVICE_HOST_ID, deviceId: localDeviceId });
        const staleGen = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          expectedControlGeneration: snap.target.controlGeneration,
          action: { type: "tap", ref: "@e4" },
        });
        expect(staleGen.outcome).toBe("refused");
        expect(staleGen.refusalReason).toBe("control_generation_mismatch");
        expect(invocations.length).toBe(beforeStaleCount);
      }),
  );

  it.effect("routes remote SSH host actions through the exact same typed runner", () =>
    Effect.gen(function* () {
      const configuredEndpoints: Array<{
        readonly hostId: string;
        readonly endpoint: DeviceHost.AgentDaemonEndpoint;
      }> = [];
      const invocations: Array<AgentDeviceCommandInvocation> = [];
      const executor: AgentDeviceCommandExecutor = {
        execute: (invocation) =>
          Effect.sync(() => {
            invocations.push(invocation);
            return {
              stdout: JSON.stringify({
                success: true,
                data: {
                  refsGeneration: 7,
                  nodes: [{ ref: "@e1", label: "Allow" }],
                },
              }),
              stderr: "",
              exitCode: 0,
              timedOut: false,
              cancelled: false,
            };
          }),
      };

      const service = yield* makeService({ executor, configuredEndpoints });
      yield* service.open({
        threadId,
        hostId: sshHostId,
        deviceId: sshDeviceId,
        platform: "ios",
      });

      const snap = yield* service.runAgentAction!({
        threadId,
        hostId: sshHostId,
        deviceId: sshDeviceId,
        action: { type: "snapshot" },
      });
      expect(snap.outcome).toBe("delivered");
      expect(snap.target).toMatchObject({
        surface: "mobile",
        hostId: sshHostId,
        deviceId: sshDeviceId,
        observationRevision: 1,
        refsGeneration: 7,
      });

      const tap = yield* service.runAgentAction!({
        threadId,
        hostId: sshHostId,
        deviceId: sshDeviceId,
        expectedControlGeneration: snap.target.controlGeneration,
        expectedObservationRevision: snap.target.observationRevision,
        action: { type: "tap", ref: "@e1" },
      });
      expect(tap.outcome).toBe("delivered");

      expect(configuredEndpoints[0]).toMatchObject({
        hostId: sshHostId,
        endpoint: {
          baseUrl: "http://127.0.0.1:42200",
          token: "ssh-forwarded-token",
        },
      });
      expect(invocations[0]?.args).toEqual(
        expect.arrayContaining([
          "snapshot",
          "-i",
          "--platform",
          "ios",
          "--udid",
          sshDeviceId,
          "--config",
          `/state/device/hosts/${sshHostId}.json`,
          "--json",
        ]),
      );
      expect(invocations[1]?.args).toEqual(
        expect.arrayContaining([
          "press",
          "@e1",
          "--platform",
          "ios",
          "--udid",
          sshDeviceId,
          "--config",
          `/state/device/hosts/${sshHostId}.json`,
          "--json",
        ]),
      );
    }),
  );

  it.effect(
    "suppresses snapshot, alert get, screenshot, and sensitive text evidence while sensitiveLock is active",
    () =>
      Effect.gen(function* () {
        let screenshotCalls = 0;
        const invocations: Array<AgentDeviceCommandInvocation> = [];
        const executor: AgentDeviceCommandExecutor = {
          execute: (invocation) =>
            Effect.sync(() => {
              invocations.push(invocation);
              return {
                stdout: JSON.stringify({
                  success: true,
                  data: { entered: "should-not-leak" },
                }),
                stderr: "",
                exitCode: 0,
                timedOut: false,
                cancelled: false,
              };
            }),
        };

        const service = yield* makeService({
          executor,
          onScreenshot: () => {
            screenshotCalls += 1;
          },
        });
        yield* service.open({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          platform: "ios",
        });

        const lock = yield* service.enterSensitiveInterval!({
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          reason: "password_entry",
        });

        expect(
          yield* service.isSensitiveLocked!({
            hostId: LOCAL_DEVICE_HOST_ID,
            deviceId: localDeviceId,
          }),
        ).toBe(true);

        // Snapshot is refused without calling agent-device.
        const blockedSnap = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          action: { type: "snapshot" },
        });
        expect(blockedSnap.outcome).toBe("refused");
        expect(blockedSnap.refusalReason).toBe("sensitive_egress_locked");
        expect(blockedSnap.evidenceSuppressed).toBe(true);
        expect(blockedSnap.evidence).toBeUndefined();
        expect(invocations).toHaveLength(0);

        // Alert read is refused without calling agent-device.
        const blockedAlertGet = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          action: { type: "alert", alertAction: "get" },
        });
        expect(blockedAlertGet.outcome).toBe("refused");
        expect(blockedAlertGet.refusalReason).toBe("sensitive_egress_locked");
        expect(invocations).toHaveLength(0);

        // Screenshot egress is suppressed before touching the hub.
        const blockedShot = yield* service
          .screenshot({ hostId: LOCAL_DEVICE_HOST_ID, deviceId: localDeviceId })
          .pipe(Effect.result);
        expect(blockedShot._tag).toBe("Failure");
        expect(screenshotCalls).toBe(0);

        // Sensitive text entry executes via --text-stdin with evidence suppressed.
        const secretFill = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          action: {
            type: "type",
            ref: "@e9",
            text: "top-secret-password",
            sensitive: true,
            settle: true,
          },
        });
        expect(secretFill.outcome).toBe("delivered");
        expect(secretFill.evidenceSuppressed).toBe(true);
        expect(secretFill.evidence).toBeUndefined();
        expect(invocations).toHaveLength(1);
        expect(invocations[0]?.stdin).toBe("top-secret-password");
        expect(invocations[0]?.args).toContain("--text-stdin");
        expect(invocations[0]?.args).not.toContain("top-secret-password");
        expect(invocations[0]?.args).not.toContain("--settle");

        // Releasing the lock restores snapshot and screenshot egress.
        yield* lock.release;
        expect(
          yield* service.isSensitiveLocked!({
            hostId: LOCAL_DEVICE_HOST_ID,
            deviceId: localDeviceId,
          }),
        ).toBe(false);

        const resumedSnap = yield* service.runAgentAction!({
          threadId,
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
          action: { type: "snapshot" },
        });
        expect(resumedSnap.outcome).toBe("delivered");
        expect(resumedSnap.evidence).toBeDefined();

        const resumedShot = yield* service.screenshot({
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: localDeviceId,
        });
        expect(resumedShot.png.byteLength).toBeGreaterThan(0);
        expect(screenshotCalls).toBe(1);
      }),
  );
});

describe("AbortSignal cancellation semantics (queued refusal vs in-flight unknown)", () => {
  const hostId = LOCAL_DEVICE_HOST_ID;
  const deviceId = DeviceId.make("CANCEL-UDID-1");
  const resolveTarget = Effect.succeed({
    hostId,
    deviceId,
    platform: "ios" as const,
    session: "t3-cancel-session",
    targetArgs: [
      "--platform",
      "ios",
      "--udid",
      deviceId,
      "--config",
      "/c.json",
      "--session",
      "t3-cancel-session",
    ],
  });

  it.effect(
    "returns refused(cancelled) for pre-aborted and queued actions without dispatching them",
    () =>
      Effect.gen(function* () {
        const dispatchedCommands: Array<string> = [];
        const firstStarted = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const executor: AgentDeviceCommandExecutor = {
          execute: (invocation) =>
            Effect.gen(function* () {
              dispatchedCommands.push(invocation.command);
              if (invocation.command === "wait") {
                yield* Deferred.succeed(firstStarted, undefined);
                yield* Deferred.await(releaseFirst);
              }
              return {
                stdout: JSON.stringify({ success: true, data: { ok: true } }),
                stderr: "",
                exitCode: 0,
                timedOut: false,
                cancelled: false,
              };
            }),
        };

        const runner = makeDeviceActionRunner(executor);

        // Pre-aborted signal returns refused immediately without dispatching.
        const immediate = yield* runner.execute({
          hostId,
          deviceId,
          action: { type: "home" },
          resolveTarget,
          signal: AbortSignal.abort(),
        });
        expect(immediate.outcome).toBe("refused");
        expect(immediate.refusalReason).toBe("cancelled");
        expect(dispatchedCommands).toEqual([]);

        // Action 1 holds the per-device serial queue.
        const firstFiber = yield* runner
          .execute({
            hostId,
            deviceId,
            action: { type: "wait", durationMs: 5_000 },
            resolveTarget,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(firstStarted);

        // Action 2 enters the queue behind Action 1, then is aborted before Action 1 finishes.
        // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- exercises external AbortSignal contract
        const queuedAbort = new AbortController();
        const queuedFiber = yield* runner
          .execute({
            hostId,
            deviceId,
            action: { type: "tap", x: 50, y: 50 },
            resolveTarget,
            signal: queuedAbort.signal,
          })
          .pipe(Effect.forkChild);

        yield* TestClock.adjust("1 millis");
        queuedAbort.abort();
        const queuedResult = yield* Fiber.join(queuedFiber);
        expect(queuedResult.outcome).toBe("refused");
        expect(queuedResult.refusalReason).toBe("cancelled");
        // Action 2 never dispatched!
        expect(dispatchedCommands).toEqual(["wait"]);

        yield* Deferred.succeed(releaseFirst, undefined);
        const firstResult = yield* Fiber.join(firstFiber);
        expect(firstResult.outcome).toBe("delivered");
      }),
  );

  it.live(
    "terminates a real in-flight agent-device child process on AbortSignal, returns unknown without retrying, and releases the session queue",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mobile-runner-abort-" });
        const scriptPath = path.join(dir, "mock-agent-device.mjs");
        const countFile = path.join(dir, "invocations.log");
        const childStarted = yield* Deferred.make<void>();

        // Mock agent-device CLI: handles hang (slow action), fill --text-stdin, and fast commands.
        yield* fs.writeFileString(
          scriptPath,
          `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const cmd = args[0] ?? "";
appendFileSync(${JSON.stringify(countFile)}, cmd + "\\n");
if (process.env.AGENT_DEVICE_DAEMON_BASE_URL) {
  console.log(JSON.stringify({ success: false, error: { code: "INVALID_ARGS", message: "leaked daemon env" } }));
  process.exit(2);
}
if (cmd === "wait") {
  process.stdout.write("READY\\n");
  setInterval(() => {}, 1000);
} else if (cmd === "fill" && args.includes("--text-stdin")) {
  const stdinText = readFileSync(0, "utf8");
  console.log(JSON.stringify({ success: true, data: { receivedLength: stdinText.length } }));
} else {
  console.log(JSON.stringify({ success: true, data: { cmd, ok: true } }));
}
`,
        );

        const executor = makeChildProcessAgentDeviceExecutor({
          spawner,
          baseEnv: { ...process.env, AGENT_DEVICE_DAEMON_BASE_URL: "http://should-be-stripped" },
          resolveRuntime: Effect.succeed({ nodePath: process.execPath, entryPath: scriptPath }),
          onStdoutChunk: (chunk) => {
            if (new TextDecoder().decode(chunk).includes("READY")) {
              Deferred.doneUnsafe(childStarted, Exit.void);
            }
          },
        });
        const runner = makeDeviceActionRunner(executor);

        // 1. Mid-flight AbortSignal kills the child cleanly and returns explicit `unknown`.
        // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- exercises external AbortSignal contract
        const inFlightAbort = new AbortController();
        const inFlightFiber = yield* runner
          .execute({
            hostId,
            deviceId,
            action: { type: "wait", durationMs: 30_000 },
            resolveTarget,
            signal: inFlightAbort.signal,
          })
          .pipe(Effect.forkChild);

        yield* Deferred.await(childStarted);
        inFlightAbort.abort();

        const abortedResult = yield* Fiber.join(inFlightFiber);
        expect(abortedResult.outcome).toBe("unknown");
        expect(abortedResult.agentDeviceStatus).toMatchObject({
          command: "wait",
          cancelled: true,
          dispatched: "unknown",
          reason: "cancelled_in_flight",
        });
        expect(abortedResult.message).toContain("unknown");

        // 2. Session queue was released cleanly: next action succeeds with stripped daemon env.
        const followUp = yield* runner.execute({
          hostId,
          deviceId,
          action: { type: "home" },
          resolveTarget,
        });
        expect(followUp.outcome).toBe("delivered");
        expect(followUp.evidence?.rawJson).toMatchObject({
          success: true,
          data: { cmd: "home", ok: true },
        });

        // 3. Sensitive fill passes text via stdin without exposing it in argv or evidence.
        const sensitiveFill = yield* runner.execute({
          hostId,
          deviceId,
          action: { type: "type", ref: "@e2", text: "hunter2!", sensitive: true },
          resolveTarget,
        });
        expect(sensitiveFill.outcome).toBe("delivered");
        expect(sensitiveFill.evidenceSuppressed).toBe(true);
        expect(sensitiveFill.evidence).toBeUndefined();

        // Confirm zero automatic retries on the cancelled `wait` action.
        const logLines = (yield* fs.readFileString(countFile)).trim().split("\n");
        expect(logLines).toEqual(["wait", "home", "fill"]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
