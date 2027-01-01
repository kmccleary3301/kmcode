// oxlint-disable effecttsgo/node-builtin-import -- End-to-end Desktop CUA bridge test spins up a real loopback node:http RPC server with node:crypto timingSafeEqual.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import {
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
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import type { MobileActionResult } from "../device/DeviceActionRunner.ts";
import * as DeviceService from "../device/DeviceService.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as CuaService from "./CuaService.ts";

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
  readonly windowTitle?: string;
  readonly windowUrl?: string;
  readonly elements?: ReadonlyArray<CuaDriverWindowElement>;
  readonly onClickGate?: (() => Promise<void>) | undefined;
}) {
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
      frame: { x: 40, y: 80, width: 120, height: 32 },
    },
    {
      elementIndex: 2n,
      role: "AXTextField",
      depth: 1,
      elementToken: "input-email",
      label: "Email",
      enabled: true,
      frame: { x: 40, y: 20, width: 240, height: 32 },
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
            name: "Notes",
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
            appName: "Notes",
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
        appName: "Notes",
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
          pid: 101,
          windowId: "77",
        });
        expect(observed.outcome.status).toBe("delivered");
        expect(observed.axDiff?.mode).toBe("full");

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
});
