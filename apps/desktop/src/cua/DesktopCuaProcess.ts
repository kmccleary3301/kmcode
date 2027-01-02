// oxlint-disable effecttsgo/global-timers -- Child-process IPC timeouts and kill watchdogs run outside Effect fibers.
// oxlint-disable effecttsgo/node-builtin-import -- Owns the Node child process for the native CUA worker.

import * as NodeChildProcess from "node:child_process";

import type {
  CuaActionOutcome,
  CuaCoordinateSpace,
  CuaCoordinateUnit,
  CuaPoint,
  CuaRawEvidence,
  CuaTargetRef,
  EgressStateSnapshot,
  ElementFingerprint,
} from "@kmcode/cua-core/contract";
import type {
  CuaDriverActionResult,
  CuaDriverAppInfo,
  CuaDriverToolResult,
  CuaDriverWindowBounds,
  DesktopLaunch,
  DesktopLaunchedApp,
  DesktopPermissionPreflight,
  DesktopScroll,
} from "@kmcode/cua-core/desktop";

const DEFAULT_READY_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_DISPOSE_GRACE_MS = 300;
const DEFAULT_KILL_TIMEOUT_MS = 1_000;

export type DesktopCuaAvailabilityStatus =
  | "ready"
  | "not_installed"
  | "permission_required"
  | "unavailable";

export type DesktopCuaMissingPermission = "accessibility" | "screen_recording" | "atspi";

export interface DesktopCuaWindowInfo {
  readonly windowId: string;
  readonly pid?: number | undefined;
  readonly appName: string;
  readonly title: string;
  readonly bounds: CuaDriverWindowBounds;
  readonly isOnScreen: boolean;
  readonly zIndex?: string | undefined;
  readonly layer?: number | undefined;
  readonly minimized?: boolean | undefined;
  readonly currentSpaceId?: string | undefined;
  readonly onCurrentSpace?: boolean | undefined;
  readonly spaceIds?: ReadonlyArray<string> | undefined;
  readonly kind?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly url?: string | undefined;
  readonly elevated?: boolean | undefined;
}

export interface DesktopCuaObservedElement {
  readonly opaqueRef: string;
  readonly elementIndex: string;
  readonly rootId: string;
  readonly fingerprint: ElementFingerprint;
  readonly isPassword: boolean;
  readonly url?: string | undefined;
  readonly frame?: CuaDriverWindowBounds | undefined;
}

export interface DesktopCuaWindowObservation {
  readonly targetRef: CuaTargetRef;
  readonly pid: number;
  readonly windowId: string;
  readonly rootId: string;
  readonly appName?: string | undefined;
  readonly windowTitle?: string | undefined;
  readonly isFrontmost?: boolean | undefined;
  readonly elements: ReadonlyArray<DesktopCuaObservedElement>;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
  /** Why the observation may not match what the window would show now. */
  readonly warning?: string | undefined;
  readonly evidence: CuaRawEvidence;
}

export interface DesktopCuaPermissionsResult {
  readonly status: DesktopCuaAvailabilityStatus;
  readonly preflight?: DesktopPermissionPreflight | undefined;
  readonly missingPermissions?: ReadonlyArray<DesktopCuaMissingPermission> | undefined;
  readonly message?: string | undefined;
  readonly driverSpecifier?: string | undefined;
}

export interface DesktopCuaHealthResult {
  readonly status: DesktopCuaAvailabilityStatus;
  readonly text: string;
  readonly structured?: Readonly<Record<string, unknown>> | undefined;
  readonly message?: string | undefined;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly egressState: EgressStateSnapshot;
}

export interface DesktopCuaSensitiveLockResult {
  readonly locked: boolean;
  readonly controlGeneration: number;
  readonly egressState: EgressStateSnapshot;
}

