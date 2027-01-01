import { describe, expect, it } from "vite-plus/test";

import type { DesktopCuaDisclosureState, DesktopCuaHost } from "./DesktopCuaHost.ts";
import {
  SC_STREAM_ERROR_SYSTEM_STOPPED,
  SC_STREAM_ERROR_USER_STOPPED,
  createDesktopLivePreviewStreamController,
  type DesktopLivePreviewFrame,
  type DesktopLivePreviewSessionBinding,
  type DesktopLivePreviewStreamCallbacks,
  type DesktopLivePreviewStreamHandle,
  type DesktopLivePreviewTransport,
} from "./DesktopLivePreviewStream.ts";

function makeFrame(sequence: number): DesktopLivePreviewFrame {
  return {
    mimeType: "image/png",
    dataBase64: `frame-bytes-${sequence}`,
    width: 1280,
    height: 720,
    timestampMs: 10_000 + sequence * 33,
    sequence,
  };
}

function createFakePreviewHost() {
  let disposed = false;
  let pausedForHumanTakeover = false;
  let controlGeneration = 1;
  const sensitiveReasons = new Set<string>();
  let disclosureState: DesktopCuaDisclosureState = {
    phase: "idle",
    active: false,
    controlGeneration,
    sensitiveReasons: [],
    updatedAtMs: 1_000,
  };

  const listeners = new Set<(state: DesktopCuaDisclosureState) => void>();
  const takeoverCalls: Array<{
    readonly reason?: string | undefined;
    readonly sensitive?: boolean | undefined;
  }> = [];
  let observeWindowCalls = 0;

  const emitDisclosure = (patch: Partial<DesktopCuaDisclosureState>) => {
    disclosureState = {
      ...disclosureState,
      ...patch,
      controlGeneration,
      sensitiveReasons: [...sensitiveReasons],
      updatedAtMs: disclosureState.updatedAtMs + 1,
    };
    for (const listener of Array.from(listeners)) {
      listener(disclosureState);
    }
  };

  const host = {
    get disposed() {
      return disposed;
    },
    get pausedForHumanTakeover() {
      return pausedForHumanTakeover;
    },
    getControlGeneration: () => controlGeneration,
    getDisclosureState: () => disclosureState,
    subscribeDisclosure: (listener: (state: DesktopCuaDisclosureState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    observeWindow: async () => {
      observeWindowCalls += 1;
      emitDisclosure({
        phase: "seeing",
        active: true,
        target: { pid: 4001, windowId: "101", appName: "Calculator" },
      });
      return { status: "delivered" };
    },
    setSensitiveLock: async (reason = "sensitive_interval") => {
      sensitiveReasons.add(reason);
      emitDisclosure({ phase: "paused_sensitive", active: false, lastReason: reason });
      return {
        locked: true,
        controlGeneration,
        egressState: {
          sensitiveReasons: [...sensitiveReasons],
          secretTainted: false,
          recordingSuppressed: true,
        },
      };
    },
    clearSensitiveLock: async (reason?: string) => {
      if (reason === undefined) sensitiveReasons.clear();
      else sensitiveReasons.delete(reason);
      if (sensitiveReasons.size === 0 && !pausedForHumanTakeover) {
        emitDisclosure({ phase: "idle", active: false, lastReason: undefined });
      }
      return {
        locked: sensitiveReasons.size > 0,
        controlGeneration,
        egressState: {
          sensitiveReasons: [...sensitiveReasons],
          secretTainted: false,
          recordingSuppressed: sensitiveReasons.size > 0,
        },
      };
    },
    interruptForHumanTakeover: (opts?: {
      readonly reason?: string | undefined;
      readonly sensitive?: boolean | undefined;
    }) => {
      const reason = opts?.reason ?? "human_takeover";
      takeoverCalls.push(opts ?? {});
      controlGeneration += 1;
      pausedForHumanTakeover = true;
      if (opts?.sensitive === true) sensitiveReasons.add("human_takeover");
      emitDisclosure({
        phase: sensitiveReasons.size > 0 ? "paused_sensitive" : "paused_human",
        active: false,
        lastReason: reason,
      });
      return {
        controlGeneration,
        paused: true as const,
        cancelledRequests: 0,
        reason,
      };
    },
    resumeAfterHumanTakeover: async () => {
      pausedForHumanTakeover = false;
      sensitiveReasons.delete("human_takeover");
      controlGeneration += 1;
      emitDisclosure({
        phase: sensitiveReasons.size > 0 ? "paused_sensitive" : "idle",
        active: false,
        lastReason: undefined,
      });
      return { controlGeneration, paused: false as const };
    },
    endLease: (reason?: string) => {
      emitDisclosure({
        phase: "stopped",
        active: false,
        target: undefined,
        cursor: undefined,
        lastReason: reason ?? "lease_ended",
      });
      return disclosureState;
    },
    dispose: async () => {
      disposed = true;
      emitDisclosure({ phase: "stopped", active: false, lastReason: "disposed" });
    },
  } as unknown as DesktopCuaHost;

  return {
    host,
    emitDisclosure,
    bumpControlGeneration: () => {
      controlGeneration += 1;
      emitDisclosure({});
    },
    takeoverCalls,
    getObserveWindowCalls: () => observeWindowCalls,
  };
}

interface MockStreamSession {
  readonly binding: DesktopLivePreviewSessionBinding;
  readonly callbacks: DesktopLivePreviewStreamCallbacks;
  stopCalls: number;
}

function createMockTransport() {
  const sessions: Array<MockStreamSession> = [];
  let pendingStart:
    | {
        readonly resolve: (handle: DesktopLivePreviewStreamHandle) => void;
        readonly reject: (error: Error) => void;
        readonly session: MockStreamSession;
      }
    | undefined;
  let deferNextStart = false;

  const transport: DesktopLivePreviewTransport = {
    start: (binding, callbacks) => {
      const session: MockStreamSession = {
        binding,
        callbacks,
        stopCalls: 0,
      };
      sessions.push(session);
      const handle: DesktopLivePreviewStreamHandle = {
        stop: () => {
          session.stopCalls += 1;
        },
      };
      if (deferNextStart) {
        deferNextStart = false;
        const deferred = Promise.withResolvers<DesktopLivePreviewStreamHandle>();
        pendingStart = { resolve: deferred.resolve, reject: deferred.reject, session };
        return deferred.promise;
      }
      return handle;
    },
  };

  return {
    transport,
    sessions,
    deferNextStart: () => {
      deferNextStart = true;
    },
    resolvePendingStart: () => {
      if (pendingStart === undefined) throw new Error("No pending start");
      const current = pendingStart;
      pendingStart = undefined;
      current.resolve({
        stop: () => {
          current.session.stopCalls += 1;
        },
      });
    },
  };
}

describe("DesktopLivePreviewStream", () => {
  it("never opens automatically during normal one-shot turns; opens only via explicit openForPreview()", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const receivedFrames: Array<DesktopLivePreviewFrame> = [];

    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
    });
    const unsub = controller.subscribeFrames((frame) => receivedFrames.push(frame));

    // Normal one-shot observe/act disclosure transitions MUST NOT start any OS capture stream.
    fakeHost.emitDisclosure({
      phase: "reading_controls",
      active: true,
      target: { pid: 4001, windowId: "101", appName: "Calculator" },
    });
    fakeHost.emitDisclosure({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101", appName: "Calculator" },
    });
    fakeHost.emitDisclosure({
      phase: "acting",
      active: true,
      target: { pid: 4001, windowId: "101", appName: "Calculator" },
    });

    expect(mock.sessions).toHaveLength(0);
    expect(controller.getState().status).toBe("idle");
    expect(controller.getLatestFrame()).toBeUndefined();

    // Explicit user preview open binds (leaseId, pid, windowId, controlGeneration).
    const opened = await controller.openForPreview({
      leaseId: "lease-calc-1",
      pid: 4001,
      windowId: 101n,
    });
    expect(opened.ok).toBe(true);
    expect(mock.sessions).toHaveLength(1);
    expect(mock.sessions[0]!.binding).toEqual({
      leaseId: "lease-calc-1",
      pid: 4001,
      windowId: "101",
      controlGeneration: 1,
    });
    expect(controller.getState()).toMatchObject({
      status: "streaming",
      admittingFrames: true,
      session: {
        leaseId: "lease-calc-1",
        pid: 4001,
        windowId: "101",
        controlGeneration: 1,
      },
    });

    const f1 = makeFrame(1);
    mock.sessions[0]!.callbacks.onFrame(f1);
    expect(receivedFrames).toEqual([f1]);
    expect(controller.getLatestFrame()).toEqual(f1);

    unsub();
    await controller.dispose();
    expect(mock.sessions[0]!.stopCalls).toBe(1);
  });

  it("refuses to open when host is pausedForHumanTakeover or has active sensitiveReasons", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
    });

    await fakeHost.host.setSensitiveLock("password_input");
    const sensitiveAttempt = await controller.openForPreview({
      leaseId: "lease-1",
      pid: 4001,
      windowId: "101",
    });
    expect(sensitiveAttempt.ok).toBe(false);
    expect(mock.sessions).toHaveLength(0);

    await fakeHost.host.clearSensitiveLock("password_input");
    fakeHost.host.interruptForHumanTakeover({ reason: "operator_escape" });
    const pausedAttempt = await controller.openForPreview({
      leaseId: "lease-1",
      pid: 4001,
      windowId: "101",
    });
    expect(pausedAttempt.ok).toBe(false);
    expect(mock.sessions).toHaveLength(0);

    await controller.dispose();
  });

  it("synchronously blocks frame egress, clears cached frames, invalidates late frames, and tears down on sensitive lock, human takeover, endLease, idle, controlGeneration change, and close()", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const receivedFrames: Array<DesktopLivePreviewFrame> = [];
    const clearedReasons: Array<string> = [];

    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
      onFrame: (frame) => receivedFrames.push(frame),
      onFramesCleared: (reason) => clearedReasons.push(reason),
    });

    const openAndDeliverOne = async (leaseId: string, seq: number) => {
      fakeHost.emitDisclosure({
        phase: "seeing",
        active: true,
        target: { pid: 4001, windowId: "101" },
      });
      const res = await controller.openForPreview({ leaseId, pid: 4001, windowId: "101" });
      expect(res.ok).toBe(true);
      const session = mock.sessions.at(-1)!;
      session.callbacks.onFrame(makeFrame(seq));
      expect(controller.getLatestFrame()?.sequence).toBe(seq);
      return session;
    };

    // 1. paused_sensitive
    const s1 = await openAndDeliverOne("lease-1", 1);
    const lockPromise = fakeHost.host.setSensitiveLock("vault_fill");
    // Must already be synchronously torn down before awaiting worker!
    expect(controller.getState().status).toBe("paused_sensitive");
    expect(controller.getState().admittingFrames).toBe(false);
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(s1.stopCalls).toBe(1);
    s1.callbacks.onFrame(makeFrame(99)); // late frame MUST be dropped
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1]);
    await lockPromise;
    await fakeHost.host.clearSensitiveLock("vault_fill");

    // 2. paused_human
    const s2 = await openAndDeliverOne("lease-2", 2);
    fakeHost.host.interruptForHumanTakeover({ reason: "hud_takeover" });
    expect(controller.getState().status).toBe("paused_human");
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(s2.stopCalls).toBe(1);
    s2.callbacks.onFrame(makeFrame(100));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1, 2]);
    await fakeHost.host.resumeAfterHumanTakeover();

    // 3. stopped (endLease)
    const s3 = await openAndDeliverOne("lease-3", 3);
    fakeHost.host.endLease("turn_complete");
    expect(controller.getState().status).toBe("closed");
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(s3.stopCalls).toBe(1);
    s3.callbacks.onFrame(makeFrame(101));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1, 2, 3]);

    // 4. idle transition
    const s4 = await openAndDeliverOne("lease-4", 4);
    fakeHost.emitDisclosure({ phase: "idle", active: false });
    expect(controller.getState().status).toBe("closed");
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(s4.stopCalls).toBe(1);

    // 5. controlGeneration change without phase change
    const s5 = await openAndDeliverOne("lease-5", 5);
    fakeHost.bumpControlGeneration();
    expect(controller.getState().status).toBe("closed");
    expect(controller.getState().lastReason).toBe("control_generation_changed");
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(s5.stopCalls).toBe(1);
    s5.callbacks.onFrame(makeFrame(102));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1, 2, 3, 4, 5]);

    // 6. explicit close()
    const s6 = await openAndDeliverOne("lease-6", 6);
    await controller.close("user_collapsed_preview");
    expect(controller.getState().status).toBe("closed");
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(s6.stopCalls).toBe(1);
    s6.callbacks.onFrame(makeFrame(103));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(clearedReasons).toHaveLength(6);

    await controller.dispose();
  });

  it("closes mid-startup enterSensitive race: immediately stops late-resolved OS stream handle and drops all frames", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const receivedFrames: Array<DesktopLivePreviewFrame> = [];

    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
      onFrame: (frame) => receivedFrames.push(frame),
    });

    fakeHost.emitDisclosure({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101" },
    });

    mock.deferNextStart();
    const openPromise = controller.openForPreview({
      leaseId: "lease-race-1",
      pid: 4001,
      windowId: "101",
    });
    expect(controller.getState().status).toBe("starting");
    expect(mock.sessions).toHaveLength(1);
    const racingSession = mock.sessions[0]!;

    // Sensitive lock engages BEFORE transport.start() resolves!
    await fakeHost.host.setSensitiveLock("secret_prompt");
    expect(controller.getState().status).toBe("paused_sensitive");
    expect(controller.getState().admittingFrames).toBe(false);

    // Late OS stream handle finally resolves and attempts to emit frames.
    mock.resolvePendingStart();
    const result = await openPromise;

    expect(result.ok).toBe(false);
    expect(racingSession.stopCalls).toBe(1);
    expect(controller.getState().status).toBe("paused_sensitive");
    expect(controller.getState().admittingFrames).toBe(false);

    racingSession.callbacks.onFrame(makeFrame(1));
    expect(receivedFrames).toEqual([]);
    expect(controller.getLatestFrame()).toBeUndefined();

    await controller.dispose();
  });

  it("handles SC_STREAM_ERROR_USER_STOPPED (-3817) as terminal revocation + human takeover with zero snapshot fallback or auto-restart", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const receivedFrames: Array<DesktopLivePreviewFrame> = [];

    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
      onFrame: (frame) => receivedFrames.push(frame),
    });

    fakeHost.emitDisclosure({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101" },
    });

    const opened = await controller.openForPreview({
      leaseId: "lease-revoke",
      pid: 4001,
      windowId: "101",
    });
    expect(opened.ok).toBe(true);
    const session = mock.sessions[0]!;
    session.callbacks.onFrame(makeFrame(1));
    expect(controller.getLatestFrame()?.sequence).toBe(1);

    // User clicks macOS menu-bar "Stop Sharing" -> SCStreamErrorUserStopped (-3817).
    session.callbacks.onError({ code: SC_STREAM_ERROR_USER_STOPPED, message: "User stopped" });

    expect(controller.getState()).toMatchObject({
      status: "revoked",
      admittingFrames: false,
      hasFrame: false,
      lastErrorCode: SC_STREAM_ERROR_USER_STOPPED,
      lastReason: "os_stream_user_stopped",
    });
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(session.stopCalls).toBe(1);
    expect(fakeHost.takeoverCalls).toEqual([{ reason: "os_stream_user_stopped" }]);
    expect(fakeHost.host.pausedForHumanTakeover).toBe(true);
    // Zero fallback to one-shot snapshots and zero auto-restart!
    expect(fakeHost.getObserveWindowCalls()).toBe(0);
    expect(mock.sessions).toHaveLength(1);

    // Late frames after -3817 MUST be dropped.
    session.callbacks.onFrame(makeFrame(2));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1]);

    // Attempting to reopen while still paused MUST refuse and preserve "revoked" status.
    const reopenWhilePaused = await controller.openForPreview({
      leaseId: "lease-revoke-2",
      pid: 4001,
      windowId: "101",
    });
    expect(reopenWhilePaused.ok).toBe(false);
    expect(controller.getState().status).toBe("revoked");
    expect(mock.sessions).toHaveLength(1);

    // Also verify string kind: "user_stopped" behaves identically after explicit human resume.
    await fakeHost.host.resumeAfterHumanTakeover();
    const reopened = await controller.openForPreview({
      leaseId: "lease-after-resume",
      pid: 4001,
      windowId: "101",
    });
    expect(reopened.ok).toBe(true);
    mock.sessions[1]!.callbacks.onError({ kind: "user_stopped" });
    expect(controller.getState().status).toBe("revoked");
    expect(controller.getState().lastErrorCode).toBe(SC_STREAM_ERROR_USER_STOPPED);
    expect(fakeHost.takeoverCalls).toEqual([
      { reason: "os_stream_user_stopped" },
      { reason: "os_stream_user_stopped" },
    ]);

    await controller.dispose();
  });

  it("handles SC_STREAM_ERROR_SYSTEM_STOPPED (-3821) by pausing cleanly, clearing frames, and never auto-restarting", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const receivedFrames: Array<DesktopLivePreviewFrame> = [];

    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
      onFrame: (frame) => receivedFrames.push(frame),
    });

    fakeHost.emitDisclosure({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101" },
    });

    const opened = await controller.openForPreview({
      leaseId: "lease-sys-stop",
      pid: 4001,
      windowId: "101",
    });
    expect(opened.ok).toBe(true);
    const session = mock.sessions[0]!;
    session.callbacks.onFrame(makeFrame(1));
    expect(controller.getLatestFrame()?.sequence).toBe(1);

    session.callbacks.onError({
      code: SC_STREAM_ERROR_SYSTEM_STOPPED,
      message: "Display went to sleep",
    });

    expect(controller.getState()).toMatchObject({
      status: "paused_system",
      admittingFrames: false,
      hasFrame: false,
      lastErrorCode: SC_STREAM_ERROR_SYSTEM_STOPPED,
      lastReason: "os_stream_system_stopped",
    });
    expect(controller.getLatestFrame()).toBeUndefined();
    expect(session.stopCalls).toBe(1);
    // System-stopped pauses cleanly without invoking human takeover, auto-restarting, or snapshot fallback.
    expect(fakeHost.takeoverCalls).toEqual([]);
    expect(fakeHost.getObserveWindowCalls()).toBe(0);
    expect(mock.sessions).toHaveLength(1);

    session.callbacks.onFrame(makeFrame(2));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1]);

    await controller.dispose();
  });

  it("invalidates prior session epoch on replacement and closes mid-startup endLease/close races", async () => {
    const fakeHost = createFakePreviewHost();
    const mock = createMockTransport();
    const receivedFrames: Array<DesktopLivePreviewFrame> = [];

    const controller = createDesktopLivePreviewStreamController(fakeHost.host, {
      transport: mock.transport,
      onFrame: (frame) => receivedFrames.push(frame),
    });

    fakeHost.emitDisclosure({
      phase: "seeing",
      active: true,
      target: { pid: 4001, windowId: "101" },
    });

    // Replace active session -> old session stops and late frames/errors from old epoch are ignored.
    const first = await controller.openForPreview({
      leaseId: "lease-a",
      pid: 4001,
      windowId: "101",
    });
    expect(first.ok).toBe(true);
    const s1 = mock.sessions[0]!;
    s1.callbacks.onFrame(makeFrame(1));

    const second = await controller.openForPreview({
      leaseId: "lease-b",
      pid: 4001,
      windowId: "202",
    });
    expect(second.ok).toBe(true);
    const s2 = mock.sessions[1]!;
    expect(s1.stopCalls).toBe(1);
    s1.callbacks.onFrame(makeFrame(999));
    s1.callbacks.onError({ code: SC_STREAM_ERROR_USER_STOPPED });
    expect(controller.getState().status).toBe("streaming");
    expect(fakeHost.takeoverCalls).toEqual([]);

    s2.callbacks.onFrame(makeFrame(2));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1, 2]);

    // Mid-startup endLease race: late-resolved handle stops immediately and admits zero frames.
    await controller.close();
    mock.deferNextStart();
    const pendingOpen = controller.openForPreview({
      leaseId: "lease-c",
      pid: 4001,
      windowId: "303",
    });
    const s3 = mock.sessions[2]!;
    fakeHost.host.endLease("turn_ended");
    mock.resolvePendingStart();
    const raceResult = await pendingOpen;
    expect(raceResult.ok).toBe(false);
    expect(s3.stopCalls).toBe(1);
    s3.callbacks.onFrame(makeFrame(3));
    expect(receivedFrames.map((f) => f.sequence)).toEqual([1, 2]);

    await controller.dispose();
  });
});
