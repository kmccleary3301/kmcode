import { describe, expect, it } from "vite-plus/test";

import {
  BLOCKED_BROWSER_CDP_COMMANDS,
  CuaEgressGate,
  FORBIDDEN_DESKTOP_ROUTES,
  FilteredChromeRelay,
  LINK_BLOCKED_ORIGINS,
  NativeDesktopAdapter,
  StripeLinkAdapter,
  buildLinkSecretRef,
  checkPreDispatch,
  deliveredOutcome,
  dispatchWithAbortGuard,
  isBlockedApprovalUrl,
  loadCuaDriverModule,
  mapNativeEffectToOutcome,
  mapSpendRequestStatusToOutcome,
  normalizeElementName,
  parseLinkSecretRef,
  refusedOutcome,
  rewriteAsarPathToUnpacked,
  transformCoordinatePoint,
  validateCoordinatePoint,
  validateTargetRef,
  type ChromeExtensionTransport,
  type CuaActionOutcome,
  type CuaCoordinateSpace,
  type CuaDispatchContext,
  type CuaDriverActionResult,
  type CuaDriverLike,
  type CuaDriverToolResult,
  type CuaDriverWindowElement,
  type CuaPoint,
  type CuaTargetRef,
  type ElementFingerprint,
  type LinkSpendRequest,
  type StripeLinkSdkClient,
} from "./index.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface ConformanceObservedControl {
  readonly ref: CuaTargetRef;
  readonly label: string;
}

interface ConformanceSnapshot {
  readonly targetRef: CuaTargetRef;
  readonly controls: ReadonlyArray<ConformanceObservedControl>;
  readonly coordinateSpace: CuaCoordinateSpace;
}

interface Wayfinder05AdapterHarness {
  readonly name: string;
  readonly egressGate: CuaEgressGate;
  observe(options?: {
    readonly includeScreenshot?: boolean;
  }): Promise<CuaActionOutcome<ConformanceSnapshot>>;
  clickControl(ref: CuaTargetRef, ctx: CuaDispatchContext): Promise<CuaActionOutcome>;
  clickPoint(
    targetRef: CuaTargetRef,
    point: CuaPoint,
    ctx: CuaDispatchContext,
  ): Promise<CuaActionOutcome>;
  navigateOrOpenUrl(
    url: string,
    targetRef: CuaTargetRef,
    ctx: CuaDispatchContext,
  ): Promise<CuaActionOutcome>;
  evaluateRead(targetRef: CuaTargetRef, ctx: CuaDispatchContext): Promise<CuaActionOutcome>;
  triggerExpandingPanel(): void;
  triggerCalculatorIndexShift(): void;
  triggerHumanTakeover(sensitive?: boolean): number;
  endHumanTakeover(): number;
  recordFrame(payload: string): boolean;
  getRecordedFrames(): ReadonlyArray<string>;
  getMutationLog(): ReadonlyArray<string>;
  pauseNextDispatch(): {
    readonly dispatched: Promise<void>;
    readonly release: () => void;
  };
}

const FRAME_1280_720: CuaCoordinateSpace = {
  imageId: "frame-1280x720",
  pixelWidth: 1280,
  pixelHeight: 720,
  logicalOriginX: 0,
  logicalOriginY: 0,
  logicalWidth: 1280,
  logicalHeight: 720,
  scale: 1,
  scrollX: 0,
  scrollY: 0,
  unit: "pixel",
};

interface SharedFixtureState {
  panelExpanded: boolean;
  calculatorShifted: boolean;
  rootId: string;
  controls: Array<{
    readonly opaqueRef: string;
    readonly panel: string;
    readonly automationId: string;
    readonly role: string;
    readonly name: string;
    readonly enabled: boolean;
  }>;
  readonly mutationLog: string[];
  readonly recordedFrames: string[];
  pendingGate:
    | {
        readonly dispatched: Deferred<void>;
        readonly release: Deferred<void>;
      }
    | undefined;
}

function createInitialFixtureState(): SharedFixtureState {
  return {
    panelExpanded: false,
    calculatorShifted: false,
    rootId: "root-initial",
    controls: [
      {
        opaqueRef: "el-apply-a",
        panel: "panel-a",
        automationId: "panel-a-apply",
        role: "button",
        name: "Apply",
        enabled: true,
      },
      {
        opaqueRef: "el-apply-b",
        panel: "panel-b",
        automationId: "panel-b-apply",
        role: "button",
        name: "Apply",
        enabled: true,
      },
      {
        opaqueRef: "slot-18",
        panel: "keypad",
        automationId: "calc-digit-2",
        role: "button",
        name: "\u200EDigit 2",
        enabled: true,
      },
    ],
    mutationLog: [],
    recordedFrames: [],
    pendingGate: undefined,
  };
}

function applyPanelExpansion(state: SharedFixtureState): void {
  state.panelExpanded = true;
  state.rootId = "root-panel-expanded";
  state.controls = [
    ...state.controls,
    {
      opaqueRef: "el-extra-detail",
      panel: "panel-extra",
      automationId: "panel-extra-action",
      role: "button",
      name: "Extra",
      enabled: true,
    },
  ];
}

function applyCalculatorIndexShift(state: SharedFixtureState): void {
  state.calculatorShifted = true;
  // Reproduces the live Codex Desktop Calculator View-menu bug: opaque ref `slot-18`
  // remains valid in the tree, but now points to Digit 1 instead of Digit 2.
  state.controls = state.controls.map((control) =>
    control.opaqueRef === "slot-18"
      ? {
          ...control,
          automationId: "calc-digit-1",
          name: "\u200EDigit 1",
        }
      : control,
  );
}

function createPreviewBrowserHarness(): Wayfinder05AdapterHarness {
  const state = createInitialFixtureState();
  const egressGate = new CuaEgressGate();
  let controlGeneration = 1;
  let observationRevision = 0;
  let lastObservedRootId = state.rootId;
  let lastObservedSpace: CuaCoordinateSpace | undefined;

  return {
    name: "preview_* in-app browser adapter",
    egressGate,
    async observe(options) {
      const obsGate = egressGate.assertEgressAllowed("observe");
      if (!obsGate.allowed) return obsGate.outcome;
      const snapGate = egressGate.assertEgressAllowed("snapshot");
      if (!snapGate.allowed) return snapGate.outcome;
      if (options?.includeScreenshot === true) {
        const shotGate = egressGate.assertEgressAllowed("screenshot");
        if (!shotGate.allowed) return shotGate.outcome;
      }

      observationRevision += 1;
      lastObservedRootId = state.rootId;
      lastObservedSpace = FRAME_1280_720;

      const targetRef: CuaTargetRef = {
        surface: "browser",
        hostId: "preview-local",
        targetId: "preview-tab-1",
        controlGeneration,
        observationRevision,
        rootId: state.rootId,
      };

      const controls: ConformanceObservedControl[] = state.controls.map((c) => ({
        label: normalizeElementName(c.name),
        ref: {
          ...targetRef,
          opaqueRef: c.opaqueRef,
          fingerprint: {
            role: c.role,
            name: normalizeElementName(c.name),
            enabled: c.enabled,
            automationId: c.automationId,
          },
        },
      }));

      return deliveredOutcome({
        data: { targetRef, controls, coordinateSpace: FRAME_1280_720 },
        nativeStatus: "observed",
      });
    },
    async clickControl(ref, ctx) {
      const live = state.controls.find((c) => c.opaqueRef === ref.opaqueRef);
      const liveFingerprint: ElementFingerprint | undefined =
        live !== undefined
          ? {
              role: live.role,
              name: normalizeElementName(live.name),
              enabled: live.enabled,
              automationId: live.automationId,
            }
          : undefined;

      const checked = validateTargetRef(ref, {
        surface: "browser",
        hostId: "preview-local",
        targetId: "preview-tab-1",
        controlGeneration,
        observationRevision,
        rootId: state.rootId,
        ...(live !== undefined ? { opaqueRef: live.opaqueRef } : {}),
        ...(liveFingerprint !== undefined ? { fingerprint: liveFingerprint } : {}),
      });
      if (!checked.ok) return checked.outcome;

      return dispatchWithAbortGuard(
        ctx,
        () => ({ controlGeneration, observationRevision }),
        async () => {
          if (state.pendingGate !== undefined) {
            const gate = state.pendingGate;
            state.pendingGate = undefined;
            gate.dispatched.resolve();
            await gate.release.promise;
          }
          state.mutationLog.push(`click:${live!.automationId}:${normalizeElementName(live!.name)}`);
          return deliveredOutcome({ nativeStatus: "clicked" });
        },
      );
    },
    async clickPoint(targetRef, point, ctx) {
      if (lastObservedSpace === undefined) {
        return refusedOutcome("missing_coordinate_frame", "Capture frame before clicking point");
      }
      const bounds = validateCoordinatePoint(lastObservedSpace, point);
      if (!bounds.ok) return bounds.outcome;

      const checked = validateTargetRef(targetRef, {
        surface: "browser",
        hostId: "preview-local",
        targetId: "preview-tab-1",
        controlGeneration,
        observationRevision,
        rootId: lastObservedRootId,
      });
      if (!checked.ok) return checked.outcome;

      return dispatchWithAbortGuard(
        ctx,
        () => ({ controlGeneration, observationRevision }),
        async () => {
          state.mutationLog.push(`point:${point.x},${point.y}`);
          return deliveredOutcome({ nativeStatus: "clicked_point" });
        },
      );
    },
    async navigateOrOpenUrl(url, targetRef, ctx) {
      if (isBlockedApprovalUrl(url)) {
        return refusedOutcome("blocked_origin", `Blocked Stripe Link approval URL: ${url}`);
      }
      const checked = validateTargetRef(targetRef, {
        surface: "browser",
        hostId: "preview-local",
        targetId: "preview-tab-1",
        controlGeneration,
        observationRevision,
        rootId: state.rootId,
      });
      if (!checked.ok) return checked.outcome;
      return dispatchWithAbortGuard(
        ctx,
        () => ({ controlGeneration, observationRevision }),
        async () => {
          state.mutationLog.push(`navigate:${url}`);
          return deliveredOutcome({ nativeStatus: "navigated" });
        },
      );
    },
    async evaluateRead(targetRef, ctx) {
      const evalGate = egressGate.assertEgressAllowed("evaluate");
      if (!evalGate.allowed) return evalGate.outcome;
      const checked = validateTargetRef(targetRef, {
        surface: "browser",
        hostId: "preview-local",
        targetId: "preview-tab-1",
        controlGeneration,
        observationRevision,
        rootId: state.rootId,
      });
      if (!checked.ok) return checked.outcome;
      return dispatchWithAbortGuard(
        ctx,
        () => ({ controlGeneration, observationRevision }),
        async () => deliveredOutcome({ data: { ok: true }, nativeStatus: "evaluated" }),
      );
    },
    triggerExpandingPanel() {
      applyPanelExpansion(state);
    },
    triggerCalculatorIndexShift() {
      applyCalculatorIndexShift(state);
    },
    triggerHumanTakeover(sensitive = false) {
      controlGeneration += 1;
      if (sensitive) egressGate.enterSensitive("human_takeover");
      return controlGeneration;
    },
    endHumanTakeover() {
      egressGate.exitSensitive("human_takeover");
      controlGeneration += 1;
      return controlGeneration;
    },
    recordFrame(payload) {
      const recGate = egressGate.assertEgressAllowed("recording");
      if (!recGate.allowed) return false;
      state.recordedFrames.push(egressGate.redactText(payload));
      return true;
    },
    getRecordedFrames() {
      return [...state.recordedFrames];
    },
    getMutationLog() {
      return [...state.mutationLog];
    },
    pauseNextDispatch() {
      const dispatched = createDeferred<void>();
      const release = createDeferred<void>();
      state.pendingGate = { dispatched, release };
      return {
        dispatched: dispatched.promise,
        release: () => release.resolve(),
      };
    },
  };
}

