// oxlint-disable effecttsgo/node-builtin-import -- End-to-end Desktop CUA bridge test spins up a real loopback node:http RPC server with node:crypto timingSafeEqual.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import {
  CuaEgressGate,
  FilteredChromeRelay,
  LINK_BLOCKED_ORIGINS,
  NativeDesktopAdapter,
  applyAnchoredDiff,
  computeAnchoredDiff,
  deliveredOutcome,
  refusedOutcome,
  type CuaDriverLike,
  type CuaDriverWindowElement,
  type CuaTargetRef,
} from "@kmcode/cua-core";
import {
  DeviceId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  SecretRef,
  SecretRequestError,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import type { MobileActionResult } from "../device/DeviceActionRunner.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CuaService from "./CuaService.ts";
import { createDesktopCuaBridgeClient, type DesktopCuaAdapterLike } from "./DesktopCuaClient.ts";

const projectId = ProjectId.make("project:cua-test");
const threadId = ThreadId.make("thread:cua-test");
const environmentId = EnvironmentId.make("env:cua-test");

const testScope: McpInvocationContext.McpThreadInvocationScope = {
  environmentId,
  requestNamespace: "session:cua-test",
  thread: {
    threadId,
    providerSessionId: "session:cua-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["preview", "device"] as const),
  issuedAt: 1,
};

function makeFakeDesktopDriver(options?: {
  readonly accessibility?: boolean;
  readonly screenRecording?: boolean;
  readonly appName?: string;
  readonly windowTitle?: string;
  readonly windowUrl?: string;
  readonly elements?: ReadonlyArray<CuaDriverWindowElement>;
  readonly onClickGate?: (() => Promise<void>) | undefined;
}) {
  const appName = options?.appName ?? "Notes";
  const clicks: Array<Record<string, unknown>> = [];
  const typed: Array<Record<string, unknown>> = [];
  const pressed: Array<Record<string, unknown>> = [];
  const menus: Array<Record<string, unknown>> = [];
  let currentElements: ReadonlyArray<CuaDriverWindowElement> = options?.elements ?? [
    {
      elementIndex: 1n,
      role: "AXButton",
      depth: 1,
      elementToken: "btn-submit",
      label: "Submit",
      enabled: true,
      frame: { x: 40, y: 80, w: 120, h: 32 },
    },
    {
      elementIndex: 2n,
      role: "AXTextField",
      depth: 1,
      elementToken: "input-email",
      label: "Email",
      enabled: true,
      frame: { x: 40, y: 20, w: 240, h: 32 },
    },
  ];

  const driver: CuaDriverLike = {
    async callTool(name) {
      if (name === "check_permissions") {
        return {
          text: "permissions ok",
          structuredJson: JSON.stringify({
            accessibility: options?.accessibility ?? true,
            screen_recording: options?.screenRecording ?? true,
            source: { responsible_bundle_id: "com.kmcode.desktop", responsible_pid: 4242 },
          }),
        };
      }
      if (name === "health_report") {
        return {
          text: "driver healthy",
          structuredJson: JSON.stringify({ ok: true, backend: "macos" }),
        };
      }
      return { text: "ok" };
    },
    async listApps() {
      return {
        apps: [
          {
            pid: 101,
            name: appName,
            running: true,
            active: true,
            bundleId: "com.apple.Notes",
          },
        ],
      };
    },
    async listWindows() {
      return {
        windows: [
          {
            windowId: 77n,
            pid: 101,
            appName,
            title: options?.windowTitle ?? "Sprint Plan",
            bounds: { x: 0, y: 0, width: 1280, height: 720 },
            isOnScreen: true,
            zIndex: 1n,
            ...(options?.windowUrl !== undefined ? { url: options.windowUrl } : {}),
          },
        ],
      };
    },
    async getWindowState(input) {
      return {
        pid: input.pid,
        windowId: input.windowId,
        rootId: "win-root-1",
        appName,
        bundleId: "com.apple.Notes",
        windowTitle: options?.windowTitle ?? "Sprint Plan",
        ...(options?.windowUrl !== undefined ? { url: options.windowUrl } : {}),
        windowBounds: { x: 0, y: 0, width: 1280, height: 720 },
        screenshotWidth: 1280,
        screenshotHeight: 720,
        screenshotScale: 1,
        treeMarkdown: "AXWindow Sprint Plan\n- AXButton Submit",
        elements: currentElements,
      };
    },
    async getDesktopState() {
      return {
        text: "desktop frame",
        structuredJson: JSON.stringify({
          screenshot_width: 1280,
          screenshot_height: 720,
          scale: 1,
        }),
      };
    },
    async click(input) {
      if (options?.onClickGate !== undefined) {
        await options.onClickGate();
      }
      clicks.push(input);
      return { effect: "confirmed", summary: "Clicked" };
    },
    async typeText(input) {
      typed.push(input);
      return { text: "Typed", action: { effect: "confirmed", summary: "Typed" } };
    },
    async pressKey(input) {
      pressed.push(input);
      return { text: "Pressed", action: { effect: "confirmed", summary: "Pressed" } };
    },
    async invokeMenu(input) {
      menus.push(input);
      return { text: "Menu invoked", action: { effect: "confirmed", summary: "Menu invoked" } };
    },
  };

  return {
    driver,
    clicks,
    typed,
    pressed,
    menus,
    setElements(next: ReadonlyArray<CuaDriverWindowElement>) {
      currentElements = next;
    },
  };
}

function makeFakeSecretRequests(initialSecrets: Readonly<Record<string, string>>) {
  const store = new Map(Object.entries(initialSecrets));
  return SecretRequests.SecretRequests.of({
    answer: () => Effect.void,
    savedRef: () => Effect.succeedNone,
    consume: ({ ref }) => {
      const value = store.get(ref);
      if (value === undefined) {
        return Effect.fail(new SecretRequestError({ reason: "ref_unavailable" }));
      }
      store.delete(ref);
      return Effect.succeed(value);
    },
    saveToFile: () => Effect.fail(new SecretRequestError({ reason: "not_a_file_request" })),
    savePasted: () => Effect.fail(new SecretRequestError({ reason: "store_failed" })),
  });
}

describe("CuaService", () => {
  it.effect("gracefully reports not_installed desktop fallback without crashing", () =>
    Effect.gen(function* () {
      const cua = yield* CuaService.makeCuaService({
        loadDesktopAdapter: async () => {
          const err = new Error("Cannot find package '@trycua/cua-driver'") as Error & {
            code?: string;
          };
          err.code = "ERR_MODULE_NOT_FOUND";
          throw err;
        },
      });

      const status = yield* cua.status({ includeFamilyMap: true });
      expect(status.surfaces.desktop.status).toBe("not_installed");
      expect(status.surfaces.desktop.available).toBe(false);
      expect(status.docTopics).toContain("batch");
      expect(status.familyMap).toContain("KM-CUA:");

      const perms = yield* cua.desktopAction({
        action: "permissions",
        sessionId: "sess-1",
      });
      expect(perms.outcome.status).toBe("delivered");
      expect(perms.desktopStatus).toBe("not_installed");

      const listApps = yield* cua.desktopAction({
        action: "list_apps",
        sessionId: "sess-1",
      });
      expect(listApps.outcome.status).toBe("refused");
      expect(listApps.desktopStatus).toBe("not_installed");
    }),
  );

  it.effect("reports permission_required when OS accessibility/screen recording is missing", () =>
    Effect.gen(function* () {
      const fake = makeFakeDesktopDriver({ accessibility: false, screenRecording: true });
      const adapter = new NativeDesktopAdapter({ driver: fake.driver, hostId: "mac-local" });
      const cua = yield* CuaService.makeCuaService({ desktopAdapter: adapter });

      const status = yield* cua.status();
      expect(status.surfaces.desktop.status).toBe("permission_required");
      expect(status.surfaces.desktop.available).toBe(false);
      expect(status.surfaces.desktop.permissions?.accessibility).toBe(false);
      expect(status.surfaces.desktop.permissions?.screenRecording).toBe(true);
    }),
  );

  it.effect("routes multi-surface cua_batch across browser, mobile, and desktop", () =>
    Effect.gen(function* () {
      const browserCalls: Array<{ operation: string; input: unknown }> = [];
      let revealedBlindSecret: string | undefined;

      const fakeBroker = PreviewAutomationBroker.PreviewAutomationBroker.of({
        connect: () => Effect.die("unused"),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        invoke: <A>(req: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
          browserCalls.push({ operation: req.operation, input: req.input });
          if (req.operation === "snapshot") {
            return Effect.succeed({
              tabId: "tab-1",
              url: "https://shop.example.com/login",
              title: "Login",
              accessibilityTree: '- textbox "Email" [ref=e1]\n- button "Sign in" [ref=e2]',
            } as unknown as A);
          }
          if (
            req.operation === "type" &&
            typeof req.input === "object" &&
            req.input !== null &&
            ServerBrowserPage.BLIND_SECRET_SLOT_KEY in req.input
          ) {
            const slot = (req.input as Record<string, string>)[
              ServerBrowserPage.BLIND_SECRET_SLOT_KEY
            ]!;
            revealedBlindSecret = ServerBrowserPage.takeBlindSecret(slot);
            return Effect.succeed({
              ok: true,
              secretFilled: true,
              sensitiveLocked: true,
            } as unknown as A);
          }
          return Effect.succeed({ tabId: "tab-1", ok: true } as unknown as A);
        },
      });

      const mobileActions: Array<string> = [];
      const fakeDevices = DeviceService.DeviceService.of({
        state: Effect.succeed({
          hosts: [],
          hostStatus: "ready",
          hostStatuses: {},
          devices: [],
          sessions: [],
          onboardingCompleted: true,
          agentAccessEnabled: true,
          hubBasePath: "/api/device-hub",
          revision: 1,
        }),
        runAgentAction: (input: DeviceService.DeviceAgentActionInput) => {
          mobileActions.push(input.action.type);
          const result: MobileActionResult = {
            outcome: "delivered",
            action: input.action.type,
            target: {
              surface: "mobile",
              hostId: "local",
              deviceId: DeviceId.make("UDID-1"),
              controlGeneration: 1,
              observationRevision: 1,
            },
          };
          return Effect.succeed(result);
        },
        isSensitiveLocked: () => Effect.succeed(false),
      } as unknown as DeviceService.DeviceService["Service"]);

      const fakeDesktop = makeFakeDesktopDriver();
      const desktopAdapter = new NativeDesktopAdapter({
        driver: fakeDesktop.driver,
        hostId: "local",
      });
      const secretRef = SecretRef.make("secret-ref:0123456789abcdef0123456789abcdef");
      const secrets = makeFakeSecretRequests({ [secretRef]: "super-secret-pass-999" });

      const cua = yield* CuaService.makeCuaService({
        desktopAdapter,
        previewBroker: fakeBroker,
        deviceService: fakeDevices,
        secretRequests: secrets,
      });

      // 1. Browser batch with observe + fillSecretRef -> suppresses finalObserve & redacts secret!
      const browserBatch = yield* cua.runBatch({
        surface: "browser",
        sessionId: "sess-multi",
        targetId: "tab-1",
        scope: testScope,
        projectId,
        steps: [
          { kind: "observe" },
          { kind: "type", ref: "e1", text: "alice@example.com" },
          { kind: "fillSecretRef", ref: "e2", secretRef, submit: true },
        ],
        finalObserve: true,
      });

      expect(browserBatch.outcome.status).toBe("delivered");
      expect(browserBatch.committedSteps).toBe(3);
      expect(browserBatch.finalObservationSuppressed).toBe(true);
      expect(browserBatch.sensitiveSuppressed).toBe(true);
      expect(revealedBlindSecret).toBe("super-secret-pass-999");
      expect(JSON.stringify(browserBatch)).not.toContain("super-secret-pass-999");
      expect(browserCalls.map((c) => c.operation)).toEqual(["snapshot", "type", "type", "press"]);

      // 2. Mobile batch runs concurrently/independently without being blocked by browser taint!
      const mobileBatch = yield* cua.runBatch({
        surface: "mobile",
        sessionId: "sess-multi",
        targetId: "UDID-1",
        scope: testScope,
        steps: [
          { kind: "click", ref: "e3" },
          { kind: "type", ref: "e4", text: "hello" },
          { kind: "scroll", deltaY: 200 },
        ],
        finalObserve: true,
      });

      expect(mobileBatch.outcome.status).toBe("delivered");
      expect(mobileBatch.committedSteps).toBe(3);
      expect(mobileBatch.sensitiveSuppressed).toBe(false);
      expect(mobileActions).toEqual(["tap", "type", "scroll", "snapshot"]);

      // 3. Desktop batch: observe -> click -> type -> invokeMenu
      const desktopBatch = yield* cua.runBatch({
        surface: "desktop",
        sessionId: "sess-multi",
        pid: 101,
        windowId: "77",
        steps: [
          { kind: "observe" },
          { kind: "click", ref: "btn-submit" },
          { kind: "type", text: "Quarterly note" },
          { kind: "invokeMenu", path: ["File", "Save"] },
        ],
        finalObserve: true,
      });

      expect(desktopBatch.outcome.status).toBe("delivered");
      expect(desktopBatch.committedSteps).toBe(4);
      expect(fakeDesktop.clicks).toHaveLength(1);
      expect(fakeDesktop.typed).toHaveLength(1);
      expect(fakeDesktop.menus).toHaveLength(1);
      expect(desktopBatch.axDiff).toBeDefined();
    }),
  );

  it.effect("reports partial failure cleanly when step 2 fails after step 1 commits", () =>
    Effect.gen(function* () {
      let stepCalls = 0;
      const cua = yield* CuaService.makeCuaService({
        browserBridge: {
          executeStep: async (step) => {
            stepCalls += 1;
            if (step.kind === "click") {
              return deliveredOutcome({ nativeStatus: "clicked" });
            }
            return refusedOutcome("target_not_found", "Element e99 missing");
          },
        },
      });

      const result = yield* cua.runBatch({
        surface: "browser",
        sessionId: "sess-partial",
        targetId: "tab-p",
        steps: [
          { kind: "click", ref: "e1" },
          { kind: "type", ref: "e99", text: "won't commit" },
          { kind: "press", key: "Enter" },
        ],
      });

      expect(stepCalls).toBe(2);
      expect(result.outcome.status).toBe("partial");
      expect(result.committedSteps).toBe(1);
      expect(result.totalSteps).toBe(3);
      expect(result.failedStepIndex).toBe(1);
      expect(result.stepReceipts).toHaveLength(2);
    }),
  );

  it.effect("handles human takeover rejection, release, and turn-end cleanup", () =>
    Effect.gen(function* () {
      const fakeDesktop = makeFakeDesktopDriver();
      const adapter = new NativeDesktopAdapter({ driver: fakeDesktop.driver, hostId: "local" });
      const cua = yield* CuaService.makeCuaService({ desktopAdapter: adapter });

      // Observe first so window target is tracked
      const obs = yield* cua.desktopAction({
        action: "observe",
        sessionId: "sess-h",
        pid: 101,
        windowId: "77",
      });
      expect(obs.outcome.status).toBe("delivered");

      // Engage sensitive human takeover
      const takeover = yield* cua.takeHumanControl(
        { surface: "desktop", hostId: "local", targetId: "window:101:77", osSessionId: "default" },
        { sensitive: true },
      );
      expect(takeover.controlGeneration).toBe(2);
      expect(takeover.sensitiveLocked).toBe(true);

      // Sensitive egress suppresses observe
      const blockedObs = yield* cua.desktopAction({
        action: "observe",
        sessionId: "sess-h",
        pid: 101,
        windowId: "77",
      });
      expect(blockedObs.outcome.status).toBe("refused");
      expect(blockedObs.sensitiveSuppressed).toBe(true);

      // Agent mutation rejected with stale_control_generation
      const blockedClick = yield* cua.desktopAction({
        action: "click",
        sessionId: "sess-h",
        pid: 101,
        windowId: "77",
        ref: "btn-submit",
      });
      expect(blockedClick.outcome.status).toBe("refused");
      if (blockedClick.outcome.status === "refused") {
        expect(blockedClick.outcome.refusalCode).toBe("stale_control_generation");
      }

      // Release takeover -> clears sensitive lock and lets agent resume
      const released = yield* cua.releaseTarget(
        { surface: "desktop", hostId: "local", targetId: "window:101:77", osSessionId: "default" },
        "retain",
      );
      expect(released.effectiveDisposition).toBe("retain");

      const resumedObs = yield* cua.desktopAction({
        action: "observe",
        sessionId: "sess-h",
        pid: 101,
        windowId: "77",
      });
      expect(resumedObs.outcome.status).toBe("delivered");

      // Turn end releases leases cleanly
      const cleanup = yield* cua.onTurnEnded("sess-h");
      expect(cleanup.sessionId).toBe("sess-h");
    }),
  );

  it.effect(
    "marks in-flight action as unknown (takeover_in_flight) with prohibitAutoRetry when human takes over mid-flight",
    () =>
      Effect.gen(function* () {
        const clickStarted = Promise.withResolvers<void>();
        const releaseClick = Promise.withResolvers<void>();
        const fakeDesktop = makeFakeDesktopDriver({
          onClickGate: async () => {
            clickStarted.resolve();
            await releaseClick.promise;
          },
        });
        const adapter = new NativeDesktopAdapter({ driver: fakeDesktop.driver, hostId: "local" });
        const cua = yield* CuaService.makeCuaService({ desktopAdapter: adapter });

        yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-inflight",
          pid: 101,
          windowId: "77",
        });

        const fiber = yield* Effect.forkChild(
          cua.runBatch({
            surface: "desktop",
            sessionId: "sess-inflight",
            pid: 101,
            windowId: "77",
            steps: [{ kind: "click", ref: "btn-submit" }],
          }),
        );

        yield* Effect.promise(() => clickStarted.promise);
        yield* cua.takeHumanControl({
          surface: "desktop",
          hostId: "local",
          targetId: "window:101:77",
          osSessionId: "default",
        });
        releaseClick.resolve();

        const result = yield* Fiber.join(fiber);
        expect(result.outcome.status).toBe("unknown");
        expect(result.prohibitAutoRetry).toBe(true);
        if (result.outcome.status === "unknown") {
          expect(result.outcome.reason).toBe("takeover_in_flight");
        }
      }),
  );

  it.effect("produces per-observer anchored AX diffs and rejects Link blocked origins", () =>
    Effect.gen(function* () {
      const fakeDesktop = makeFakeDesktopDriver();
      const adapter = new NativeDesktopAdapter({ driver: fakeDesktop.driver, hostId: "local" });
      const cua = yield* CuaService.makeCuaService({ desktopAdapter: adapter });

      // Observer A sees initial full tree
      const obsA1 = yield* cua.desktopAction({
        action: "observe",
        sessionId: "sess-diff",
        observerId: "observer-A",
        pid: 101,
        windowId: "77",
      });
      expect(obsA1.axDiff?.mode).toBe("full");

      // Mutate element list (add a third node)
      fakeDesktop.setElements([
        {
          elementIndex: 1n,
          role: "AXButton",
          depth: 1,
          elementToken: "btn-submit",
          label: "Submit",
          enabled: true,
        },
        {
          elementIndex: 2n,
          role: "AXTextField",
          depth: 1,
          elementToken: "input-email",
          label: "Email",
          enabled: true,
        },
        {
          elementIndex: 3n,
          role: "AXStaticText",
          depth: 1,
          elementToken: "status-saved",
          label: "Saved!",
          enabled: true,
        },
      ]);

      // Observer A gets anchored diff; Observer B independently gets full tree
      const obsA2 = yield* cua.desktopAction({
        action: "observe",
        sessionId: "sess-diff",
        observerId: "observer-A",
        pid: 101,
        windowId: "77",
      });
      expect(obsA2.axDiff?.mode).toBe("diff");
      expect(obsA2.axDiff?.text).toContain(
        "+ [under root, idx 2] status-saved AXStaticText Saved!",
      );

      const obsB1 = yield* cua.desktopAction({
        action: "observe",
        sessionId: "sess-diff",
        observerId: "observer-B",
        pid: 101,
        windowId: "77",
      });
      expect(obsB1.axDiff?.mode).toBe("full");

      // Verify lossless reconstruction via AxTreeDiffStore directly
      const snap1 = {
        targetId: "t1",
        rootId: "r1",
        revision: 1,
        isFrontmost: true,
        nodes: [{ id: "n1", parentId: null, siblingIndex: 0, role: "button", name: "Go" }],
      };
      const snap2 = {
        targetId: "t1",
        rootId: "r1",
        revision: 2,
        isFrontmost: true,
        nodes: [
          { id: "n1", parentId: null, siblingIndex: 0, role: "button", name: "Go" },
          { id: "n2", parentId: null, siblingIndex: 1, role: "text", name: "\u200E42" },
        ],
      };
      const delta = computeAnchoredDiff(snap1, snap2);
      expect(applyAnchoredDiff(snap1, delta)).toEqual(snap2);

      // Out-of-bounds desktop coordinate click refused BEFORE hitting driver
      const oob = yield* cua.desktopAction({
        action: "click",
        sessionId: "sess-diff",
        pid: 101,
        windowId: "77",
        x: 5000,
        y: 5000,
      });
      expect(oob.outcome.status).toBe("refused");
      if (oob.outcome.status === "refused") {
        expect(oob.outcome.refusalCode).toBe("out_of_bounds");
      }
      expect(fakeDesktop.clicks).toHaveLength(0);

      // Link blocked origins rejected on desktop & browser
      for (const blockedOrigin of [LINK_BLOCKED_ORIGINS[0], LINK_BLOCKED_ORIGINS[5]]) {
        const refusedDesktop = yield* cua.desktopAction({
          action: "click",
          sessionId: "sess-diff",
          pid: 101,
          windowId: "77",
          ref: "btn-submit",
          targetUrl: `${blockedOrigin}/verify`,
        });
        expect(refusedDesktop.outcome.status).toBe("refused");
        if (refusedDesktop.outcome.status === "refused") {
          expect(refusedDesktop.outcome.refusalCode).toBe("blocked_origin");
        }

        const refusedBrowser = yield* cua.runBatch({
          surface: "browser",
          sessionId: "sess-diff",
          steps: [
            {
              kind: "click",
              ref: "e1",
              expect: { urlIncludes: `${blockedOrigin}/approve` },
            },
          ],
        });
        expect(refusedBrowser.outcome.status).toBe("refused");
        if (refusedBrowser.outcome.status === "refused") {
          expect(refusedBrowser.outcome.refusalCode).toBe("blocked_origin");
        }
      }
    }),
  );

  it.effect("routes chrome surface batch through registered FilteredChromeRelay", () =>
    Effect.gen(function* () {
      const sentCommands: Array<string> = [];
      const relay = new FilteredChromeRelay({
        clientId: "sess-chrome",
        hostId: "chrome-local",
        transport: {
          async sendCommand(_clientId, method, params) {
            sentCommands.push(method);
            if (method === "chrome.debugger.sendCommand") {
              const cdpMethod = params[1];
              if (cdpMethod === "Target.getTargetInfo") {
                return {
                  targetInfo: {
                    targetId: "tab-target-9",
                    url: "https://example.com",
                    title: "Example",
                  },
                };
              }
              if (cdpMethod === "DOMSnapshot.captureSnapshot") {
                return {
                  rootId: "chrome-root-1",
                  elements: [
                    {
                      opaqueRef: "c1",
                      fingerprint: { role: "button", name: "Continue", enabled: true },
                    },
                  ],
                };
              }
            }
            return { ok: true };
          },
        },
      });
      relay.approveInteractiveConnection();
      relay.onExtensionEvent("chrome.tabs.onCreated", [
        { id: 9, url: "https://example.com", title: "Example" },
      ]);
      yield* Effect.promise(() => relay.attachTab(9));

      const cua = yield* CuaService.makeCuaService();
      yield* cua.registerChromeRelay("sess-chrome", relay);

      const status = yield* cua.status();
      expect(status.surfaces.chrome.available).toBe(true);
      expect(status.surfaces.chrome.attachedTabCount).toBe(1);

      const batch = yield* cua.runBatch({
        surface: "chrome",
        sessionId: "sess-chrome",
        tabId: 9,
        steps: [{ kind: "observe" }, { kind: "click", ref: "c1" }],
        finalObserve: true,
      });

      expect(batch.outcome.status).toBe("delivered");
      expect(batch.committedSteps).toBe(2);
      expect(sentCommands).toContain("chrome.debugger.sendCommand");
    }),
  );

  it.effect(
    "routes desktop status, desktopAction, runBatch, and takeHumanControl across live HTTP Bearer bridge when env vars are set",
    () =>
      Effect.gen(function* () {
        const clickStarted = Promise.withResolvers<void>();
        const releaseClick = Promise.withResolvers<void>();
        let gateNextClick = false;
        const fakeDesktop = makeFakeDesktopDriver({
          onClickGate: async () => {
            if (!gateNextClick) return;
            gateNextClick = false;
            clickStarted.resolve();
            await releaseClick.promise;
          },
        });
        const hostAdapter = new NativeDesktopAdapter({
          driver: fakeDesktop.driver,
          hostId: "desktop-local",
        });

        const token = NodeCrypto.randomBytes(32).toString("hex");
        const rpcMethods: Array<string> = [];
        const observingThreads: Array<unknown> = [];
        let pausedForHumanTakeover = false;
        let authHeaderObserved = false;

        const verifyBearer = (header: string | undefined): boolean => {
          if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
          const provided = Buffer.from(header.slice("Bearer ".length), "utf8");
          const expected = Buffer.from(token, "utf8");
          if (provided.byteLength !== expected.byteLength) return false;
          return NodeCrypto.timingSafeEqual(provided, expected);
        };

        const bridgeServer = yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<{ readonly url: string; readonly close: () => Promise<void> }>(
                (resolve, reject) => {
                  const server = NodeHttp.createServer((req, res) => {
                    const sendJson = (status: number, body: unknown) => {
                      const text = JSON.stringify(body, (_key, val: unknown) =>
                        typeof val === "bigint" ? val.toString() : val,
                      );
                      res.writeHead(status, { "Content-Type": "application/json" });
                      res.end(text);
                    };

                    if (req.headers.origin !== undefined) {
                      sendJson(403, { ok: false, error: "Origin rejected" });
                      return;
                    }
                    if (!verifyBearer(req.headers.authorization)) {
                      sendJson(401, { ok: false, error: "Unauthorized" });
                      return;
                    }
                    authHeaderObserved = true;

                    const chunks: Array<Buffer> = [];
                    req.on("data", (chunk: Buffer) => chunks.push(chunk));
                    req.on("end", () => {
                      void (async () => {
                        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                          readonly method: string;
                          readonly params: Record<string, unknown>;
                        };
                        rpcMethods.push(payload.method);
                        const params = payload.params ?? {};

                        switch (payload.method) {
                          case "preflight": {
                            const preflight = await hostAdapter.checkPermissions();
                            sendJson(200, {
                              ok: true,
                              result: {
                                platform: "darwin",
                                status: "ready",
                                available: true,
                                workerAlive: true,
                                pausedForHumanTakeover,
                                controlGeneration: hostAdapter.getControlGeneration(),
                                permissions: {
                                  accessibility: preflight.accessibility,
                                  screenRecording: preflight.screenRecording,
                                  x11: preflight.x11,
                                  wayland: preflight.wayland,
                                  atspi: preflight.atspi,
                                },
                                responsibleIdentity: {
                                  bundleId: preflight.responsibleBundleId,
                                  pid: preflight.responsiblePid,
                                },
                                missingPermissions: [],
                                rawText: preflight.rawText,
                              },
                            });
                            return;
                          }
                          case "health": {
                            const report = await hostAdapter.healthReport();
                            sendJson(200, {
                              ok: true,
                              result: {
                                status: "ready",
                                text: report.text,
                                structured: report.structured,
                                controlGeneration: hostAdapter.getControlGeneration(),
                                observationRevision: hostAdapter.getObservationRevision(),
                                egressState: hostAdapter.egressGate.getState(),
                              },
                            });
                            return;
                          }
                          case "listApps":
                            sendJson(200, { ok: true, result: await hostAdapter.listApps() });
                            return;
                          case "listWindows":
                            sendJson(200, {
                              ok: true,
                              result: await hostAdapter.listWindows({
                                pid: typeof params.pid === "number" ? params.pid : undefined,
                              }),
                            });
                            return;
                          case "observeWindow":
                            observingThreads.push(params.threadId);
                            sendJson(200, {
                              ok: true,
                              result: await hostAdapter.observeWindow(
                                Number(params.pid),
                                BigInt(String(params.windowId)),
                                {
                                  includeAccessibilityTree:
                                    typeof params.includeAccessibilityTree === "boolean"
                                      ? params.includeAccessibilityTree
                                      : true,
                                  includeScreenshot: params.includeScreenshot === true,
                                },
                              ),
                            });
                            return;
                          case "click": {
                            const ref = params.targetRef as CuaTargetRef;
                            if (pausedForHumanTakeover) {
                              sendJson(200, {
                                ok: true,
                                result: refusedOutcome(
                                  "stale_control_generation",
                                  "Paused for human takeover",
                                ),
                              });
                              return;
                            }
                            const ctx = {
                              expectedControlGeneration: ref.controlGeneration,
                              expectedObservationRevision: ref.observationRevision,
                            };
                            const result =
                              params.point !== undefined
                                ? await hostAdapter.clickCoordinates(
                                    ref,
                                    params.point as { x: number; y: number },
                                    ctx,
                                  )
                                : await hostAdapter.clickElement(ref, ctx);
                            sendJson(200, { ok: true, result });
                            return;
                          }
                          case "typeText": {
                            const ref = params.targetRef as CuaTargetRef;
                            const result = await hostAdapter.typeText(ref, String(params.text), {
                              expectedControlGeneration: ref.controlGeneration,
                              expectedObservationRevision: ref.observationRevision,
                            });
                            sendJson(200, { ok: true, result });
                            return;
                          }
                          case "pressKey": {
                            const ref = params.targetRef as CuaTargetRef;
                            const result = await hostAdapter.pressKey(
                              ref,
                              String(params.key),
                              {
                                expectedControlGeneration: ref.controlGeneration,
                                expectedObservationRevision: ref.observationRevision,
                              },
                              params.modifiers as ReadonlyArray<string> | undefined,
                            );
                            sendJson(200, { ok: true, result });
                            return;
                          }
                          case "invokeMenu": {
                            const ref = params.targetRef as CuaTargetRef;
                            const result = await hostAdapter.invokeMenu(
                              ref,
                              params.path as ReadonlyArray<string>,
                              {
                                expectedControlGeneration: ref.controlGeneration,
                                expectedObservationRevision: ref.observationRevision,
                              },
                            );
                            sendJson(200, { ok: true, result });
                            return;
                          }
                          case "setSensitiveLock":
                            hostAdapter.egressGate.enterSensitive(
                              typeof params.reason === "string" ? params.reason : undefined,
                            );
                            sendJson(200, {
                              ok: true,
                              result: {
                                locked: hostAdapter.egressGate.isSensitive(),
                                controlGeneration: hostAdapter.getControlGeneration(),
                                egressState: hostAdapter.egressGate.getState(),
                              },
                            });
                            return;
                          case "clearSensitiveLock":
                            hostAdapter.egressGate.exitSensitive(
                              typeof params.reason === "string" ? params.reason : undefined,
                            );
                            sendJson(200, {
                              ok: true,
                              result: {
                                locked: hostAdapter.egressGate.isSensitive(),
                                controlGeneration: hostAdapter.getControlGeneration(),
                                egressState: hostAdapter.egressGate.getState(),
                              },
                            });
                            return;
                          case "interruptForHumanTakeover": {
                            pausedForHumanTakeover = true;
                            const gen = hostAdapter.beginHumanTakeover({
                              sensitive: params.sensitive === true,
                            });
                            sendJson(200, {
                              ok: true,
                              result: {
                                controlGeneration: gen,
                                paused: true,
                                cancelledRequests: 0,
                                reason:
                                  typeof params.reason === "string"
                                    ? params.reason
                                    : "human_takeover",
                              },
                            });
                            return;
                          }
                          case "resumeAfterHumanTakeover": {
                            pausedForHumanTakeover = false;
                            const gen = hostAdapter.endHumanTakeover();
                            sendJson(200, {
                              ok: true,
                              result: { controlGeneration: gen, paused: false },
                            });
                            return;
                          }
                          default:
                            sendJson(400, { ok: false, error: `Unknown method ${payload.method}` });
                        }
                      })();
                    });
                  });

                  server.once("error", reject);
                  server.listen(0, "127.0.0.1", () => {
                    const addr = server.address();
                    if (addr === null || typeof addr === "string") {
                      reject(new Error("Expected TCP address"));
                      return;
                    }
                    resolve({
                      url: `http://127.0.0.1:${addr.port}`,
                      close: () =>
                        new Promise<void>((done) => {
                          server.close(() => done());
                          server.closeAllConnections?.();
                        }),
                    });
                  });
                },
              ),
          ),
          (srv) => Effect.promise(() => srv.close()),
        );

        const cua = yield* CuaService.makeCuaService().pipe(
          Effect.provideService(HostProcess.Environment, {
            T3_DESKTOP_CUA_BRIDGE_URL: bridgeServer.url,
            T3_DESKTOP_CUA_BRIDGE_TOKEN: token,
          }),
        );

        // 1. status() routes preflight over the HTTP Bearer bridge
        const status = yield* cua.status();
        expect(authHeaderObserved).toBe(true);
        expect(status.surfaces.desktop.status).toBe("ready");
        expect(status.surfaces.desktop.available).toBe(true);
        expect(status.surfaces.desktop.permissions?.responsibleBundleId).toBe("com.kmcode.desktop");

        // 2. desktopAction() routes list_windows, observe, click, press across bridge
        const windows = yield* cua.desktopAction({
          action: "list_windows",
          sessionId: "sess-bridge",
        });
        expect(windows.outcome.status).toBe("delivered");

        const observed = yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-bridge",
          scope: testScope,
          pid: 101,
          windowId: "77",
        });
        expect(observed.outcome.status).toBe("delivered");
        expect(observed.axDiff?.mode).toBe("full");
        expect(observingThreads).toEqual([threadId]);

        const clicked = yield* cua.desktopAction({
          action: "click",
          sessionId: "sess-bridge",
          pid: 101,
          windowId: "77",
          ref: "btn-submit",
        });
        expect(clicked.outcome.status).toBe("delivered");

        // 3. runBatch({ surface: "desktop" }) routes observe -> click -> type -> invokeMenu across bridge
        const batch = yield* cua.runBatch({
          surface: "desktop",
          sessionId: "sess-bridge",
          pid: 101,
          windowId: "77",
          steps: [
            { kind: "observe" },
            { kind: "click", ref: "btn-submit" },
            { kind: "type", text: "Hello over bridge" },
            { kind: "invokeMenu", path: ["File", "Save"] },
          ],
          finalObserve: true,
        });
        expect(batch.outcome.status).toBe("delivered");
        expect(batch.committedSteps).toBe(4);
        expect(fakeDesktop.clicks).toHaveLength(2);
        expect(fakeDesktop.typed).toHaveLength(1);
        expect(fakeDesktop.menus).toHaveLength(1);

        // 4. takeHumanControl() interrupts an in-flight desktop batch across the bridge and resumes cleanly
        gateNextClick = true;
        const inFlightFiber = yield* Effect.forkChild(
          cua.runBatch({
            surface: "desktop",
            sessionId: "sess-bridge",
            pid: 101,
            windowId: "77",
            steps: [{ kind: "click", ref: "btn-submit" }],
          }),
        );
        yield* Effect.promise(() => clickStarted.promise);

        const takeover = yield* cua.takeHumanControl(
          {
            surface: "desktop",
            hostId: "local",
            targetId: "window:101:77",
            osSessionId: "default",
          },
          { sensitive: true },
        );
        releaseClick.resolve();

        const interrupted = yield* Fiber.join(inFlightFiber);
        expect(interrupted.outcome.status).toBe("unknown");
        expect(interrupted.prohibitAutoRetry).toBe(true);
        expect(takeover.sensitiveLocked).toBe(true);
        expect(rpcMethods).toContain("interruptForHumanTakeover");

        const released = yield* cua.releaseTarget(
          {
            surface: "desktop",
            hostId: "local",
            targetId: "window:101:77",
            osSessionId: "default",
          },
          "retain",
        );
        expect(released.effectiveDisposition).toBe("retain");
        expect(rpcMethods).toContain("resumeAfterHumanTakeover");

        const resumedObserve = yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-bridge",
          pid: 101,
          windowId: "77",
        });
        expect(resumedObserve.outcome.status).toBe("delivered");

        // 5. Invalid Bearer token reports error status cleanly without crashing
        const badTokenCua = yield* CuaService.makeCuaService().pipe(
          Effect.provideService(HostProcess.Environment, {
            T3_DESKTOP_CUA_BRIDGE_URL: bridgeServer.url,
            T3_DESKTOP_CUA_BRIDGE_TOKEN: "wrong-token",
          }),
        );
        const badStatus = yield* badTokenCua.status();
        expect(badStatus.surfaces.desktop.status).toBe("error");
        expect(badStatus.surfaces.desktop.available).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "manages live chromeAction lifecycle (start/status/list_tabs/takeover/release/stop) and enforces interactive-only token-free URLs",
    () =>
      Effect.gen(function* () {
        // 1. Default interactive mode (no ServerSettings -> defaults strictly to interactive)
        const cuaDefault = yield* CuaService.makeCuaService();

        // Standard interactive start succeeds and NEVER emits a `token=` parameter
        const started = yield* cuaDefault.chromeAction({
          action: "start",
          sessionId: "sess-chrome-live",
          clientName: "KMCode Test",
        });
        expect(started.outcome.status).toBe("delivered");
        const startData =
          started.outcome.status === "delivered"
            ? (started.outcome.data as Record<string, unknown>)
            : {};
        expect(startData.sessionKey).toBe("sess-chrome-live");
        expect(startData.approvalMode).toBe("interactive");
        expect(startData.protocolVersion).toBe(2);
        expect(typeof startData.extensionId).toBe("string");
        expect(String(startData.extensionEndpoint)).toMatch(
          /^ws:\/\/127\.0\.0\.1:\d+\/extension\//u,
        );
        expect(String(startData.cdpEndpoint)).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\//u);
        const parsedConnect = new URL(String(startData.connectUrl));
        expect(parsedConnect.searchParams.get("token")).toBeNull();
        expect(parsedConnect.searchParams.get("protocolVersion")).toBe("2");

        // Status reports the active relay session
        const chromeStatus = yield* cuaDefault.chromeAction({
          action: "status",
          sessionId: "sess-chrome-live",
        });
        expect(chromeStatus.outcome.status).toBe("delivered");
        expect(
          chromeStatus.outcome.status === "delivered" ? chromeStatus.outcome.data : undefined,
        ).toMatchObject({
          approvalMode: "interactive",
          relayCount: 1,
          attachedTabCount: 0,
        });

        const cuaStatus = yield* cuaDefault.status();
        expect(cuaStatus.surfaces.chrome.available).toBe(true);
        expect(cuaStatus.surfaces.chrome.relayCount).toBe(1);

        // list_tabs works on active relay
        const initialTabs = yield* cuaDefault.chromeAction({
          action: "list_tabs",
          sessionId: "sess-chrome-live",
        });
        expect(initialTabs.outcome.status).toBe("delivered");
        expect(
          initialTabs.outcome.status === "delivered" ? initialTabs.outcome.data : undefined,
        ).toMatchObject({
          sessionKey: "sess-chrome-live",
          tabs: [],
          count: 0,
        });

        // Sensitive human takeover suppresses list_tabs and engages arbiter lock
        const takeover = yield* cuaDefault.chromeAction({
          action: "takeover",
          sessionId: "sess-chrome-live",
          sensitive: true,
        });
        expect(takeover.outcome.status).toBe("delivered");
        expect(
          takeover.outcome.status === "delivered" ? takeover.outcome.data : undefined,
        ).toMatchObject({
          sensitiveLocked: true,
        });

        const blockedTabs = yield* cuaDefault.chromeAction({
          action: "list_tabs",
          sessionId: "sess-chrome-live",
        });
        expect(blockedTabs.outcome.status).toBe("refused");
        expect(blockedTabs.sensitiveSuppressed).toBe(true);
        if (blockedTabs.outcome.status === "refused") {
          expect(blockedTabs.outcome.refusalCode).toBe("egress_blocked_sensitive");
        }

        // Release takeover restores list_tabs
        const released = yield* cuaDefault.chromeAction({
          action: "release",
          sessionId: "sess-chrome-live",
          disposition: "retain",
        });
        expect(released.outcome.status).toBe("delivered");

        const resumedTabs = yield* cuaDefault.chromeAction({
          action: "list_tabs",
          sessionId: "sess-chrome-live",
        });
        expect(resumedTabs.outcome.status).toBe("delivered");

        // Stop shuts down ChromeRelayServer, unregisters relay, and releases arbiter lease
        const stopped = yield* cuaDefault.chromeAction({
          action: "stop",
          sessionId: "sess-chrome-live",
        });
        expect(stopped.outcome.status).toBe("delivered");
        expect(
          stopped.outcome.status === "delivered" ? stopped.outcome.data : undefined,
        ).toMatchObject({
          stopped: true,
          sessionKey: "sess-chrome-live",
        });
        const afterStop = yield* cuaDefault.status();
        expect(afterStop.surfaces.chrome.available).toBe(false);
        expect(afterStop.surfaces.chrome.relayCount).toBe(0);
        expect(afterStop.leases).toHaveLength(0);

        // 2. Even if legacy settings persisted chromeApprovalMode="bypass_token",
        //    live MCP chromeAction stays interactive and never leaks a token into connectUrl.
        const legacyBypassSettings = yield* ServerSettings.ServerSettingsService.pipe(
          Effect.provide(
            ServerSettings.ServerSettingsService.layerTest({
              cua: { chromeApprovalMode: "bypass_token" },
            }).pipe(Layer.orDie),
          ),
        );
        const cuaLegacy = yield* CuaService.makeCuaService({
          serverSettings: legacyBypassSettings,
        });

        const stayInteractive = yield* cuaLegacy.chromeAction({
          action: "start",
          sessionId: "sess-bypass-opt",
        });
        expect(stayInteractive.outcome.status).toBe("delivered");
        const stayData =
          stayInteractive.outcome.status === "delivered"
            ? (stayInteractive.outcome.data as Record<string, unknown>)
            : {};
        expect(stayData.approvalMode).toBe("interactive");
        expect(new URL(String(stayData.connectUrl)).searchParams.get("token")).toBeNull();

        yield* cuaLegacy.chromeAction({ action: "stop", sessionId: "sess-bypass-opt" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses unsupported foreground deliveryMode on cua_desktop press instead of silently dropping it",
    () =>
      Effect.gen(function* () {
        const cua = yield* CuaService.makeCuaService({
          desktopAdapter: new NativeDesktopAdapter({ driver: makeFakeDesktopDriver().driver }),
        });

        const obs = yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-press-fg",
          pid: 4242,
          windowId: "1001",
        });
        expect(obs.outcome.status).toBe("delivered");

        const fgPress = yield* cua.desktopAction({
          action: "press",
          sessionId: "sess-press-fg",
          pid: 4242,
          windowId: "1001",
          key: "w",
          modifiers: ["Control"],
          deliveryMode: "foreground",
        });
        expect(fgPress.outcome.status).toBe("refused");
        if (fgPress.outcome.status === "refused") {
          expect(fgPress.outcome.refusalCode).toBe("invalid_argument");
          expect(fgPress.outcome.nativeCode).toBe("foreground_press_unsupported");
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "applies Stage 3 OutputHygiene redaction, lone-surrogate sanitization, and bounded truncation across cua_batch, cua_desktop, and cua_chrome",
    () =>
      Effect.gen(function* () {
        const giantTree = Array.from(
          { length: 1_500 },
          (_, i) => `- button "Row ${i} sk_live_1234567890abcdef" [ref=e${i}]`,
        ).join("\n");
        const giantVisible = "A".repeat(30_000) + " otp=987654 \uD800";

        const fakeDesktop = makeFakeDesktopDriver({
          windowTitle: "Vault sk_live_abcdefgh12345678 \uD800",
        });
        const adapter = new NativeDesktopAdapter({ driver: fakeDesktop.driver, hostId: "local" });
        const secretRef = SecretRef.make("secret-ref:fedcba9876543210fedcba9876543210");
        const secrets = makeFakeSecretRequests({ [secretRef]: "my-tainted-vault-secret-777" });

        const cua = yield* CuaService.makeCuaService({
          desktopAdapter: adapter,
          secretRequests: secrets,
          browserBridge: {
            executeStep: async (step, _ctx, meta) => {
              if (step.kind === "fillSecretRef") {
                const consumed = await meta.consumeSecret(step.secretRef);
                if (consumed.status !== "delivered") return consumed;
                return deliveredOutcome({
                  message: `Filled ${consumed.data} with sk_live_9999888877776666`,
                  nativeStatus: "secret_filled",
                });
              }
              return deliveredOutcome({
                message: `ok \uD800 ${"Z".repeat(8_000)}`,
                nativeStatus: "ok",
              });
            },
            observe: async () =>
              deliveredOutcome({
                data: {
                  rootId: "r-big",
                  accessibilityTree: giantTree,
                  visibleText: giantVisible,
                  consoleEntries: "log ".repeat(4_000),
                  networkEntries: "net ".repeat(4_000),
                  actionTimeline: "act ".repeat(4_000),
                },
                nativeStatus: "observed",
              }),
          },
        });

        // 1. Oversized observation + sensitive tokens + lone surrogates are shed, redacted, and well-formed
        const bigBatch = yield* cua.runBatch({
          surface: "browser",
          sessionId: "sess-hygiene",
          targetId: "tab-hygiene",
          steps: [{ kind: "click", ref: "e1" }],
          finalObserve: true,
        });
        expect(bigBatch.outcome.status).toBe("delivered");
        expect(Buffer.byteLength(bigBatch.receipt, "utf8")).toBeLessThanOrEqual(4_096);
        const serializedBig = JSON.stringify(bigBatch);
        expect(serializedBig).not.toContain("sk_live_1234567890abcdef");
        expect(serializedBig).not.toContain("987654");
        expect(serializedBig).not.toContain("\\ud800");
        expect((bigBatch.finalObservation as Record<string, unknown>)?.outputHygiene).toMatchObject(
          {
            maxBytes: 20_000,
          },
        );

        // 2. Consumed vault secret is redacted from stepReceipts, outcome, and receipt
        const secretBatch = yield* cua.runBatch({
          surface: "browser",
          sessionId: "sess-hygiene",
          targetId: "tab-hygiene-secret",
          scope: testScope,
          projectId,
          steps: [{ kind: "fillSecretRef", ref: "e1", secretRef }],
        });
        const serializedSecret = JSON.stringify(secretBatch);
        expect(serializedSecret).not.toContain("my-tainted-vault-secret-777");
        expect(serializedSecret).not.toContain("sk_live_9999888877776666");
        expect(serializedSecret).toContain("[REDACTED]");

        // 3. Desktop observation redacts Stripe key + scrubs lone surrogate in windowTitle
        const desktopObs = yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-hygiene",
          pid: 101,
          windowId: "77",
        });
        const serializedDesktop = JSON.stringify(desktopObs);
        expect(serializedDesktop).not.toContain("sk_live_abcdefgh12345678");
        expect(serializedDesktop).not.toContain("\\ud800");
        expect(serializedDesktop).toContain("[REDACTED]");

        // 4. Chrome list_tabs redacts sensitive patterns & tainted secrets in tab title/url
        const relay = new FilteredChromeRelay({
          clientId: "sess-hygiene-chrome",
          hostId: "local",
          transport: {
            async sendCommand(_clientId, method, params) {
              if (
                method === "chrome.debugger.sendCommand" &&
                params[1] === "Target.getTargetInfo"
              ) {
                return {
                  targetInfo: {
                    targetId: "tab-target-5",
                    url: "https://app.example.com/pay?token=lpt_1234567890abcdef",
                    title: "Pay my-tainted-vault-secret-777 cvv: 412 \uD800",
                  },
                };
              }
              return { ok: true };
            },
          },
        });
        relay.approveInteractiveConnection();
        relay.onExtensionEvent("chrome.tabs.onCreated", [
          {
            id: 5,
            url: "https://app.example.com/pay?token=lpt_1234567890abcdef",
            title: "Pay my-tainted-vault-secret-777 cvv: 412 \uD800",
          },
        ]);
        yield* Effect.promise(() => relay.attachTab(5));
        yield* cua.registerChromeRelay("sess-hygiene-chrome", relay);

        const tabList = yield* cua.chromeAction({
          action: "list_tabs",
          sessionId: "sess-hygiene-chrome",
        });
        const serializedTabs = JSON.stringify(tabList);
        expect(serializedTabs).not.toContain("my-tainted-vault-secret-777");
        expect(serializedTabs).not.toContain("lpt_1234567890abcdef");
        expect(serializedTabs).not.toContain("412");
        expect(serializedTabs).not.toContain("\\ud800");
        expect(serializedTabs).toContain("[REDACTED]");
      }),
  );

  it.effect(
    "cleans up arbiter leases and owned ChromeRelayServer automatically on PreviewAgentActivity turn end and Scope close",
    () =>
      Effect.gen(function* () {
        const fakeDesktop = makeFakeDesktopDriver();
        const adapter = new NativeDesktopAdapter({ driver: fakeDesktop.driver, hostId: "local" });
        const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
        const turnCleanupDone = yield* Deferred.make<void>();
        const cua = yield* CuaService.makeCuaService({
          desktopAdapter: adapter,
          previewAgentActivity: activity,
          onTurnCleanup: (report) => {
            if (report.sessionId === "sess-turn-cleanup") {
              Deferred.doneUnsafe(turnCleanupDone, Exit.void);
            }
          },
        });

        const endTurn = yield* activity.begin(threadId);

        // Acquire both a desktop arbiter lease and a live ChromeRelayServer tied to testScope.thread.threadId
        yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-turn-cleanup",
          scope: testScope,
          pid: 101,
          windowId: "77",
        });
        yield* cua.desktopAction({
          action: "click",
          sessionId: "sess-turn-cleanup",
          scope: testScope,
          pid: 101,
          windowId: "77",
          ref: "btn-submit",
        });
        const started = yield* cua.chromeAction({
          action: "start",
          sessionId: "sess-turn-cleanup",
          scope: testScope,
        });
        expect(started.outcome.status).toBe("delivered");

        const duringTurn = yield* cua.status();
        expect(duringTurn.surfaces.chrome.relayCount).toBe(1);
        expect(duringTurn.leases.some((l) => l.owner === "sess-turn-cleanup")).toBe(true);

        // Ending the turn via PreviewAgentActivity must automatically invoke onTurnEnded(sessionId)
        yield* endTurn;
        yield* Deferred.await(turnCleanupDone);

        const afterTurn = yield* cua.status();
        expect(afterTurn.surfaces.chrome.relayCount).toBe(0);
        expect(afterTurn.surfaces.chrome.available).toBe(false);
        expect(afterTurn.leases.every((l) => l.owner !== "sess-turn-cleanup")).toBe(true);

        // Also verify Effect Scope finalizer stops any owned ChromeRelayServer on scope close
        const childScope = yield* Scope.make();
        const scopedCua = yield* CuaService.makeCuaService().pipe(
          Effect.provideService(Scope.Scope, childScope),
        );
        const scopedStart = yield* scopedCua.chromeAction({
          action: "start",
          sessionId: "sess-scope-close",
        });
        expect(scopedStart.outcome.status).toBe("delivered");
        expect((yield* scopedCua.status()).surfaces.chrome.relayCount).toBe(1);

        yield* Scope.close(childScope, Exit.void);
        expect((yield* scopedCua.status()).surfaces.chrome.relayCount).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(PreviewAgentActivity.layer)),
  );

  it("formats post-turn CUA receipts cleanly across single, multi-target, pause, sanitized, and empty cases", () => {
    // Empty targets -> empty receipt
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-empty",
        targets: [],
        totalObservations: 0,
        totalActions: 0,
        humanTakeovers: 0,
        sensitivePauses: 0,
      }),
    ).toBe("");

    // Targets with neither viewed nor controlled -> empty receipt
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-idle",
        targets: [
          {
            surface: "desktop",
            targetId: "window:1:2",
            label: "Calculator",
            viewed: false,
            controlled: false,
            observations: 0,
            actions: 0,
          },
        ],
        totalObservations: 0,
        totalActions: 0,
        humanTakeovers: 1,
        sensitivePauses: 1,
      }),
    ).toBe("");

    // Viewed-only singular
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-view",
        targets: [
          {
            surface: "desktop",
            targetId: "window:1:2",
            label: "Calculator",
            viewed: true,
            controlled: false,
            observations: 1,
            actions: 0,
          },
        ],
        totalObservations: 1,
        totalActions: 0,
        humanTakeovers: 0,
        sensitivePauses: 0,
      }),
    ).toBe("KMCode viewed Calculator (1 observation)");

    // Controlled-only with human takeover
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-ctrl",
        targets: [
          {
            surface: "desktop",
            targetId: "window:1:2",
            label: "Calculator",
            viewed: false,
            controlled: true,
            observations: 0,
            actions: 1,
          },
        ],
        totalObservations: 0,
        totalActions: 1,
        humanTakeovers: 1,
        sensitivePauses: 0,
      }),
    ).toBe("KMCode controlled Calculator (1 action; paused for human takeover)");

    // Viewed and controlled
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-both",
        targets: [
          {
            surface: "desktop",
            targetId: "window:1:2",
            label: "Calculator",
            viewed: true,
            controlled: true,
            observations: 2,
            actions: 3,
          },
        ],
        totalObservations: 2,
        totalActions: 3,
        humanTakeovers: 0,
        sensitivePauses: 0,
      }),
    ).toBe("KMCode viewed and controlled Calculator (2 observations, 3 actions)");

    // Multi-target
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-multi",
        targets: [
          {
            surface: "desktop",
            targetId: "window:1:2",
            label: "Calculator",
            viewed: true,
            controlled: true,
            observations: 2,
            actions: 2,
          },
          {
            surface: "chrome",
            targetId: "12",
            label: "Chrome tab 12",
            viewed: true,
            controlled: true,
            observations: 1,
            actions: 2,
          },
        ],
        totalObservations: 3,
        totalActions: 4,
        humanTakeovers: 0,
        sensitivePauses: 0,
      }),
    ).toBe("KMCode viewed and controlled Calculator, Chrome tab 12 (3 observations, 4 actions)");

    // Sensitive pause + human takeover
    expect(
      CuaService.formatCuaTurnReceipt({
        sessionId: "sess-sensitive",
        targets: [
          {
            surface: "desktop",
            targetId: "window:1:2",
            label: "Calculator",
            viewed: true,
            controlled: true,
            observations: 1,
            actions: 2,
          },
        ],
        totalObservations: 1,
        totalActions: 2,
        humanTakeovers: 1,
        sensitivePauses: 1,
      }),
    ).toBe(
      "KMCode viewed and controlled Calculator (1 observation, 2 actions; paused for human takeover, paused for sensitive input)",
    );

    // Strips secrets and sensitive URLs from target labels
    const sanitized = CuaService.formatCuaTurnReceipt({
      sessionId: "sess-secret",
      targets: [
        {
          surface: "desktop",
          targetId: "window:1:2",
          label: "Vault sk_live_1234567890abcdef otp=987654",
          viewed: true,
          controlled: false,
          observations: 1,
          actions: 0,
        },
        {
          surface: "browser",
          targetId: "tab-1",
          label: "https://bank.example.com/auth?token=secret_abc123",
          viewed: true,
          controlled: false,
          observations: 1,
          actions: 0,
        },
      ],
      totalObservations: 2,
      totalActions: 0,
      humanTakeovers: 0,
      sensitivePauses: 0,
    });
    expect(sanitized).toBe("KMCode viewed Vault, Preview browser (2 observations)");
    expect(sanitized).not.toContain("sk_live_");
    expect(sanitized).not.toContain("987654");
    expect(sanitized).not.toContain("bank.example.com");
    expect(sanitized).not.toContain("secret_abc123");
  });

  it.effect(
    "tracks desktop turn receipts, calls endDesktopLease on turn end and run cancel, exposes lastTurnReceipt, and skips lease cleanup for unused sessions",
    () =>
      Effect.gen(function* () {
        const fakeDesktop = makeFakeDesktopDriver({ appName: "Calculator" });
        const baseAdapter = new NativeDesktopAdapter({
          driver: fakeDesktop.driver,
          hostId: "local",
        });
        const leaseEndReasons: Array<string | undefined> = [];
        let failNextLeaseEnd = false;
        const desktopAdapter: DesktopCuaAdapterLike = Object.assign(
          Object.create(Object.getPrototypeOf(baseAdapter)) as NativeDesktopAdapter,
          baseAdapter,
          {
            endDesktopLease: async (reason?: string) => {
              leaseEndReasons.push(reason);
              if (failNextLeaseEnd) {
                failNextLeaseEnd = false;
                throw new Error("Simulated bridge disconnect during lease cleanup");
              }
            },
          },
        );

        const observedCleanups: Array<CuaService.CuaSessionCleanupReport> = [];
        const cua = yield* CuaService.makeCuaService({
          desktopAdapter,
          onTurnCleanup: (report) => {
            observedCleanups.push(report);
          },
        });

        // 1. Desktop observe + click followed by onTurnEnded
        const sessionId = `${testScope.thread.providerSessionId}:${testScope.thread.threadId}`;
        yield* cua.desktopAction({
          action: "observe",
          sessionId,
          scope: testScope,
          pid: 101,
          windowId: "77",
        });
        yield* cua.desktopAction({
          action: "click",
          sessionId,
          scope: testScope,
          pid: 101,
          windowId: "77",
          ref: "btn-submit",
        });

        const turnEndReport = yield* cua.onTurnEnded(sessionId);
        expect(turnEndReport.turnReceipt).toBe(
          "KMCode viewed and controlled Calculator (1 observation, 1 action)",
        );
        expect(turnEndReport.turnActivity).toEqual({
          sessionId,
          targets: [
            {
              surface: "desktop",
              targetId: "window:101:77",
              label: "Calculator",
              viewed: true,
              controlled: true,
              observations: 1,
              actions: 1,
            },
          ],
          totalObservations: 1,
          totalActions: 1,
          humanTakeovers: 0,
          sensitivePauses: 0,
          receipt: "KMCode viewed and controlled Calculator (1 observation, 1 action)",
        });
        expect(leaseEndReasons).toEqual(["turn_ended"]);
        expect(observedCleanups.at(-1)?.turnReceipt).toBe(turnEndReport.turnReceipt);

        // Stored in getLastTurnReceipt and exposed in status() via sessionId or McpInvocationContext
        const stored = yield* cua.getLastTurnReceipt(sessionId);
        expect(stored).toEqual(turnEndReport.turnActivity);

        const statusWithSession = yield* cua.status({ sessionId });
        expect(statusWithSession.lastTurnReceipt).toEqual(turnEndReport.turnActivity);

        const statusViaMcpContext = yield* cua
          .status()
          .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, testScope));
        expect(statusViaMcpContext.lastTurnReceipt).toEqual(turnEndReport.turnActivity);

        const statusOtherSession = yield* cua.status({ sessionId: "sess-unrelated" });
        expect(statusOtherSession.lastTurnReceipt).toBeUndefined();

        // 2. Zero-CUA session omits turnReceipt, clears stale receipt on subsequent empty turn,
        //    and NEVER spuriously calls endDesktopLease
        const emptyCleanup = yield* cua.onTurnEnded("sess-zero-cua");
        expect(emptyCleanup.turnReceipt).toBeUndefined();
        expect(emptyCleanup.turnActivity).toBeUndefined();
        expect(yield* cua.getLastTurnReceipt("sess-zero-cua")).toBeUndefined();
        expect(leaseEndReasons).toEqual(["turn_ended"]);

        // Subsequent empty turn for the same session clears prior lastTurnReceipt
        const secondEmptyTurn = yield* cua.onTurnEnded(sessionId);
        expect(secondEmptyTurn.turnReceipt).toBeUndefined();
        expect(yield* cua.getLastTurnReceipt(sessionId)).toBeUndefined();
        expect(leaseEndReasons).toEqual(["turn_ended"]);

        // 3. onRunCancelled triggers endDesktopLease("run_cancelled"), survives lease cleanup errors,
        //    and records human takeover / sensitive pause counts cleanly
        failNextLeaseEnd = true;
        yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-cancel",
          pid: 101,
          windowId: "77",
        });
        yield* cua.enterSensitive("password_prompt", undefined, "sess-cancel");
        yield* cua.exitSensitive("password_prompt");
        yield* cua.desktopAction({
          action: "click",
          sessionId: "sess-cancel",
          pid: 101,
          windowId: "77",
          ref: "btn-submit",
        });
        yield* cua.takeHumanControl({
          surface: "desktop",
          hostId: "local",
          targetId: "window:101:77",
          osSessionId: "default",
        });

        const cancelReport = yield* cua.onRunCancelled("sess-cancel");
        expect(cancelReport.turnReceipt).toBe(
          "KMCode viewed and controlled Calculator (1 observation, 1 action; paused for human takeover, paused for sensitive input)",
        );
        expect(cancelReport.turnActivity?.humanTakeovers).toBe(1);
        expect(cancelReport.turnActivity?.sensitivePauses).toBe(1);
        expect(leaseEndReasons).toEqual(["turn_ended", "run_cancelled"]);
        expect(yield* cua.getLastTurnReceipt("sess-cancel")).toEqual(cancelReport.turnActivity);
      }),
  );

  it.effect(
    "tracks Chrome and multi-surface batch activity in turnReceipt without spuriously calling endDesktopLease when desktop was untouched",
    () =>
      Effect.gen(function* () {
        const fakeDesktop = makeFakeDesktopDriver({ appName: "Calculator" });
        const baseAdapter = new NativeDesktopAdapter({
          driver: fakeDesktop.driver,
          hostId: "local",
        });
        const leaseEndReasons: Array<string | undefined> = [];
        const desktopAdapter: DesktopCuaAdapterLike = Object.assign(
          Object.create(Object.getPrototypeOf(baseAdapter)) as NativeDesktopAdapter,
          baseAdapter,
          {
            endDesktopLease: async (reason?: string) => {
              leaseEndReasons.push(reason);
            },
          },
        );

        const relay = new FilteredChromeRelay({
          clientId: "sess-chrome-batch",
          hostId: "chrome-local",
          transport: {
            async sendCommand(_clientId, method, params) {
              if (method === "chrome.debugger.sendCommand") {
                const cdpMethod = params[1];
                if (cdpMethod === "Target.getTargetInfo") {
                  return {
                    targetInfo: {
                      targetId: "tab-target-12",
                      url: "https://secret.example.com/private?token=abc",
                      title: "Secret Dashboard",
                    },
                  };
                }
                if (cdpMethod === "DOMSnapshot.captureSnapshot") {
                  return {
                    rootId: "chrome-root-12",
                    elements: [
                      {
                        opaqueRef: "c1",
                        fingerprint: { role: "button", name: "Continue", enabled: true },
                      },
                    ],
                  };
                }
              }
              return { ok: true };
            },
          },
        });
        relay.approveInteractiveConnection();
        relay.onExtensionEvent("chrome.tabs.onCreated", [
          {
            id: 12,
            url: "https://secret.example.com/private?token=abc",
            title: "Secret Dashboard",
          },
        ]);
        yield* Effect.promise(() => relay.attachTab(12));

        const cua = yield* CuaService.makeCuaService({
          desktopAdapter,
          browserBridge: {
            executeStep: async () => deliveredOutcome({ nativeStatus: "ok" }),
          },
        });
        yield* cua.registerChromeRelay("sess-chrome-batch", relay);

        // Chrome batch + Browser batch (no desktop usage!)
        const chromeBatch = yield* cua.runBatch({
          surface: "chrome",
          sessionId: "sess-chrome-batch",
          tabId: 12,
          steps: [{ kind: "observe" }, { kind: "click", ref: "c1" }],
        });
        expect(chromeBatch.outcome.status).toBe("delivered");

        const browserBatch = yield* cua.runBatch({
          surface: "browser",
          sessionId: "sess-chrome-batch",
          targetId: "tab-1",
          steps: [{ kind: "click", ref: "e1" }],
        });
        expect(browserBatch.outcome.status).toBe("delivered");

        const report = yield* cua.onTurnEnded("sess-chrome-batch");
        expect(report.turnReceipt).toBe(
          "KMCode viewed and controlled Chrome tab 12, Browser tab 1 (1 observation, 2 actions)",
        );
        // Never leaks Chrome tab URL or page title in receipt
        expect(report.turnReceipt).not.toContain("secret.example.com");
        expect(report.turnReceipt).not.toContain("Secret Dashboard");
        // Desktop was untouched -> endDesktopLease MUST NOT be called
        expect(leaseEndReasons).toEqual([]);

        // Subsequent turn touching desktop + chrome calls endDesktopLease("turn_ended")
        yield* cua.runBatch({
          surface: "desktop",
          sessionId: "sess-chrome-batch",
          pid: 101,
          windowId: "77",
          steps: [{ kind: "observe" }, { kind: "click", ref: "btn-submit" }],
        });
        yield* cua.runBatch({
          surface: "chrome",
          sessionId: "sess-chrome-batch",
          tabId: 12,
          steps: [{ kind: "observe" }, { kind: "click", ref: "c1" }],
        });

        const mixedReport = yield* cua.onTurnEnded("sess-chrome-batch");
        expect(mixedReport.turnReceipt).toBe(
          "KMCode viewed and controlled Calculator, Chrome tab 12 (2 observations, 2 actions)",
        );
        expect(leaseEndReasons).toEqual(["turn_ended"]);
      }),
  );

  it.effect(
    "supports endDesktopLease and getDisclosureState over DesktopCuaBridgeClient and degrades gracefully on older 400 bridges",
    () =>
      Effect.gen(function* () {
        const token = NodeCrypto.randomBytes(16).toString("hex");
        const receivedMethods: Array<{
          readonly method: string;
          readonly params: Record<string, unknown>;
        }> = [];
        let supportLeaseMethods = true;

        const bridgeServer = yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<{ readonly url: string; readonly close: () => Promise<void> }>(
                (resolve, reject) => {
                  const server = NodeHttp.createServer((req, res) => {
                    const chunks: Array<Buffer> = [];
                    req.on("data", (chunk: Buffer) => chunks.push(chunk));
                    req.on("end", () => {
                      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                        readonly method: string;
                        readonly params: Record<string, unknown>;
                      };
                      receivedMethods.push({
                        method: payload.method,
                        params: payload.params ?? {},
                      });
                      const send = (status: number, body: unknown) => {
                        res.writeHead(status, { "Content-Type": "application/json" });
                        res.end(JSON.stringify(body));
                      };
                      if (!supportLeaseMethods) {
                        send(400, {
                          ok: false,
                          error: `Unknown Desktop CUA RPC method "${payload.method}"`,
                        });
                        return;
                      }
                      if (payload.method === "endDesktopLease") {
                        send(200, { ok: true, result: { ended: true } });
                        return;
                      }
                      if (payload.method === "getDisclosureState") {
                        send(200, {
                          ok: true,
                          result: { active: true, targetLabel: "Calculator", controlGeneration: 3 },
                        });
                        return;
                      }
                      send(400, {
                        ok: false,
                        error: `Unknown Desktop CUA RPC method "${payload.method}"`,
                      });
                    });
                  });
                  server.once("error", reject);
                  server.listen(0, "127.0.0.1", () => {
                    const addr = server.address();
                    if (addr === null || typeof addr === "string") {
                      reject(new Error("Expected TCP address"));
                      return;
                    }
                    resolve({
                      url: `http://127.0.0.1:${addr.port}`,
                      close: () =>
                        new Promise<void>((done) => {
                          server.close(() => done());
                          server.closeAllConnections?.();
                        }),
                    });
                  });
                },
              ),
          ),
          (srv) => Effect.promise(() => srv.close()),
        );

        const client = createDesktopCuaBridgeClient({ url: bridgeServer.url, token });
        expect(client.getDisclosureState).toBeDefined();
        expect(client.endDesktopLease).toBeDefined();

        // 1. Supported bridge returns disclosure state and receives endDesktopLease reason
        const disclosure = yield* Effect.promise(() =>
          Promise.resolve(client.getDisclosureState?.()),
        );
        expect(disclosure).toEqual({
          active: true,
          targetLabel: "Calculator",
          controlGeneration: 3,
        });
        expect(client.getControlGeneration()).toBe(3);

        yield* Effect.promise(() => Promise.resolve(client.endDesktopLease?.("turn_ended")));
        expect(receivedMethods).toEqual([
          { method: "getDisclosureState", params: {} },
          { method: "endDesktopLease", params: { reason: "turn_ended" } },
        ]);

        // 2. Older bridge returning HTTP 400 Unknown Desktop CUA RPC method degrades gracefully
        supportLeaseMethods = false;
        const fallbackDisclosure = yield* Effect.promise(() =>
          Promise.resolve(client.getDisclosureState?.()),
        );
        expect(fallbackDisclosure).toBeUndefined();
        yield* Effect.promise(() => Promise.resolve(client.endDesktopLease?.("run_cancelled")));

        // 3. Closed/unreachable bridge degrades gracefully without crashing
        yield* Effect.promise(() => bridgeServer.close());
        const unavailableDisclosure = yield* Effect.promise(() =>
          Promise.resolve(client.getDisclosureState?.()),
        );
        expect(unavailableDisclosure).toBeUndefined();
        yield* Effect.promise(() => Promise.resolve(client.endDesktopLease?.("turn_ended")));
      }).pipe(Effect.scoped),
  );

  it.effect("bounds stored lastTurnReceipts to 64 LRU entries per service instance", () =>
    Effect.gen(function* () {
      const cua = yield* CuaService.makeCuaService({
        browserBridge: {
          executeStep: async () => deliveredOutcome({ nativeStatus: "ok" }),
        },
      });

      for (let i = 0; i < 70; i += 1) {
        const sid = `sess-lru-${i}`;
        yield* cua.runBatch({
          surface: "browser",
          sessionId: sid,
          targetId: `tab-${i}`,
          steps: [{ kind: "click", ref: "e1" }],
        });
        const report = yield* cua.onTurnEnded(sid);
        expect(report.turnReceipt).toBe(`KMCode controlled Browser tab ${i} (1 action)`);
      }

      // Oldest 6 entries (0..5) should be evicted; newest 64 entries (6..69) retained
      expect(yield* cua.getLastTurnReceipt("sess-lru-0")).toBeUndefined();
      expect(yield* cua.getLastTurnReceipt("sess-lru-5")).toBeUndefined();
      expect((yield* cua.getLastTurnReceipt("sess-lru-6"))?.receipt).toBe(
        "KMCode controlled Browser tab 6 (1 action)",
      );
      expect((yield* cua.getLastTurnReceipt("sess-lru-69"))?.receipt).toBe(
        "KMCode controlled Browser tab 69 (1 action)",
      );
    }),
  );

  it.effect(
    "reports honest non-ready desktopStatus when bridge health or list_apps fails driver initialization",
    () =>
      Effect.gen(function* () {
        const egressGate = new CuaEgressGate();
        const failingBridgeAdapter: DesktopCuaAdapterLike = {
          hostId: "win-test",
          egressGate,
          getControlGeneration: () => 1,
          getObservationRevision: () => 0,
          checkPermissions: async () => ({
            accessibility: null,
            screenRecording: null,
            x11: null,
            wayland: null,
            atspi: null,
            rawText: "unavailable",
          }),
          healthReport: async () => ({
            status: "unavailable",
            message:
              'Failed to initialize native desktop CUA driver "@trycua/cua-driver": os error 126',
            text: 'Failed to initialize native desktop CUA driver "@trycua/cua-driver": os error 126',
          }),
          guardRoute: () => undefined,
          listApps: async () =>
            refusedOutcome(
              "disconnected",
              'Failed to initialize native desktop CUA driver "@trycua/cua-driver": os error 126',
              { nativeStatus: "unavailable" },
            ),
          listWindows: async () =>
            refusedOutcome(
              "disconnected",
              'Failed to initialize native desktop CUA driver "@trycua/cua-driver": os error 126',
              { nativeStatus: "unavailable" },
            ),
          observeDesktop: async () => refusedOutcome("disconnected", "unavailable"),
          observeWindow: async () => refusedOutcome("disconnected", "unavailable"),
          clickElement: async () => refusedOutcome("disconnected", "unavailable"),
          clickCoordinates: async () => refusedOutcome("disconnected", "unavailable"),
          typeText: async () => refusedOutcome("disconnected", "unavailable"),
          pressKey: async () => refusedOutcome("disconnected", "unavailable"),
          scroll: async () => refusedOutcome("disconnected", "unavailable"),
          launchApp: async () => refusedOutcome("disconnected", "unavailable"),
          invokeMenu: async () => refusedOutcome("disconnected", "unavailable"),
          beginHumanTakeover: () => 2,
          endHumanTakeover: () => 3,
        };

        const cua = yield* CuaService.makeCuaService({
          desktopAdapter: failingBridgeAdapter,
        });

        const healthRes = yield* cua.desktopAction({
          action: "health",
          sessionId: "sess-win-err",
        });
        expect(healthRes.desktopStatus).toBe("error");
        expect(healthRes.outcome.status).toBe("refused");
        if (healthRes.outcome.status === "refused") {
          expect(healthRes.outcome.refusalCode).toBe("disconnected");
        }

        const listRes = yield* cua.desktopAction({
          action: "list_apps",
          sessionId: "sess-win-err",
        });
        expect(listRes.desktopStatus).toBe("error");
        expect(listRes.outcome.status).toBe("refused");
      }),
  );

  it.effect(
    "calls endDesktopLease on cua_desktop release once no active desktop leases remain",
    () =>
      Effect.gen(function* () {
        const endLeaseReasons: Array<string | undefined> = [];
        const baseAdapter = new NativeDesktopAdapter({
          driver: makeFakeDesktopDriver().driver,
          hostId: "local",
        });
        const adapter: DesktopCuaAdapterLike = Object.assign(
          Object.create(Object.getPrototypeOf(baseAdapter)) as NativeDesktopAdapter,
          baseAdapter,
          {
            endDesktopLease: async (reason?: string) => {
              endLeaseReasons.push(reason);
            },
          },
        );

        const cua = yield* CuaService.makeCuaService({ desktopAdapter: adapter });

        // Hold an active takeover lease on window 88 while releasing window 77.
        yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-rel",
          pid: 101,
          windowId: "77",
        });
        yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-rel",
          pid: 202,
          windowId: "88",
        });
        yield* cua.desktopAction({
          action: "takeover",
          sessionId: "sess-rel",
          pid: 202,
          windowId: "88",
        });

        // Releasing window 77 keeps the disclosure state while window 88 still has an active lease.
        yield* cua.desktopAction({
          action: "release",
          sessionId: "sess-rel",
          pid: 101,
          windowId: "77",
          disposition: "retain",
        });
        expect(endLeaseReasons).toEqual([]);

        // Releasing the last active desktop window clears the desktop disclosure overlay immediately.
        yield* cua.desktopAction({
          action: "release",
          sessionId: "sess-rel",
          pid: 202,
          windowId: "88",
          disposition: "retain",
        });
        expect(endLeaseReasons).toEqual(["released"]);
      }),
  );

  it.effect(
    "propagates real isFrontmost into axDiff headers and surfaces host human_takeover in status",
    () =>
      Effect.gen(function* () {
        let targetActive = false;
        let hostPaused = true;
        const fake = makeFakeDesktopDriver();
        const baseAdapter = new NativeDesktopAdapter({
          driver: {
            ...fake.driver,
            listApps: async () => ({
              apps: [
                { pid: 101, name: "FakeNotes", running: true, active: targetActive },
                { pid: 999, name: "KM Code", running: true, active: !targetActive },
              ],
            }),
          },
          hostId: "local",
        });
        const adapter: DesktopCuaAdapterLike = Object.assign(
          Object.create(Object.getPrototypeOf(baseAdapter)) as NativeDesktopAdapter,
          baseAdapter,
          {
            preflightStatus: async () => {
              if (hostPaused) {
                baseAdapter.egressGate.enterSensitive("human_takeover");
              } else {
                baseAdapter.egressGate.exitSensitive("human_takeover");
              }
              return {
                status: "ready" as const,
                available: true,
                hostId: "local",
                ...(hostPaused ? { pausedForHumanTakeover: true } : {}),
              };
            },
          },
        );

        const cua = yield* CuaService.makeCuaService({ desktopAdapter: adapter });

        const pausedStatus = yield* cua.status();
        expect(pausedStatus.surfaces.desktop.pausedForHumanTakeover).toBe(true);
        expect(pausedStatus.egress.sensitiveReasons).toContain("human_takeover");
        expect(pausedStatus.egress.recordingSuppressed).toBe(true);

        hostPaused = false;
        const resumedStatus = yield* cua.status();
        expect(resumedStatus.surfaces.desktop.pausedForHumanTakeover).toBeUndefined();
        expect(resumedStatus.egress.sensitiveReasons).toEqual([]);

        const bgObs = yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-frontmost",
          observerId: "obs-frontmost",
          pid: 101,
          windowId: "77",
        });
        expect(bgObs.outcome.status).toBe("delivered");
        expect(bgObs.axDiff?.text).toContain("frontmost=false");

        targetActive = true;
        const fgObs = yield* cua.desktopAction({
          action: "observe",
          sessionId: "sess-frontmost",
          observerId: "obs-frontmost",
          pid: 101,
          windowId: "77",
        });
        expect(fgObs.outcome.status).toBe("delivered");
        expect(fgObs.axDiff?.text).toContain("frontmost=true");
      }),
  );
});
