import {
  DEFAULT_SERVER_SETTINGS,
  DeviceId,
  EnvironmentId,
  EventId,
  LOCAL_DEVICE_HOST_ID,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type DeviceHostSummary,
  type DeviceSummary,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";
import { describe, expect, it } from "@effect/vitest";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as DeviceHost from "../../../device/DeviceHost.ts";
import * as DeviceService from "../../../device/DeviceService.ts";
import type {
  AgentDeviceCommandExecutor,
  AgentDeviceCommandInvocation,
  MobileActionResult,
} from "../../../device/DeviceActionRunner.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import { descriptorOf } from "../../../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { resolveHostId } from "./handlers.ts";

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const environmentId = EnvironmentId.make("environment-device-handlers-test");
const projectId = ProjectId.make("project:device-handlers-test");
const threadId = ThreadId.make("thread-device-handlers-test");
const codexInstanceId = ProviderInstanceId.make("codex");

const hosts = [
  { id: "local", label: "This machine" },
  { id: "0dc4f37b-5e0a-4f4c-9a51-0c6b8e8a1f2d", label: "oliverMac" },
].map((host): DeviceHostSummary => ({
  ...host,
  kind: host.id === "local" ? "local" : "ssh",
  platforms: [],
  hubInstalled: true,
  agentDeviceInstalled: true,
}));

const pngChunk = (type: string, data: ReadonlyArray<number>) => {
  const chunk = new Uint8Array(12 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length);
  chunk.set(new TextEncoder().encode(type), 4);
  chunk.set(data, 8);
  return chunk;
};
const ihdr = new Uint8Array(13);
new DataView(ihdr.buffer).setUint32(0, 1206);
new DataView(ihdr.buffer).setUint32(4, 2622);
const png = Uint8Array.from([
  137,
  80,
  78,
  71,
  13,
  10,
  26,
  10,
  ...pngChunk("IHDR", Array.from(ihdr)),
  ...pngChunk("IEND", []),
]);

const invocation = {
  environmentId,
  requestNamespace: "provider-session-device-handlers-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-device-handlers-test",
    providerInstanceId: codexInstanceId,
  },
  client: undefined,
  capabilities: new Set<McpInvocationContext.McpCapability>(["device"]),
  issuedAt: 1,
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-device-handler-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-device-handler-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const makeStubHost = (input: {
  readonly id: string;
  readonly label: string;
  readonly kind: "local" | "ssh";
  readonly devices: ReadonlyArray<Omit<DeviceSummary, "hostId">>;
  readonly port: number;
  readonly onScreenshot?: (() => void) | undefined;
}): DeviceHost.DeviceHost["Service"] => {
  const ready: DeviceHost.DeviceHostAgentReady = {
    nodePath: process.execPath,
    hub: { origin: `http://127.0.0.1:${input.port}` },
    agentDevice: {
      baseUrl: `http://127.0.0.1:${input.port + 1}`,
      token: `${input.id}-token`,
      entryPath: `/${input.id}/agent-device.mjs`,
    },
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
          return png;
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

const makeToolkitTestLayer = (executor: AgentDeviceCommandExecutor, onScreenshot?: () => void) => {
  const localHost = makeStubHost({
    id: LOCAL_DEVICE_HOST_ID,
    label: "This machine",
    kind: "local",
    port: 43100,
    onScreenshot,
    devices: [
      {
        id: DeviceId.make("LOCAL-SIM-1"),
        platform: "ios",
        name: "iPhone 17 Pro",
        version: "iOS 27.0",
        booted: true,
        physical: false,
      },
    ],
  });
  const sshHost = makeStubHost({
    id: "mac-mini",
    label: "Mac Mini",
    kind: "ssh",
    port: 43200,
    onScreenshot,
    devices: [
      {
        id: DeviceId.make("SSH-SIM-1"),
        platform: "ios",
        name: "Remote iPhone",
        version: "iOS 27.0",
        booted: true,
        physical: false,
      },
    ],
  });

  const layerSupport = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-device-handlers-test-",
    name: "device-handlers-test",
    environmentDescriptor: descriptorOf(environmentId, "Device Handlers Test"),
  });

  const layerDevices = Layer.effect(
    DeviceService.DeviceService,
    DeviceService.makeWithHosts(
      new Map([
        [localHost.id, localHost],
        [sshHost.id, sshHost],
      ]),
      undefined,
      (hostId) => Effect.succeed(`/state/device/hosts/${hostId}.json`),
      undefined,
      {
        bind: ({ session }) => Effect.succeed(`/state/device/targets/${session}/agent-device`),
        prune: () => Effect.void,
      },
      executor,
    ).pipe(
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
    ),
  );

  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runId = RunId.make(`run:${threadId}`);
      yield* projections.apply({
        id: EventId.make(`thread:${threadId}`),
        type: "thread.created",
        threadId,
        occurredAt: EPOCH,
        payload: McpToolAccessTestkit.idleThreadProjection({
          ...McpToolAccessTestkit.liveThreadShell(threadId),
          projectId,
          title: "Mobile test thread",
        }).thread,
      });
      yield* projections.apply({
        id: EventId.make(`run:${threadId}`),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: EPOCH,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: codexInstanceId,
          modelSelection: { instanceId: codexInstanceId, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make(`msg:${threadId}`),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: EPOCH,
          startedAt: EPOCH,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
    }),
  );

  return McpHttpServer.layerDeviceToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layerSeed),
    Layer.provideMerge(layerDevices),
    Layer.provideMerge(layerSupport),
    Layer.provideMerge(NodeServices.layer),
  );
};