function createMockCuaDriverForFixture(state: SharedFixtureState): CuaDriverLike {
  const pid = 4242;
  const windowId = 9001n;

  return {
    async callTool(name): Promise<CuaDriverToolResult> {
      if (name === "check_permissions") {
        return {
          text: "ok",
          structuredJson: JSON.stringify({
            accessibility: true,
            screen_recording: true,
            source: { responsible_bundle_id: "com.t3tools.t3code.piomp" },
          }),
        };
      }
      return { text: "ok" };
    },
    async listApps() {
      return { apps: [{ pid, name: "Calculator", running: true, active: true }] };
    },
    async listWindows() {
      return {
        windows: [
          {
            windowId,
            pid,
            appName: "Calculator",
            title: "Calculator",
            bounds: { x: 0, y: 0, width: 1280, height: 720 },
            isOnScreen: true,
          },
        ],
      };
    },
    async getWindowState() {
      const elements: CuaDriverWindowElement[] = state.controls.map((c, index) => ({
        elementIndex: BigInt(index + 1),
        role: c.role,
        depth: 1,
        elementToken: c.opaqueRef,
        automationId: c.automationId,
        label: c.name,
        enabled: c.enabled,
      }));
      return {
        pid,
        windowId,
        rootId: state.rootId,
        snapshotId: state.rootId,
        appName: "Calculator",
        windowTitle: "Calculator",
        treeMarkdown: elements.map((e) => `${e.role}:${e.label}`).join("\n"),
        elements,
        screenshotWidth: 1280,
        screenshotHeight: 720,
        screenshotScale: 1,
        windowBounds: { x: 0, y: 0, width: 1280, height: 720 },
        images: [{ mimeType: "image/png", base64: "iVBORw0KGgo=" }],
      };
    },
    async getDesktopState() {
      return {
        text: "desktop-ok",
        structuredJson: JSON.stringify({
          screenshot_width: 1280,
          screenshot_height: 720,
          scale: 1,
        }),
        images: [{ mimeType: "image/png", base64: "iVBORw0KGgo=", width: 1280, height: 720 }],
      };
    },
    async click(input): Promise<CuaDriverActionResult> {
      if (state.pendingGate !== undefined) {
        const gate = state.pendingGate;
        state.pendingGate = undefined;
        gate.dispatched.resolve();
        await gate.release.promise;
      }
      const pos = input["position"] as {
        readonly tag?: string;
        readonly inner?: {
          readonly elementToken?: string;
          readonly x?: number;
          readonly y?: number;
        };
      };
      if (pos.tag === "Element" && pos.inner?.elementToken !== undefined) {
        const matched = state.controls.find((c) => c.opaqueRef === pos.inner?.elementToken);
        if (matched === undefined) {
          return { effect: 4, error: { code: "invalid_element_token" } };
        }
        state.mutationLog.push(
          `click:${matched.automationId}:${normalizeElementName(matched.name)}`,
        );
        return { effect: 0, summary: "Clicked element" };
      }
      state.mutationLog.push(`point:${pos.inner?.x},${pos.inner?.y}`);
      return { effect: 0, summary: "Clicked coordinates" };
    },
    async typeText(input) {
      state.mutationLog.push(`type:${String(input["text"])}`);
      return { text: "typed", action: { effect: 0, summary: "Typed text" } };
    },
    async pressKey(input) {
      state.mutationLog.push(`key:${String(input["key"])}`);
      return { text: "pressed", action: { effect: 0, summary: "Pressed key" } };
    },
    async invokeMenu(input) {
      state.mutationLog.push(`menu:${JSON.stringify(input["path"])}`);
      return { text: "invoked", action: { effect: 0, summary: "Menu invoked" } };
    },
  };
}

function createNativeDesktopHarness(): Wayfinder05AdapterHarness {
  const state = createInitialFixtureState();
  const driver = createMockCuaDriverForFixture(state);
  const adapter = new NativeDesktopAdapter({ driver, hostId: "desktop-test" });

  return {
    name: "NativeDesktopAdapter (@trycua/cua-driver@0.91.1)",
    egressGate: adapter.egressGate,
    async observe(options) {
      const res = await adapter.observeWindow(4242, 9001n, {
        includeAccessibilityTree: true,
        includeScreenshot: options?.includeScreenshot ?? false,
      });
      if (res.status !== "delivered" || res.data === undefined) {
        return res as CuaActionOutcome<ConformanceSnapshot>;
      }
      const data = res.data;
      const controls: ConformanceObservedControl[] = data.elements.map((el) => ({
        label: el.fingerprint.name ?? "",
        ref: {
          ...data.targetRef,
          opaqueRef: el.opaqueRef,
          rootId: el.rootId,
          fingerprint: el.fingerprint,
        },
      }));
      return deliveredOutcome({
        data: {
          targetRef: data.targetRef,
          controls,
          coordinateSpace: data.coordinateSpace ?? FRAME_1280_720,
        },
        nativeStatus: res.nativeStatus,
      });
    },
    async clickControl(ref, ctx) {
      return adapter.clickElement(ref, ctx);
    },
    async clickPoint(targetRef, point, ctx) {
      return adapter.clickCoordinates(targetRef, point, ctx);
    },
    async navigateOrOpenUrl(url) {
      const blocked = adapter.guardRoute("open_url", url);
      if (blocked !== undefined) return blocked;
      state.mutationLog.push(`navigate:${url}`);
      return deliveredOutcome({ nativeStatus: "opened" });
    },
    async evaluateRead() {
      const evalGate = adapter.egressGate.assertEgressAllowed("evaluate");
      if (!evalGate.allowed) return evalGate.outcome;
      return deliveredOutcome({ data: { ok: true }, nativeStatus: "ok" });
    },
    triggerExpandingPanel() {
      applyPanelExpansion(state);
    },
    triggerCalculatorIndexShift() {
      applyCalculatorIndexShift(state);
    },
    triggerHumanTakeover(sensitive = false) {
      return adapter.beginHumanTakeover({ sensitive });
    },
    endHumanTakeover() {
      return adapter.endHumanTakeover();
    },
    recordFrame(payload) {
      const recGate = adapter.egressGate.assertEgressAllowed("recording");
      if (!recGate.allowed) return false;
      state.recordedFrames.push(adapter.egressGate.redactText(payload));
      return true;
    },
    getRecordedFrames() {
      return [...state.recordedFrames];
    },
    getMutationLog() {
      return [...state.mutationLog];
    },
    pauseNextDispatch() {
      const dispatched = createDeferred<void>();
      const release = createDeferred<void>();
      state.pendingGate = { dispatched, release };
      return {
        dispatched: dispatched.promise,
        release: () => release.resolve(),
      };
    },
  };
}

function createChromeRelayHarness(): Wayfinder05AdapterHarness {
  const state = createInitialFixtureState();
  const tabId = 101;
  const transport: ChromeExtensionTransport = {
    async sendCommand(_clientId, method, params) {
      if (method === "chrome.debugger.attach" || method === "chrome.debugger.detach") {
        return {};
      }
      if (method === "chrome.debugger.sendCommand") {
        const cdpMethod = params[1] as string;
        const cdpParams = (params[2] ?? {}) as Record<string, unknown>;
        if (cdpMethod === "Target.getTargetInfo") {
          return {
            targetInfo: {
              targetId: `target-${tabId}`,
              type: "page",
              url: "https://app.example.test/workbench",
              title: "Workbench",
            },
          };
        }
        if (cdpMethod === "DOMSnapshot.captureSnapshot") {
          return {
            rootId: state.rootId,
            coordinateSpace: FRAME_1280_720,
            text: state.controls.map((c) => c.name).join(" "),
            imageBase64: "iVBORw0KGgo=",
            elements: state.controls.map((c) => ({
              opaqueRef: c.opaqueRef,
              rootId: state.rootId,
              fingerprint: {
                role: c.role,
                name: normalizeElementName(c.name),
                enabled: c.enabled,
                automationId: c.automationId,
              },
            })),
          };
        }
        if (cdpMethod === "Input.dispatchClick") {
          if (state.pendingGate !== undefined) {
            const gate = state.pendingGate;
            state.pendingGate = undefined;
            gate.dispatched.resolve();
            await gate.release.promise;
          }
          const opaqueRef = cdpParams["opaqueRef"];
          if (typeof opaqueRef === "string") {
            const matched = state.controls.find((c) => c.opaqueRef === opaqueRef);
            if (matched !== undefined) {
              state.mutationLog.push(
                `click:${matched.automationId}:${normalizeElementName(matched.name)}`,
              );
            }
          } else {
            state.mutationLog.push(`point:${String(cdpParams["x"])},${String(cdpParams["y"])}`);
          }
          return { ok: true };
        }
        if (cdpMethod === "Page.navigate") {
          state.mutationLog.push(`navigate:${String(cdpParams["url"])}`);
          return { frameId: "main" };
        }
        if (cdpMethod === "Runtime.evaluate") {
          return { result: { value: "ok" } };
        }
        return {};
      }
      return {};
    },
  };

  const relay = new FilteredChromeRelay({
    clientId: "thread-conformance",
    hostId: "chrome-test",
    transport,
  });
  relay.approveInteractiveConnection();
  relay.onExtensionEvent("chrome.tabs.onCreated", [
    { id: tabId, url: "https://app.example.test/workbench", title: "Workbench", groupId: 1 },
  ]);
  let attached = false;

  async function ensureAttached(): Promise<void> {
    if (!attached) {
      const res = await relay.attachTab(tabId);
      if (res.status === "delivered") {
        attached = true;
      }
    }
  }

  return {
    name: "FilteredChromeRelay (Protocol v2)",
    egressGate: relay.egressGate,
    async observe(options) {
      await ensureAttached();
      const res = await relay.observeTab(tabId, {
        includeScreenshot: options?.includeScreenshot ?? false,
      });
      if (res.status !== "delivered" || res.data === undefined) {
        return res as CuaActionOutcome<ConformanceSnapshot>;
      }
      const data = res.data;
      const controls: ConformanceObservedControl[] = data.elements.map((el) => ({
        label: el.fingerprint.name ?? "",
        ref: {
          ...data.targetRef,
          opaqueRef: el.opaqueRef,
          rootId: el.rootId ?? data.rootId,
          fingerprint: el.fingerprint,
        },
      }));
      return deliveredOutcome({
        data: {
          targetRef: data.targetRef,
          controls,
          coordinateSpace: data.evidence.coordinateSpace ?? FRAME_1280_720,
        },
        nativeStatus: res.nativeStatus,
      });
    },
    async clickControl(ref, ctx) {
      await ensureAttached();
      // Verify against live DOM state before dispatch, mirroring page-level staleness detection.
      const live = state.controls.find((c) => c.opaqueRef === ref.opaqueRef);
      const liveValidation = validateTargetRef(ref, {
        surface: "chrome",
        hostId: relay.hostId,
        targetId: ref.targetId,
        controlGeneration: relay.getControlGeneration(),
        observationRevision: relay.getObservationRevision(),
        rootId: state.rootId,
        ...(live !== undefined
          ? {
              opaqueRef: live.opaqueRef,
              fingerprint: {
                role: live.role,
                name: normalizeElementName(live.name),
                enabled: live.enabled,
                automationId: live.automationId,
              },
            }
          : {}),
      });
      if (!liveValidation.ok) return liveValidation.outcome;

      return relay.sendTabCommand(
        tabId,
        {
          targetRef: ref,
          method: "Input.dispatchClick",
          params: { opaqueRef: ref.opaqueRef },
        },
        ctx,
      );
    },
    async clickPoint(targetRef, point, ctx) {
      await ensureAttached();
      return relay.sendTabCommand(
        tabId,
        {
          targetRef,
          method: "Input.dispatchClick",
          params: { x: point.x, y: point.y },
          point,
        },
        ctx,
      );
    },
    async navigateOrOpenUrl(url, targetRef, ctx) {
      await ensureAttached();
      return relay.sendTabCommand(
        tabId,
        {
          targetRef,
          method: "Page.navigate",
          params: { url },
        },
        ctx,
      );
    },
    async evaluateRead(targetRef, ctx) {
      await ensureAttached();
      return relay.sendTabCommand(
        tabId,
        {
          targetRef,
          method: "Runtime.evaluate",
          params: { expression: "document.title" },
        },
        ctx,
      );
    },
    triggerExpandingPanel() {
      applyPanelExpansion(state);
    },
    triggerCalculatorIndexShift() {
      applyCalculatorIndexShift(state);
    },
    triggerHumanTakeover(sensitive = false) {
      return relay.beginHumanTakeover({ sensitive });
    },
    endHumanTakeover() {
      return relay.endHumanTakeover();
    },
    recordFrame(payload) {
      const recGate = relay.egressGate.assertEgressAllowed("recording");
      if (!recGate.allowed) return false;
      state.recordedFrames.push(relay.egressGate.redactText(payload));
      return true;
    },
    getRecordedFrames() {
      return [...state.recordedFrames];
    },
    getMutationLog() {
      return [...state.mutationLog];
    },
    pauseNextDispatch() {
      const dispatched = createDeferred<void>();
      const release = createDeferred<void>();
      state.pendingGate = { dispatched, release };
      return {
        dispatched: dispatched.promise,
        release: () => release.resolve(),
      };
    },
  };
}

