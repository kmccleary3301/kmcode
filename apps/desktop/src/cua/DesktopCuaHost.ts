// oxlint-disable effecttsgo/node-builtin-import -- Desktop main-process facade resolves worker entry paths outside Effect.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  refusedOutcome,
  transformCoordinatePoint,
  unknownOutcome,
  type CuaActionOutcome,
  type CuaCoordinateSpace,
  type CuaCoordinateUnit,
  type CuaPoint,
  type CuaTargetRef,
  type EgressStateSnapshot,
} from "@kmcode/cua-core/contract";
import type {
  CuaDriverActionResult,
  CuaDriverAppInfo,
  CuaDriverToolResult,
  CuaDriverWindowBounds,
  DesktopLaunch,
  DesktopLaunchedApp,
  DesktopScroll,
} from "@kmcode/cua-core/desktop";

import {
  startDesktopCuaProcess,
  type DesktopCuaAvailabilityStatus,
  type DesktopCuaClickParams,
  type DesktopCuaHealthResult,
  type DesktopCuaMethod,
  type DesktopCuaMissingPermission,
  type DesktopCuaParamsMap,
  type DesktopCuaProcess,
  type DesktopCuaProcessResult,
  type DesktopCuaResultMap,
  type DesktopCuaSensitiveLockResult,
  type DesktopCuaWindowInfo,
  type DesktopCuaWindowObservation,
} from "./DesktopCuaProcess.ts";
import type { DesktopCuaWindowHolder } from "./MacosCoveredWindow.ts";

export type DesktopCuaWindowIdInput = string | number | bigint;

export interface DesktopCuaCallOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface DesktopCuaListWindowsOptions extends DesktopCuaCallOptions {
  readonly pid?: number | undefined;
}

export interface DesktopCuaObserveWindowOptions extends DesktopCuaCallOptions {
  readonly includeAccessibilityTree?: boolean | undefined;
  readonly includeScreenshot?: boolean | undefined;
  /** The thread whose agent is looking. */
  readonly threadId?: string | undefined;
}

export type DesktopCuaHostClickInput =
  | {
      readonly targetRef: CuaTargetRef;
      readonly point?: undefined;
      readonly deliveryMode?: "background" | "foreground" | undefined;
      readonly verifyLiveState?: boolean | undefined;
    }
  | {
      readonly targetRef: CuaTargetRef;
      readonly point: CuaPoint;
      readonly unit?: CuaCoordinateUnit | undefined;
      readonly deliveryMode?: "background" | "foreground" | undefined;
    };

export interface DesktopCuaTypeTextOptions extends DesktopCuaCallOptions {
  readonly isSecret?: boolean | undefined;
}

export interface DesktopCuaPressKeyOptions extends DesktopCuaCallOptions {
  readonly modifiers?: ReadonlyArray<string> | undefined;
}

export interface DesktopCuaInvokeMenuOptions extends DesktopCuaCallOptions {
  readonly deliveryMode?: "background" | "foreground" | undefined;
}

export interface DesktopCuaLaunchAppOptions extends DesktopCuaCallOptions {
  /** Foreground puts the app in front of the user. Background leaves it behind their windows. */
  readonly deliveryMode?: "background" | "foreground" | undefined;
}

export interface DesktopCuaPermissionsSnapshot {
  readonly accessibility: boolean | null;
  readonly screenRecording: boolean | null;
  readonly secureEventInputEnabled?: boolean | undefined;
  readonly x11: boolean | null;
  readonly wayland: boolean | null;
  readonly atspi: boolean | null;
}

export interface DesktopCuaPreflightResult {
  readonly platform: NodeJS.Platform;
  readonly status: DesktopCuaAvailabilityStatus;
  readonly available: boolean;
  readonly workerAlive: boolean;
  readonly pausedForHumanTakeover: boolean;
  readonly controlGeneration: number;
  readonly permissions: DesktopCuaPermissionsSnapshot;
  readonly responsibleIdentity?:
    | {
        readonly bundleId?: string | undefined;
        readonly executable?: string | undefined;
        readonly pid?: number | undefined;
      }
    | undefined;
  readonly missingPermissions: ReadonlyArray<DesktopCuaMissingPermission>;
  readonly driverSpecifier?: string | undefined;
  readonly message?: string | undefined;
  readonly rawText?: string | undefined;
}

export interface HumanTakeoverReceipt {
  readonly controlGeneration: number;
  readonly paused: true;
  readonly cancelledRequests: number;
  readonly reason: string;
}

export interface HumanTakeoverResumeReceipt {
  readonly controlGeneration: number;
  readonly paused: boolean;
}

/** What ended a pause. Pauses it does not end stay. */
export interface DesktopCuaPauseEnd {
  /** Ends the pause that `interruptForHumanTakeover` began with this reason. */
  readonly reason?: string | undefined;
  /** Ends what the user stopped before they wrote this message. */
  readonly messageSentAtMs?: number | undefined;
}

/** These end with an agent's release, the unlock, or the wake, not with the user's next message. */
const PAUSES_A_MESSAGE_KEEPS: ReadonlySet<string> = new Set([
  "human_takeover",
  "lock-screen",
  "suspend",
]);

export type DesktopCuaDisclosurePhase =
  | "idle"
  | "reading_controls"
  | "seeing"
  | "acting"
  | "paused_human"
  | "paused_sensitive"
  | "stopped";

export interface DesktopCuaDisclosureBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type DesktopCuaWindowLocation =
  | {
      readonly status: "found";
      readonly bounds: DesktopCuaDisclosureBounds;
      readonly onScreen: boolean;
    }
  | { readonly status: "missing" | "unknown" };

export interface DesktopCuaDisclosureTarget {
  readonly pid: number;
  readonly windowId: string;
  readonly appName?: string | undefined;
  readonly windowTitle?: string | undefined;
  readonly bounds?: DesktopCuaDisclosureBounds | undefined;
  /** The thread whose agent last observed the window. */
  readonly threadId?: string | undefined;
}

export interface DesktopCuaAgentWindow {
  readonly target: DesktopCuaDisclosureTarget;
  /** Where the agent last acted in the window. */
  readonly cursor?: DesktopCuaCursorEvent | undefined;
}

export interface DesktopCuaCursorEvent {
  readonly x: number;
  readonly y: number;
  readonly kind: "move" | "click" | "type" | "key" | "menu";
  readonly timestampMs: number;
}

export interface DesktopCuaDisclosureState {
  readonly phase: DesktopCuaDisclosurePhase;
  readonly active: boolean;
  readonly target?: DesktopCuaDisclosureTarget | undefined;
  readonly cursor?: DesktopCuaCursorEvent | undefined;
  /** Windows that other threads' agents are still using, the most recent last. */
  readonly others?: ReadonlyArray<DesktopCuaAgentWindow> | undefined;
  readonly controlGeneration: number;
  readonly sensitiveReasons: ReadonlyArray<string>;
  readonly lastReason?: string | undefined;
  readonly updatedAtMs: number;
}

export interface DesktopCuaGlobalShortcutAdapter {
  readonly register: (accelerator: string, callback: () => void) => boolean;
  readonly unregister: (accelerator: string) => void;
}

