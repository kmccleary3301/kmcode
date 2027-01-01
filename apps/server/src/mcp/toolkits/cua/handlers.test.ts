import { describe, expect, it } from "@effect/vitest";
import { NativeDesktopAdapter, deliveredOutcome, type CuaDriverLike } from "@kmcode/cua-core";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as CuaService from "../../../cua/CuaService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import { descriptorOf } from "../../../peer/PeerLinks.testkit.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const environmentId = EnvironmentId.make("environment-cua-test");
const projectId = ProjectId.make("project:cua-mcp-test");
const threadId = ThreadId.make("thread-cua-mcp-test");
const codexInstanceId = ProviderInstanceId.make("codex");

const threadScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "provider-session-cua-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-cua-test",
    providerInstanceId: codexInstanceId,
  },
  client: undefined,
  capabilities: new Set(["preview", "device"] as const),
  issuedAt: 1,
};

const readOnlyOutsideScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "outside-client-1",
  thread: undefined,
  client: {
    sessionId: "outside-client-1",
    label: "Read-only client",
    access: "read-only",
  },
  capabilities: new Set(["preview", "device"] as const),
  issuedAt: 1,
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-cua-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-cua-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

function makeFakeDriver(): CuaDriverLike {
  return {
    async callTool(name) {
      if (name === "check_permissions") {
        return {
          text: "permissions ok",
          structuredJson: JSON.stringify({ accessibility: true, screen_recording: true }),
        };
      }
      return { text: "healthy", structuredJson: JSON.stringify({ ok: true }) };
    },
    async listApps() {
      return {
        apps: [{ pid: 202, name: "Finder", running: true, active: true }],
      };
    },
    async listWindows() {
      return {
        windows: [
          {
            windowId: 88n,
            pid: 202,
            appName: "Finder",
            title: "Documents",
            bounds: { x: 0, y: 0, width: 1000, height: 700 },
            isOnScreen: true,
          },
        ],
      };
    },
    async getWindowState(input) {
      return {
        pid: input.pid,
        windowId: input.windowId,
        rootId: "finder-root-1",
        appName: "Finder",
        windowTitle: "Documents",
        windowBounds: { x: 0, y: 0, width: 1000, height: 700 },
        screenshotWidth: 1000,
        screenshotHeight: 700,
        screenshotScale: 1,
        treeMarkdown: "AXWindow Documents\n- AXButton Open",
        elements: [
          {
            elementIndex: 1n,
            role: "AXButton",
            depth: 1,
            elementToken: "btn-open",
            label: "Open",
            enabled: true,
            frame: { x: 10, y: 10, width: 80, height: 24 },
          },
        ],
      };
    },
    async getDesktopState() {
      return {
        text: "desktop state",
        structuredJson: JSON.stringify({
          screenshot_width: 1000,
          screenshot_height: 700,
          scale: 1,
        }),
      };
    },
    async click() {
      return { effect: "confirmed", summary: "Clicked" };
    },
    async typeText() {
      return { text: "Typed", action: { effect: "confirmed", summary: "Typed" } };
    },
    async pressKey() {
      return { text: "Pressed", action: { effect: "confirmed", summary: "Pressed" } };
    },
    async invokeMenu() {
      return { text: "Invoked", action: { effect: "confirmed", summary: "Invoked" } };
    },
  };
}

function makeTestLayer(cuaOptions: CuaService.MakeCuaServiceOptions) {
  const layerSupport = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-cua-toolkit-test-",
    name: "mcp-cua-toolkit",
    environmentDescriptor: descriptorOf(environmentId, "CUA Test"),
  });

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
          title: "CUA MCP Test Thread",
        }).thread,
      });
      yield* projections.apply({
        id: EventId.make(`run-running:${threadId}`),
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

  const layerCua = CuaService.layerCustom(cuaOptions);

  return McpHttpServer.layerCuaToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(McpProviderSessions.layer),
    Layer.provideMerge(layerSeed),
    Layer.provideMerge(layerCua),
    Layer.provideMerge(layerSupport),
  );
}