function registerWayfinder05ConformanceSuite(
  label: string,
  createHarness: () => Wayfinder05AdapterHarness,
): void {
  describe(`Wayfinder 05 shared 5-rule conformance: ${label}`, () => {
    it("disambiguates two identically named controls with zero wrong-target mutations", async () => {
      const harness = createHarness();
      const observed = await harness.observe();
      expect(observed.status).toBe("delivered");
      if (observed.status !== "delivered" || observed.data === undefined) return;

      const applyControls = observed.data.controls.filter((c) => c.label === "Apply");
      expect(applyControls).toHaveLength(2);
      const secondApply = applyControls[1]!;

      const clickResult = await harness.clickControl(secondApply.ref, {
        expectedControlGeneration: secondApply.ref.controlGeneration,
        expectedObservationRevision: secondApply.ref.observationRevision,
      });
      expect(clickResult.status).toBe("delivered");
      expect(harness.getMutationLog()).toEqual(["click:panel-b-apply:Apply"]);
    });

    it("rejects stale rootId after expanding panel until re-observed", async () => {
      const harness = createHarness();
      const initial = await harness.observe();
      expect(initial.status).toBe("delivered");
      if (initial.status !== "delivered" || initial.data === undefined) return;
      const staleRef = initial.data.controls[0]!.ref;

      harness.triggerExpandingPanel();

      const staleAttempt = await harness.clickControl(staleRef, {
        expectedControlGeneration: staleRef.controlGeneration,
        expectedObservationRevision: staleRef.observationRevision,
      });
      expect(staleAttempt.status).toBe("refused");
      if (staleAttempt.status === "refused") {
        expect(staleAttempt.refusalCode).toBe("stale_root_id");
        expect(staleAttempt.retryable).toBe(false);
      }
      expect(harness.getMutationLog()).toEqual([]);

      const refreshed = await harness.observe();
      expect(refreshed.status).toBe("delivered");
      if (refreshed.status !== "delivered" || refreshed.data === undefined) return;
      const extraControl = refreshed.data.controls.find((c) => c.label === "Extra");
      expect(extraControl).toBeDefined();
      const freshAttempt = await harness.clickControl(extraControl!.ref, {
        expectedControlGeneration: extraControl!.ref.controlGeneration,
        expectedObservationRevision: extraControl!.ref.observationRevision,
      });
      expect(freshAttempt.status).toBe("delivered");
      expect(harness.getMutationLog()).toEqual(["click:panel-extra-action:Extra"]);
    });

    it("catches delayed Calculator +1 index shift (with U+200E LRM) before dispatch", async () => {
      const harness = createHarness();
      const observed = await harness.observe();
      expect(observed.status).toBe("delivered");
      if (observed.status !== "delivered" || observed.data === undefined) return;

      const digit2 = observed.data.controls.find((c) => c.label === "Digit 2");
      expect(digit2).toBeDefined();
      expect(digit2!.ref.fingerprint?.name).toBe("Digit 2");

      // Silent reorder shifts `slot-18` from Digit 2 to Digit 1 without bumping revision.
      harness.triggerCalculatorIndexShift();

      const result = await harness.clickControl(digit2!.ref, {
        expectedControlGeneration: digit2!.ref.controlGeneration,
        expectedObservationRevision: digit2!.ref.observationRevision,
      });
      expect(result.status).toBe("refused");
      if (result.status === "refused") {
        expect(result.refusalCode).toBe("fingerprint_mismatch");
        expect(result.retryable).toBe(false);
      }
      expect(harness.getMutationLog()).toEqual([]);
    });

    it("rejects queued mutations after mid-sequence human takeover and marks in-flight takeover unknown", async () => {
      const harness = createHarness();
      const observed = await harness.observe();
      expect(observed.status).toBe("delivered");
      if (observed.status !== "delivered" || observed.data === undefined) return;

      const target = observed.data.controls[0]!.ref;
      const oldGeneration = target.controlGeneration;

      // 1) In-flight action interrupted by human takeover -> unknown (prohibitAutoRetry: true)
      const gate = harness.pauseNextDispatch();
      const inFlightPromise = harness.clickControl(target, {
        expectedControlGeneration: oldGeneration,
        expectedObservationRevision: target.observationRevision,
      });
      await gate.dispatched;
      const newGeneration = harness.triggerHumanTakeover(false);
      expect(newGeneration).toBeGreaterThan(oldGeneration);
      gate.release();

      const inFlightOutcome = await inFlightPromise;
      expect(inFlightOutcome.status).toBe("unknown");
      if (inFlightOutcome.status === "unknown") {
        expect(inFlightOutcome.reason).toBe("takeover_in_flight");
        expect(inFlightOutcome.prohibitAutoRetry).toBe(true);
      }

      // 2) Queued/subsequent action using old generation -> refused BEFORE dispatch
      const beforeCount = harness.getMutationLog().length;
      const queuedOutcome = await harness.clickControl(target, {
        expectedControlGeneration: oldGeneration,
        expectedObservationRevision: target.observationRevision,
      });
      expect(queuedOutcome.status).toBe("refused");
      if (queuedOutcome.status === "refused") {
        expect(queuedOutcome.refusalCode).toBe("stale_control_generation");
        expect(queuedOutcome.retryable).toBe(false);
      }
      expect(harness.getMutationLog()).toHaveLength(beforeCount);
    });

    it("distinguishes pre-dispatch AbortSignal (refused) from mid-flight AbortSignal (unknown)", async () => {
      const harness = createHarness();
      const observed = await harness.observe();
      expect(observed.status).toBe("delivered");
      if (observed.status !== "delivered" || observed.data === undefined) return;
      const target = observed.data.controls[0]!.ref;

      // Pre-dispatch abort -> refused("cancelled") with zero mutations
      const preController = new AbortController();
      preController.abort("user_pressed_esc");
      const preOutcome = await harness.clickControl(target, {
        signal: preController.signal,
        expectedControlGeneration: target.controlGeneration,
        expectedObservationRevision: target.observationRevision,
      });
      expect(preOutcome.status).toBe("refused");
      if (preOutcome.status === "refused") {
        expect(preOutcome.refusalCode).toBe("cancelled");
        expect(preOutcome.retryable).toBe(false);
      }
      expect(harness.getMutationLog()).toEqual([]);

      // Mid-flight abort -> unknown("aborted_in_flight", prohibitAutoRetry: true)
      const midController = new AbortController();
      const gate = harness.pauseNextDispatch();
      const inFlight = harness.clickControl(target, {
        signal: midController.signal,
        expectedControlGeneration: target.controlGeneration,
        expectedObservationRevision: target.observationRevision,
      });
      await gate.dispatched;
      midController.abort("turn_cancelled");
      const midOutcome = await inFlight;
      gate.release();

      expect(midOutcome.status).toBe("unknown");
      if (midOutcome.status === "unknown") {
        expect(midOutcome.reason).toBe("aborted_in_flight");
        expect(midOutcome.prohibitAutoRetry).toBe(true);
      }
    });

    it("suppresses observation, evaluation, screenshots, and active recording during sensitive intervals", async () => {
      const harness = createHarness();
      const baseline = await harness.observe();
      expect(baseline.status).toBe("delivered");
      if (baseline.status !== "delivered" || baseline.data === undefined) return;

      expect(harness.recordFrame("frame:before-sensitive")).toBe(true);

      harness.triggerHumanTakeover(true);
      expect(harness.egressGate.isSensitive()).toBe(true);
      expect(harness.egressGate.shouldSuppressRecording()).toBe(true);

      const obsBlocked = await harness.observe({ includeScreenshot: true });
      expect(obsBlocked.status).toBe("refused");
      if (obsBlocked.status === "refused") {
        expect(obsBlocked.refusalCode).toBe("egress_blocked_sensitive");
      }

      const evalBlocked = await harness.evaluateRead(baseline.data.targetRef, {
        expectedControlGeneration: baseline.data.targetRef.controlGeneration,
      });
      expect(evalBlocked.status).toBe("refused");
      if (evalBlocked.status === "refused") {
        expect(evalBlocked.refusalCode).toBe("egress_blocked_sensitive");
      }

      expect(harness.recordFrame("SECRET-PAN-4000009990001984")).toBe(false);
      expect(harness.getRecordedFrames()).toEqual(["frame:before-sensitive"]);

      harness.endHumanTakeover();
      expect(harness.egressGate.isSensitive()).toBe(false);
      expect(harness.recordFrame("frame:after-sensitive")).toBe(true);
      expect(harness.getRecordedFrames()).toEqual([
        "frame:before-sensitive",
        "frame:after-sensitive",
      ]);
    });

    it("rejects out-of-bounds (5000, 5000) coordinate click on 1280x720 and blocks Link approval URLs", async () => {
      const harness = createHarness();
      const observed = await harness.observe({ includeScreenshot: true });
      expect(observed.status).toBe("delivered");
      if (observed.status !== "delivered" || observed.data === undefined) return;

      const oob = await harness.clickPoint(
        observed.data.targetRef,
        { x: 5000, y: 5000 },
        {
          expectedControlGeneration: observed.data.targetRef.controlGeneration,
          expectedObservationRevision: observed.data.targetRef.observationRevision,
        },
      );
      expect(oob.status).toBe("refused");
      if (oob.status === "refused") {
        expect(oob.refusalCode).toBe("out_of_bounds");
        expect(oob.retryable).toBe(false);
      }

      const linkBlocked = await harness.navigateOrOpenUrl(
        "https://app.link.com/activity/approve/lsrq_test_999",
        observed.data.targetRef,
        {
          expectedControlGeneration: observed.data.targetRef.controlGeneration,
          expectedObservationRevision: observed.data.targetRef.observationRevision,
        },
      );
      expect(linkBlocked.status).toBe("refused");
      if (linkBlocked.status === "refused") {
        expect(linkBlocked.refusalCode).toBe("blocked_origin");
      }

      expect(harness.getMutationLog()).toEqual([]);
    });
  });
}

// Run the exact same Wayfinder 05 suite across all three Stage 1 surface adapters.
registerWayfinder05ConformanceSuite("preview_* adapter", createPreviewBrowserHarness);
registerWayfinder05ConformanceSuite("NativeDesktopAdapter", createNativeDesktopHarness);
registerWayfinder05ConformanceSuite("FilteredChromeRelay", createChromeRelayHarness);