export type DesktopCuaClickParams =
  | {
      readonly mode: "element";
      readonly targetRef: CuaTargetRef;
      readonly expectedControlGeneration: number;
      readonly expectedObservationRevision?: number | undefined;
      readonly deliveryMode?: "background" | "foreground" | undefined;
      readonly verifyLiveState?: boolean | undefined;
    }
  | {
      readonly mode: "coordinates";
      readonly targetRef: CuaTargetRef;
      readonly point: CuaPoint;
      readonly unit?: CuaCoordinateUnit | undefined;
      readonly expectedControlGeneration: number;
      readonly expectedObservationRevision?: number | undefined;
      readonly deliveryMode?: "background" | "foreground" | undefined;
    };

export interface DesktopCuaParamsMap {
  readonly permissions: Record<string, never>;
  readonly health: Record<string, never>;
  readonly listApps: Record<string, never>;
  readonly listWindows: { readonly pid?: number | undefined };
  readonly observeWindow: {
    readonly pid: number;
    readonly windowId: string;
    readonly includeAccessibilityTree?: boolean | undefined;
    readonly includeScreenshot?: boolean | undefined;
  };
  readonly click: DesktopCuaClickParams;
  readonly typeText: {
    readonly targetRef: CuaTargetRef;
    readonly text: string;
    readonly expectedControlGeneration: number;
    readonly expectedObservationRevision?: number | undefined;
    readonly isSecret?: boolean | undefined;
  };
  readonly pressKey: {
    readonly targetRef: CuaTargetRef;
    readonly key: string;
    readonly modifiers?: ReadonlyArray<string> | undefined;
    readonly expectedControlGeneration: number;
    readonly expectedObservationRevision?: number | undefined;
  };
  readonly scroll: {
    readonly targetRef: CuaTargetRef;
    readonly scroll: DesktopScroll;
    readonly expectedControlGeneration: number;
    readonly expectedObservationRevision?: number | undefined;
  };
  readonly launchApp: {
    readonly launch: DesktopLaunch;
    readonly expectedControlGeneration: number;
    readonly deliveryMode?: "background" | "foreground" | undefined;
  };
  readonly invokeMenu: {
    readonly targetRef: CuaTargetRef;
    readonly path: ReadonlyArray<string>;
    readonly expectedControlGeneration: number;
    readonly expectedObservationRevision?: number | undefined;
    readonly deliveryMode?: "background" | "foreground" | undefined;
  };
  readonly setSensitiveLock: {
    readonly reason?: string | undefined;
    readonly bumpControlGeneration?: boolean | undefined;
  };
  readonly clearSensitiveLock: {
    readonly reason?: string | undefined;
    readonly bumpControlGeneration?: boolean | undefined;
  };
  readonly dispose: Record<string, never>;
}

export interface DesktopCuaResultMap {
  readonly permissions: DesktopCuaPermissionsResult;
  readonly health: DesktopCuaHealthResult;
  readonly listApps: CuaActionOutcome<ReadonlyArray<CuaDriverAppInfo>>;
  readonly listWindows: CuaActionOutcome<ReadonlyArray<DesktopCuaWindowInfo>>;
  readonly observeWindow: CuaActionOutcome<DesktopCuaWindowObservation>;
  readonly click: CuaActionOutcome<CuaDriverActionResult>;
  readonly typeText: CuaActionOutcome<CuaDriverToolResult>;
  readonly pressKey: CuaActionOutcome<CuaDriverToolResult>;
  readonly scroll: CuaActionOutcome<CuaDriverToolResult>;
  readonly launchApp: CuaActionOutcome<DesktopLaunchedApp>;
  readonly invokeMenu: CuaActionOutcome<CuaDriverToolResult>;
  readonly setSensitiveLock: DesktopCuaSensitiveLockResult;
  readonly clearSensitiveLock: DesktopCuaSensitiveLockResult;
  readonly dispose: { readonly disposed: true };
}

export type DesktopCuaMethod = keyof DesktopCuaParamsMap;

export type DesktopCuaProcessErrorCode =
  | "cancelled"
  | "disposed"
  | "timeout"
  | "unavailable"
  | "worker_crashed"
  | "worker_error"
  | "worker_start_timeout";

export type DesktopCuaIpcRequest<M extends DesktopCuaMethod = DesktopCuaMethod> = {
  readonly type: "request";
  readonly id: string;
  readonly method: M;
  readonly params: DesktopCuaParamsMap[M];
  readonly controlGeneration?: number | undefined;
};