export interface DesktopCuaHostOptions {
  readonly workerPath?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly readyTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly disposeGraceMs?: number | undefined;
  readonly killTimeoutMs?: number | undefined;
  readonly workerEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly excludePids?: ReadonlyArray<number> | undefined;
  readonly excludeBundleIds?: ReadonlyArray<string> | undefined;
  readonly globalShortcut?: DesktopCuaGlobalShortcutAdapter | undefined;
  /** Keeps the windows that agents use awake while others cover them. */
  readonly windowHolder?: DesktopCuaWindowHolder | undefined;
  readonly now?: (() => number) | undefined;
  readonly resolveDisplayScale?:
    | ((bounds: CuaDriverWindowBounds) => number | undefined)
    | undefined;
  readonly probeHostPermissions?: (() => Partial<DesktopCuaPermissionsSnapshot>) | undefined;
  readonly registerQuitHook?: ((cleanup: () => void) => (() => void) | void) | undefined;
}

export interface DesktopCuaHost {
  readonly workerAlive: boolean;
  readonly workerPid: number | undefined;
  readonly disposed: boolean;
  readonly pausedForHumanTakeover: boolean;
  readonly getControlGeneration: () => number;
  readonly getDisclosureState: () => DesktopCuaDisclosureState;
  readonly subscribeDisclosure: (
    listener: (state: DesktopCuaDisclosureState) => void,
  ) => () => void;
  /** Ends one thread's use of its window, or everyone's without a thread. */
  readonly endLease: (reason?: string, threadId?: string) => DesktopCuaDisclosureState;
  /** Finds a window in the OS window list, in the same logical units as observations. */
  readonly locateWindow: (pid: number, windowId: string) => Promise<DesktopCuaWindowLocation>;
  /** Escape only interrupts the agent while the user is in the app it controls. */
  readonly setDisclosureTargetActive: (active: boolean) => void;
  readonly preflight: (options?: DesktopCuaCallOptions) => Promise<DesktopCuaPreflightResult>;
  readonly health: (options?: DesktopCuaCallOptions) => Promise<DesktopCuaHealthResult>;
  readonly listApps: (
    options?: DesktopCuaCallOptions,
  ) => Promise<CuaActionOutcome<ReadonlyArray<CuaDriverAppInfo>>>;
  readonly listWindows: (
    options?: DesktopCuaListWindowsOptions,
  ) => Promise<CuaActionOutcome<ReadonlyArray<DesktopCuaWindowInfo>>>;
  readonly observeWindow: (
    pid: number,
    windowId: DesktopCuaWindowIdInput,
    options?: DesktopCuaObserveWindowOptions,
  ) => Promise<CuaActionOutcome<DesktopCuaWindowObservation>>;
  readonly click: (
    input: DesktopCuaHostClickInput,
    options?: DesktopCuaCallOptions,
  ) => Promise<CuaActionOutcome<CuaDriverActionResult>>;
  readonly typeText: (
    targetRef: CuaTargetRef,
    text: string,
    options?: DesktopCuaTypeTextOptions,
  ) => Promise<CuaActionOutcome<CuaDriverToolResult>>;
  readonly pressKey: (
    targetRef: CuaTargetRef,
    key: string,
    options?: DesktopCuaPressKeyOptions,
  ) => Promise<CuaActionOutcome<CuaDriverToolResult>>;
  readonly scroll: (
    targetRef: CuaTargetRef,
    scroll: DesktopScroll,
    options?: DesktopCuaCallOptions,
  ) => Promise<CuaActionOutcome<CuaDriverToolResult>>;
  readonly launchApp: (
    targetRef: CuaTargetRef,
    launch: DesktopLaunch,
    options?: DesktopCuaLaunchAppOptions,
  ) => Promise<CuaActionOutcome<DesktopLaunchedApp>>;
  readonly invokeMenu: (
    targetRef: CuaTargetRef,
    path: ReadonlyArray<string>,
    options?: DesktopCuaInvokeMenuOptions,
  ) => Promise<CuaActionOutcome<CuaDriverToolResult>>;
  readonly setSensitiveLock: (reason?: string) => Promise<DesktopCuaSensitiveLockResult>;
  readonly clearSensitiveLock: (reason?: string) => Promise<DesktopCuaSensitiveLockResult>;
  readonly interruptForHumanTakeover: (options?: {
    readonly reason?: string | undefined;
    readonly sensitive?: boolean | undefined;
  }) => HumanTakeoverReceipt;
  /** Ends every pause, or only those that `ended` covers. */
  readonly resumeAfterHumanTakeover: (
    ended?: DesktopCuaPauseEnd,
  ) => Promise<HumanTakeoverResumeReceipt>;
  readonly dispose: () => Promise<void>;
}

interface TrackedInFlightOp {
  readonly requestId: string;
  readonly process: DesktopCuaProcess;
  readonly isMutation: boolean;
  readonly startGeneration: number;
  interruptedByTakeover: boolean;
  takeoverReason: string | undefined;
}

function resolveDefaultWorkerPath(): string {
  const baseDir = typeof __dirname === "string" ? __dirname : import.meta.dirname;
  const bundledInCua = NodePath.join(baseDir, "cua", "DesktopCuaWorker.cjs");
  if (NodeFS.existsSync(bundledInCua)) return bundledInCua;
  const siblingCjs = NodePath.join(baseDir, "DesktopCuaWorker.cjs");
  if (NodeFS.existsSync(siblingCjs)) return siblingCjs;
  return NodePath.join(baseDir, "DesktopCuaWorker.ts");
}

function resolveDefaultPlatform(): NodeJS.Platform {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Desktop host fallback when platform is not injected.
  return NodeOS.platform();
}

function normalizeWindowId(windowId: DesktopCuaWindowIdInput): string {
  return typeof windowId === "bigint" ? windowId.toString() : String(windowId);
}

function emptyPermissions(
  probe?: Partial<DesktopCuaPermissionsSnapshot>,
): DesktopCuaPermissionsSnapshot {
  return {
    accessibility: probe?.accessibility ?? null,
    screenRecording: probe?.screenRecording ?? null,
    ...(probe?.secureEventInputEnabled !== undefined
      ? { secureEventInputEnabled: probe.secureEventInputEnabled }
      : {}),
    x11: probe?.x11 ?? null,
    wayland: probe?.wayland ?? null,
    atspi: probe?.atspi ?? null,
  };
}

function computeMissingPermissions(
  platform: NodeJS.Platform,
  permissions: DesktopCuaPermissionsSnapshot,
): ReadonlyArray<DesktopCuaMissingPermission> {
  const missing: Array<DesktopCuaMissingPermission> = [];
  if (platform === "darwin") {
    if (permissions.accessibility === false) missing.push("accessibility");
    if (permissions.screenRecording === false) missing.push("screen_recording");
  } else if (platform === "linux") {
    if (permissions.atspi === false) missing.push("atspi");
  } else {
    if (permissions.accessibility === false) missing.push("accessibility");
    if (permissions.screenRecording === false) missing.push("screen_recording");
  }
  return missing;
}

const CUA_EXCLUDE_PIDS_ENV = "T3_CUA_EXCLUDE_PIDS";
const CUA_EXCLUDE_BUNDLE_IDS_ENV = "T3_CUA_EXCLUDE_BUNDLE_IDS";
const ESCAPE_ACCELERATOR = "Escape";
const ASLEEP_WARNING =
  "The app believes nobody can see this window, so it may have stopped updating it and this may be old. That happens when a window is minimized, hidden, or on another desktop.";

function isActiveControlPhase(phase: DesktopCuaDisclosurePhase): boolean {
  return phase === "reading_controls" || phase === "seeing" || phase === "acting";
}

function isEscapeKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return normalized === "escape" || normalized === "esc";
}