describe("contract.ts (Rules 1-5)", () => {
  it("normalizes invisible Unicode LRM/RLM marks and validates semantic fingerprints", () => {
    expect(normalizeElementName("\u200EDigit  2\u200F")).toBe("Digit 2");

    const ref: CuaTargetRef = {
      surface: "desktop",
      hostId: "local",
      targetId: "window:1:2",
      controlGeneration: 3,
      observationRevision: 5,
      rootId: "calc-root",
      opaqueRef: "slot-18",
      fingerprint: { role: "Button", name: "\u200EDigit 2", enabled: true },
    };

    const ok = validateTargetRef(ref, {
      surface: "desktop",
      hostId: "local",
      targetId: "window:1:2",
      controlGeneration: 3,
      observationRevision: 5,
      rootId: "calc-root",
      opaqueRef: "slot-18",
      fingerprint: { role: "button", name: "Digit 2", enabled: true },
    });
    expect(ok.ok).toBe(true);

    const disabledShift = validateTargetRef(ref, {
      surface: "desktop",
      hostId: "local",
      targetId: "window:1:2",
      controlGeneration: 3,
      observationRevision: 5,
      rootId: "calc-root",
      opaqueRef: "slot-18",
      fingerprint: { role: "button", name: "Digit 2", enabled: false },
    });
    expect(disabledShift.ok).toBe(false);
    if (!disabledShift.ok) {
      expect(disabledShift.outcome.refusalCode).toBe("fingerprint_mismatch");
    }
  });

  it("enforces all 12 LINK_BLOCKED_ORIGINS while permitting statics.link.com subresources and merchant Stripe Checkout", () => {
    expect(LINK_BLOCKED_ORIGINS).toHaveLength(12);
    for (const origin of LINK_BLOCKED_ORIGINS) {
      expect(isBlockedApprovalUrl(`${origin}/activity/approve/lsrq_1`)).toBe(true);
      expect(isBlockedApprovalUrl(`${origin}/subresource.js`, { subresource: true })).toBe(true);
    }

    // statics.link.com: allowed for subresources, blocked for top-level navigation.
    expect(isBlockedApprovalUrl("https://statics.link.com/icon.svg", { subresource: true })).toBe(
      false,
    );
    expect(isBlockedApprovalUrl("https://statics.link.com/")).toBe(true);

    // Merchant Stripe Checkout domains MUST remain unblocked.
    expect(isBlockedApprovalUrl("https://checkout.stripe.com/c/pay/cs_test_123")).toBe(false);
    expect(isBlockedApprovalUrl("https://js.stripe.com/v3/")).toBe(false);
    expect(isBlockedApprovalUrl("https://api.stripe.com/v1/tokens")).toBe(false);
  });

  it("locks evaluate under secret taint, redacts registered secrets and card PANs, and clears on origin navigation", () => {
    const gate = new CuaEgressGate();
    gate.markSecretTaint(["s3cr3t-passphrase"], "https://merchant.example");

    const evalDenied = gate.assertEgressAllowed("evaluate");
    expect(evalDenied.allowed).toBe(false);
    if (!evalDenied.allowed) {
      expect(evalDenied.outcome.refusalCode).toBe("egress_blocked_secret_taint");
    }

    const scrubbed = gate.redactText(
      "Typed s3cr3t-passphrase card 4000 0099 9000 1984 cvc=737 token lpt_synthetic_test_token_12345",
    );
    expect(scrubbed).not.toContain("s3cr3t-passphrase");
    expect(scrubbed).not.toContain("4000 0099 9000 1984");
    expect(scrubbed).not.toContain("737");
    expect(scrubbed).not.toContain("lpt_synthetic_test_token_12345");

    // Same-origin navigation does NOT clear taint; cross-origin navigation does.
    gate.clearOnNavigation("https://merchant.example");
    expect(gate.isSecretTainted()).toBe(true);
    gate.clearOnNavigation("https://receipt.example");
    expect(gate.isSecretTainted()).toBe(false);
    expect(gate.assertEgressAllowed("evaluate").allowed).toBe(true);
  });

  it("validates and transforms coordinates across retina DPR=2 frames and rejects out-of-bounds points", () => {
    const retinaSpace: CuaCoordinateSpace = {
      imageId: "retina-1",
      pixelWidth: 2560,
      pixelHeight: 1440,
      logicalOriginX: 100,
      logicalOriginY: 40,
      logicalWidth: 1280,
      logicalHeight: 720,
      scale: 2,
      scrollX: 0,
      scrollY: 0,
      unit: "pixel",
    };

    const toLogical = transformCoordinatePoint(retinaSpace, { x: 200, y: 100 }, "pixel", "logical");
    expect(toLogical.ok).toBe(true);
    if (toLogical.ok) {
      expect(toLogical.point).toEqual({ x: 200, y: 90 });
    }

    const toPixel = transformCoordinatePoint(retinaSpace, { x: 200, y: 90 }, "logical", "pixel");
    expect(toPixel.ok).toBe(true);
    if (toPixel.ok) {
      expect(toPixel.point).toEqual({ x: 200, y: 100 });
    }

    const oob = validateCoordinatePoint(FRAME_1280_720, { x: 5000, y: 5000 });
    expect(oob.ok).toBe(false);
    if (!oob.ok) {
      expect(oob.outcome.refusalCode).toBe("out_of_bounds");
    }

    const preAborted = new AbortController();
    preAborted.abort();
    const pre = checkPreDispatch({ signal: preAborted.signal, expectedControlGeneration: 1 }, 1);
    expect(pre?.refusalCode).toBe("cancelled");
  });
});

describe("FilteredChromeRelay (Protocol v2 Isolation Bridge)", () => {
  function createMockExtensionRig() {
    const tabs = new Map<number, { id: number; url: string; title: string; groupId: number }>([
      [101, { id: 101, url: "https://app.example.com/a", title: "App A", groupId: 1 }],
      [102, { id: 102, url: "https://app.example.com/b", title: "App B", groupId: 2 }],
      [999, { id: 999, url: "https://bank.private.example/vault", title: "Bank", groupId: -1 }],
    ]);
    const profileCookies = [
      { name: "session_a", domain: "app.example.com", value: "tok-a" },
      { name: "bank_auth", domain: "bank.private.example", value: "PRIVATE-BANK-COOKIE" },
    ];
    const attachedByTab = new Map<number, string>();
    const blockedUrlsInstalled: Array<{
      readonly tabId: number;
      readonly urls: ReadonlyArray<string>;
    }> = [];

    const transport: ChromeExtensionTransport = {
      async sendCommand(clientId, method, params) {
        if (method === "chrome.debugger.attach") {
          const [{ tabId }] = params as [{ tabId: number }];
          attachedByTab.set(tabId, clientId);
          return {};
        }
        if (method === "chrome.debugger.detach") {
          const [{ tabId }] = params as [{ tabId: number }];
          attachedByTab.delete(tabId);
          return {};
        }
        if (method === "chrome.debugger.sendCommand") {
          const [target, cdpMethod, cdpParams] = params as [
            { tabId: number; sessionId?: string },
            string,
            Record<string, unknown>,
          ];
          const tab = tabs.get(target.tabId)!;
          if (cdpMethod === "Target.getTargetInfo") {
            return {
              targetInfo: {
                targetId: `target-${tab.id}`,
                type: "page",
                url: tab.url,
                title: tab.title,
              },
            };
          }
          if (cdpMethod === "Network.setBlockedURLs") {
            blockedUrlsInstalled.push({
              tabId: target.tabId,
              urls: cdpParams["urls"] as ReadonlyArray<string>,
            });
            return {};
          }
          if (cdpMethod === "Storage.getCookies") {
            return { cookies: profileCookies };
          }
          if (cdpMethod === "Network.getCookies") {
            const host = new URL(tab.url).hostname;
            return { cookies: profileCookies.filter((c) => c.domain === host) };
          }
          if (cdpMethod === "DOMSnapshot.captureSnapshot") {
            return { rootId: `root-${tab.id}`, elements: [], coordinateSpace: FRAME_1280_720 };
          }
          return { ok: true, sessionId: target.sessionId ?? null, method: cdpMethod };
        }
        return {};
      },
    };

    return { tabs, attachedByTab, blockedUrlsInstalled, transport };
  }

  it("requires interactive approval by default and refuses launch-URL token bypass unless opted in", async () => {
    const rig = createMockExtensionRig();
    const relay = new FilteredChromeRelay({ clientId: "client-a", transport: rig.transport });
    relay.onExtensionEvent("chrome.tabs.onCreated", [rig.tabs.get(101)!]);

    const unapprovedAttach = await relay.attachTab(101);
    expect(unapprovedAttach.status).toBe("refused");
    if (unapprovedAttach.status === "refused") {
      expect(unapprovedAttach.refusalCode).toBe("approval_required");
    }

    const tokenBypass = relay.authenticateWithLaunchToken("secret-launch-token");
    expect(tokenBypass.status).toBe("refused");
    if (tokenBypass.status === "refused") {
      expect(tokenBypass.refusalCode).toBe("approval_required");
    }

    expect(relay.approveInteractiveConnection().status).toBe("delivered");
    const approvedAttach = await relay.attachTab(101);
    expect(approvedAttach.status).toBe("delivered");
    expect(rig.blockedUrlsInstalled).toHaveLength(1);
    expect(rig.blockedUrlsInstalled[0]!.urls).toHaveLength(12);
  });

  it("enforces exclusive tab ownership, blocks profile-wide CDP commands, and permits tab-scoped Network.getCookies", async () => {
    const rig = createMockExtensionRig();
    const relay = new FilteredChromeRelay({ clientId: "client-a", transport: rig.transport });
    relay.approveInteractiveConnection();
    relay.onExtensionEvent("chrome.tabs.onCreated", [rig.tabs.get(101)!]);

    const attach101 = await relay.attachTab(101);
    expect(attach101.status).toBe("delivered");

    // Unshared tab 999 refused
    const attach999 = await relay.attachTab(999);
    expect(attach999.status).toBe("refused");
    if (attach999.status === "refused") {
      expect(attach999.refusalCode).toBe("unshared_tab");
    }

    // All profile-wide browser commands refused
    for (const cmd of BLOCKED_BROWSER_CDP_COMMANDS) {
      const blocked = await relay.sendBrowserCommand(cmd, {});
      expect(blocked.status).toBe("refused");
      if (blocked.status === "refused") {
        expect(blocked.refusalCode).toBe("profile_scope_blocked");
      }
    }

    // Tab-scoped Network.getCookies only sees app.example.com
    const obs = await relay.observeTab(101);
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) return;
    const cookiesRes = await relay.sendTabCommand(
      101,
      { targetRef: obs.data.targetRef, method: "Network.getCookies" },
      { expectedControlGeneration: obs.data.targetRef.controlGeneration },
    );
    expect(cookiesRes.status).toBe("delivered");
    if (cookiesRes.status === "delivered" && cookiesRes.data !== undefined) {
      const cookies = cookiesRes.data["cookies"] as Array<{ name: string }>;
      expect(cookies.map((c) => c.name)).toEqual(["session_a"]);
    }
  });

  it("synchronously blocks all 12 LINK_BLOCKED_ORIGINS on tabs.onCreated, Page.navigate, Target.createTarget, and OOPIFs", async () => {
    const rig = createMockExtensionRig();
    const relay = new FilteredChromeRelay({ clientId: "client-a", transport: rig.transport });
    relay.approveInteractiveConnection();
    relay.onExtensionEvent("chrome.tabs.onCreated", [rig.tabs.get(101)!]);
    await relay.attachTab(101);
    const obs = await relay.observeTab(101);
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) return;

    // 1) Block on chrome.tabs.onCreated for every origin
    let nextId = 500;
    for (const origin of LINK_BLOCKED_ORIGINS) {
      relay.onExtensionEvent("chrome.tabs.onCreated", [
        { id: nextId, url: `${origin}/approve`, title: "Link" },
      ]);
      expect(relay.listKnownTabs().some((t) => t.id === nextId)).toBe(false);
      nextId += 1;
    }

    // 2) Block on Page.navigate and Target.createTarget
    for (const origin of LINK_BLOCKED_ORIGINS) {
      const nav = await relay.sendTabCommand(
        101,
        {
          targetRef: obs.data.targetRef,
          method: "Page.navigate",
          params: { url: `${origin}/activity/approve/lsrq_1` },
        },
        { expectedControlGeneration: obs.data.targetRef.controlGeneration },
      );
      expect(nav.status).toBe("refused");
      if (nav.status === "refused") expect(nav.refusalCode).toBe("blocked_origin");

      const createTarget = await relay.sendBrowserCommand("Target.createTarget", {
        url: `${origin}/verify`,
      });
      expect(createTarget.status).toBe("refused");
      if (createTarget.status === "refused")
        expect(createTarget.refusalCode).toBe("blocked_origin");
    }

    // 3) Track safe child OOPIFs & workers, while blocking Link OOPIFs
    relay.onExtensionEvent("chrome.debugger.onEvent", [
      { tabId: 101 },
      "Target.attachedToTarget",
      {
        sessionId: "oopif-stripe-elements",
        targetInfo: {
          targetId: "frame-card",
          type: "iframe",
          url: "https://js.stripe.com/v3/elements-inner-card.html",
        },
      },
    ]);
    relay.onExtensionEvent("chrome.debugger.onEvent", [
      { tabId: 101 },
      "Target.attachedToTarget",
      {
        sessionId: "oopif-link-auth",
        targetInfo: {
          targetId: "frame-link-auth",
          type: "iframe",
          url: "https://auth.link.com/silent",
        },
      },
    ]);
    expect(relay.listChildSessions(101).map((s) => s.sessionId)).toEqual(["oopif-stripe-elements"]);

    // 4) Detach & SW restart bump controlGeneration and drop child sessions
    const genBeforeDetach = relay.getControlGeneration();
    relay.onExtensionEvent("chrome.debugger.onDetach", [{ tabId: 101 }, "target_closed"]);
    expect(relay.getControlGeneration()).toBe(genBeforeDetach + 1);
    expect(relay.listChildSessions(101)).toEqual([]);

    const genBeforeSwRestart = relay.getControlGeneration();
    relay.onExtensionEvent("extension.disconnected", ["service_worker_restart"]);
    expect(relay.getControlGeneration()).toBe(genBeforeSwRestart + 1);
    expect(relay.isDisconnected()).toBe(true);
  });
});

