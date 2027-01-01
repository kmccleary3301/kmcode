// oxlint-disable effecttsgo/node-builtin-import -- Desktop main-process facade resolves worker entry paths outside Effect.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  refusedOutcome,
  unknownOutcome,
  type CuaActionOutcome,
  type CuaCoordinateUnit,
  type CuaPoint,
  type CuaTargetRef,
  type EgressStateSnapshot,
} from "@kmcode/cua-core/contract";
import type {
  CuaDriverActionResult,
  CuaDriverAppInfo,
  CuaDriverToolResult,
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
  readonly paused: false;
}

export interface DesktopCuaHostOptions {
  readonly workerPath?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly readyTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly disposeGraceMs?: number | undefined;
  readonly killTimeoutMs?: number | undefined;
  readonly workerEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly probeHostPermissions?: (() => Partial<DesktopCuaPermissionsSnapshot>) | undefined;
  readonly registerQuitHook?: ((cleanup: () => void) => (() => void) | void) | undefined;
}

export interface DesktopCuaHost {
  readonly workerAlive: boolean;
  readonly workerPid: number | undefined;
  readonly disposed: boolean;
  readonly pausedForHumanTakeover: boolean;
  readonly getControlGeneration: () => number;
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
  readonly resumeAfterHumanTakeover: () => Promise<HumanTakeoverResumeReceipt>;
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

export function createDesktopCuaHost(options?: DesktopCuaHostOptions): DesktopCuaHost {
  const workerPath = options?.workerPath ?? resolveDefaultWorkerPath();
  const platform = options?.platform ?? resolveDefaultPlatform();

  let activeProcess: DesktopCuaProcess | undefined;
  let unsubscribeExit: (() => void) | undefined;
  let disposed = false;
  let disposePromise: Promise<void> | undefined;
  let controlGeneration = 1;
  let pausedForHumanTakeover = false;
  const sensitiveReasons = new Set<string>();
  const inFlightOps = new Set<TrackedInFlightOp>();

  const localEgressState = (): EgressStateSnapshot => ({
    sensitiveReasons: [...sensitiveReasons],
    secretTainted: false,
    recordingSuppressed: sensitiveReasons.size > 0,
  });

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
      env: options?.workerEnv,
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

  const runMutation = async <M extends "click" | "typeText" | "pressKey" | "invokeMenu">(
    method: M,
    targetRef: CuaTargetRef,
    params: DesktopCuaParamsMap[M],
    callOptions?: DesktopCuaCallOptions,
  ): Promise<DesktopCuaResultMap[M]> => {
    if (disposed) {
      return refusedOutcome("disconnected", "Desktop CUA host has been disposed");
    }
    if (pausedForHumanTakeover) {
      return refusedOutcome(
        "stale_control_generation",
        "Agent desktop input is paused for human takeover; call resumeAfterHumanTakeover() and re-observe before acting",
        { details: { pausedForHumanTakeover: true, controlGeneration } },
      );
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

    observeWindow: (pid, windowId, callOptions) =>
      runRead(
        "observeWindow",
        {
          pid,
          windowId: normalizeWindowId(windowId),
          ...(callOptions?.includeAccessibilityTree !== undefined
            ? { includeAccessibilityTree: callOptions.includeAccessibilityTree }
            : {}),
          ...(callOptions?.includeScreenshot !== undefined
            ? { includeScreenshot: callOptions.includeScreenshot }
            : {}),
        },
        callOptions,
      ),

    click: (input, callOptions) => {
      const params: DesktopCuaClickParams =
        input.point !== undefined
          ? {
              mode: "coordinates",
              targetRef: input.targetRef,
              point: input.point,
              ...(input.unit !== undefined ? { unit: input.unit } : {}),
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
      return runMutation("click", input.targetRef, params, callOptions);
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
      ),

    pressKey: (targetRef, key, callOptions) =>
      runMutation(
        "pressKey",
        targetRef,
        {
          targetRef,
          key,
          ...(callOptions?.modifiers !== undefined ? { modifiers: callOptions.modifiers } : {}),
          expectedControlGeneration: targetRef.controlGeneration,
          expectedObservationRevision: targetRef.observationRevision,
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
      ),

    setSensitiveLock: async (reason = "sensitive_interval") => {
      const normalized = reason.trim() || "sensitive_interval";
      sensitiveReasons.add(normalized);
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
      if (activeProcess !== undefined && activeProcess.alive) {
        const res = await activeProcess.request(
          "clearSensitiveLock",
          reason !== undefined ? { reason } : {},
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

    interruptForHumanTakeover: (interruptOptions) => {
      const reason = interruptOptions?.reason ?? "human_takeover";
      controlGeneration += 1;
      pausedForHumanTakeover = true;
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
    },

    resumeAfterHumanTakeover: async () => {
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
      return {
        controlGeneration,
        paused: false,
      };
    },

    dispose,
  };
}