function parsePositivePidsCsv(raw: string | undefined): Array<number> {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  const parsed: Array<number> = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!/^\d+$/u.test(trimmed)) continue;
    const pid = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(pid) && pid > 0) parsed.push(pid);
  }
  return parsed;
}

function parseNonEmptyStringsCsv(raw: string | undefined): Array<string> {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function buildWorkerEnvWithCaptureFilter(
  options: DesktopCuaHostOptions | undefined,
): Record<string, string | undefined> {
  const baseEnv: Record<string, string | undefined> = { ...options?.workerEnv };

  const excludePids = new Set<number>([
    ...parsePositivePidsCsv(baseEnv[CUA_EXCLUDE_PIDS_ENV]),
    ...(Number.isSafeInteger(process.pid) && process.pid > 0 ? [process.pid] : []),
    ...(options?.excludePids ?? []).filter(
      (pid) => typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0,
    ),
  ]);
  if (excludePids.size > 0) {
    baseEnv[CUA_EXCLUDE_PIDS_ENV] = [...excludePids].join(",");
  }

  const excludeBundleIds = new Set<string>([
    ...parseNonEmptyStringsCsv(baseEnv[CUA_EXCLUDE_BUNDLE_IDS_ENV]),
    ...(options?.excludeBundleIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0),
  ]);
  if (excludeBundleIds.size > 0) {
    baseEnv[CUA_EXCLUDE_BUNDLE_IDS_ENV] = [...excludeBundleIds].join(",");
  }

  return baseEnv;
}

interface TrackedTargetDisclosureMeta {
  readonly target: DesktopCuaDisclosureTarget;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
  readonly elementFrames: ReadonlyMap<string, CuaDriverWindowBounds>;
}

/**
 * Normalizes Windows high-DPI logical (DIP) bounds and scale while keeping
 * physical `pixelWidth`/`pixelHeight` intact when the driver reports `scale = 1`.
 */
export function applyWindowsDisplayScaleToCoordinateSpace(
  space: CuaCoordinateSpace,
  displayScale: number | undefined,
  platform: NodeJS.Platform,
): CuaCoordinateSpace {
  if (
    platform !== "win32" ||
    displayScale === undefined ||
    !Number.isFinite(displayScale) ||
    displayScale <= 0 ||
    Math.abs(displayScale - 1) <= 0.01
  ) {
    return space;
  }
  if (
    Math.abs(space.scale - 1) > 0.01 ||
    Math.abs(space.pixelWidth - space.logicalWidth) > 1 ||
    Math.abs(space.pixelHeight - space.logicalHeight) > 1
  ) {
    return space;
  }
  return {
    ...space,
    scale: displayScale,
    logicalOriginX: Math.round(space.logicalOriginX / displayScale),
    logicalOriginY: Math.round(space.logicalOriginY / displayScale),
    logicalWidth: Number((space.pixelWidth / displayScale).toFixed(2)),
    logicalHeight: Number((space.pixelHeight / displayScale).toFixed(2)),
  };
}

function isSameWindow(a: DesktopCuaDisclosureTarget, b: DesktopCuaDisclosureTarget): boolean {
  return a.pid === b.pid && a.windowId === b.windowId;
}

function extractTargetBounds(
  coordinateSpace: CuaCoordinateSpace | undefined,
): DesktopCuaDisclosureTarget["bounds"] {
  if (
    coordinateSpace === undefined ||
    !Number.isFinite(coordinateSpace.logicalOriginX) ||
    !Number.isFinite(coordinateSpace.logicalOriginY) ||
    !Number.isFinite(coordinateSpace.logicalWidth) ||
    !Number.isFinite(coordinateSpace.logicalHeight) ||
    coordinateSpace.logicalWidth <= 0 ||
    coordinateSpace.logicalHeight <= 0
  ) {
    return undefined;
  }
  return {
    x: coordinateSpace.logicalOriginX,
    y: coordinateSpace.logicalOriginY,
    width: coordinateSpace.logicalWidth,
    height: coordinateSpace.logicalHeight,
  };
}

export function createDesktopCuaHost(options?: DesktopCuaHostOptions): DesktopCuaHost {
  const workerPath = options?.workerPath ?? resolveDefaultWorkerPath();
  const platform = options?.platform ?? resolveDefaultPlatform();
  // oxlint-disable-next-line effecttsgo/global-date -- Runs outside Effect; callers can inject options.now.
  const now = options?.now ?? (() => Date.now());
  const globalShortcut = options?.globalShortcut;

  let activeProcess: DesktopCuaProcess | undefined;
  let unsubscribeExit: (() => void) | undefined;
  let disposed = false;
  let disposePromise: Promise<void> | undefined;
  let controlGeneration = 1;
  let pausedForHumanTakeover = false;
  /** Every pause in force, by its reason, with when it began. */
  const pauses = new Map<string, number>();
  const sensitiveReasons = new Set<string>();
  const inFlightOps = new Set<TrackedInFlightOp>();

  let disclosurePhase: DesktopCuaDisclosurePhase = "idle";
  let disclosureTarget: DesktopCuaDisclosureTarget | undefined;
  let disclosureCursor: DesktopCuaCursorEvent | undefined;
  const otherAgents = new Map<string, DesktopCuaAgentWindow>();
  let disclosureLastReason: string | undefined;
  let disclosureUpdatedAtMs = now();
  const disclosureListeners = new Set<(state: DesktopCuaDisclosureState) => void>();
  const trackedTargets = new Map<string, TrackedTargetDisclosureMeta>();
  /** The thread each window is held awake for. */
  const heldWindows = new Map<string, string | undefined>();

  let disclosureTargetActive = true;
  let escapeShortcutRegistered = false;
  let agentEscapeInFlight = 0;

  const buildDisclosureState = (): DesktopCuaDisclosureState => ({
    phase: disclosurePhase,
    active: isActiveControlPhase(disclosurePhase),
    ...(disclosureTarget !== undefined ? { target: disclosureTarget } : {}),
    ...(disclosureCursor !== undefined ? { cursor: disclosureCursor } : {}),
    ...(otherAgents.size > 0 ? { others: [...otherAgents.values()] } : {}),
    controlGeneration,
    sensitiveReasons: [...sensitiveReasons],
    ...(disclosureLastReason !== undefined ? { lastReason: disclosureLastReason } : {}),
    updatedAtMs: disclosureUpdatedAtMs,
  });

  const shouldRegisterEscapeShortcut = (): boolean =>
    !disposed &&
    !pausedForHumanTakeover &&
    sensitiveReasons.size === 0 &&
    agentEscapeInFlight === 0 &&
    disclosureTargetActive &&
    isActiveControlPhase(disclosurePhase);

  const syncEscapeShortcut = () => {
    if (globalShortcut === undefined) return;
    const wantRegistered = shouldRegisterEscapeShortcut();
    if (wantRegistered && !escapeShortcutRegistered) {
      try {
        escapeShortcutRegistered = globalShortcut.register(ESCAPE_ACCELERATOR, onGlobalEscape);
      } catch {
        escapeShortcutRegistered = false;
      }
    } else if (!wantRegistered && escapeShortcutRegistered) {
      escapeShortcutRegistered = false;
      try {
        globalShortcut.unregister(ESCAPE_ACCELERATOR);
      } catch {
        // Best-effort unregister during teardown/pause.
      }
    }
  };

  /** Resolves to false if the window's app has stopped drawing it. */
  const holdWindow = async (windowId: string, threadId: string | undefined): Promise<boolean> => {
    if (options?.windowHolder === undefined) return true;
    const awake = heldWindows.has(windowId) || (await options.windowHolder.hold(windowId));
    if (awake) heldWindows.set(windowId, threadId);
    return awake;
  };

  const releaseUnusedWindows = () => {
    for (const [windowId, threadId] of heldWindows) {
      if (disclosureTarget !== undefined && disclosureTarget.threadId === threadId) continue;
      if (threadId !== undefined && otherAgents.has(threadId)) continue;
      heldWindows.delete(windowId);
      options?.windowHolder?.release(windowId);
    }
  };

  const emitDisclosure = (): DesktopCuaDisclosureState => {
    syncEscapeShortcut();
    releaseUnusedWindows();
    const snapshot = buildDisclosureState();
    for (const listener of Array.from(disclosureListeners)) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors so disclosure teardown & shortcut sync never break.
      }
    }
    return snapshot;
  };

  /** Makes a window the current one, keeping the last one if another thread's agent is using it. */
  const switchTarget = (next: DesktopCuaDisclosureTarget) => {
    const previous = disclosureTarget;
    if (previous === undefined || !isSameWindow(previous, next)) {
      const resumed = next.threadId === undefined ? undefined : otherAgents.get(next.threadId);
      if (previous?.threadId !== undefined && previous.threadId !== next.threadId) {
        otherAgents.set(previous.threadId, { target: previous, cursor: disclosureCursor });
      }
      disclosureCursor =
        resumed !== undefined && isSameWindow(resumed.target, next) ? resumed.cursor : undefined;
    }
    for (const [threadId, other] of otherAgents) {
      if (threadId === next.threadId || isSameWindow(other.target, next)) {
        otherAgents.delete(threadId);
      }
    }
    disclosureTarget = next;
  };

  const updateDisclosure = (patch: {
    readonly phase?: DesktopCuaDisclosurePhase | undefined;
    readonly target?: DesktopCuaDisclosureTarget | undefined;
    readonly setTarget?: boolean | undefined;
    readonly cursor?: DesktopCuaCursorEvent | undefined;
    readonly setCursor?: boolean | undefined;
    readonly lastReason?: string | undefined;
    readonly setLastReason?: boolean | undefined;
  }): DesktopCuaDisclosureState => {
    if (patch.phase !== undefined) disclosurePhase = patch.phase;
    if (patch.target !== undefined) switchTarget(patch.target);
    else if (patch.setTarget === true) disclosureTarget = undefined;
    if (patch.setCursor === true) disclosureCursor = patch.cursor;
    if (patch.setLastReason === true) disclosureLastReason = patch.lastReason;
    disclosureUpdatedAtMs = now();
    return emitDisclosure();
  };

  const endLease: DesktopCuaHost["endLease"] = (reason = "lease_ended", threadId) => {
    if (threadId === undefined) otherAgents.clear();
    else if (disclosureTarget?.threadId !== undefined && disclosureTarget.threadId !== threadId) {
      return otherAgents.delete(threadId) ? emitDisclosure() : buildDisclosureState();
    }
    disclosureTarget = undefined;
    disclosureCursor = undefined;
    const next = [...otherAgents.values()].at(-1);
    return updateDisclosure({
      phase: next === undefined ? "stopped" : "reading_controls",
      target: next?.target,
      lastReason: reason,
      setLastReason: true,
    });
  };

  const toLogicalWindowBounds = (bounds: CuaDriverWindowBounds): DesktopCuaDisclosureBounds => {
    const scale = platform === "win32" ? options?.resolveDisplayScale?.(bounds) : undefined;
    if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return bounds;
    return {
      x: Math.round(bounds.x / scale),
      y: Math.round(bounds.y / scale),
      width: Number((bounds.width / scale).toFixed(2)),
      height: Number((bounds.height / scale).toFixed(2)),
    };
  };

  const resolveCursorForTarget = (
    targetRef: CuaTargetRef,
    kind: DesktopCuaCursorEvent["kind"],
    pointOptions?: {
      readonly point?: CuaPoint | undefined;
      readonly unit?: CuaCoordinateUnit | undefined;
    },
  ): DesktopCuaCursorEvent | undefined => {
    const tracked = trackedTargets.get(targetRef.targetId);
    if (pointOptions?.point !== undefined) {
      const point = pointOptions.point;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
      const space = tracked?.coordinateSpace;
      const unit = pointOptions.unit ?? space?.unit ?? "pixel";
      if (unit === "logical") {
        return { x: point.x, y: point.y, kind, timestampMs: now() };
      }
      if (space !== undefined) {
        const transformed = transformCoordinatePoint(space, point, "pixel", "logical");
        if (!transformed.ok) return undefined;
        return {
          x: transformed.point.x,
          y: transformed.point.y,
          kind,
          timestampMs: now(),
        };
      }
      return { x: point.x, y: point.y, kind, timestampMs: now() };
    }

    if (targetRef.opaqueRef !== undefined && tracked !== undefined) {
      const frame = tracked.elementFrames.get(targetRef.opaqueRef);
      if (
        frame !== undefined &&
        Number.isFinite(frame.x) &&
        Number.isFinite(frame.y) &&
        Number.isFinite(frame.width) &&
        Number.isFinite(frame.height)
      ) {
        const space = tracked.coordinateSpace;
        const winScale =
          platform === "win32" &&
          space !== undefined &&
          Number.isFinite(space.scale) &&
          space.scale > 1
            ? space.scale
            : 1;
        return {
          x: (frame.x + frame.width / 2) / winScale,
          y: (frame.y + frame.height / 2) / winScale,
          kind,
          timestampMs: now(),
        };
      }
    }

    return undefined;
  };

  const localEgressState = (): EgressStateSnapshot => ({
    sensitiveReasons: [...sensitiveReasons],
    secretTainted: false,
    recordingSuppressed: sensitiveReasons.size > 0,
  });

  const interruptForHumanTakeover: DesktopCuaHost["interruptForHumanTakeover"] = (
    interruptOptions,
  ) => {
    const reason = interruptOptions?.reason ?? "human_takeover";
    controlGeneration += 1;
    pausedForHumanTakeover = true;
    pauses.set(reason, now());
    if (interruptOptions?.sensitive === true) {
      sensitiveReasons.add("human_takeover");
    }

    let cancelledRequests = 0;
    for (const op of Array.from(inFlightOps)) {
      op.interruptedByTakeover = true;
      op.takeoverReason = reason;
      op.process.cancel(op.requestId, reason);
      cancelledRequests += 1;
    }

    otherAgents.clear();
    updateDisclosure({
      phase: sensitiveReasons.size > 0 ? "paused_sensitive" : "paused_human",
      cursor: undefined,
      setCursor: true,
      lastReason: reason,
      setLastReason: true,
    });

    if (
      interruptOptions?.sensitive === true &&
      activeProcess !== undefined &&
      activeProcess.alive
    ) {
      void activeProcess.request(
        "setSensitiveLock",
        { reason: "human_takeover", bumpControlGeneration: false },
        { controlGeneration },
      );
    }

    return {
      controlGeneration,
      paused: true,
      cancelledRequests,
      reason,
    };
  };

  /** Told to the agent, which can only wait or tell the user. */
  const pausedMessage = (): string => {
    if (pauses.has("lock-screen") || pauses.has("suspend")) {
      return "Computer use is paused while the computer is locked or asleep. It works again after the user unlocks it.";
    }
    if (pauses.has("human_takeover")) {
      return "Computer use is paused for a human takeover. Release it and observe again before acting.";
    }
    return "The user stopped computer use. It works again after their next message. Do not retry; say what is left to do.";
  };

  const onGlobalEscape = () => {
    if (agentEscapeInFlight > 0) return;
    if (disposed || pausedForHumanTakeover) return;
    if (!isActiveControlPhase(disclosurePhase)) return;
    interruptForHumanTakeover({ reason: "operator_escape" });
  };

  const detachActiveProcess = (proc: DesktopCuaProcess) => {
    if (activeProcess !== proc) return;
    unsubscribeExit?.();
    unsubscribeExit = undefined;
    activeProcess = undefined;
  };

  const ensureProcess = (): DesktopCuaProcess | undefined => {
    if (disposed) return undefined;
    if (activeProcess !== undefined && activeProcess.alive) {
      return activeProcess;
    }
    if (activeProcess !== undefined) {
      detachActiveProcess(activeProcess);
    }

    const spawned = startDesktopCuaProcess(workerPath, {
      readyTimeoutMs: options?.readyTimeoutMs,
      requestTimeoutMs: options?.requestTimeoutMs,
      disposeGraceMs: options?.disposeGraceMs,
      killTimeoutMs: options?.killTimeoutMs,
      env: buildWorkerEnvWithCaptureFilter(options),
    });

    if (!spawned.alive) {
      return undefined;
    }

    activeProcess = spawned;
    unsubscribeExit = spawned.onExit(() => {
      detachActiveProcess(spawned);
    });

    for (const reason of sensitiveReasons) {
      void spawned.request("setSensitiveLock", { reason }, { controlGeneration });
    }
    return spawned;
  };

  const runWorkerCall = async <M extends DesktopCuaMethod>(
    proc: DesktopCuaProcess,
    method: M,
    params: DesktopCuaParamsMap[M],
    callOptions: {
      readonly isMutation: boolean;
      readonly signal?: AbortSignal | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ): Promise<{
    readonly op: TrackedInFlightOp;
    readonly response: DesktopCuaProcessResult<DesktopCuaResultMap[M]>;
  }> => {
    const startGeneration = controlGeneration;
    const pending = proc.send(method, params, {
      signal: callOptions.signal,
      timeoutMs: callOptions.timeoutMs,
      controlGeneration: startGeneration,
    });
    const op: TrackedInFlightOp = {
      requestId: pending.id,
      process: proc,
      isMutation: callOptions.isMutation,
      startGeneration,
      interruptedByTakeover: false,
      takeoverReason: undefined,
    };
    inFlightOps.add(op);
    try {
      const response = await pending.result;
      return { op, response };
    } finally {
      inFlightOps.delete(op);
    }
  };

  const runMutation = async <
    M extends "click" | "typeText" | "pressKey" | "scroll" | "launchApp" | "invokeMenu",
  >(
    method: M,
    targetRef: CuaTargetRef,
    params: DesktopCuaParamsMap[M],
    callOptions?: DesktopCuaCallOptions,
    disclosureMeta?: {
      readonly cursorKind: DesktopCuaCursorEvent["kind"];
      readonly point?: CuaPoint | undefined;
      readonly unit?: CuaCoordinateUnit | undefined;
    },
  ): Promise<DesktopCuaResultMap[M]> => {
    if (disposed) {
      return refusedOutcome("disconnected", "Desktop CUA host has been disposed");
    }
    if (pausedForHumanTakeover) {
      return refusedOutcome("stale_control_generation", pausedMessage(), {
        details: { pausedForHumanTakeover: true, controlGeneration },
      });
    }
    if (callOptions?.signal?.aborted) {
      return refusedOutcome("cancelled", "Desktop action cancelled before dispatch");
    }
    if (targetRef.controlGeneration !== controlGeneration) {
      return refusedOutcome(
        "stale_control_generation",
        `Stale control generation: expected ${targetRef.controlGeneration}, observed ${controlGeneration}`,
        {
          details: {
            expectedControlGeneration: targetRef.controlGeneration,
            observedControlGeneration: controlGeneration,
          },
        },
      );
    }

    const proc = ensureProcess();
    if (proc === undefined) {
      return refusedOutcome("disconnected", "Desktop CUA worker is unavailable");
    }

    if (disclosureMeta !== undefined && sensitiveReasons.size === 0) {
      const trackedTarget = trackedTargets.get(targetRef.targetId)?.target;
      const resolvedCursor = resolveCursorForTarget(targetRef, disclosureMeta.cursorKind, {
        point: disclosureMeta.point,
        unit: disclosureMeta.unit,
      });
      updateDisclosure({
        phase: "acting",
        ...(trackedTarget !== undefined ? { target: trackedTarget, setTarget: true } : {}),
        ...(resolvedCursor !== undefined ? { cursor: resolvedCursor, setCursor: true } : {}),
        lastReason: undefined,
        setLastReason: true,
      });
    }

    const { op, response } = await runWorkerCall(proc, method, params, {
      isMutation: true,
      signal: callOptions?.signal,
      timeoutMs: callOptions?.timeoutMs,
    });

    if (op.interruptedByTakeover) {
      const takeoverDetails = {
        startGeneration: op.startGeneration,
        currentControlGeneration: controlGeneration,
        reason: op.takeoverReason ?? "human_takeover",
      };
      if (!response.ok && !response.dispatched) {
        return refusedOutcome(
          "stale_control_generation",
          "Queued desktop action cancelled by human takeover before dispatch",
          { details: takeoverDetails },
        );
      }
      return unknownOutcome(
        "takeover_in_flight",
        "Desktop action interrupted by human takeover; outcome is unknown and auto-retry is prohibited",
        { details: takeoverDetails },
      );
    }

    if (!response.ok) {
      if (response.errorCode === "worker_crashed") {
        detachActiveProcess(proc);
      }
      if (!response.dispatched) {
        return refusedOutcome(
          response.errorCode === "cancelled" || response.errorCode === "timeout"
            ? "cancelled"
            : "disconnected",
          response.message,
          { details: { errorCode: response.errorCode } },
        );
      }
      if (
        response.errorCode === "cancelled" ||
        response.errorCode === "timeout" ||
        response.errorCode === "disposed"
      ) {
        return unknownOutcome("aborted_in_flight", response.message, {
          details: { errorCode: response.errorCode },
        });
      }
      return unknownOutcome("driver_error", response.message, {
        details: {
          errorCode: response.errorCode,
          workerCrashed: response.errorCode === "worker_crashed",
        },
      });
    }

    const outcome = response.result;
    if (
      outcome.status === "refused" &&
      outcome.refusalCode === "target_not_found" &&
      disclosureTarget !== undefined &&
      targetRef.targetId === `window:${disclosureTarget.pid}:${disclosureTarget.windowId}`
    ) {
      trackedTargets.delete(targetRef.targetId);
      endLease("target_not_found", disclosureTarget.threadId);
    }
    if (
      controlGeneration !== op.startGeneration &&
      (outcome.status === "delivered" || outcome.status === "partial")
    ) {
      return unknownOutcome(
        "takeover_in_flight",
        `Control generation changed during in-flight desktop action (${op.startGeneration} -> ${controlGeneration})`,
        {
          nativeStatus: outcome.nativeStatus,
          nativeCode: outcome.nativeCode,
          details: {
            startGeneration: op.startGeneration,
            currentControlGeneration: controlGeneration,
          },
        },
      );
    }

    return outcome;
  };

  const runRead = async <M extends "listApps" | "listWindows" | "observeWindow">(
    method: M,
    params: DesktopCuaParamsMap[M],
    callOptions?: DesktopCuaCallOptions,
  ): Promise<DesktopCuaResultMap[M]> => {
    if (disposed) {
      return refusedOutcome("disconnected", "Desktop CUA host has been disposed");
    }
    if (sensitiveReasons.size > 0) {
      return refusedOutcome(
        "egress_blocked_sensitive",
        `Desktop observation "${method}" blocked during active sensitive lock`,
        { details: { sensitiveReasons: [...sensitiveReasons] } },
      );
    }
    if (callOptions?.signal?.aborted) {
      return refusedOutcome("cancelled", "Desktop observation cancelled before dispatch");
    }

    const proc = ensureProcess();
    if (proc === undefined) {
      return refusedOutcome("disconnected", "Desktop CUA worker is unavailable");
    }

    const { op, response } = await runWorkerCall(proc, method, params, {
      isMutation: false,
      signal: callOptions?.signal,
      timeoutMs: callOptions?.timeoutMs,
    });

    if (!response.ok) {
      if (response.errorCode === "worker_crashed") {
        detachActiveProcess(proc);
      }
      if (op.interruptedByTakeover) {
        return refusedOutcome("cancelled", "Desktop observation cancelled by human takeover");
      }
      return refusedOutcome(
        response.errorCode === "cancelled" || response.errorCode === "timeout"
          ? "cancelled"
          : "disconnected",
        response.message,
        {
          details: {
            errorCode: response.errorCode,
            workerCrashed: response.errorCode === "worker_crashed",
          },
        },
      );
    }

    return response.result;
  };

  const dispose = (): Promise<void> => {
    if (disposePromise !== undefined) return disposePromise;
    disposed = true;
    unregisterQuitHook?.();
    unregisterQuitHook = undefined;

    otherAgents.clear();
    updateDisclosure({
      phase: "stopped",
      target: undefined,
      setTarget: true,
      cursor: undefined,
      setCursor: true,
      lastReason: "disposed",
      setLastReason: true,
    });
    options?.windowHolder?.dispose();

    const proc = activeProcess;
    if (proc !== undefined) {
      detachActiveProcess(proc);
      disposePromise = proc.dispose();
    } else {
      disposePromise = Promise.resolve();
    }
    return disposePromise;
  };

  let unregisterQuitHook: (() => void) | undefined;
  const registeredHook = options?.registerQuitHook?.(() => {
    void dispose();
  });
  if (typeof registeredHook === "function") {
    unregisterQuitHook = registeredHook;
  }

  return {
    get workerAlive() {
      return activeProcess?.alive === true;
    },
    get workerPid() {
      return activeProcess?.alive === true ? activeProcess.pid : undefined;
    },
    get disposed() {
      return disposed;
    },
    get pausedForHumanTakeover() {
      return pausedForHumanTakeover;
    },
    getControlGeneration: () => controlGeneration,
    getDisclosureState: () => buildDisclosureState(),
    subscribeDisclosure: (listener) => {
      disclosureListeners.add(listener);
      return () => {
        disclosureListeners.delete(listener);
      };
    },
    endLease,

    locateWindow: async (pid, windowId) => {
      if (disposed || activeProcess?.alive !== true) return { status: "unknown" };
      const outcome = await runRead("listWindows", { pid });
      if (outcome.status !== "delivered" || outcome.data === undefined) {
        return { status: "unknown" };
      }
      const window = outcome.data.find((candidate) => candidate.windowId === windowId);
      if (window === undefined) return { status: "missing" };
      return {
        status: "found",
        bounds: toLogicalWindowBounds(window.bounds),
        onScreen: window.isOnScreen && window.minimized !== true && window.onCurrentSpace !== false,
      };
    },

    setDisclosureTargetActive: (active) => {
      if (disclosureTargetActive === active) return;
      disclosureTargetActive = active;
      syncEscapeShortcut();
    },

    preflight: async (callOptions) => {
      const hostProbe = options?.probeHostPermissions?.();
      if (disposed) {
        const permissions = emptyPermissions(hostProbe);
        return {
          platform,
          status: "unavailable",
          available: false,
          workerAlive: false,
          pausedForHumanTakeover,
          controlGeneration,
          permissions,
          missingPermissions: computeMissingPermissions(platform, permissions),
          message: "Desktop CUA host has been disposed",
        };
      }

      const proc = ensureProcess();
      if (proc === undefined) {
        const permissions = emptyPermissions(hostProbe);
        return {
          platform,
          status: "unavailable",
          available: false,
          workerAlive: false,
          pausedForHumanTakeover,
          controlGeneration,
          permissions,
          missingPermissions: computeMissingPermissions(platform, permissions),
          message: "Desktop CUA worker could not be started",
        };
      }

      const { response } = await runWorkerCall(
        proc,
        "permissions",
        {},
        {
          isMutation: false,
          signal: callOptions?.signal,
          timeoutMs: callOptions?.timeoutMs,
        },
      );

      if (!response.ok) {
        if (response.errorCode === "worker_crashed") {
          detachActiveProcess(proc);
        }
        const permissions = emptyPermissions(hostProbe);
        return {
          platform,
          status: "unavailable",
          available: false,
          workerAlive: activeProcess?.alive === true,
          pausedForHumanTakeover,
          controlGeneration,
          permissions,
          missingPermissions: computeMissingPermissions(platform, permissions),
          message: response.message,
        };
      }

      const workerDiag = response.result;
      const preflight = workerDiag.preflight;
      const permissions: DesktopCuaPermissionsSnapshot = {
        accessibility: preflight?.accessibility ?? hostProbe?.accessibility ?? null,
        screenRecording: preflight?.screenRecording ?? hostProbe?.screenRecording ?? null,
        ...(preflight?.secureEventInputEnabled !== undefined
          ? { secureEventInputEnabled: preflight.secureEventInputEnabled }
          : hostProbe?.secureEventInputEnabled !== undefined
            ? { secureEventInputEnabled: hostProbe.secureEventInputEnabled }
            : {}),
        x11: preflight?.x11 ?? hostProbe?.x11 ?? null,
        wayland: preflight?.wayland ?? hostProbe?.wayland ?? null,
        atspi: preflight?.atspi ?? hostProbe?.atspi ?? null,
      };
      const missingPermissions =
        workerDiag.missingPermissions ?? computeMissingPermissions(platform, permissions);
      const status: DesktopCuaAvailabilityStatus =
        workerDiag.status === "ready" && missingPermissions.length > 0
          ? "permission_required"
          : workerDiag.status;

      const hasIdentity =
        preflight?.responsibleBundleId !== undefined ||
        preflight?.responsibleExecutable !== undefined ||
        preflight?.responsiblePid !== undefined;

      return {
        platform,
        status,
        available: status === "ready",
        workerAlive: activeProcess?.alive === true,
        pausedForHumanTakeover,
        controlGeneration,
        permissions,
        ...(hasIdentity
          ? {
              responsibleIdentity: {
                ...(preflight?.responsibleBundleId !== undefined
                  ? { bundleId: preflight.responsibleBundleId }
                  : {}),
                ...(preflight?.responsibleExecutable !== undefined
                  ? { executable: preflight.responsibleExecutable }
                  : {}),
                ...(preflight?.responsiblePid !== undefined
                  ? { pid: preflight.responsiblePid }
                  : {}),
              },
            }
          : {}),
        missingPermissions,
        ...(workerDiag.driverSpecifier !== undefined
          ? { driverSpecifier: workerDiag.driverSpecifier }
          : {}),
        ...(workerDiag.message !== undefined ? { message: workerDiag.message } : {}),
        ...(preflight?.rawText !== undefined ? { rawText: preflight.rawText } : {}),
      };
    },

    health: async (callOptions) => {
      if (disposed) {
        return {
          status: "unavailable",
          text: "Desktop CUA host has been disposed",
          message: "Desktop CUA host has been disposed",
          controlGeneration,
          observationRevision: 0,
          egressState: localEgressState(),
        };
      }
      const proc = ensureProcess();
      if (proc === undefined) {
        return {
          status: "unavailable",
          text: "Desktop CUA worker could not be started",
          message: "Desktop CUA worker could not be started",
          controlGeneration,
          observationRevision: 0,
          egressState: localEgressState(),
        };
      }
      const { response } = await runWorkerCall(
        proc,
        "health",
        {},
        {
          isMutation: false,
          signal: callOptions?.signal,
          timeoutMs: callOptions?.timeoutMs,
        },
      );
      if (!response.ok) {
        if (response.errorCode === "worker_crashed") {
          detachActiveProcess(proc);
        }
        return {
          status: "unavailable",
          text: response.message,
          message: response.message,
          controlGeneration,
          observationRevision: 0,
          egressState: localEgressState(),
        };
      }
      return response.result;
    },

    listApps: (callOptions) => runRead("listApps", {}, callOptions),

    listWindows: (callOptions) =>
      runRead(
        "listWindows",
        callOptions?.pid !== undefined ? { pid: callOptions.pid } : {},
        callOptions,
      ),

    observeWindow: async (pid, windowId, callOptions) => {
      const normalizedWindowId = normalizeWindowId(windowId);
      const targetKey = `window:${pid}:${normalizedWindowId}`;
      // Before the outline shows, because waking a window moves it for an instant.
      const awake =
        disposed ||
        pausedForHumanTakeover ||
        sensitiveReasons.size > 0 ||
        callOptions?.signal?.aborted === true ||
        (await holdWindow(normalizedWindowId, callOptions?.threadId));
      const canDisclose = !disposed && sensitiveReasons.size === 0 && !callOptions?.signal?.aborted;
      const startGeneration = controlGeneration;
      const prevPhase = disclosurePhase;
      const prevTarget = disclosureTarget;
      const nextPhase: DesktopCuaDisclosurePhase =
        callOptions?.includeScreenshot === true ? "seeing" : "reading_controls";

      if (canDisclose && !pausedForHumanTakeover) {
        const cachedTarget = trackedTargets.get(targetKey)?.target;
        const sameTarget =
          prevTarget !== undefined &&
          prevTarget.pid === pid &&
          prevTarget.windowId === normalizedWindowId;
        const provisionalTarget: DesktopCuaDisclosureTarget = {
          ...(cachedTarget ?? (sameTarget ? prevTarget : { pid, windowId: normalizedWindowId })),
          threadId: callOptions?.threadId,
        };
        updateDisclosure({
          phase: nextPhase,
          target: provisionalTarget,
          setTarget: true,
          lastReason: undefined,
          setLastReason: true,
        });
      }

      const outcome = await runRead(
        "observeWindow",
        {
          pid,
          windowId: normalizedWindowId,
          ...(callOptions?.includeAccessibilityTree !== undefined
            ? { includeAccessibilityTree: callOptions.includeAccessibilityTree }
            : {}),
          ...(callOptions?.includeScreenshot !== undefined
            ? { includeScreenshot: callOptions.includeScreenshot }
            : {}),
        },
        callOptions,
      );

      if (
        disposed ||
        pausedForHumanTakeover ||
        sensitiveReasons.size > 0 ||
        controlGeneration !== startGeneration
      ) {
        return outcome;
      }

      if (outcome.status === "delivered" && outcome.data !== undefined) {
        const rawObs = awake ? outcome.data : { ...outcome.data, warning: ASLEEP_WARNING };
        const normalizedSpace =
          rawObs.coordinateSpace !== undefined
            ? applyWindowsDisplayScaleToCoordinateSpace(
                rawObs.coordinateSpace,
                options?.resolveDisplayScale?.({
                  x: rawObs.coordinateSpace.logicalOriginX,
                  y: rawObs.coordinateSpace.logicalOriginY,
                  width: rawObs.coordinateSpace.logicalWidth,
                  height: rawObs.coordinateSpace.logicalHeight,
                }),
                platform,
              )
            : undefined;
        const obs: DesktopCuaWindowObservation =
          normalizedSpace !== undefined && normalizedSpace !== rawObs.coordinateSpace
            ? {
                ...rawObs,
                coordinateSpace: normalizedSpace,
                evidence: {
                  ...rawObs.evidence,
                  coordinateSpace: normalizedSpace,
                },
              }
            : rawObs;
        const bounds = extractTargetBounds(obs.coordinateSpace);
        const elementFrames = new Map<string, CuaDriverWindowBounds>();
        for (const el of obs.elements) {
          if (el.frame !== undefined) {
            elementFrames.set(el.opaqueRef, el.frame);
          }
        }
        const enrichedTarget: DesktopCuaDisclosureTarget = {
          pid: obs.pid,
          windowId: obs.windowId,
          ...(obs.appName !== undefined ? { appName: obs.appName } : {}),
          ...(obs.windowTitle !== undefined ? { windowTitle: obs.windowTitle } : {}),
          ...(bounds !== undefined ? { bounds } : {}),
          ...(callOptions?.threadId !== undefined ? { threadId: callOptions.threadId } : {}),
        };
        trackedTargets.set(obs.targetRef.targetId, {
          target: enrichedTarget,
          coordinateSpace: obs.coordinateSpace,
          elementFrames,
        });
        updateDisclosure({
          phase: nextPhase,
          target: enrichedTarget,
          setTarget: true,
        });
        if (obs !== outcome.data) {
          return {
            ...outcome,
            data: obs,
          };
        }
      } else if (canDisclose) {
        if (outcome.status === "refused" && outcome.refusalCode === "target_not_found") {
          trackedTargets.delete(targetKey);
          endLease("target_not_found", callOptions?.threadId);
        } else if (prevTarget !== undefined && isActiveControlPhase(prevPhase)) {
          // This agent never got to use the window, so it must not stay listed with it.
          if (disclosureTarget?.threadId !== prevTarget.threadId) disclosureTarget = undefined;
          updateDisclosure({
            phase: prevPhase,
            target: prevTarget,
            setTarget: true,
          });
        } else {
          updateDisclosure({
            phase: "idle",
            target: undefined,
            setTarget: true,
            cursor: undefined,
            setCursor: true,
          });
        }
      }

      return outcome;
    },

    click: async (input, callOptions) => {
      let at = input.point !== undefined ? { point: input.point, unit: input.unit } : undefined;
      const space = trackedTargets.get(input.targetRef.targetId)?.coordinateSpace;
      if (at?.unit === "logical" && space !== undefined) {
        // The worker's logical units are physical pixels on Windows, so only pixels cross over.
        const pixel = transformCoordinatePoint(space, at.point, "logical", "pixel");
        if (!pixel.ok) return pixel.outcome;
        at = { point: pixel.point, unit: "pixel" };
      }
      const params: DesktopCuaClickParams =
        input.point !== undefined
          ? {
              mode: "coordinates",
              targetRef: input.targetRef,
              point: at?.point ?? input.point,
              ...(at?.unit !== undefined ? { unit: at.unit } : {}),
              expectedControlGeneration: input.targetRef.controlGeneration,
              expectedObservationRevision: input.targetRef.observationRevision,
              ...(input.deliveryMode !== undefined ? { deliveryMode: input.deliveryMode } : {}),
            }
          : {
              mode: "element",
              targetRef: input.targetRef,
              expectedControlGeneration: input.targetRef.controlGeneration,
              expectedObservationRevision: input.targetRef.observationRevision,
              ...(input.deliveryMode !== undefined ? { deliveryMode: input.deliveryMode } : {}),
              ...(input.verifyLiveState !== undefined
                ? { verifyLiveState: input.verifyLiveState }
                : {}),
            };
      return runMutation("click", input.targetRef, params, callOptions, {
        cursorKind: "click",
        ...(input.point !== undefined ? { point: input.point, unit: input.unit } : {}),
      });
    },

    typeText: (targetRef, text, callOptions) =>
      runMutation(
        "typeText",
        targetRef,
        {
          targetRef,
          text,
          expectedControlGeneration: targetRef.controlGeneration,
          expectedObservationRevision: targetRef.observationRevision,
          ...(callOptions?.isSecret !== undefined ? { isSecret: callOptions.isSecret } : {}),
        },
        callOptions,
        { cursorKind: "type" },
      ),

    pressKey: async (targetRef, key, callOptions) => {
      const params: DesktopCuaParamsMap["pressKey"] = {
        targetRef,
        key,
        ...(callOptions?.modifiers !== undefined ? { modifiers: callOptions.modifiers } : {}),
        expectedControlGeneration: targetRef.controlGeneration,
        expectedObservationRevision: targetRef.observationRevision,
      };
      const dispatch = () =>
        runMutation("pressKey", targetRef, params, callOptions, { cursorKind: "key" });
      if (!isEscapeKey(key)) {
        return dispatch();
      }
      agentEscapeInFlight += 1;
      syncEscapeShortcut();
      try {
        return await dispatch();
      } finally {
        agentEscapeInFlight = Math.max(0, agentEscapeInFlight - 1);
        syncEscapeShortcut();
      }
    },

    scroll: (targetRef, scroll, callOptions) => {
      const space = trackedTargets.get(targetRef.targetId)?.coordinateSpace;
      let at = scroll;
      if (scroll.point !== undefined && scroll.unit === "logical" && space !== undefined) {
        // As with clicks, only pixels mean the same to the worker.
        const pixel = transformCoordinatePoint(space, scroll.point, "logical", "pixel");
        if (!pixel.ok) return Promise.resolve(pixel.outcome);
        at = { ...scroll, point: pixel.point, unit: "pixel" };
      }
      return runMutation(
        "scroll",
        targetRef,
        {
          targetRef,
          scroll: at,
          expectedControlGeneration: targetRef.controlGeneration,
          expectedObservationRevision: targetRef.observationRevision,
        },
        callOptions,
        { cursorKind: "move", point: scroll.point, unit: scroll.unit },
      );
    },

    launchApp: (targetRef, launch, callOptions) =>
      runMutation(
        "launchApp",
        targetRef,
        {
          launch,
          expectedControlGeneration: targetRef.controlGeneration,
          ...(callOptions?.deliveryMode !== undefined
            ? { deliveryMode: callOptions.deliveryMode }
            : {}),
        },
        callOptions,
      ),

    invokeMenu: (targetRef, path, callOptions) =>
      runMutation(
        "invokeMenu",
        targetRef,
        {
          targetRef,
          path,
          expectedControlGeneration: targetRef.controlGeneration,
          expectedObservationRevision: targetRef.observationRevision,
          ...(callOptions?.deliveryMode !== undefined
            ? { deliveryMode: callOptions.deliveryMode }
            : {}),
        },
        callOptions,
        { cursorKind: "menu" },
      ),

    setSensitiveLock: async (reason = "sensitive_interval") => {
      const normalized = reason.trim() || "sensitive_interval";
      sensitiveReasons.add(normalized);
      otherAgents.clear();
      updateDisclosure({
        phase: "paused_sensitive",
        cursor: undefined,
        setCursor: true,
        lastReason: normalized,
        setLastReason: true,
      });
      if (activeProcess !== undefined && activeProcess.alive) {
        const res = await activeProcess.request(
          "setSensitiveLock",
          { reason: normalized },
          { controlGeneration },
        );
        if (res.ok) return res.result;
      }
      return {
        locked: sensitiveReasons.size > 0,
        controlGeneration,
        egressState: localEgressState(),
      };
    },

    clearSensitiveLock: async (reason) => {
      if (reason === undefined) {
        sensitiveReasons.clear();
      } else {
        sensitiveReasons.delete(reason.trim() || "sensitive_interval");
      }
      let result: DesktopCuaSensitiveLockResult = {
        locked: sensitiveReasons.size > 0,
        controlGeneration,
        egressState: localEgressState(),
      };
      if (activeProcess !== undefined && activeProcess.alive) {
        const res = await activeProcess.request(
          "clearSensitiveLock",
          reason !== undefined ? { reason } : {},
          { controlGeneration },
        );
        if (res.ok) result = res.result;
      }
      if (!disposed) {
        if (sensitiveReasons.size > 0) {
          updateDisclosure({
            phase: "paused_sensitive",
            cursor: undefined,
            setCursor: true,
          });
        } else if (pausedForHumanTakeover) {
          updateDisclosure({
            phase: "paused_human",
            cursor: undefined,
            setCursor: true,
          });
        } else {
          updateDisclosure({
            phase: "idle",
            target: undefined,
            setTarget: true,
            cursor: undefined,
            setCursor: true,
            lastReason: undefined,
            setLastReason: true,
          });
        }
      }
      return result;
    },

    interruptForHumanTakeover,

    resumeAfterHumanTakeover: async (ended) => {
      if (ended === undefined) {
        pauses.clear();
      } else {
        const { reason, messageSentAtMs } = ended;
        const endedOne = reason !== undefined && pauses.delete(reason);
        let endedStop = false;
        if (messageSentAtMs !== undefined) {
          for (const [stop, sinceMs] of pauses) {
            if (PAUSES_A_MESSAGE_KEEPS.has(stop) || sinceMs > messageSentAtMs) continue;
            endedStop = pauses.delete(stop);
          }
        }
        // A new generation makes every agent observe again, so nothing changes until all ended.
        if (pauses.size > 0 || (!endedOne && !endedStop)) {
          return { controlGeneration, paused: pausedForHumanTakeover };
        }
      }
      pausedForHumanTakeover = false;
      sensitiveReasons.delete("human_takeover");
      controlGeneration += 1;
      if (activeProcess !== undefined && activeProcess.alive) {
        await activeProcess.request(
          "clearSensitiveLock",
          { reason: "human_takeover", bumpControlGeneration: false },
          { controlGeneration },
        );
      }
      if (!disposed) {
        if (sensitiveReasons.size > 0) {
          updateDisclosure({
            phase: "paused_sensitive",
            cursor: undefined,
            setCursor: true,
          });
        } else {
          updateDisclosure({
            phase: "idle",
            target: undefined,
            setTarget: true,
            cursor: undefined,
            setCursor: true,
            lastReason: undefined,
            setLastReason: true,
          });
        }
      }
      return {
        controlGeneration,
        paused: false,
      };
    },

    dispose,
  };
}