describe("NativeDesktopAdapter (Stage 1 Native Desktop)", () => {
  it("maps all 5 cua-driver effects (enum and string) into the 4-state contract preserving native codes", () => {
    const confirmed = mapNativeEffectToOutcome({ effect: 0, summary: "done" });
    expect(confirmed.status).toBe("delivered");
    expect(confirmed.nativeStatus).toBe("confirmed");

    const partial = mapNativeEffectToOutcome({ effect: "partial", summary: "partial write" });
    expect(partial.status).toBe("partial");
    expect(partial.nativeStatus).toBe("partial");

    const unverifiable = mapNativeEffectToOutcome({
      effect: 2,
      summary: "X11 cannot confirm click",
    });
    expect(unverifiable.status).toBe("unknown");
    if (unverifiable.status === "unknown") {
      expect(unverifiable.reason).toBe("unverifiable");
      expect(unverifiable.prohibitAutoRetry).toBe(true);
      expect(unverifiable.nativeStatus).toBe("unverifiable");
    }

    const noop = mapNativeEffectToOutcome({ effect: "suspected_noop", summary: "no tree delta" });
    expect(noop.status).toBe("unknown");
    if (noop.status === "unknown") {
      expect(noop.reason).toBe("suspected_noop");
      expect(noop.prohibitAutoRetry).toBe(true);
    }

    const refused = mapNativeEffectToOutcome({
      effect: 4,
      errorCode: "background_unavailable: chromium_drops_synthetic_input",
    });
    expect(refused.status).toBe("refused");
    if (refused.status === "refused") {
      expect(refused.refusalCode).toBe("background_unavailable");
      expect(refused.nativeStatus).toBe("refused");
      expect(refused.nativeCode).toBe("background_unavailable: chromium_drops_synthetic_input");
      expect(refused.retryable).toBe(false);
    }
  });

  it("hard-refuses forbidden desktop routes, elevated windows, OS auth sheets, and Link approval windows", async () => {
    const state = createInitialFixtureState();
    const baseDriver = createMockCuaDriverForFixture(state);
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        async getWindowState(input) {
          if (input.pid === 1001) {
            return {
              pid: 1001,
              windowId: 1n,
              appName: "Installer",
              windowTitle: "Admin Install",
              elevated: true,
            };
          }
          if (input.pid === 1002) {
            return {
              pid: 1002,
              windowId: 2n,
              appName: "Google Chrome",
              windowTitle: "Approve Spend Request - app.link.com",
              url: "https://app.link.com/activity/approve/lsrq_999",
            };
          }
          if (input.pid === 1003) {
            return {
              pid: 1003,
              windowId: 3n,
              appName: "AuthenticationServicesAgent",
              bundleId: "com.apple.AuthenticationServices.Agent",
              windowTitle: "Touch ID",
            };
          }
          return baseDriver.getWindowState(input);
        },
      },
    });

    for (const forbiddenRoute of FORBIDDEN_DESKTOP_ROUTES) {
      const outcome = adapter.guardRoute(forbiddenRoute);
      expect(outcome?.status).toBe("refused");
      expect(outcome?.refusalCode).toBe("forbidden_route");
    }

    const elevated = await adapter.observeWindow(1001, 1n);
    expect(elevated.status).toBe("refused");
    if (elevated.status === "refused") expect(elevated.refusalCode).toBe("forbidden_route");

    const linkWin = await adapter.observeWindow(1002, 2n);
    expect(linkWin.status).toBe("refused");
    if (linkWin.status === "refused") expect(linkWin.refusalCode).toBe("blocked_origin");

    const authSheet = await adapter.observeWindow(1003, 3n);
    expect(authSheet.status).toBe("refused");
    if (authSheet.status === "refused") expect(authSheet.refusalCode).toBe("forbidden_route");
  });

  it("parses read-only macOS and Linux permission preflight reports cleanly", async () => {
    const state = createInitialFixtureState();
    const baseDriver = createMockCuaDriverForFixture(state);

    const macAdapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        async callTool() {
          return {
            text: "Accessibility: NOT granted.",
            structuredJson: JSON.stringify({
              accessibility: false,
              screen_recording: false,
              secure_event_input_enabled: false,
              source: {
                responsible_bundle_id: "com.t3tools.t3code.piomp",
                responsible_executable: "/Applications/KM Code.app/Contents/MacOS/KM Code",
                responsible_pid: 71343,
              },
            }),
          };
        },
      },
    });
    const macPerms = await macAdapter.checkPermissions();
    expect(macPerms.responsibleBundleId).toBe("com.t3tools.t3code.piomp");
    expect(macPerms.accessibility).toBe(false);
    expect(macPerms.screenRecording).toBe(false);
    expect(macPerms.x11).toBeNull();
    expect(macPerms.wayland).toBeNull();
    expect(macPerms.atspi).toBeNull();

    const linuxAdapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        async callTool() {
          return {
            text: "Linux X11 + AT-SPI",
            structuredJson: JSON.stringify({
              x11: true,
              wayland: false,
              atspi: true,
            }),
          };
        },
      },
    });
    const linuxPerms = await linuxAdapter.checkPermissions();
    expect(linuxPerms.x11).toBe(true);
    expect(linuxPerms.wayland).toBe(false);
    expect(linuxPerms.atspi).toBe(true);
  });

  it("blocks out-of-bounds desktop coordinate clicks (5000, 5000) before calling driver.click", async () => {
    const state = createInitialFixtureState();
    const baseDriver = createMockCuaDriverForFixture(state);
    let driverClickCalls = 0;
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        async click(input) {
          driverClickCalls += 1;
          return baseDriver.click(input);
        },
      },
    });

    const desktop = await adapter.observeDesktop();
    expect(desktop.status).toBe("delivered");
    if (desktop.status !== "delivered" || desktop.data === undefined) return;

    const oob = await adapter.clickCoordinates(
      desktop.data.targetRef,
      { x: 5000, y: 5000 },
      { expectedControlGeneration: desktop.data.targetRef.controlGeneration },
    );
    expect(oob.status).toBe("refused");
    if (oob.status === "refused") {
      expect(oob.refusalCode).toBe("out_of_bounds");
    }
    expect(driverClickCalls).toBe(0);

    const inside = await adapter.clickCoordinates(
      desktop.data.targetRef,
      { x: 350, y: 310 },
      { expectedControlGeneration: desktop.data.targetRef.controlGeneration },
    );
    expect(inside.status).toBe("delivered");
    expect(driverClickCalls).toBe(1);
  });

  it("turns logical screen points into the screenshot pixels the driver clicks", async () => {
    const state = createInitialFixtureState();
    const baseDriver = createMockCuaDriverForFixture(state);
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        // A 640x360 window at (300, 200) on a 2x display.
        getWindowState: async (input) => ({
          ...(await baseDriver.getWindowState(input)),
          screenshotScale: 2,
          windowBounds: { x: 300, y: 200, width: 640, height: 360 },
        }),
      },
    });
    const observed = await adapter.observeWindow(4242, 9001n);
    if (observed.status !== "delivered" || observed.data === undefined) {
      throw new Error(`Observation was ${observed.status}`);
    }
    const ref = observed.data.targetRef;
    const ctx = { expectedControlGeneration: ref.controlGeneration };

    await adapter.clickCoordinates(ref, { x: 350, y: 260 }, ctx, { unit: "logical" });
    await adapter.clickCoordinates(ref, { x: 350, y: 260 }, ctx);
    const outside = await adapter.clickCoordinates(ref, { x: 100, y: 120 }, ctx, {
      unit: "logical",
    });

    expect(state.mutationLog).toEqual(["point:100,120", "point:350,260"]);
    expect(outside).toMatchObject({ status: "refused", refusalCode: "out_of_bounds" });
  });

  it("presses a web field and types when the driver refuses to insert text into it", async () => {
    const state = createInitialFixtureState();
    const baseDriver = createMockCuaDriverForFixture(state);
    const calls: Array<unknown> = [];
    const refusals = new Map<string, string>();
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        async callTool(name, argumentsJson) {
          const input = JSON.parse(argumentsJson);
          calls.push([name, input]);
          const refusal = "element_token" in input ? refusals.get(name) : undefined;
          return refusal !== undefined
            ? { text: refusal, isError: true, errorCode: refusal }
            : { text: "ok", action: { effect: 0, summary: "ok" } };
        },
      },
    });
    const observed = await adapter.observeWindow(4242, 9001n);
    const element = observed.status === "delivered" ? observed.data?.elements[0] : undefined;
    if (observed.status !== "delivered" || observed.data === undefined || element === undefined) {
      throw new Error("Expected an observed element");
    }
    const ref = {
      ...observed.data.targetRef,
      opaqueRef: element.opaqueRef,
      fingerprint: element.fingerprint,
    };
    const type = () =>
      adapter.typeText(ref, "hi", { expectedControlGeneration: ref.controlGeneration });
    const token = { pid: 4242, element_token: element.opaqueRef };
    const insert = ["type_text", { text: "hi", ...token }];
    const press = ["click", { window_id: 9001, ...token }];

    refusals.set("type_text", "background_unavailable");
    expect((await type()).status).toBe("delivered");
    expect(calls.splice(0)).toEqual([
      insert,
      press,
      ["type_text", { text: "hi", pid: 4242, window_id: 9001 }],
    ]);

    // Without the press the text would land in whichever field has the focus.
    refusals.set("click", "stale_element_token");
    expect((await type()).status).toBe("refused");
    expect(calls.splice(0)).toEqual([insert, press]);

    // After any other refusal some of the text may have arrived, so it is not sent twice.
    refusals.set("type_text", "invalid_element_token");
    expect((await type()).status).toBe("refused");
    expect(calls).toEqual([insert]);
  });

  it("scrolls at the part of an element that is in view", async () => {
    const baseDriver = createMockCuaDriverForFixture(createInitialFixtureState());
    const windowBounds = { x: 100, y: 50, width: 400, height: 300 };
    let frame = { x: 100, y: -2000, w: 400, h: 5000 };
    const calls: Array<unknown> = [];
    const scrolled: Array<unknown> = [];
    const driver: CuaDriverLike = {
      ...baseDriver,
      getWindowState: async (input) => {
        const base = await baseDriver.getWindowState(input);
        return {
          ...base,
          windowBounds,
          screenshotWidth: 800,
          screenshotHeight: 600,
          elements: base.elements?.slice(0, 1).map((el) => ({ ...el, frame })),
        };
      },
      async callTool(name, argumentsJson) {
        calls.push([name, JSON.parse(argumentsJson)]);
        return { text: "ok", action: { effect: 0, summary: "ok" } };
      },
    };
    const scroll = async (
      adapter: NativeDesktopAdapter,
      input: Parameters<NativeDesktopAdapter["scroll"]>[1],
      atElement = false,
    ) => {
      const observed = await adapter.observeWindow(4242, 9001n);
      if (observed.status !== "delivered" || observed.data === undefined) throw new Error("unseen");
      const { targetRef, elements } = observed.data;
      const ref = atElement ? { ...targetRef, opaqueRef: elements[0]!.opaqueRef } : targetRef;
      const outcome = await adapter.scroll(ref, input, {
        expectedControlGeneration: ref.controlGeneration,
      });
      return outcome.status === "refused" ? outcome.refusalCode : outcome.status;
    };
    const mac = new NativeDesktopAdapter({
      driver,
      scrollWindow: async (input) => {
        scrolled.push(input);
        return true;
      },
    });

    // A long page reaches far past the window, so its own middle is not in it.
    await scroll(mac, { deltaY: 300 }, true);
    frame = { x: 400, y: 250, w: 400, h: 400 };
    await scroll(mac, { deltaX: -40 }, true);
    await scroll(mac, { deltaY: 300, point: { x: 20, y: 40 } });
    const window = { windowId: 9001n };
    expect(scrolled.splice(0)).toEqual([
      { ...window, point: { x: 200, y: 150 }, deltaX: 0, deltaY: 300 },
      { ...window, point: { x: 350, y: 250 }, deltaX: -40, deltaY: 0 },
      { ...window, point: { x: 10, y: 20 }, deltaX: 0, deltaY: 300 },
    ]);

    frame = { x: 100, y: 900, w: 400, h: 50 };
    expect(await scroll(mac, { deltaY: 300 }, true)).toBe("invalid_argument");
    expect(await scroll(mac, {})).toBe("invalid_argument");
    expect(await scroll(mac, { deltaY: Number.NaN })).toBe("invalid_argument");
    expect(await scroll(mac, { deltaY: 1e9 })).toBe("invalid_argument");
    expect(await scroll(mac, { deltaY: 1, point: { x: 900, y: 0 } })).toBe("out_of_bounds");
    expect(scrolled).toEqual([]);

    // Elsewhere the driver takes notches at a pixel of the screenshot, one direction at a time.
    await scroll(new NativeDesktopAdapter({ driver }), { deltaX: -40, deltaY: 250 });
    const at = { pid: 4242, window_id: 9001, x: 400, y: 300 };
    expect(calls).toEqual([
      ["scroll", { ...at, direction: "down", amount: 3 }],
      ["scroll", { ...at, direction: "left", amount: 1 }],
    ]);
  });

  it("opens apps behind the user's windows unless asked, and never a payment approval", async () => {
    const calls: Array<unknown> = [];
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...createMockCuaDriverForFixture(createInitialFixtureState()),
        async callTool(name, argumentsJson) {
          const input = JSON.parse(argumentsJson);
          calls.push([name, input]);
          if (input.name === "Nope") {
            const structuredJson = JSON.stringify({ effect: "refused" });
            return { text: "not installed", isError: true, structuredJson };
          }
          const windows = [{ window_id: 7, title: "Notes", is_on_screen: true }];
          const launched = { pid: 42, name: "Notes", active: false, windows };
          return { text: "ok", structuredJson: JSON.stringify(launched) };
        },
      },
    });
    const ctx = { expectedControlGeneration: adapter.getControlGeneration() };

    const launched = await adapter.launchApp({ name: "Notes" }, ctx);
    expect(launched.status === "delivered" && launched.data).toMatchObject({
      pid: 42,
      active: false,
      windows: [{ windowId: "7", title: "Notes", isOnScreen: true }],
    });
    expect(calls.splice(0)).toEqual([["launch_app", { name: "Notes" }]]);

    await adapter.launchApp({ name: "Notes" }, ctx, { deliveryMode: "foreground" });
    expect(calls.splice(0)).toEqual([
      ["launch_app", { name: "Notes" }],
      ["bring_to_front", { pid: 42 }],
    ]);

    expect((await adapter.launchApp({ name: "Nope" }, ctx)).status).toBe("refused");
    calls.length = 0;
    const urls = ["https://example.com", "https://app.link.com/approve"];
    expect((await adapter.launchApp({ urls }, ctx)).status).toBe("refused");
    expect((await adapter.launchApp({ bundleId: "com.stripe.link" }, ctx)).status).toBe("refused");
    expect(calls).toEqual([]);
  });

  it("reports element frames as width and height", async () => {
    const baseDriver = createMockCuaDriverForFixture(createInitialFixtureState());
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        getWindowState: async (input) => {
          const base = await baseDriver.getWindowState(input);
          return {
            ...base,
            elements: base.elements?.map((el) => ({ ...el, frame: { x: 1, y: 2, w: 3, h: 4 } })),
          };
        },
      },
    });
    const observed = await adapter.observeWindow(4242, 9001n);
    expect(observed.status === "delivered" && observed.data?.elements[0]?.frame).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
  });

  it("reports real isFrontmost state from active app membership during observeWindow", async () => {
    const baseDriver = createMockCuaDriverForFixture(createInitialFixtureState());
    let activePid = 9999;
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        listApps: async () => ({
          apps: [
            { pid: 4242, name: "TargetApp", running: true, active: activePid === 4242 },
            { pid: 9999, name: "KM Code", running: true, active: activePid === 9999 },
          ],
        }),
      },
    });

    const bgObserved = await adapter.observeWindow(4242, 9001n);
    expect(bgObserved.status === "delivered" && bgObserved.data?.isFrontmost).toBe(false);

    activePid = 4242;
    const fgObserved = await adapter.observeWindow(4242, 9001n);
    expect(fgObserved.status === "delivered" && fgObserved.data?.isFrontmost).toBe(true);
  });

  it("sends keyboard input to the element a ref names, and refuses one it has not seen", async () => {
    const state = createInitialFixtureState();
    const baseDriver = createMockCuaDriverForFixture(state);
    const calls: Array<{ readonly name: string; readonly input: unknown }> = [];
    const adapter = new NativeDesktopAdapter({
      driver: {
        ...baseDriver,
        async callTool(name, argumentsJson) {
          calls.push({ name, input: JSON.parse(argumentsJson) });
          return { text: "ok", action: { effect: 0, summary: "ok" } };
        },
      },
    });
    const observed = await adapter.observeWindow(4242, 9001n);
    const element = observed.status === "delivered" ? observed.data?.elements[0] : undefined;
    if (observed.status !== "delivered" || observed.data === undefined || element === undefined) {
      throw new Error("Expected an observed element");
    }
    const windowRef = observed.data.targetRef;
    const ctx = { expectedControlGeneration: windowRef.controlGeneration };
    const elementRef = {
      ...windowRef,
      opaqueRef: element.opaqueRef,
      fingerprint: element.fingerprint,
    };

    expect((await adapter.typeText(elementRef, "hi", ctx)).status).toBe("delivered");
    expect((await adapter.pressKey(elementRef, "a", ctx, ["cmd"])).status).toBe("delivered");
    const target = { pid: 4242, element_token: element.opaqueRef };
    expect(calls).toEqual([
      { name: "type_text", input: { text: "hi", ...target } },
      { name: "press_key", input: { key: "a", modifiers: ["cmd"], ...target } },
    ]);
    expect(state.mutationLog).toEqual([]);

    const unseen = await adapter.typeText({ ...windowRef, opaqueRef: "s0000ffff:9" }, "hi", ctx);
    expect(unseen).toMatchObject({ status: "refused", refusalCode: "stale_observation_revision" });
    expect(calls).toHaveLength(2);
  });
});