export interface DesktopCuaIpcCancel {
  readonly type: "cancel";
  readonly id: string;
  readonly reason?: string | undefined;
}

export type DesktopCuaParentMessage = DesktopCuaIpcRequest | DesktopCuaIpcCancel;

export type DesktopCuaWorkerMessage =
  | "ready"
  | {
      readonly type: "response";
      readonly id: string;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly type: "response";
      readonly id: string;
      readonly ok: false;
      readonly errorCode: DesktopCuaProcessErrorCode;
      readonly message: string;
    };

export type DesktopCuaProcessResult<T> =
  | { readonly ok: true; readonly result: T }
  | {
      readonly ok: false;
      readonly errorCode: DesktopCuaProcessErrorCode;
      readonly message: string;
      readonly dispatched: boolean;
    };

export interface DesktopCuaRequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  readonly controlGeneration?: number | undefined;
}

export interface DesktopCuaPendingRequest<T> {
  readonly id: string;
  readonly result: Promise<DesktopCuaProcessResult<T>>;
  readonly cancel: (reason?: string) => void;
}

export interface DesktopCuaExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error?: Error | undefined;
  readonly expected: boolean;
}

export interface DesktopCuaProcess {
  readonly alive: boolean;
  readonly pid: number | undefined;
  readonly ready: Promise<boolean>;
  readonly send: <M extends DesktopCuaMethod>(
    method: M,
    params: DesktopCuaParamsMap[M],
    options?: DesktopCuaRequestOptions,
  ) => DesktopCuaPendingRequest<DesktopCuaResultMap[M]>;
  readonly request: <M extends DesktopCuaMethod>(
    method: M,
    params: DesktopCuaParamsMap[M],
    options?: DesktopCuaRequestOptions,
  ) => Promise<DesktopCuaProcessResult<DesktopCuaResultMap[M]>>;
  readonly cancel: (requestId: string, reason?: string) => void;
  readonly cancelAll: (reason?: string) => number;
  readonly dispose: () => Promise<void>;
  readonly onExit: (listener: (info: DesktopCuaExitInfo) => void) => () => void;
}

