import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DESKTOP_CUA_TRAY_TEMPLATE_PNG_DATA_URL,
  createDesktopCuaDisclosureController,
  type DesktopCuaDisclosurePlatform,
  type DesktopCuaHudAction,
  type DesktopCuaHudRenderPayload,
  type DesktopCuaOverlayRenderPayload,
  type DesktopCuaTrayRenderPayload,
} from "./DesktopCuaDisclosure.ts";
import type {
  DesktopCuaDisclosureBounds,
  DesktopCuaDisclosureState,
  DesktopCuaHost,
  DesktopCuaWindowLocation,
} from "./DesktopCuaHost.ts";
import type { DesktopCuaOutlineLook, DesktopCuaWindowFrame } from "./DesktopCuaWindowWatch.ts";

function createFakeDisclosureHost(initial?: Partial<DesktopCuaDisclosureState>) {
  let state: DesktopCuaDisclosureState = {
    phase: "idle",
    active: false,
    controlGeneration: 1,
    sensitiveReasons: [],
    updatedAtMs: 1_000,
    ...initial,
  };
  const listeners = new Set<(next: DesktopCuaDisclosureState) => void>();
  const takeoverCalls: Array<{
    readonly reason?: string | undefined;
    readonly sensitive?: boolean | undefined;
  }> = [];
  const endLeaseCalls: Array<string | undefined> = [];
  const targetActiveCalls: Array<boolean> = [];
  let location: DesktopCuaWindowLocation = { status: "unknown" };

  const emit = (next: DesktopCuaDisclosureState) => {
    state = next;
    for (const listener of Array.from(listeners)) {
      listener(state);
    }
  };

  const host = {
    get disposed() {
      return false;
    },
    get pausedForHumanTakeover() {
      return state.phase === "paused_human" || state.phase === "paused_sensitive";
    },
    getControlGeneration: () => state.controlGeneration,
    getDisclosureState: () => state,
    subscribeDisclosure: (listener: (next: DesktopCuaDisclosureState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    interruptForHumanTakeover: (opts?: {
      readonly reason?: string | undefined;
      readonly sensitive?: boolean | undefined;
    }) => {
      takeoverCalls.push(opts ?? {});
      const nextGen = state.controlGeneration + 1;
      emit({
        ...state,
        phase: opts?.sensitive === true ? "paused_sensitive" : "paused_human",
        active: false,
        cursor: undefined,
        controlGeneration: nextGen,
        lastReason: opts?.reason ?? "human_takeover",
        updatedAtMs: state.updatedAtMs + 1,
      });
      return {
        controlGeneration: nextGen,
        paused: true as const,
        cancelledRequests: 0,
        reason: opts?.reason ?? "human_takeover",
      };
    },
    endLease: (reason?: string) => {
      endLeaseCalls.push(reason);
      emit({
        phase: "stopped",
        active: false,
        controlGeneration: state.controlGeneration,
        sensitiveReasons: state.sensitiveReasons,
        lastReason: reason ?? "lease_ended",
        updatedAtMs: state.updatedAtMs + 1,
      });
      return state;
    },
    locateWindow: async () => location,
    setDisclosureTargetActive: (active: boolean) => {
      targetActiveCalls.push(active);
    },
  } as unknown as DesktopCuaHost;

  return {
    host,
    emit,
    setLocation: (next: DesktopCuaWindowLocation) => {
      location = next;
    },
    takeoverCalls,
    endLeaseCalls,
    targetActiveCalls,
    listenerCount: () => listeners.size,
  };
}

function createMockDisclosurePlatform() {
  let hudCreated = 0;
  let hudVisible = false;
  let hudDestroyed = 0;
  let lastHudPayload: DesktopCuaHudRenderPayload | undefined;
  let lastHudTargetBounds: DesktopCuaDisclosureBounds | undefined;
  let hudActionHandler: ((action: DesktopCuaHudAction) => void) | undefined;

  let overlayCreated = 0;
  let overlayVisible = false;
  let overlayDestroyed = 0;
  let lastOverlayPayload: DesktopCuaOverlayRenderPayload | undefined;

  let trayCreated = 0;
  let trayActive = false;
  let trayDestroyed = 0;
  let lastTrayPayload: DesktopCuaTrayRenderPayload | undefined;
  let trayActionHandler: ((action: DesktopCuaHudAction) => void) | undefined;

  const platform: DesktopCuaDisclosurePlatform = {
    createHud: (onAction) => {
      hudCreated += 1;
      hudActionHandler = onAction;
      return {
        update: (payload, targetBounds) => {
          hudVisible = true;
          lastHudPayload = payload;
          lastHudTargetBounds = targetBounds;
        },
        hide: () => {
          hudVisible = false;
        },
        destroy: () => {
          hudVisible = false;
          hudDestroyed += 1;
        },
      };
    },
    createOverlay: () => {
      overlayCreated += 1;
      return {
        update: (payload) => {
          overlayVisible = true;
          lastOverlayPayload = payload;
        },
        hide: () => {
          overlayVisible = false;
        },
        destroy: () => {
          overlayVisible = false;
          overlayDestroyed += 1;
        },
      };
    },
    createTray: (onAction) => {
      trayCreated += 1;
      trayActive = true;
      trayActionHandler = onAction;
      return {
        update: (payload) => {
          lastTrayPayload = payload;
        },
        destroy: () => {
          trayActive = false;
          trayDestroyed += 1;
        },
      };
    },
  };

  return {
    platform,
    snapshot: () => ({
      hudCreated,
      hudVisible,
      hudDestroyed,
      lastHudPayload,
      lastHudTargetBounds,
      overlayCreated,
      overlayVisible,
      overlayDestroyed,
      lastOverlayPayload,
      trayCreated,
      trayActive,
      trayDestroyed,
      lastTrayPayload,
    }),
    triggerHudAction: (action: DesktopCuaHudAction) => hudActionHandler?.(action),
    triggerTrayAction: (action: DesktopCuaHudAction) => trayActionHandler?.(action),
  };
}

describe("DesktopCuaDisclosure", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("embeds a valid 16x16 RGBA PNG template icon data URL for the menu-bar tray", () => {
    expect(DESKTOP_CUA_TRAY_TEMPLATE_PNG_DATA_URL.startsWith("data:image/png;base64,")).toBe(true);
    const bytes = Buffer.from(
      DESKTOP_CUA_TRAY_TEMPLATE_PNG_DATA_URL.slice("data:image/png;base64,".length),
      "base64",
    );
    // PNG magic header + IHDR width/height (16x16, 8-bit RGBA).
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(bytes.readUInt32BE(16)).toBe(16);
    expect(bytes.readUInt32BE(20)).toBe(16);
    expect(bytes[24]).toBe(8);
    expect(bytes[25]).toBe(6);
  });

  it("creates zero chrome while idle and drives HUD, border/cursor overlay, and dynamic tray across lease phases", () => {
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
    });

    // Zero chrome on initial idle state.
    expect(mock.snapshot()).toMatchObject({
      hudCreated: 0,
      hudVisible: false,
      overlayCreated: 0,
      overlayVisible: false,
      trayCreated: 0,
      trayActive: false,
    });

    const calcBounds = { x: 100, y: 80, width: 400, height: 500 };

    // 1. Reading controls -> HUD + border in the agent's color + live Tray.
    fakeHost.emit({
      phase: "reading_controls",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        windowTitle: "Calculator",
        bounds: calcBounds,
      },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 1_001,
    });

    expect(mock.snapshot()).toMatchObject({
      hudCreated: 1,
      hudVisible: true,
      lastHudPayload: {
        phase: "reading_controls",
        label: "Reading controls",
        target: "Calculator",
        pulsing: true,
        canTakeOver: true,
        canStop: true,
      },
      overlayCreated: 1,
      overlayVisible: true,
      lastOverlayPayload: {
        bounds: calcBounds,
        color: [59, 130, 246],
      },
      trayCreated: 1,
      trayActive: true,
      lastTrayPayload: {
        phase: "reading_controls",
        label: "Reading controls",
        target: "Calculator",
        tooltip: "KMCode CUA: Reading controls: Calculator",
        canTakeOver: true,
      },
    });

    // 2. Seeing -> exact phase label and tray tooltip.
    fakeHost.emit({
      phase: "seeing",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        windowTitle: "Calculator",
        bounds: calcBounds,
      },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 1_002,
    });

    expect(mock.snapshot().lastHudPayload?.label).toBe("Seeing");
    expect(mock.snapshot().lastTrayPayload?.tooltip).toBe("KMCode CUA: Seeing Calculator");

    // 3. Acting -> software cursor positioned relative to the window.
    fakeHost.emit({
      phase: "acting",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        windowTitle: "Calculator",
        bounds: calcBounds,
      },
      cursor: { x: 250, y: 310, kind: "click", timestampMs: 1_003 },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 1_003,
    });

    expect(mock.snapshot().lastHudPayload?.label).toBe("Acting");
    expect(mock.snapshot().lastOverlayPayload).toMatchObject({
      color: [59, 130, 246],
      cursor: {
        x: 250 - 100,
        y: 310 - 80,
        kind: "click",
        timestampMs: 1_003,
      },
    });

    // 4. Paused (Sensitive) -> border & cursor immediately hidden, window title omitted from chrome.
    fakeHost.emit({
      phase: "paused_sensitive",
      active: false,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "1Password",
        windowTitle: "Secret Vault Item",
        bounds: calcBounds,
      },
      controlGeneration: 2,
      sensitiveReasons: ["password_field"],
      updatedAtMs: 1_004,
    });

    expect(mock.snapshot()).toMatchObject({
      hudVisible: true,
      overlayVisible: false,
      trayActive: true,
      lastHudPayload: {
        phase: "paused_sensitive",
        label: "Paused (Sensitive)",
        pulsing: false,
        canTakeOver: false,
        canStop: true,
      },
      lastTrayPayload: {
        phase: "paused_sensitive",
        label: "Paused (Sensitive)",
        tooltip: "KMCode CUA: Paused (Sensitive)",
        canTakeOver: false,
      },
    });
    expect(mock.snapshot().lastHudPayload?.target).toBeUndefined();
    expect(mock.snapshot().lastTrayPayload?.target).toBeUndefined();

    // 5. Paused — Human control -> amber border without software cursor, HUD visible.
    fakeHost.emit({
      phase: "paused_human",
      active: false,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        windowTitle: "Calculator",
        bounds: calcBounds,
      },
      controlGeneration: 3,
      sensitiveReasons: [],
      updatedAtMs: 1_005,
    });

    expect(mock.snapshot()).toMatchObject({
      hudVisible: true,
      overlayVisible: true,
      trayActive: true,
      lastHudPayload: {
        phase: "paused_human",
        label: "Paused: Human control",
        canTakeOver: false,
      },
      lastOverlayPayload: {
        color: [245, 158, 11],
      },
    });
    expect(mock.snapshot().lastOverlayPayload?.cursor).toBeUndefined();

    // 6. Stopped -> HUD hidden, overlay hidden, Tray destroyed immediately (zero lingering chrome).
    fakeHost.emit({
      phase: "stopped",
      active: false,
      controlGeneration: 3,
      sensitiveReasons: [],
      lastReason: "lease_ended",
      updatedAtMs: 1_006,
    });

    expect(mock.snapshot()).toMatchObject({
      hudVisible: false,
      overlayVisible: false,
      trayActive: false,
      trayDestroyed: 1,
    });

    // 7. Subsequent lease re-creates the dynamic Tray cleanly and disposes everything on dispose().
    fakeHost.emit({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101", appName: "Notes", bounds: calcBounds },
      controlGeneration: 4,
      sensitiveReasons: [],
      updatedAtMs: 1_007,
    });
    expect(mock.snapshot().trayCreated).toBe(2);
    expect(mock.snapshot().trayActive).toBe(true);

    controller.dispose();
    expect(fakeHost.listenerCount()).toBe(0);
    expect(mock.snapshot()).toMatchObject({
      hudVisible: false,
      hudDestroyed: 1,
      overlayVisible: false,
      overlayDestroyed: 1,
      trayActive: false,
      trayDestroyed: 2,
    });
  });

  it("without a native tracker, hides the outline while its window moves or is off screen", async () => {
    vi.useFakeTimers();
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
    });
    const tick = () => vi.advanceTimersByTimeAsync(250);
    const bounds = { x: 100, y: 80, width: 400, height: 500 };
    const movedBounds = { ...bounds, x: 300 };

    fakeHost.emit({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101", appName: "Calculator", bounds },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 1_001,
    });
    expect(mock.snapshot()).toMatchObject({
      overlayVisible: true,
      lastOverlayPayload: { windowId: "101" },
    });

    // A window the list never showed has not closed.
    fakeHost.setLocation({ status: "missing" });
    await tick();
    expect(mock.snapshot().overlayVisible).toBe(true);

    fakeHost.setLocation({ status: "found", bounds: movedBounds, onScreen: true });
    await tick();
    expect(mock.snapshot().overlayVisible).toBe(false);
    await tick();
    expect(mock.snapshot()).toMatchObject({
      overlayVisible: true,
      lastOverlayPayload: { bounds: movedBounds },
    });

    fakeHost.setLocation({ status: "found", bounds: movedBounds, onScreen: false });
    await tick();
    expect(mock.snapshot()).toMatchObject({ overlayVisible: false, hudVisible: true });
    fakeHost.setLocation({ status: "found", bounds: movedBounds, onScreen: true });
    await tick();
    expect(mock.snapshot().overlayVisible).toBe(true);

    fakeHost.setLocation({ status: "missing" });
    await tick();
    expect(fakeHost.endLeaseCalls).toEqual(["target_closed"]);
    expect(vi.getTimerCount()).toBe(0);
    expect(mock.snapshot()).toMatchObject({ overlayVisible: false, hudVisible: false });
    controller.dispose();
  });

  it("gives agents working at the same time their own outline and color", () => {
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const watches = new Map<
      string,
      {
        readonly onFrame: (frame: DesktopCuaWindowFrame | undefined) => void;
        look?: DesktopCuaOutlineLook;
        stopped: boolean;
      }
    >();
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
      watchWindow: (target, onFrame) => {
        const watch: NonNullable<ReturnType<typeof watches.get>> = { onFrame, stopped: false };
        watches.set(target.windowId, watch);
        return {
          stop: () => {
            watch.stopped = true;
          },
          draw: (look) => {
            watch.look = look;
            return true;
          },
        };
      },
    });
    const bounds = { x: 100, y: 80, width: 400, height: 500 };
    const first = { pid: 1, windowId: "101", threadId: "thread-a", bounds };
    const second = { pid: 2, windowId: "202", threadId: "thread-b", bounds };
    const cursor = { x: 150, y: 90, kind: "click", timestampMs: 1_002 } as const;
    const state: DesktopCuaDisclosureState = {
      phase: "acting",
      active: true,
      target: first,
      cursor,
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 1_001,
    };
    const blue = [59, 130, 246];
    const pink = [236, 72, 153];

    fakeHost.emit(state);
    fakeHost.emit({
      ...state,
      target: second,
      cursor: undefined,
      others: [{ target: first, cursor }],
    });
    expect(watches.get("101")).toMatchObject({
      stopped: false,
      look: { color: blue, cursor: { x: 50, y: 10 } },
    });
    expect(watches.get("202")!.look).toEqual({ color: pink });

    // Only the current agent's window decides where the HUD and Escape apply.
    watches.get("101")!.onFrame({ bounds, onScreen: true, active: true });
    expect(fakeHost.targetActiveCalls).toEqual([]);
    expect(mock.snapshot().hudVisible).toBe(false);

    // Pausing the second agent leaves it alone in amber, and its color comes back.
    fakeHost.emit({ ...state, phase: "paused_human", target: second, cursor: undefined });
    expect(watches.get("101")!.stopped).toBe(true);
    expect(watches.get("202")!.look).toEqual({ color: [245, 158, 11] });
    fakeHost.emit({ ...state, target: second, cursor: undefined });
    expect(watches.get("202")!.look).toEqual({ color: pink });
    controller.dispose();
    expect(watches.get("202")!.stopped).toBe(true);
  });

  it("lets the watch draw the outline and keeps the HUD and Escape out of the user's other apps", () => {
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const watches: Array<{
      readonly onFrame: (frame: DesktopCuaWindowFrame | undefined) => void;
      readonly looks: Array<DesktopCuaOutlineLook>;
      canDraw: boolean;
      stopped: boolean;
    }> = [];
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
      watchWindow: (_target, onFrame) => {
        const watch = {
          onFrame,
          looks: new Array<DesktopCuaOutlineLook>(),
          canDraw: true,
          stopped: false,
        };
        watches.push(watch);
        return {
          stop: () => {
            watch.stopped = true;
          },
          draw: (look) => {
            if (watch.canDraw) watch.looks.push(look);
            return watch.canDraw;
          },
        };
      },
    });
    const observed = { x: 100, y: 80, width: 400, height: 500 };
    const state: DesktopCuaDisclosureState = {
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101", appName: "Calculator", bounds: observed },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 1_001,
    };

    fakeHost.emit(state);
    expect(watches[0]!.looks).toHaveLength(1);
    expect(mock.snapshot()).toMatchObject({ hudVisible: false, trayActive: true });

    const moved = { ...observed, x: 300.4 };
    watches[0]!.onFrame({ bounds: moved, onScreen: true, active: false });
    // The host still has the bounds from its last observation, which also placed the cursor.
    fakeHost.emit({
      ...state,
      phase: "acting",
      cursor: { x: 150, y: 90, kind: "click", timestampMs: 1_002 },
    });
    expect(watches).toHaveLength(1);
    expect(watches[0]!.looks.at(-1)).toMatchObject({
      color: [59, 130, 246],
      cursor: { x: 50, y: 10, kind: "click" },
    });
    expect(mock.snapshot()).toMatchObject({ overlayCreated: 0, hudVisible: false });

    watches[0]!.onFrame({ bounds: moved, onScreen: true, active: true });
    expect(mock.snapshot().hudVisible).toBe(true);
    expect(fakeHost.targetActiveCalls).toEqual([false, true]);

    watches[0]!.canDraw = false;
    watches[0]!.onFrame({ bounds: moved, onScreen: true, active: true });
    expect(mock.snapshot()).toMatchObject({
      overlayVisible: true,
      lastOverlayPayload: { bounds: { ...observed, x: 300 } },
    });

    fakeHost.emit({ ...state, target: { pid: 4001, windowId: "102", bounds: observed } });
    expect(watches.map((watch) => watch.stopped)).toEqual([true, false]);
    expect(mock.snapshot().overlayVisible).toBe(false);

    watches[0]!.onFrame(undefined);
    expect(fakeHost.endLeaseCalls).toEqual([]);
    watches[1]!.onFrame(undefined);
    expect(fakeHost.endLeaseCalls).toEqual(["target_closed"]);
    expect(watches[1]!.stopped).toBe(true);
    controller.dispose();
  });

  it("wires HUD Take over and Stop buttons and Tray actions to DesktopCuaHost", () => {
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
    });

    fakeHost.emit({
      phase: "acting",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        bounds: { x: 10, y: 20, width: 300, height: 400 },
      },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 2_000,
    });

    mock.triggerHudAction("takeover");
    expect(fakeHost.takeoverCalls).toEqual([{ reason: "hud_takeover" }]);
    expect(fakeHost.host.getDisclosureState().phase).toBe("paused_human");
    expect(mock.snapshot().hudVisible).toBe(true);

    mock.triggerHudAction("stop");
    expect(fakeHost.takeoverCalls).toEqual([{ reason: "hud_takeover" }, { reason: "hud_stop" }]);
    expect(fakeHost.endLeaseCalls).toEqual(["hud_stop"]);
    expect(mock.snapshot().hudVisible).toBe(false);
    expect(mock.snapshot().overlayVisible).toBe(false);
    expect(mock.snapshot().trayActive).toBe(false);

    // Re-enter active lease and verify Tray actions.
    fakeHost.emit({
      phase: "seeing",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        bounds: { x: 10, y: 20, width: 300, height: 400 },
      },
      controlGeneration: 4,
      sensitiveReasons: [],
      updatedAtMs: 2_010,
    });

    mock.triggerTrayAction("takeover");
    expect(fakeHost.takeoverCalls.at(-1)).toEqual({ reason: "tray_takeover" });

    mock.triggerTrayAction("stop");
    expect(fakeHost.takeoverCalls.at(-1)).toEqual({ reason: "tray_stop" });
    expect(fakeHost.endLeaseCalls.at(-1)).toBe("tray_stop");
    expect(mock.snapshot().trayActive).toBe(false);

    controller.dispose();
  });

  it("supports optional stoppedHoldMs to briefly display Stopped on HUD while destroying tray/overlay immediately", () => {
    vi.useFakeTimers();
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
      stoppedHoldMs: 500,
    });

    fakeHost.emit({
      phase: "seeing",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        bounds: { x: 0, y: 0, width: 300, height: 400 },
      },
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 3_000,
    });

    fakeHost.emit({
      phase: "stopped",
      active: false,
      controlGeneration: 1,
      sensitiveReasons: [],
      updatedAtMs: 3_001,
    });

    expect(mock.snapshot().overlayVisible).toBe(false);
    expect(mock.snapshot().trayActive).toBe(false);
    expect(mock.snapshot().hudVisible).toBe(true);
    expect(mock.snapshot().lastHudPayload).toMatchObject({
      phase: "stopped",
      label: "Stopped",
      canTakeOver: false,
      canStop: false,
    });

    vi.advanceTimersByTime(500);
    expect(mock.snapshot().hudVisible).toBe(false);

    controller.dispose();
  });

  it("does not show a phantom HUD or tray when paused_sensitive fires from idle with no active lease (e.g. screen lock)", () => {
    const fakeHost = createFakeDisclosureHost();
    const mock = createMockDisclosurePlatform();
    const controller = createDesktopCuaDisclosureController(fakeHost.host, {
      platform: mock.platform,
    });

    // Lock-screen / suspend while idle -> zero HUD, overlay, or tray chrome created.
    fakeHost.emit({
      phase: "paused_sensitive",
      active: false,
      controlGeneration: 2,
      sensitiveReasons: ["human_takeover"],
      lastReason: "lock-screen",
      updatedAtMs: 4_000,
    });

    expect(mock.snapshot()).toMatchObject({
      hudCreated: 0,
      hudVisible: false,
      overlayCreated: 0,
      overlayVisible: false,
      trayCreated: 0,
      trayActive: false,
    });

    // Once a real lease starts, pausing for sensitive/lock-screen DOES disclose cleanly.
    fakeHost.emit({
      phase: "acting",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        bounds: { x: 0, y: 0, width: 300, height: 400 },
      },
      controlGeneration: 3,
      sensitiveReasons: [],
      updatedAtMs: 4_001,
    });
    expect(mock.snapshot().hudVisible).toBe(true);
    expect(mock.snapshot().overlayVisible).toBe(true);

    fakeHost.emit({
      phase: "paused_sensitive",
      active: false,
      controlGeneration: 4,
      sensitiveReasons: ["human_takeover"],
      lastReason: "lock-screen",
      updatedAtMs: 4_002,
    });
    expect(mock.snapshot().hudVisible).toBe(true);
    expect(mock.snapshot().overlayVisible).toBe(false);
    expect(mock.snapshot().lastHudPayload?.label).toBe("Paused (Sensitive)");

    // After stopping the lease, a later idle screen lock again produces zero phantom HUD.
    fakeHost.emit({
      phase: "stopped",
      active: false,
      controlGeneration: 4,
      sensitiveReasons: [],
      lastReason: "lease_ended",
      updatedAtMs: 4_003,
    });
    expect(mock.snapshot().hudVisible).toBe(false);

    fakeHost.emit({
      phase: "paused_sensitive",
      active: false,
      controlGeneration: 5,
      sensitiveReasons: ["human_takeover"],
      lastReason: "suspend",
      updatedAtMs: 4_004,
    });
    expect(mock.snapshot().hudVisible).toBe(false);
    expect(mock.snapshot().trayActive).toBe(false);

    controller.dispose();
  });
});