describe("StripeLinkAdapter (In-Process Link Agent Wallet)", () => {
  const LONG_CONTEXT =
    "Purchase one USB-C docking station from Example Hardware Store for the user's workstation desk setup as explicitly requested.";

  it("parses and constructs strict Link secret references", () => {
    const ref = buildLinkSecretRef("lsrq_test_001", "card.number");
    expect(ref).toBe("link://spend-request/lsrq_test_001/card.number");
    expect(parseLinkSecretRef(ref)).toEqual({
      spendRequestId: "lsrq_test_001",
      field: "card.number",
    });
    expect(parseLinkSecretRef("link://spend-request/bad/card.number")).toBeUndefined();
    expect(parseLinkSecretRef("https://app.link.com/activity/approve/lsrq_1")).toBeUndefined();
  });

  it("enforces LINK_BLOCKED_ORIGINS and surfaces server-gated nonzero automatic buffer_amount cleanly", async () => {
    let createCalls = 0;
    const client: StripeLinkSdkClient = {
      spendRequests: {
        async create(params): Promise<LinkSpendRequest> {
          createCalls += 1;
          if (params.buffer_amount !== undefined) {
            throw new Error("Received unknown parameter: buffer_amount");
          }
          return {
            id: "lsrq_buf_01",
            status: "pending_approval",
            amount: params.amount,
            buffer_amount: 450,
            buffer_source: "automatic",
            currency: params.currency,
            approval_url: "https://app.link.com/activity/approve/lsrq_buf_01",
          };
        },
        async retrieve(): Promise<LinkSpendRequest> {
          return { id: "lsrq_buf_01", status: "pending_approval" };
        },
      },
    };

    const adapter = new StripeLinkAdapter({
      client,
      secretSink: { mintSecretRef: () => "secret-ref:unused" },
      invalidateCache: () => undefined,
      strictZeroBuffer: true,
    });

    // Blocked merchant URL refused before hitting SDK
    const blockedMerchant = await adapter.createSpendRequest({
      amount: 3500,
      currency: "usd",
      context: LONG_CONTEXT,
      merchantUrl: "https://app.link.com/activity/approve/lsrq_self",
    });
    expect(blockedMerchant.status).toBe("refused");
    if (blockedMerchant.status === "refused") {
      expect(blockedMerchant.refusalCode).toBe("blocked_origin");
    }
    expect(createCalls).toBe(0);

    // Unknown buffer_amount parameter triggers single fallback retry & exposes bufferDisclosure
    const created = await adapter.createSpendRequest({
      amount: 3500,
      currency: "usd",
      context: LONG_CONTEXT,
      merchantName: "Example Store",
      merchantUrl: "https://merchant.example/checkout",
    });
    expect(createCalls).toBe(2);
    expect(created.status).toBe("partial");
    if (created.status === "partial" && created.data !== undefined) {
      expect(created.data.outOfBandOnly).toBe(true);
      expect(created.data.bufferDisclosure.serverRejectedBufferParam).toBe(true);
      expect(created.data.bufferDisclosure.bufferAmount).toBe(450);
      expect(created.data.bufferDisclosure.maxAuthorizedAmount).toBe(3950);
      expect(created.data.bufferDisclosure.bufferSource).toBe("automatic");
      expect(created.data.bufferDisclosure.requiresUserNotice).toBe(true);
      expect(created.data.bufferDisclosure.notice).toContain("3950");
    }
  });

  it("maps denied -> refused(payment_denied) and submitted/unknown -> unknown(payment_outcome_ambiguous, prohibitAutoRetry)", () => {
    const denied = mapSpendRequestStatusToOutcome({ id: "lsrq_1", status: "denied" });
    expect(denied.status).toBe("refused");
    if (denied.status === "refused") {
      expect(denied.refusalCode).toBe("payment_denied");
      expect(denied.retryable).toBe(false);
    }

    const submitted = mapSpendRequestStatusToOutcome({ id: "lsrq_2", status: "submitted" });
    expect(submitted.status).toBe("unknown");
    if (submitted.status === "unknown") {
      expect(submitted.reason).toBe("payment_outcome_ambiguous");
      expect(submitted.prohibitAutoRetry).toBe(true);
      expect(submitted.nativeStatus).toBe("submitted");
    }

    const futureStatus = mapSpendRequestStatusToOutcome({
      id: "lsrq_3",
      status: "future_unrecognized_status",
    });
    expect(futureStatus.status).toBe("unknown");
    if (futureStatus.status === "unknown") {
      expect(futureStatus.reason).toBe("payment_outcome_ambiguous");
      expect(futureStatus.prohibitAutoRetry).toBe(true);
    }

    const autoResume = mapSpendRequestStatusToOutcome({
      id: "lsrq_4",
      status: "requires_action",
      status_details: {
        requires_action: {
          next_action: { type: "three_d_secure", resolution: "auto_resume" },
        },
      },
    });
    expect(autoResume.status).toBe("partial");

    const createNew = mapSpendRequestStatusToOutcome({
      id: "lsrq_5",
      status: "requires_action",
      status_details: {
        requires_action: {
          next_action: {
            type: "verify_identity",
            resolution: "create_new_spend_request_after_completion",
          },
        },
      },
    });
    expect(createNew.status).toBe("refused");
    if (createNew.status === "refused") {
      expect(createNew.refusalCode).toBe("payment_requires_new_request");
    }
  });

  it("mints one-use secretRef handles without leaking raw PAN/CVC/LPT and always invokes invalidateCache", async () => {
    const storedSecrets = new Map<string, string>();
    const invalidatedKeys: string[] = [];
    let counter = 0;

    const client: StripeLinkSdkClient = {
      spendRequests: {
        async create(): Promise<LinkSpendRequest> {
          return { id: "lsrq_ok", status: "approved" };
        },
        async retrieve(id, options): Promise<LinkSpendRequest> {
          if (options?.include?.includes("link_pay_token")) {
            return {
              id,
              status: "approved",
              buffer_amount: 0,
              link_pay_token: "lpt_synthetic_raw_token_99999",
            };
          }
          return {
            id,
            status: "approved",
            buffer_amount: 0,
            card_last4: "1984",
            card: {
              id: "card_1",
              brand: "visa",
              exp_month: 12,
              exp_year: 2029,
              number: "4000009990001984",
              cvc: "737",
              valid_until: "2027-01-01T00:00:00Z",
            },
          };
        },
      },
    };

    const adapter = new StripeLinkAdapter({
      client,
      secretSink: {
        mintSecretRef(secretValue) {
          counter += 1;
          const ref = `secret-ref:${String(counter).padStart(32, "0")}`;
          storedSecrets.set(ref, secretValue);
          return ref;
        },
      },
      invalidateCache(keys) {
        invalidatedKeys.push(...keys);
      },
      strictZeroBuffer: true,
    });

    const mintedCard = await adapter.mintOneUseCredentialRefs("lsrq_ok");
    expect(mintedCard.status).toBe("delivered");
    const serialized = JSON.stringify(mintedCard);
    expect(serialized).not.toContain("4000009990001984");
    expect(serialized).not.toContain("737");
    if (mintedCard.status === "delivered" && mintedCard.data !== undefined) {
      expect(mintedCard.data.panRef?.startsWith("secret-ref:")).toBe(true);
      expect(mintedCard.data.cvcRef?.startsWith("secret-ref:")).toBe(true);
      expect(storedSecrets.get(mintedCard.data.panRef!)).toBe("4000009990001984");
      expect(storedSecrets.get(mintedCard.data.cvcRef!)).toBe("737");
    }
    expect(invalidatedKeys).toContain("link://spend-request/lsrq_ok/card.number");
    expect(invalidatedKeys).toContain("link://spend-request/lsrq_ok/card.cvc");

    // In-process link_pay_token also mints opaque secretRef (closing link-cli stdout leak!)
    const mintedLpt = await adapter.mintOneUseCredentialRefs("lsrq_ok", {
      credentialType: "link_pay_token",
    });
    expect(mintedLpt.status).toBe("delivered");
    expect(JSON.stringify(mintedLpt)).not.toContain("lpt_synthetic_raw_token_99999");
    expect(invalidatedKeys).toContain("link://spend-request/lsrq_ok/link_pay_token");
  });
});