export interface StartDesktopCuaProcessOptions {
  readonly readyTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly disposeGraceMs?: number | undefined;
  readonly killTimeoutMs?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

interface PendingEntry {
  readonly id: string;
  readonly request: DesktopCuaIpcRequest;
  dispatched: boolean;
  readonly resolve: (result: DesktopCuaProcessResult<unknown>) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  cleanupAbort: (() => void) | undefined;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return fallback;
}

function createUnavailableProcess(reason: string): DesktopCuaProcess {
  let nextId = 0;
  const send: DesktopCuaProcess["send"] = () => {
    nextId += 1;
    return {
      id: `unavailable-${nextId}`,
      result: Promise.resolve({
        ok: false,
        errorCode: "unavailable",
        message: reason,
        dispatched: false,
      }),
      cancel: () => undefined,
    };
  };
  return {
    alive: false,
    pid: undefined,
    ready: Promise.resolve(false),
    send,
    request: (method, params, options) => send(method, params, options).result,
    cancel: () => undefined,
    cancelAll: () => 0,
    dispose: () => Promise.resolve(),
    onExit: () => () => undefined,
  };
}

function isWorkerMessage(raw: unknown): raw is DesktopCuaWorkerMessage {
  if (raw === "ready") return true;
  if (typeof raw !== "object" || raw === null) return false;
  const candidate = raw as {
    readonly type?: unknown;
    readonly id?: unknown;
    readonly ok?: unknown;
  };
  return (
    candidate.type === "response" &&
    typeof candidate.id === "string" &&
    typeof candidate.ok === "boolean"
  );
}

export function startDesktopCuaProcess(
  workerPath: string,
  options?: StartDesktopCuaProcessOptions,
): DesktopCuaProcess {
  const readyTimeoutMs = options?.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const defaultRequestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const disposeGraceMs = options?.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS;
  const killTimeoutMs = options?.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS;

  let worker: NodeChildProcess.ChildProcess;
  try {
    worker = NodeChildProcess.fork(workerPath, ["serve"], {
      // No execPath: Electron picks its Helper, which macOS covers with this app's permissions.
      // The main binary would show up as a second copy of the app in the Dock and app switcher.
      env: {
        ...process.env,
        ...options?.env,
        ELECTRON_RUN_AS_NODE: "1",
      },
      execArgv: [],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
  } catch (error) {
    return createUnavailableProcess(
      `Failed to spawn desktop CUA worker: ${errorMessage(error, "fork failed")}`,
    );
  }

  let isReady = false;
  let exited = false;
  let disposing = false;
  let nextRequestId = 0;
  let disposePromise: Promise<void> | undefined;

  const readyDeferred = Promise.withResolvers<boolean>();
  const exitDeferred = Promise.withResolvers<void>();
  const pending = new Map<string, PendingEntry>();
  const queuedBeforeReady: Array<PendingEntry> = [];
  const exitListeners = new Set<(info: DesktopCuaExitInfo) => void>();

  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let termTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let reapFallbackTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = (timer: ReturnType<typeof setTimeout> | undefined) => {
    if (timer !== undefined) clearTimeout(timer);
  };

  const clearEntryResources = (entry: PendingEntry) => {
    clearTimer(entry.timer);
    entry.timer = undefined;
    entry.cleanupAbort?.();
    entry.cleanupAbort = undefined;
  };

  const settleEntry = (entry: PendingEntry, result: DesktopCuaProcessResult<unknown>) => {
    if (!pending.delete(entry.id)) return;
    clearEntryResources(entry);
    entry.resolve(result);
  };

  const settleAllPending = (errorCode: DesktopCuaProcessErrorCode, message: string) => {
    queuedBeforeReady.length = 0;
    for (const entry of Array.from(pending.values())) {
      settleEntry(entry, {
        ok: false,
        errorCode,
        message,
        dispatched: entry.dispatched,
      });
    }
  };

  const sendCancelToWorker = (requestId: string, reason?: string) => {
    if (exited || !isReady || !worker.connected) return;
    const cancelMsg: DesktopCuaIpcCancel = {
      type: "cancel",
      id: requestId,
      ...(reason !== undefined ? { reason } : {}),
    };
    try {
      worker.send(cancelMsg, () => undefined);
    } catch {
      // Worker channel already closed; exit handler settles remaining entries.
    }
  };

  const cancelPending = (
    requestId: string,
    errorCode: "cancelled" | "timeout",
    reason?: string,
  ) => {
    const entry = pending.get(requestId);
    if (entry === undefined) return;
    const wasDispatched = entry.dispatched;
    settleEntry(entry, {
      ok: false,
      errorCode,
      message:
        reason ??
        (errorCode === "timeout"
          ? `Desktop CUA request "${entry.request.method}" timed out`
          : `Desktop CUA request "${entry.request.method}" cancelled`),
      dispatched: wasDispatched,
    });
    if (wasDispatched) {
      sendCancelToWorker(requestId, reason);
    }
  };

  const terminateWorker = (info: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly error?: Error | undefined;
    readonly errorCode: DesktopCuaProcessErrorCode;
    readonly message: string;
  }) => {
    if (exited) return;
    exited = true;
    clearTimer(readyTimer);
    clearTimer(termTimer);
    clearTimer(killTimer);
    clearTimer(reapFallbackTimer);
    readyTimer = undefined;
    termTimer = undefined;
    killTimer = undefined;
    reapFallbackTimer = undefined;

    readyDeferred.resolve(false);
    settleAllPending(info.errorCode, info.message);
    exitDeferred.resolve();

    const exitInfo: DesktopCuaExitInfo = {
      code: info.code,
      signal: info.signal,
      ...(info.error !== undefined ? { error: info.error } : {}),
      expected: disposing,
    };
    for (const listener of Array.from(exitListeners)) {
      try {
        listener(exitInfo);
      } catch {
        // Ignore exit listener defects so teardown always completes.
      }
    }
  };

  const dispatchEntry = (entry: PendingEntry) => {
    if (exited || !pending.has(entry.id)) return;
    if (!worker.connected) {
      settleEntry(entry, {
        ok: false,
        errorCode: "worker_crashed",
        message: "Desktop CUA worker IPC channel is disconnected",
        dispatched: false,
      });
      return;
    }
    entry.dispatched = true;
    try {
      worker.send(entry.request, (error) => {
        if (error !== null) {
          settleEntry(entry, {
            ok: false,
            errorCode: "worker_crashed",
            message: `Failed to send IPC request to desktop CUA worker: ${error.message}`,
            dispatched: true,
          });
        }
      });
    } catch (error) {
      settleEntry(entry, {
        ok: false,
        errorCode: "worker_crashed",
        message: `Failed to send IPC request to desktop CUA worker: ${errorMessage(error, "send failed")}`,
        dispatched: true,
      });
    }
  };

  readyTimer = setTimeout(() => {
    if (isReady || exited) return;
    const message = `Desktop CUA worker failed to become ready within ${readyTimeoutMs}ms`;
    try {
      worker.kill("SIGKILL");
    } catch {
      // Child may already be exiting.
    }
    terminateWorker({
      code: null,
      signal: "SIGKILL",
      errorCode: "worker_start_timeout",
      message,
    });
  }, readyTimeoutMs);
  readyTimer.unref();

  worker.on("message", (rawMessage) => {
    if (exited || !isWorkerMessage(rawMessage)) return;
    if (rawMessage === "ready") {
      if (isReady) return;
      isReady = true;
      clearTimer(readyTimer);
      readyTimer = undefined;
      readyDeferred.resolve(true);
      const queued = queuedBeforeReady.splice(0, queuedBeforeReady.length);
      for (const entry of queued) {
        dispatchEntry(entry);
      }
      return;
    }

    const entry = pending.get(rawMessage.id);
    if (entry === undefined) return;
    if (rawMessage.ok) {
      settleEntry(entry, { ok: true, result: rawMessage.result });
    } else {
      settleEntry(entry, {
        ok: false,
        errorCode: rawMessage.errorCode,
        message: rawMessage.message,
        dispatched: entry.dispatched,
      });
    }
  });

  worker.once("error", (error) => {
    terminateWorker({
      code: null,
      signal: null,
      error,
      errorCode: isReady ? "worker_crashed" : "unavailable",
      message: `Desktop CUA worker error: ${error.message}`,
    });
  });

  worker.once("exit", (code, signal) => {
    const detail =
      signal !== null ? `signal ${signal}` : `code ${code === null ? "unknown" : String(code)}`;
    terminateWorker({
      code,
      signal,
      errorCode: disposing ? "disposed" : isReady ? "worker_crashed" : "unavailable",
      message: disposing
        ? "Desktop CUA worker disposed"
        : `Desktop CUA worker exited unexpectedly (${detail})`,
    });
  });

  const send: DesktopCuaProcess["send"] = <M extends DesktopCuaMethod>(
    method: M,
    params: DesktopCuaParamsMap[M],
    requestOptions?: DesktopCuaRequestOptions,
  ): DesktopCuaPendingRequest<DesktopCuaResultMap[M]> => {
    nextRequestId += 1;
    const id = `cua-req-${nextRequestId}`;

    if (disposing || exited) {
      return {
        id,
        result: Promise.resolve({
          ok: false,
          errorCode: disposing ? "disposed" : "worker_crashed",
          message: disposing
            ? "Desktop CUA worker is disposing"
            : "Desktop CUA worker is no longer running",
          dispatched: false,
        }),
        cancel: () => undefined,
      };
    }

    if (requestOptions?.signal?.aborted) {
      return {
        id,
        result: Promise.resolve({
          ok: false,
          errorCode: "cancelled",
          message: errorMessage(requestOptions.signal.reason, "Request cancelled before dispatch"),
          dispatched: false,
        }),
        cancel: () => undefined,
      };
    }

    const deferred = Promise.withResolvers<DesktopCuaProcessResult<DesktopCuaResultMap[M]>>();
    const request: DesktopCuaIpcRequest<M> = {
      type: "request",
      id,
      method,
      params,
      ...(requestOptions?.controlGeneration !== undefined
        ? { controlGeneration: requestOptions.controlGeneration }
        : {}),
    };

    const entry: PendingEntry = {
      id,
      request,
      dispatched: false,
      resolve: (result) =>
        deferred.resolve(result as DesktopCuaProcessResult<DesktopCuaResultMap[M]>),
      timer: undefined,
      cleanupAbort: undefined,
    };

    const timeoutMs = requestOptions?.timeoutMs ?? defaultRequestTimeoutMs;
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      entry.timer = setTimeout(() => {
        cancelPending(
          id,
          "timeout",
          `Desktop CUA request "${method}" timed out after ${timeoutMs}ms`,
        );
      }, timeoutMs);
      entry.timer.unref();
    }

    const signal = requestOptions?.signal;
    if (signal !== undefined) {
      const onAbort = () => {
        cancelPending(id, "cancelled", errorMessage(signal.reason, "Request aborted"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      entry.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
    }

    pending.set(id, entry);
    if (isReady) {
      dispatchEntry(entry);
    } else {
      queuedBeforeReady.push(entry);
    }

    return {
      id,
      result: deferred.promise,
      cancel: (reason) => cancelPending(id, "cancelled", reason),
    };
  };

  const cancelAll = (reason?: string): number => {
    const ids = [...pending.keys()];
    for (const id of ids) {
      cancelPending(id, "cancelled", reason ?? "Cancelled all in-flight desktop CUA requests");
    }
    return ids.length;
  };

  const dispose = (): Promise<void> => {
    if (disposePromise !== undefined) return disposePromise;
    disposing = true;
    clearTimer(readyTimer);
    readyTimer = undefined;
    settleAllPending("disposed", "Desktop CUA worker disposed");

    if (exited) {
      disposePromise = Promise.resolve();
      return disposePromise;
    }

    const sendTerm = () => {
      if (exited) return;
      try {
        worker.kill("SIGTERM");
      } catch {
        // Child may already have exited.
      }
    };

    const sendForceKill = () => {
      if (exited) return;
      try {
        worker.kill("SIGKILL");
      } catch {
        // Child may already have exited.
      }
      // Wait for the kernel to reap the child and emit "exit", with a hard fallback so dispose never hangs.
      reapFallbackTimer = setTimeout(() => {
        terminateWorker({
          code: null,
          signal: "SIGKILL",
          errorCode: "disposed",
          message: "Desktop CUA worker force-killed on dispose",
        });
      }, killTimeoutMs);
      reapFallbackTimer.unref();
    };

    if (isReady && worker.connected) {
      const disposeRequest: DesktopCuaIpcRequest<"dispose"> = {
        type: "request",
        id: `cua-dispose-${nextRequestId + 1}`,
        method: "dispose",
        params: {},
      };
      try {
        worker.send(disposeRequest, () => undefined);
      } catch {
        sendTerm();
      }
      termTimer = setTimeout(sendTerm, disposeGraceMs);
      termTimer.unref();
      killTimer = setTimeout(sendForceKill, disposeGraceMs + killTimeoutMs);
      killTimer.unref();
    } else {
      sendTerm();
      killTimer = setTimeout(sendForceKill, killTimeoutMs);
      killTimer.unref();
    }

    disposePromise = exitDeferred.promise;
    return disposePromise;
  };

  return {
    get alive() {
      return !exited && !disposing && worker.exitCode === null && worker.signalCode === null;
    },
    get pid() {
      return worker.pid;
    },
    ready: readyDeferred.promise,
    send,
    request: (method, params, requestOptions) => send(method, params, requestOptions).result,
    cancel: (requestId, reason) => cancelPending(requestId, "cancelled", reason),
    cancelAll,
    dispose,
    onExit: (listener) => {
      exitListeners.add(listener);
      return () => {
        exitListeners.delete(listener);
      };
    },
  };
}
