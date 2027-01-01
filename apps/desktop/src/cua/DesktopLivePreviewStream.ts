import type {
  DesktopCuaDisclosureState,
  DesktopCuaHost,
  DesktopCuaWindowIdInput,
} from "./DesktopCuaHost.ts";

/** macOS `SCStreamErrorDomain` code when the user clicks "Stop Sharing" in the OS menu bar. */
export const SC_STREAM_ERROR_USER_STOPPED = -3817;

/** macOS `SCStreamErrorDomain` code when the OS stops a stream (sleep, display/window teardown). */
export const SC_STREAM_ERROR_SYSTEM_STOPPED = -3821;

export type DesktopLivePreviewStatus =
  | "idle"
  | "starting"
  | "streaming"
  | "paused_sensitive"
  | "paused_human"
  | "paused_system"
  | "revoked"
  | "closed";

export interface DesktopLivePreviewSessionBinding {
  readonly leaseId: string;
  readonly pid: number;
  readonly windowId: string;
  readonly controlGeneration: number;
}

export interface DesktopLivePreviewFrame {
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly width: number;
  readonly height: number;
  /** The window's own corner radius in frame pixels, when the system reports it. */
  readonly cornerRadius?: number | undefined;
  readonly timestampMs: number;
  readonly sequence: number;
}

export interface DesktopLivePreviewStreamError {
  readonly code?: number | undefined;
  readonly kind?: "user_stopped" | "system_stopped" | "transport_error" | undefined;
  readonly message?: string | undefined;
}

export interface DesktopLivePreviewStreamHandle {
  readonly stop: () => void | Promise<void>;
}

export interface DesktopLivePreviewStreamCallbacks {
  readonly onFrame: (frame: DesktopLivePreviewFrame) => void;
  readonly onError: (error: DesktopLivePreviewStreamError) => void;
}

export interface DesktopLivePreviewTransport {
  readonly start: (
    binding: DesktopLivePreviewSessionBinding,
    callbacks: DesktopLivePreviewStreamCallbacks,
  ) => Promise<DesktopLivePreviewStreamHandle> | DesktopLivePreviewStreamHandle;
}

export interface DesktopLivePreviewState {
  readonly status: DesktopLivePreviewStatus;
  readonly session?: DesktopLivePreviewSessionBinding | undefined;
  readonly admittingFrames: boolean;
  readonly hasFrame: boolean;
  readonly lastErrorCode?: number | undefined;
  readonly lastReason?: string | undefined;
  readonly updatedAtMs: number;
}

export interface DesktopLivePreviewOpenInput {
  readonly leaseId: string;
  readonly pid: number;
  readonly windowId: DesktopCuaWindowIdInput;
}

export type DesktopLivePreviewOpenResult =
  | {
      readonly ok: true;
      readonly state: DesktopLivePreviewState;
    }
  | {
      readonly ok: false;
      readonly state: DesktopLivePreviewState;
      readonly reason: string;
    };

export interface DesktopLivePreviewStreamControllerOptions {
  readonly transport: DesktopLivePreviewTransport;
  readonly onFrame?:
    | ((frame: DesktopLivePreviewFrame, session: DesktopLivePreviewSessionBinding) => void)
    | undefined;
  readonly onFramesCleared?: ((reason: string) => void) | undefined;
  readonly now?: (() => number) | undefined;
}

export interface DesktopLivePreviewStreamController {
  readonly openForPreview: (
    input: DesktopLivePreviewOpenInput,
  ) => Promise<DesktopLivePreviewOpenResult>;
  readonly close: (reason?: string) => Promise<void>;
  readonly getState: () => DesktopLivePreviewState;
  readonly getLatestFrame: () => DesktopLivePreviewFrame | undefined;
  readonly subscribeState: (listener: (state: DesktopLivePreviewState) => void) => () => void;
  readonly subscribeFrames: (
    listener: (frame: DesktopLivePreviewFrame, session: DesktopLivePreviewSessionBinding) => void,
  ) => () => void;
  readonly dispose: () => Promise<void>;
}

function normalizeWindowId(windowId: DesktopCuaWindowIdInput): string {
  return typeof windowId === "bigint" ? windowId.toString() : String(windowId).trim();
}

function isUserStoppedError(error: DesktopLivePreviewStreamError): boolean {
  return error.code === SC_STREAM_ERROR_USER_STOPPED || error.kind === "user_stopped";
}

function isSystemStoppedError(error: DesktopLivePreviewStreamError): boolean {
  return error.code === SC_STREAM_ERROR_SYSTEM_STOPPED || error.kind === "system_stopped";
}

/**
 * Option C live-preview stream seam: opens only via explicit `openForPreview()`,
 * enforces fail-closed synchronous teardown, and revokes terminally on `-3817`.
 */