const LOCAL_CUA_DRIVER_ENTRY =
  "/Users/kylemccleary/projects/codex-web-agent-tools/.scratch/km-cua-bakeoff/node_modules/@trycua/cua-driver/dist/index.js";
const HAS_LOCAL_CUA_DRIVER = await loadCuaDriverModule(LOCAL_CUA_DRIVER_ENTRY).then(
  () => true,
  () => false,
);

describe("NativeDesktopAdapter live @trycua/cua-driver@0.91.1 smoke test", () => {
  it("extracts SnapshotImage.dataBase64 from getWindowState and getDesktopState", async () => {
    const fakePng =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const adapter = new NativeDesktopAdapter({
      hostId: "test-host",
      driver: {
        async callTool() {
          return { text: "ok", images: [] };
        },
        async listApps() {
          return { apps: [] };
        },
        async listWindows() {
          return { windows: [] };
        },
        async getWindowState(input) {
          return {
            pid: input.pid,
            windowId: input.windowId,
            snapshotId: "s00000001",
            appName: "Calculator",
            windowTitle: "Calculator",
            elements: [],
            screenshotWidth: 460,
            screenshotHeight: 816,
            screenshotScale: 2,
            screenshotMimeType: "image/png",
            windowBounds: { x: 414, y: 532, width: 230, height: 408 },
            images: [{ mimeType: "image/png", dataBase64: fakePng }],
          };
        },
        async getDesktopState() {
          return {
            text: "desktop",
            structuredJson: JSON.stringify({
              screenshot_width: 1280,
              screenshot_height: 720,
              scale: 2,
            }),
            images: [{ mimeType: "image/png", dataBase64: fakePng }],
          };
        },
        async click() {
          return { effect: 0 as const };
        },
        async typeText() {
          return { text: "ok" };
        },
        async pressKey() {
          return { text: "ok" };
        },
        async invokeMenu() {
          return { text: "ok" };
        },
      },
    });

    const winObs = await adapter.observeWindow(49572, 4988n, {
      includeAccessibilityTree: true,
      includeScreenshot: true,
    });
    expect(winObs.status).toBe("delivered");
    if (winObs.status === "delivered" && winObs.data !== undefined) {
      expect(winObs.data.evidence.imageBase64).toBe(fakePng);
      expect(winObs.data.evidence.imageMimeType).toBe("image/png");
    }

    const desktopObs = await adapter.observeDesktop();
    expect(desktopObs.status).toBe("delivered");
    if (desktopObs.status === "delivered" && desktopObs.data !== undefined) {
      expect(desktopObs.data.evidence.imageBase64).toBe(fakePng);
      expect(desktopObs.data.evidence.imageMimeType).toBe("image/png");
    }
  });

  it("excludes host overlay windows via CaptureFilter on screenshot captures while keeping AX-only reads unfiltered", async () => {
    const filteredWindowCalls: Array<unknown> = [];
    const unfilteredWindowCalls: Array<unknown> = [];
    const filteredDesktopCalls: Array<unknown> = [];
    const fakePng = Buffer.from("filtered-png").toString("base64");

    const adapter = new NativeDesktopAdapter({
      captureFilter: {
        excludePids: [4242],
        excludeBundleIds: ["com.kmcode.desktop"],
      },
      driver: {
        async callTool() {
          return { text: "ok" };
        },
        async listApps() {
          return { apps: [] };
        },
        async listWindows() {
          return { windows: [] };
        },
        async getWindowState(input) {
          unfilteredWindowCalls.push(input);
          return {
            pid: input.pid,
            windowId: input.windowId,
            snapshotId: "ax-only",
            appName: "Calculator",
            windowTitle: "Calculator",
            elements: [],
          };
        },
        async getWindowStateFiltered(input, filter) {
          filteredWindowCalls.push({ input, filter });
          return {
            pid: input.pid,
            windowId: input.windowId,
            snapshotId: "filtered-win",
            appName: "Calculator",
            windowTitle: "Calculator",
            elements: [],
            screenshotWidth: 460,
            screenshotHeight: 816,
            screenshotScale: 2,
            screenshotMimeType: "image/png",
            windowBounds: { x: 414, y: 532, width: 230, height: 408 },
            images: [{ mimeType: "image/png", dataBase64: fakePng }],
          };
        },
        async getDesktopState() {
          throw new Error("should use getDesktopStateFiltered when captureFilter is configured");
        },
        async getDesktopStateFiltered(input, filter) {
          filteredDesktopCalls.push({ input, filter });
          return {
            text: "desktop",
            structuredJson: JSON.stringify({
              screenshot_width: 1280,
              screenshot_height: 720,
              scale: 2,
            }),
            images: [{ mimeType: "image/png", dataBase64: fakePng }],
          };
        },
        async click() {
          return { effect: 0 as const };
        },
        async typeText() {
          return { text: "ok" };
        },
        async pressKey() {
          return { text: "ok" };
        },
        async invokeMenu() {
          return { text: "ok" };
        },
      },
    });

    // AX-only read (includeScreenshot: false) should not call filtered screenshot capture.
    const axOnly = await adapter.observeWindow(49572, 4988n, {
      includeAccessibilityTree: true,
      includeScreenshot: false,
    });
    expect(axOnly.status).toBe("delivered");
    expect(unfilteredWindowCalls).toHaveLength(1);
    expect(filteredWindowCalls).toHaveLength(0);

    // Window capture with screenshot merges default + per-call CaptureFilter.
    const withShot = await adapter.observeWindow(49572, 4988n, {
      includeAccessibilityTree: true,
      includeScreenshot: true,
      captureFilter: { excludePids: [9999] },
    });
    expect(withShot.status).toBe("delivered");
    expect(filteredWindowCalls).toHaveLength(1);
    expect((filteredWindowCalls[0] as { filter: unknown }).filter).toEqual({
      excludeBundleIds: ["com.kmcode.desktop"],
      excludePids: [4242, 9999],
      includeWindowIds: [],
      includeMenuBar: true,
    });

    // Desktop capture always uses getDesktopStateFiltered when configured.
    const desktopObs = await adapter.observeDesktop();
    expect(desktopObs.status).toBe("delivered");
    expect(filteredDesktopCalls).toHaveLength(1);
    expect((filteredDesktopCalls[0] as { filter: unknown }).filter).toEqual({
      excludeBundleIds: ["com.kmcode.desktop"],
      excludePids: [4242],
      includeWindowIds: [],
      includeMenuBar: true,
    });
  });

  it("rewrites Electron .asar native library paths to .asar.unpacked across Windows, macOS, and Linux", () => {
    const winAsar =
      "C:\\Users\\subje\\AppData\\Local\\Programs\\t3-pi-omp\\resources\\app.asar\\node_modules\\@trycua\\cua-driver-win32-x64-msvc\\cua_driver_sdk.dll";
    const winUnpacked =
      "C:\\Users\\subje\\AppData\\Local\\Programs\\t3-pi-omp\\resources\\app.asar.unpacked\\node_modules\\@trycua\\cua-driver-win32-x64-msvc\\cua_driver_sdk.dll";
    expect(rewriteAsarPathToUnpacked(winAsar, (p) => p === winUnpacked)).toBe(winUnpacked);
    expect(rewriteAsarPathToUnpacked(winAsar, () => false)).toBe(winAsar);
    expect(rewriteAsarPathToUnpacked(winUnpacked, () => true)).toBe(winUnpacked);

    const macAsar =
      "/Applications/KM Code.app/Contents/Resources/app.asar/node_modules/@trycua/cua-driver-darwin-arm64/libcua_driver_sdk.dylib";
    const macUnpacked =
      "/Applications/KM Code.app/Contents/Resources/app.asar.unpacked/node_modules/@trycua/cua-driver-darwin-arm64/libcua_driver_sdk.dylib";
    expect(rewriteAsarPathToUnpacked(macAsar, (p) => p === macUnpacked)).toBe(macUnpacked);

    const linuxAsar =
      "/tmp/.mount_KM-Code/resources/app.asar/node_modules/@trycua/cua-driver-linux-x64-gnu/libcua_driver_sdk.so";
    const linuxUnpacked =
      "/tmp/.mount_KM-Code/resources/app.asar.unpacked/node_modules/@trycua/cua-driver-linux-x64-gnu/libcua_driver_sdk.so";
    expect(rewriteAsarPathToUnpacked(linuxAsar, (p) => p === linuxUnpacked)).toBe(linuxUnpacked);

    const regularPath =
      "/Users/dev/project/node_modules/@trycua/cua-driver-darwin-arm64/libcua_driver_sdk.dylib";
    expect(rewriteAsarPathToUnpacked(regularPath, () => true)).toBe(regularPath);
  });

  it("refreshes rotating snapshot elementTokens during verifyLiveState clickElement while still rejecting index shifts", async () => {
    let snapshotCounter = 0;
    let shifted = false;
    const dispatchedTokens: Array<string> = [];

    const adapter = new NativeDesktopAdapter({
      hostId: "win-calc-host",
      driver: {
        async callTool() {
          return { text: "ok" };
        },
        async listApps() {
          return { apps: [] };
        },
        async listWindows() {
          return { windows: [] };
        },
        async getWindowState(input) {
          snapshotCounter += 1;
          const sid = `s0000000${snapshotCounter}`;
          return {
            pid: input.pid,
            windowId: input.windowId,
            snapshotId: sid,
            appName: "ApplicationFrameHost.exe",
            windowTitle: "Calculator",
            windowBounds: { x: 60, y: 1, width: 400, height: 665 },
            elements: [
              {
                elementIndex: 30n,
                role: "Button",
                depth: 4,
                elementToken: `${sid}:30`,
                automationId: shifted ? "num1Button" : "num2Button",
                label: shifted ? "One" : "Two",
                enabled: true,
              },
            ],
          };
        },
        async getDesktopState() {
          return { text: "desktop" };
        },
        async click(input) {
          const pos = input["position"] as { readonly inner?: { readonly elementToken?: string } };
          const token = pos?.inner?.elementToken ?? "";
          dispatchedTokens.push(token);
          const expectedPrefix = `s0000000${snapshotCounter}:`;
          if (!token.startsWith(expectedPrefix)) {
            const err = Object.assign(new Error("DriverError.Tool"), {
              tag: "Tool",
              inner: {
                tool: "click",
                errorCode: "stale_element_token",
                message: `element_token "${token}" is stale; expected prefix ${expectedPrefix}`,
              },
            });
            throw err;
          }
          return { effect: 0, summary: `clicked ${token}` };
        },
        async typeText() {
          return { text: "typed" };
        },
        async pressKey() {
          return { text: "pressed" };
        },
        async invokeMenu() {
          return { text: "menu" };
        },
      },
    });

    const obs = await adapter.observeWindow(13432, 595398n, { includeScreenshot: false });
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) return;

    const btnTwo = obs.data.elements[0]!;
    expect(btnTwo.opaqueRef).toBe("s00000001:30");

    // 1. Clicking with s00000001:30 refreshes to s00000002 and dispatches s00000002:30 cleanly.
    const clickRes = await adapter.clickElement(
      { ...obs.data.targetRef, opaqueRef: btnTwo.opaqueRef },
      { expectedControlGeneration: obs.data.targetRef.controlGeneration },
    );
    expect(clickRes.status).toBe("delivered");
    expect(dispatchedTokens).toEqual(["s00000002:30"]);

    // 2. If a View-menu shift swaps element 30 to "One", clickElement still refuses even without caller-supplied fingerprint.
    shifted = true;
    const shiftedRes = await adapter.clickElement(
      { ...obs.data.targetRef, opaqueRef: btnTwo.opaqueRef },
      { expectedControlGeneration: obs.data.targetRef.controlGeneration },
    );
    expect(shiftedRes.status).toBe("refused");
    if (shiftedRes.status === "refused") {
      expect(shiftedRes.refusalCode).toBe("fingerprint_mismatch");
    }
    expect(dispatchedTokens).toEqual(["s00000002:30"]);
  });

  it("re-anchors via unique automationId + role + name when a dynamic sibling shifts Calculator indices, while refusing duplicates", async () => {
    let snapshotCounter = 0;
    let expressionInserted = false;
    let duplicateIds = false;
    const dispatchedTokens: Array<string> = [];

    const adapter = new NativeDesktopAdapter({
      hostId: "win-calc-shift",
      driver: {
        async callTool() {
          return { text: "ok" };
        },
        async listApps() {
          return { apps: [] };
        },
        async listWindows() {
          return { windows: [] };
        },
        async getWindowState(input) {
          snapshotCounter += 1;
          const sid = `s0000000${snapshotCounter}`;
          const offset = expressionInserted ? 1n : 0n;
          const elements: Array<CuaDriverWindowElement> = [
            ...(expressionInserted
              ? [
                  {
                    elementIndex: 8n,
                    role: "Text",
                    depth: 3,
                    elementToken: `${sid}:8`,
                    automationId: "CalculatorExpression",
                    label: "Expression is 2 +",
                    enabled: true,
                  },
                ]
              : []),
            {
              elementIndex: 30n + offset,
              role: "Button",
              depth: 4,
              elementToken: `${sid}:${(30n + offset).toString()}`,
              automationId: "num2Button",
              label: "Two",
              enabled: true,
            },
            {
              elementIndex: 31n + offset,
              role: "Button",
              depth: 4,
              elementToken: `${sid}:${(31n + offset).toString()}`,
              automationId: "num3Button",
              label: "Three",
              enabled: true,
            },
            ...(duplicateIds
              ? [
                  {
                    elementIndex: 40n,
                    role: "Button",
                    depth: 4,
                    elementToken: `${sid}:40`,
                    automationId: "num3Button",
                    label: "Three",
                    enabled: true,
                  },
                ]
              : []),
          ];
          return {
            pid: input.pid,
            windowId: input.windowId,
            snapshotId: sid,
            appName: "ApplicationFrameHost.exe",
            windowTitle: "Calculator",
            windowBounds: { x: 60, y: 1, width: 400, height: 665 },
            elements,
          };
        },
        async getDesktopState() {
          return { text: "desktop" };
        },
        async click(input) {
          const pos = input["position"] as { readonly inner?: { readonly elementToken?: string } };
          dispatchedTokens.push(pos?.inner?.elementToken ?? "");
          return { effect: 2, summary: "Sent, effect not verified: performed UIA Invoke" };
        },
        async typeText() {
          return { text: "typed" };
        },
        async pressKey() {
          return { text: "pressed" };
        },
        async invokeMenu() {
          return { text: "menu" };
        },
      },
    });

    const obs = await adapter.observeWindow(13432, 1184960n, { includeScreenshot: false });
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) return;

    const btnThree = obs.data.elements.find((e) => e.fingerprint.automationId === "num3Button")!;
    expect(btnThree.opaqueRef).toBe("s00000001:31");

    // Insert CalculatorExpression at index 8 -> num3Button shifts from 31 to 32 while 31 is now num2Button.
    expressionInserted = true;
    const reanchored = await adapter.clickElement(
      { ...obs.data.targetRef, opaqueRef: btnThree.opaqueRef },
      { expectedControlGeneration: obs.data.targetRef.controlGeneration },
    );
    expect(reanchored.status).toBe("unknown");
    expect(reanchored.nativeStatus).toBe("unverifiable");
    expect(dispatchedTokens).toEqual(["s00000002:32"]);

    // If two elements match num3Button, re-anchoring refuses instead of guessing.
    duplicateIds = true;
    const ambiguous = await adapter.clickElement(
      { ...obs.data.targetRef, opaqueRef: btnThree.opaqueRef },
      { expectedControlGeneration: obs.data.targetRef.controlGeneration },
    );
    expect(ambiguous.status).toBe("refused");
    if (ambiguous.status === "refused") {
      expect(ambiguous.refusalCode).toBe("fingerprint_mismatch");
    }
    expect(dispatchedTokens).toEqual(["s00000002:32"]);
  });

  it("maps thrown UniFFI DriverError.Tool errors cleanly and preserves inner diagnostics", async () => {
    const adapter = new NativeDesktopAdapter({
      hostId: "win-host",
      driver: {
        async callTool() {
          return { text: "ok" };
        },
        async listApps() {
          return { apps: [] };
        },
        async listWindows() {
          return { windows: [] };
        },
        async getWindowState(input) {
          return {
            pid: input.pid,
            windowId: input.windowId,
            snapshotId: "s00000001",
            appName: "Notepad.exe",
            windowTitle: "Untitled - Notepad",
            windowBounds: { x: 10, y: 10, width: 800, height: 600 },
            elements: [],
          };
        },
        async getDesktopState() {
          return { text: "desktop" };
        },
        async click() {
          throw Object.assign(new Error("DriverError.Tool"), {
            tag: "Tool",
            inner: {
              tool: "click",
              errorCode: "screenshot_context_missing",
              message: "Call get_window_state with include_screenshot=true before clicking x,y",
            },
          });
        },
        async typeText() {
          throw Object.assign(new Error("DriverError.Worker"), {
            tag: "Worker",
            inner: {
              errorCode: "worker_timeout",
              message: "Native helper timed out after 5000ms",
            },
          });
        },
        async pressKey() {
          return { text: "ok" };
        },
        async invokeMenu() {
          return { text: "ok" };
        },
      },
    });

    const obs = await adapter.observeWindow(200, 300n, { includeScreenshot: false });
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) return;

    const coordRes = await adapter.clickCoordinates(
      obs.data.targetRef,
      { x: 100, y: 50 },
      { expectedControlGeneration: obs.data.targetRef.controlGeneration },
    );
    expect(coordRes.status).toBe("refused");
    if (coordRes.status === "refused") {
      expect(coordRes.refusalCode).toBe("missing_coordinate_frame");
      expect(coordRes.message).toContain("include_screenshot=true");
    }

    const typeRes = await adapter.typeText(obs.data.targetRef, "hello", {
      expectedControlGeneration: obs.data.targetRef.controlGeneration,
    });
    expect(typeRes.status).toBe("unknown");
    if (typeRes.status === "unknown") {
      expect(typeRes.message).toContain("worker_timeout");
      expect(typeRes.message).toContain("Native helper timed out");
    }
  });

  it.skipIf(!HAS_LOCAL_CUA_DRIVER)(
    "dynamically loads @trycua/cua-driver@0.91.1 and runs checkPermissions() and listWindows()",
    async () => {
      const adapter = await NativeDesktopAdapter.fromPackage({
        specifier: LOCAL_CUA_DRIVER_ENTRY,
        embedded: true,
      });
      try {
        const perms = await adapter.checkPermissions();
        expect(typeof perms.rawText).toBe("string");
        expect(perms.rawText.length).toBeGreaterThan(0);
        expect(perms.accessibility === null || typeof perms.accessibility === "boolean").toBe(true);
        expect(perms.screenRecording === null || typeof perms.screenRecording === "boolean").toBe(
          true,
        );

        const windows = await adapter.listWindows();
        expect(windows.status).toBe("delivered");
        if (windows.status === "delivered" && windows.data !== undefined) {
          expect(Array.isArray(windows.data)).toBe(true);
          expect(windows.data.length).toBeGreaterThan(0);
          expect(typeof windows.data[0]!.windowId).toBe("bigint");
        }
      } finally {
        await adapter.shutdown();
      }
    },
  );
});