describe("CUA MCP Toolkit handlers", () => {
  it.effect(
    "exposes all 5 CUA tools and executes status, docs, batch, desktop, and chrome end-to-end",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          const sessions = yield* McpProviderSessions.McpProviderSessions;
          yield* sessions.recoversToolResultImages(codexInstanceId);

          const names = server.tools.map(({ tool }) => tool.name).toSorted();
          expect(names).toEqual([
            "cua_batch",
            "cua_chrome",
            "cua_desktop",
            "cua_docs",
            "cua_status",
          ]);

          const callTool = (
            name: string,
            args: Record<string, unknown>,
            scope: McpInvocationContext.McpInvocationScope = threadScope,
          ) =>
            server
              .callTool({ name, arguments: args })
              .pipe(
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
                Effect.provideService(McpSchema.McpServerClient, client),
              );

          // 1. cua_status
          const statusRes = yield* callTool("cua_status", { includeFamilyMap: true });
          expect(statusRes.isError).toBe(false);
          expect(statusRes.structuredContent).toMatchObject({
            surfaces: {
              browser: { available: true },
              desktop: { status: "ready", available: true },
            },
          });

          // 2. cua_docs (Layer 0 index + every progressive topic <= 3 KB)
          const indexDoc = yield* callTool("cua_docs", { topic: "index" });
          expect(indexDoc.isError).toBe(false);
          const indexBody = indexDoc.structuredContent as {
            readonly ok: boolean;
            readonly topic: string;
            readonly content: string;
            readonly availableTopics: ReadonlyArray<string>;
          };
          expect(indexBody.ok).toBe(true);
          expect(indexBody.topic).toBe("index");
          expect(indexBody.content).toContain("KM-CUA:");

          for (const topic of [
            "batch",
            "chrome",
            "desktop",
            "diffs",
            "errors",
            "mobile",
            "refs",
            "vault",
          ]) {
            const docRes = yield* callTool("cua_docs", { topic });
            expect(docRes.isError).toBe(false);
            const body = docRes.structuredContent as {
              readonly ok: boolean;
              readonly bytes: number;
              readonly content: string;
            };
            expect(body.ok).toBe(true);
            expect(body.bytes).toBeLessThanOrEqual(3072);
            expect(body.content.length).toBeGreaterThan(20);
          }

          // 3. cua_batch (browser)
          const batchArgs = {
            surface: "browser",
            targetId: "tab-mcp",
            steps: [
              { kind: "click", ref: "e1" },
              { kind: "type", ref: "e2", text: "hello" },
            ],
            finalObserve: true,
          };
          const batchRes = yield* callTool("cua_batch", batchArgs);
          expect(batchRes.isError).toBe(false);
          expect(batchRes.structuredContent).toMatchObject({
            surface: "browser",
            committedSteps: 2,
            totalSteps: 2,
            outcome: { status: "delivered" },
            sensitiveSuppressed: false,
          });
          expect(yield* sessions.takeToolResult(threadId, "cua_batch", batchArgs)).toMatchObject({
            surface: "browser",
            committedSteps: 2,
          });

          // 4. cua_desktop full lifecycle: permissions, health, list_apps, list_windows, observe, click, type, press, invoke_menu, takeover, release
          const perms = yield* callTool("cua_desktop", { action: "permissions" });
          expect(perms.isError).toBe(false);
          expect(perms.structuredContent).toMatchObject({
            action: "permissions",
            desktopStatus: "ready",
            outcome: { status: "delivered" },
          });

          const health = yield* callTool("cua_desktop", { action: "health" });
          expect(health.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          const apps = yield* callTool("cua_desktop", { action: "list_apps" });
          expect(apps.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          const windows = yield* callTool("cua_desktop", { action: "list_windows", pid: 202 });
          expect(windows.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          const observeArgs = { action: "observe", pid: 202, windowId: "88" };
          const obs = yield* callTool("cua_desktop", observeArgs);
          expect(obs.structuredContent).toMatchObject({
            action: "observe",
            outcome: { status: "delivered" },
            axDiff: { mode: "full" },
          });
          expect(
            yield* sessions.takeToolResult(threadId, "cua_desktop", observeArgs),
          ).toMatchObject({
            action: "observe",
          });

          const clickRes = yield* callTool("cua_desktop", {
            action: "click",
            pid: 202,
            windowId: "88",
            ref: "btn-open",
          });
          expect(clickRes.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          // Self-teaching error when passing bracketed ref "[ref=btn-open]"
          const badRefRes = yield* callTool("cua_desktop", {
            action: "click",
            pid: 202,
            windowId: "88",
            ref: "[ref=btn-open]",
          });
          expect(badRefRes.structuredContent).toMatchObject({
            outcome: { status: "refused", refusalCode: "invalid_argument" },
          });

          const typeRes = yield* callTool("cua_desktop", {
            action: "type",
            pid: 202,
            windowId: "88",
            text: "Quarterly review",
          });
          expect(typeRes.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          const pressRes = yield* callTool("cua_desktop", {
            action: "press",
            pid: 202,
            windowId: "88",
            key: "Return",
          });
          expect(pressRes.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          const menuRes = yield* callTool("cua_desktop", {
            action: "invoke_menu",
            pid: 202,
            windowId: "88",
            path: ["File", "Open"],
          });
          expect(menuRes.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          // Sensitive takeover suppresses both desktop observe AND McpProviderSessions tool result capture!
          const takeoverRes = yield* callTool("cua_desktop", {
            action: "takeover",
            pid: 202,
            windowId: "88",
            sensitive: true,
          });
          expect(takeoverRes.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          const lockedObsArgs = {
            action: "observe",
            pid: 202,
            windowId: "88",
            forceFullDiff: true,
          };
          const lockedObs = yield* callTool("cua_desktop", lockedObsArgs);
          expect(lockedObs.isError).toBe(false);
          expect(lockedObs.structuredContent).toMatchObject({
            outcome: { status: "refused", refusalCode: "egress_blocked_sensitive" },
            sensitiveSuppressed: true,
          });
          expect(
            yield* sessions.takeToolResult(threadId, "cua_desktop", lockedObsArgs),
          ).toBeUndefined();

          const releaseRes = yield* callTool("cua_desktop", {
            action: "release",
            pid: 202,
            windowId: "88",
            disposition: "retain",
          });
          expect(releaseRes.structuredContent).toMatchObject({ outcome: { status: "delivered" } });

          // 5. cua_chrome full lifecycle: start (interactive), status, list_tabs, sensitive takeover, release, stop
          const chromeStart = yield* callTool("cua_chrome", {
            action: "start",
            clientName: "MCP Test",
          });
          expect(chromeStart.isError).toBe(false);
          expect(chromeStart.structuredContent).toMatchObject({
            action: "start",
            outcome: {
              status: "delivered",
              data: {
                approvalMode: "interactive",
                protocolVersion: 2,
              },
            },
          });
          const chromeStartData = (
            chromeStart.structuredContent as {
              readonly outcome: { readonly data: { readonly connectUrl: string } };
            }
          ).outcome.data;
          expect(new URL(chromeStartData.connectUrl).searchParams.get("token")).toBeNull();

          const chromeStatus = yield* callTool("cua_chrome", { action: "status" });
          expect(chromeStatus.isError).toBe(false);
          expect(chromeStatus.structuredContent).toMatchObject({
            action: "status",
            outcome: { status: "delivered", data: { relayCount: 1 } },
          });

          const chromeTabs = yield* callTool("cua_chrome", { action: "list_tabs" });
          expect(chromeTabs.isError).toBe(false);
          expect(chromeTabs.structuredContent).toMatchObject({
            action: "list_tabs",
            outcome: { status: "delivered", data: { tabs: [], count: 0 } },
          });

          const chromeTakeover = yield* callTool("cua_chrome", {
            action: "takeover",
            sensitive: true,
          });
          expect(chromeTakeover.structuredContent).toMatchObject({
            action: "takeover",
            outcome: { status: "delivered", data: { sensitiveLocked: true } },
          });

          const lockedChromeTabs = yield* callTool("cua_chrome", { action: "list_tabs" });
          expect(lockedChromeTabs.isError).toBe(false);
          expect(lockedChromeTabs.structuredContent).toMatchObject({
            outcome: { status: "refused", refusalCode: "egress_blocked_sensitive" },
            sensitiveSuppressed: true,
          });

          const chromeRelease = yield* callTool("cua_chrome", {
            action: "release",
            disposition: "retain",
          });
          expect(chromeRelease.structuredContent).toMatchObject({
            action: "release",
            outcome: { status: "delivered" },
          });

          const chromeStop = yield* callTool("cua_chrome", { action: "stop" });
          expect(chromeStop.structuredContent).toMatchObject({
            action: "stop",
            outcome: { status: "delivered", data: { stopped: true } },
          });

          // Outside read-only clients are hidden from thread-scoped CUA tools
          const outsideDenied = yield* Effect.exit(
            callTool("cua_status", {}, readOnlyOutsideScope),
          );
          expect(outsideDenied._tag).toBe("Failure");
          const outsideChromeDenied = yield* Effect.exit(
            callTool("cua_chrome", { action: "status" }, readOnlyOutsideScope),
          );
          expect(outsideChromeDenied._tag).toBe("Failure");

          // Invalid batch step arguments surface structured error
          const invalidStep = yield* callTool("cua_batch", {
            surface: "browser",
            steps: [{ kind: "type" }],
          });
          expect(invalidStep.isError).toBe(true);
        }),
      ).pipe(
        Effect.provide(
          makeTestLayer({
            desktopAdapter: new NativeDesktopAdapter({ driver: makeFakeDriver(), hostId: "local" }),
            browserBridge: {
              executeStep: async () => deliveredOutcome({ nativeStatus: "ok" }),
              observe: async () =>
                deliveredOutcome({
                  data: {
                    rootId: "b-root-1",
                    elements: [{ ref: "e1", role: "button", name: "Save" }],
                  },
                  nativeStatus: "observed",
                }),
            },
          }),
        ),
      ),
  );
});