export function createDesktopLivePreviewStreamController(
  host: DesktopCuaHost,
  options: DesktopLivePreviewStreamControllerOptions,
): DesktopLivePreviewStreamController {
  // oxlint-disable-next-line effecttsgo/global-date -- Runs outside Effect; callers can inject options.now.
  const now = options.now ?? (() => Date.now());

  let currentEpoch = 0;
  let status: DesktopLivePreviewStatus = "idle";
  let activeSession: DesktopLivePreviewSessionBinding | undefined;
  let activeHandle: DesktopLivePreviewStreamHandle | undefined;
  let admittingFrames = false;
  let latestFrame: DesktopLivePreviewFrame | undefined;
  let lastErrorCode: number | undefined;
  let lastReason: string | undefined;
  let updatedAtMs = now();
  let disposed = false;
  let handlingRevocation = false;

  const stateListeners = new Set<(state: DesktopLivePreviewState) => void>();
  const frameListeners = new Set<
    (frame: DesktopLivePreviewFrame, session: DesktopLivePreviewSessionBinding) => void
  >();

  const buildState = (): DesktopLivePreviewState => ({
    status,
    ...(activeSession !== undefined ? { session: activeSession } : {}),
    admittingFrames,
    hasFrame: latestFrame !== undefined,
    ...(lastErrorCode !== undefined ? { lastErrorCode } : {}),
    ...(lastReason !== undefined ? { lastReason } : {}),
    updatedAtMs,
  });

  const emitState = (): DesktopLivePreviewState => {
    const snapshot = buildState();
    for (const listener of Array.from(stateListeners)) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors so stream teardown always completes.
      }
    }
    return snapshot;
  };

  const notifyFramesCleared = (reason: string) => {
    try {
      options.onFramesCleared?.(reason);
    } catch {
      // Ignore callback defects during fail-closed frame clearing.
    }
  };

  const stopHandleBestEffort = async (
    handle: DesktopLivePreviewStreamHandle | undefined,
  ): Promise<void> => {
    if (handle === undefined) return;
    try {
      await handle.stop();
    } catch {
      // Best-effort OS stream handle teardown.
    }
  };

  const checkHostCanStream = ():
    | { readonly allowed: true }
    | {
        readonly allowed: false;
        readonly status: DesktopLivePreviewStatus;
        readonly reason: string;
      } => {
    if (disposed || host.disposed) {
      return { allowed: false, status: "closed", reason: "host_disposed" };
    }
    const disclosure = host.getDisclosureState();
    if (disclosure.sensitiveReasons.length > 0 || disclosure.phase === "paused_sensitive") {
      return {
        allowed: false,
        status: "paused_sensitive",
        reason: disclosure.lastReason ?? "sensitive_lock_active",
      };
    }
    if (host.pausedForHumanTakeover || disclosure.phase === "paused_human") {
      return {
        allowed: false,
        status: "paused_human",
        reason: disclosure.lastReason ?? "human_takeover_paused",
      };
    }
    return { allowed: true };
  };

  /**
   * Synchronously closes frame admission & egress, bumps epoch (invalidating all
   * pending startups and late callbacks), clears cached preview frame, and tears
   * down the underlying stream handle.
   */
  const teardownSync = (
    nextStatus: DesktopLivePreviewStatus,
    reason: string,
    errorCode?: number,
  ): Promise<void> => {
    currentEpoch += 1;
    const hadFrame = latestFrame !== undefined;
    admittingFrames = false;
    latestFrame = undefined;
    const handleToStop = activeHandle;
    activeHandle = undefined;
    activeSession = undefined;
    status = nextStatus;
    lastReason = reason;
    lastErrorCode = errorCode;
    updatedAtMs = now();

    if (hadFrame) {
      notifyFramesCleared(reason);
    }
    emitState();
    return stopHandleBestEffort(handleToStop);
  };

  const onDisclosureUpdate = (disclosure: DesktopCuaDisclosureState) => {
    if (disposed || handlingRevocation) return;
    if (status !== "starting" && status !== "streaming") return;

    if (disclosure.phase === "paused_sensitive" || disclosure.sensitiveReasons.length > 0) {
      void teardownSync("paused_sensitive", disclosure.lastReason ?? "sensitive_lock_active");
      return;
    }

    if (disclosure.phase === "paused_human" || host.pausedForHumanTakeover) {
      void teardownSync("paused_human", disclosure.lastReason ?? "human_takeover");
      return;
    }

    if (disclosure.phase === "stopped" || disclosure.phase === "idle") {
      void teardownSync("closed", disclosure.lastReason ?? `lease_${disclosure.phase}`);
      return;
    }

    if (
      activeSession !== undefined &&
      disclosure.controlGeneration !== activeSession.controlGeneration
    ) {
      void teardownSync("closed", "control_generation_changed");
    }
  };

  const unsubscribeDisclosure = host.subscribeDisclosure(onDisclosureUpdate);

  const openForPreview = async (
    input: DesktopLivePreviewOpenInput,
  ): Promise<DesktopLivePreviewOpenResult> => {
    const leaseId = input.leaseId.trim();
    const windowId = normalizeWindowId(input.windowId);
    if (
      leaseId.length === 0 ||
      !Number.isSafeInteger(input.pid) ||
      input.pid <= 0 ||
      windowId.length === 0
    ) {
      return {
        ok: false,
        state: buildState(),
        reason: "invalid_preview_target",
      };
    }

    const preCheck = checkHostCanStream();
    if (!preCheck.allowed) {
      if (status !== "revoked" && status !== "starting" && status !== "streaming") {
        status = preCheck.status;
        lastReason = preCheck.reason;
        updatedAtMs = now();
        emitState();
      }
      return {
        ok: false,
        state: buildState(),
        reason: preCheck.reason,
      };
    }

    if (status === "starting" || status === "streaming") {
      await teardownSync("closed", "replaced_by_new_preview");
      const recheck = checkHostCanStream();
      if (!recheck.allowed) {
        return {
          ok: false,
          state: buildState(),
          reason: recheck.reason,
        };
      }
    }

    const binding: DesktopLivePreviewSessionBinding = {
      leaseId,
      pid: input.pid,
      windowId,
      controlGeneration: host.getControlGeneration(),
    };

    currentEpoch += 1;
    const attemptEpoch = currentEpoch;
    activeSession = binding;
    activeHandle = undefined;
    admittingFrames = false;
    latestFrame = undefined;
    lastErrorCode = undefined;
    lastReason = undefined;
    status = "starting";
    updatedAtMs = now();
    emitState();

    const callbacks: DesktopLivePreviewStreamCallbacks = {
      onFrame: (frame) => {
        if (attemptEpoch !== currentEpoch) return;
        if (!admittingFrames || status !== "streaming") return;
        const liveCheck = checkHostCanStream();
        if (!liveCheck.allowed) {
          void teardownSync(liveCheck.status, liveCheck.reason);
          return;
        }
        if (host.getControlGeneration() !== binding.controlGeneration) {
          void teardownSync("closed", "control_generation_changed");
          return;
        }
        const liveDisclosure = host.getDisclosureState();
        if (liveDisclosure.phase === "stopped") {
          void teardownSync("closed", liveDisclosure.lastReason ?? "lease_stopped");
          return;
        }

        latestFrame = frame;
        updatedAtMs = now();
        try {
          options.onFrame?.(frame, binding);
        } catch {
          // Isolate frame callback errors.
        }
        for (const listener of Array.from(frameListeners)) {
          try {
            listener(frame, binding);
          } catch {
            // Isolate frame subscriber errors.
          }
        }
      },

      onError: (error) => {
        if (attemptEpoch !== currentEpoch) return;

        if (isUserStoppedError(error)) {
          handlingRevocation = true;
          try {
            void teardownSync("revoked", "os_stream_user_stopped", SC_STREAM_ERROR_USER_STOPPED);
            if (!host.disposed) {
              host.interruptForHumanTakeover({ reason: "os_stream_user_stopped" });
            }
          } finally {
            handlingRevocation = false;
          }
          return;
        }

        if (isSystemStoppedError(error)) {
          void teardownSync(
            "paused_system",
            "os_stream_system_stopped",
            SC_STREAM_ERROR_SYSTEM_STOPPED,
          );
          return;
        }

        void teardownSync("closed", error.message ?? "stream_transport_error", error.code);
      },
    };

    let handle: DesktopLivePreviewStreamHandle;
    try {
      handle = await options.transport.start(binding, callbacks);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attemptEpoch === currentEpoch) {
        await teardownSync("closed", `stream_start_failed: ${message}`);
      }
      return {
        ok: false,
        state: buildState(),
        reason: lastReason ?? `stream_start_failed: ${message}`,
      };
    }

    // Re-check all invariants synchronously after transport startup resolves
    // (closes mid-startup enterSensitive / takeover / endLease / close races).
    const postCheck = checkHostCanStream();
    const epochCurrent = attemptEpoch === currentEpoch;
    const generationMatches = host.getControlGeneration() === binding.controlGeneration;

    if (!epochCurrent || !postCheck.allowed || !generationMatches) {
      await stopHandleBestEffort(handle);
      if (epochCurrent) {
        const nextStatus: DesktopLivePreviewStatus = !postCheck.allowed
          ? postCheck.status
          : "closed";
        const reason = !postCheck.allowed ? postCheck.reason : "control_generation_changed";
        await teardownSync(nextStatus, reason);
      }
      return {
        ok: false,
        state: buildState(),
        reason: lastReason ?? "stream_invalidated_during_startup",
      };
    }

    activeHandle = handle;
    status = "streaming";
    admittingFrames = true;
    updatedAtMs = now();
    emitState();
    return {
      ok: true,
      state: buildState(),
    };
  };

  const close = async (reason = "preview_closed"): Promise<void> => {
    if (status === "idle" && activeHandle === undefined && latestFrame === undefined) {
      return;
    }
    await teardownSync("closed", reason);
  };

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    unsubscribeDisclosure();
    await teardownSync("closed", "disposed");
    stateListeners.clear();
    frameListeners.clear();
  };

  return {
    openForPreview,
    close,
    getState: buildState,
    getLatestFrame: () => (admittingFrames && status === "streaming" ? latestFrame : undefined),
    subscribeState: (listener) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    subscribeFrames: (listener) => {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },
    dispose,
  };
}