describe("device tool helpers", () => {
  it.effect("resolves a host by exact id or case-insensitive label", () =>
    Effect.gen(function* () {
      const mac = "0dc4f37b-5e0a-4f4c-9a51-0c6b8e8a1f2d";
      expect(yield* resolveHostId(hosts, undefined)).toBeUndefined();
      expect(yield* resolveHostId([...hosts, { ...hosts[1]!, label: "local" }], "local")).toBe(
        "local",
      );
      expect(yield* resolveHostId(hosts, mac)).toBe(mac);
      expect(yield* resolveHostId(hosts, "olivermac")).toBe(mac);
    }),
  );
});

describe("device_act and device_snapshot MCP handlers", () => {
  it.effect(
    "drives local and SSH simulators via device_snapshot and device_act, rejects stale refs, and enforces sensitiveLock on snapshot and screenshot",
    () => {
      const invocations: Array<AgentDeviceCommandInvocation> = [];
      let screenshotCalls = 0;
      const executor: AgentDeviceCommandExecutor = {
        execute: (inv) =>
          Effect.sync(() => {
            invocations.push(inv);
            return {
              stdout: JSON.stringify({
                success: true,
                data: {
                  refsGeneration: invocations.length,
                  nodes: [{ ref: "@e1", label: "Login" }],
                },
              }),
              stderr: "",
              exitCode: 0,
              timedOut: false,
              cancelled: false,
            };
          }),
      };

      const call = (name: string, args: Record<string, unknown>) =>
        McpServer.McpServer.pipe(
          Effect.flatMap((server) => server.callTool({ name, arguments: args })),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

      return Effect.gen(function* () {
        const devices = yield* DeviceService.DeviceService;

        // Open both local and remote SSH simulators.
        const openLocal = yield* call("device_open", { deviceId: "LOCAL-SIM-1", hostId: "local" });
        expect(openLocal.isError).toBe(false);
        const openSsh = yield* call("device_open", { deviceId: "SSH-SIM-1", hostId: "MAC MINI" });
        expect(openSsh.isError).toBe(false);

        // Snapshot on local simulator.
        const snapLocal = yield* call("device_snapshot", { deviceId: "LOCAL-SIM-1" });
        expect(snapLocal.isError).toBe(false);
        const snapLocalResult = snapLocal.structuredContent as MobileActionResult;
        expect(snapLocalResult.outcome).toBe("delivered");
        expect(snapLocalResult.target).toMatchObject({
          surface: "mobile",
          hostId: "local",
          deviceId: "LOCAL-SIM-1",
          observationRevision: 1,
        });

        // Snapshot + tap on remote SSH simulator resolved by host label.
        const snapSsh = yield* call("device_snapshot", { hostId: "MAC MINI" });
        expect(snapSsh.isError).toBe(false);
        const snapSshResult = snapSsh.structuredContent as MobileActionResult;
        expect(snapSshResult.outcome).toBe("delivered");
        expect(snapSshResult.target).toMatchObject({
          surface: "mobile",
          hostId: "mac-mini",
          deviceId: "SSH-SIM-1",
          observationRevision: 1,
        });

        const tapSsh = yield* call("device_act", {
          action: "tap",
          hostId: "MAC MINI",
          deviceId: "SSH-SIM-1",
          ref: "@e1",
          controlGeneration: snapSshResult.target.controlGeneration,
          observationRevision: snapSshResult.target.observationRevision,
        });
        expect(tapSsh.isError).toBe(false);
        expect((tapSsh.structuredContent as MobileActionResult).outcome).toBe("delivered");

        // Second snapshot bumps SSH observationRevision to 2; old revision 1 is refused.
        yield* call("device_snapshot", { hostId: "mac-mini", deviceId: "SSH-SIM-1" });
        const staleTap = yield* call("device_act", {
          action: "tap",
          hostId: "mac-mini",
          deviceId: "SSH-SIM-1",
          ref: "@e1",
          observationRevision: 1,
        });
        expect(staleTap.isError).toBe(false);
        expect(staleTap.structuredContent).toMatchObject({
          outcome: "refused",
          refusalReason: "stale_observation_revision",
        });

        // Invalid action arguments return structured 4-state refused outcome.
        const badOpenApp = yield* call("device_act", {
          action: "openApp",
          deviceId: "LOCAL-SIM-1",
        });
        expect(badOpenApp.isError).toBe(false);
        expect(badOpenApp.structuredContent).toMatchObject({
          outcome: "refused",
          refusalReason: "invalid_arguments",
        });

        // Sensitive lock suppresses both device_snapshot and device_screenshot.
        const guard = yield* devices.enterSensitiveInterval!({
          hostId: LOCAL_DEVICE_HOST_ID,
          deviceId: DeviceId.make("LOCAL-SIM-1"),
          reason: "secret_entry",
        });

        const lockedSnap = yield* call("device_snapshot", { deviceId: "LOCAL-SIM-1" });
        expect(lockedSnap.isError).toBe(false);
        expect(lockedSnap.structuredContent).toMatchObject({
          outcome: "refused",
          refusalReason: "sensitive_egress_locked",
          evidenceSuppressed: true,
        });

        const lockedShot = yield* call("device_screenshot", { deviceId: "LOCAL-SIM-1" });
        expect(lockedShot.isError).toBe(true);
        expect(screenshotCalls).toBe(0);

        yield* guard.release;

        const unlockedShot = yield* call("device_screenshot", { deviceId: "LOCAL-SIM-1" });
        expect(unlockedShot.isError).toBe(false);
        expect(screenshotCalls).toBe(1);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeToolkitTestLayer(executor, () => {
            screenshotCalls += 1;
          }),
        ),
      );
    },
  );
});
