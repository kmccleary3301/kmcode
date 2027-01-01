import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { SpeechConversationEvent, ThreadId } from "@t3tools/contracts";
import {
  OmpVoiceError,
  type OmpVoiceLease,
  type OmpVoiceLeaseRequest,
  type OmpVoiceNativeEvent,
} from "@t3tools/provider-pi/server";
import { openSpeechConversation } from "@t3tools/shared/speechConversation";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import type * as NetAddress from "effect/net/NetAddress";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";

import { runOmpVoiceSocket, type OmpVoiceBridgeClient } from "./ompVoice.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechConversationEvent));
const THREAD_ID = ThreadId.make("thread-omp-voice-ws");

interface FakeLeaseControls {
  readonly lease: OmpVoiceLease;
  readonly emit: (event: OmpVoiceNativeEvent) => Effect.Effect<void>;
  readonly endEvents: Effect.Effect<void>;
  readonly closeSession: Effect.Effect<void>;
  readonly stopped: Deferred.Deferred<void>;
  readonly released: Deferred.Deferred<void>;
}

const makeFakeLease = (
  request: OmpVoiceLeaseRequest,
  handlers: {
    readonly onConnectLive?: (
      input: { readonly sdpOffer: string; readonly voice?: string },
      controls: FakeLeaseControls,
    ) => Effect.Effect<{ readonly sdpAnswer: string }, OmpVoiceError>;
    readonly onStartDictation?: (
      input: { readonly captureId: string },
      controls: FakeLeaseControls,
    ) => Effect.Effect<void, OmpVoiceError>;
    readonly onStop?: (controls: FakeLeaseControls) => Effect.Effect<{ readonly text?: string }>;
  } = {},
) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<OmpVoiceNativeEvent, Cause.Done>();
    const ended = yield* Deferred.make<"native_end" | "stopped" | "session_closed">();
    const stopped = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();

    const controls: FakeLeaseControls = {
      lease: undefined as unknown as OmpVoiceLease,
      emit: (event) => Queue.offer(events, event).pipe(Effect.asVoid),
      endEvents: Queue.end(events).pipe(Effect.asVoid),
      closeSession: Queue.end(events).pipe(
        Effect.andThen(Deferred.succeed(ended, "session_closed")),
        Effect.asVoid,
      ),
      stopped,
      released,
    };

    const lease: OmpVoiceLease = {
      threadId: request.threadId,
      mode: request.mode,
      ...(request.mode === "dictation" ? { captureId: request.captureId } : {}),
      events,
      ended,
      connectLive: (input) =>
        handlers.onConnectLive !== undefined
          ? handlers.onConnectLive(input, controls)
          : Effect.succeed({ sdpAnswer: "v=0\r\nfake-answer" }),
      startDictation: (input) =>
        handlers.onStartDictation !== undefined
          ? handlers.onStartDictation(input, controls)
          : Effect.void,
      stop: Effect.gen(function* () {
        yield* Deferred.succeed(stopped, undefined);
        const result = handlers.onStop !== undefined ? yield* handlers.onStop(controls) : {};
        yield* Queue.end(events);
        yield* Deferred.succeed(ended, "stopped");
        return result;
      }),
    };
    (controls as { lease: OmpVoiceLease }).lease = lease;

    yield* Effect.addFinalizer(() =>
      Deferred.succeed(released, undefined).pipe(
        Effect.andThen(Queue.end(events)),
        Effect.andThen(Deferred.succeed(ended, "stopped")),
        Effect.asVoid,
      ),
    );

    return controls;
  });

const withServer = Effect.fn("test.ompVoice.withServer")(function* (
  options: {
    readonly allowHostMic: boolean;
    readonly bridge: OmpVoiceBridgeClient;
  },
  run: (url: string) => Promise<void>,
) {
  const routes = HttpRouter.add(
    "GET",
    "/ws/voice",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      yield* runOmpVoiceSocket(socket, options.allowHostMic, options.bridge).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const url = `ws://${host}:${address.port}/ws/voice`;
  yield* Effect.promise(() => run(url));
});

function rawClient(url: string) {
  const socket = new WebSocket(url);
  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<number>();
  const events: SpeechConversationEvent[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<SpeechConversationEvent>> | undefined;
  socket.addEventListener("open", () => opened.resolve());
  socket.addEventListener("message", ({ data }) => {
    const event = decodeEvent(data);
    if (waiter) {
      waiter.resolve(event);
      waiter = undefined;
    } else {
      events.push(event);
    }
  });
  socket.addEventListener("close", (event) => {
    closed.resolve(event.code);
    waiter?.reject(new Error(`Socket closed (${event.code})`));
  });
  return {
    socket,
    opened: opened.promise,
    closed: closed.promise,
    sendRaw: (payload: string | Uint8Array) => socket.send(payload),
    next: () => {
      const event = events.shift();
      if (event) return Promise.resolve(event);
      waiter = Promise.withResolvers<SpeechConversationEvent>();
      return waiter.promise;
    },
  };
}

it.live("enforces allowHostMic on probe and rejects host dictation when false", () => {
  const bridge: OmpVoiceBridgeClient = {
    probe: ({ allowHostMic }) => Effect.succeed({ live: true, dictation: allowHostMic }),
    acquireLease: () => Effect.fail(new OmpVoiceError({ reason: "host_mic_forbidden" })),
  };
  return withServer({ allowHostMic: false, bridge }, async (url) => {
    const probeEvents: SpeechConversationEvent[] = [];
    const probeDone = Promise.withResolvers<void>();
    openSpeechConversation({
      url,
      command: { type: "probe", threadId: THREAD_ID },
      signal: new AbortController().signal,
      onEvent: (event) => {
        probeEvents.push(event);
        probeDone.resolve();
      },
    });
    await probeDone.promise;
    expect(probeEvents).toEqual([{ type: "available", live: true, dictation: false }]);

    const dictationEvents: SpeechConversationEvent[] = [];
    const dictationDone = Promise.withResolvers<void>();
    openSpeechConversation({
      url,
      command: { type: "dictation_start", threadId: THREAD_ID, captureId: "cap-remote" },
      signal: new AbortController().signal,
      onEvent: (event) => {
        dictationEvents.push(event);
        dictationDone.resolve();
      },
    });
    await dictationDone.promise;
    expect(dictationEvents).toEqual([
      {
        type: "error",
        message: "Host microphone dictation is only available on the local desktop app.",
      },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("rejects host live_start, arbitrary commands, and binary frames", () => {
  const bridge: OmpVoiceBridgeClient = {
    probe: () => Effect.succeed({ live: false, dictation: false }),
    acquireLease: () => Effect.die("must not acquire lease for rejected command"),
  };
  return withServer({ allowHostMic: true, bridge }, async (url) => {
    for (const payload of [
      JSON.stringify({ type: "live_start", threadId: THREAD_ID }),
      JSON.stringify({ type: "bash", command: "echo pwn" }),
      JSON.stringify({ type: "live_connect", threadId: THREAD_ID, sdpOffer: "   " }),
      new Uint8Array([1, 2, 3]),
    ]) {
      const conn = rawClient(url);
      await conn.opened;
      conn.sendRaw(payload);
      const event = await conn.next();
      expect(event.type).toBe("error");
      expect(await conn.closed).toBe(1008);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live(
  "bridges live_connect with openSpeechConversation, answers pings while connecting, and stops cleanly",
  () => {
    const allowConnectFinish = Promise.withResolvers<void>();
    const allowTranscript = Promise.withResolvers<void>();
    let activeCount = 0;

    const bridge: OmpVoiceBridgeClient = {
      probe: () => Effect.succeed({ live: true, dictation: false }),
      acquireLease: (request) =>
        Effect.gen(function* () {
          if (activeCount > 0) return yield* new OmpVoiceError({ reason: "busy" });
          activeCount += 1;
          yield* Effect.addFinalizer(() => Effect.sync(() => void (activeCount -= 1)));
          const leaseScope = yield* Effect.scope;
          const controls = yield* makeFakeLease(request, {
            onConnectLive: (input, ctrl) =>
              Effect.gen(function* () {
                expect(input).toEqual({ sdpOffer: "v=0\r\nsecret-sdp-offer", voice: "ash" });
                yield* ctrl.emit({ type: "live_phase", phase: "connecting" });
                yield* Effect.promise(() => allowConnectFinish.promise);
                yield* ctrl.emit({ type: "live_phase", phase: "listening" });
                yield* Effect.promise(() => allowTranscript.promise).pipe(
                  Effect.andThen(
                    ctrl.emit({
                      type: "live_transcript",
                      role: "user",
                      turn: 1,
                      text: "secret spoken transcript",
                      final: true,
                    }),
                  ),
                  Effect.forkIn(leaseScope),
                );
                return { sdpAnswer: "v=0\r\nsecret-sdp-answer" };
              }),
            onStop: (ctrl) => ctrl.emit({ type: "live_end" }).pipe(Effect.as({})),
          });
          return controls.lease;
        }),
    };

    const capturedLogs: string[] = [];
    const captureLogger = Logger.make(({ message, cause }) => {
      capturedLogs.push(JSON.stringify({ message, cause }));
    });

    return withServer({ allowHostMic: false, bridge }, async (url) => {
      // 1. Verify ping returns pong immediately even while live_connect is still pending.
      const conn = rawClient(url);
      await conn.opened;
      conn.sendRaw(
        JSON.stringify({
          type: "live_connect",
          threadId: THREAD_ID,
          sdpOffer: "v=0\r\nsecret-sdp-offer",
          voice: "ash",
        }),
      );
      expect(await conn.next()).toEqual({ type: "live_phase", phase: "connecting" });

      conn.sendRaw(JSON.stringify({ type: "ping" }));
      expect(await conn.next()).toEqual({ type: "pong" });

      // Second concurrent connection on the same thread gets busy error without disturbing the first.
      const second = rawClient(url);
      await second.opened;
      second.sendRaw(
        JSON.stringify({
          type: "live_connect",
          threadId: THREAD_ID,
          sdpOffer: "v=0\r\nother-offer",
        }),
      );
      expect(await second.next()).toEqual({
        type: "error",
        message: "A voice session is already active on this thread.",
      });
      expect(await second.closed).toBe(1008);

      allowConnectFinish.resolve();
      const settledEvents = [await conn.next(), await conn.next()];
      expect(settledEvents).toEqual(
        expect.arrayContaining([
          { type: "live_phase", phase: "listening" },
          { type: "connected", sdpAnswer: "v=0\r\nsecret-sdp-answer" },
        ]),
      );

      allowTranscript.resolve();
      expect(await conn.next()).toEqual({
        type: "live_transcript",
        role: "user",
        turn: 1,
        text: "secret spoken transcript",
        final: true,
      });

      conn.sendRaw(JSON.stringify({ type: "stop" }));
      expect(await conn.next()).toEqual({ type: "live_end" });
      expect(await conn.closed).toBe(1000);

      // Ensure no SDP or transcripts appeared in any log line.
      const allLogs = capturedLogs.join("\n");
      expect(allLogs).not.toContain("secret-sdp-offer");
      expect(allLogs).not.toContain("secret-sdp-answer");
      expect(allLogs).not.toContain("secret spoken transcript");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeHttpServer.layerTest, Logger.layer([captureLogger]))),
    );
  },
);

it.live("flushes dictation_end cleanly on stop via openSpeechConversation", () => {
  const bridge: OmpVoiceBridgeClient = {
    probe: () => Effect.succeed({ live: true, dictation: true }),
    acquireLease: (request) =>
      Effect.gen(function* () {
        const controls = yield* makeFakeLease(request, {
          onStartDictation: ({ captureId }, ctrl) =>
            ctrl.emit({ type: "dictation_state", captureId, state: "recording" }),
          onStop: (ctrl) =>
            ctrl
              .emit({
                type: "dictation_transcript",
                captureId: "cap-desktop",
                text: "dictated text",
              })
              .pipe(
                Effect.andThen(
                  ctrl.emit({
                    type: "dictation_end",
                    captureId: "cap-desktop",
                    text: "dictated text",
                  }),
                ),
                Effect.as({ text: "dictated text" }),
              ),
        });
        return controls.lease;
      }),
  };

  return withServer({ allowHostMic: true, bridge }, async (url) => {
    const received: SpeechConversationEvent[] = [];
    const recording = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const handle = openSpeechConversation({
      url,
      command: { type: "dictation_start", threadId: THREAD_ID, captureId: "cap-desktop" },
      signal: new AbortController().signal,
      onEvent: (event) => {
        received.push(event);
        if (event.type === "dictation_state" && event.state === "recording") recording.resolve();
        if (event.type === "dictation_end") ended.resolve();
      },
    });
    await recording.promise;
    handle.stop();
    await ended.promise;
    expect(received).toEqual([
      { type: "dictation_state", captureId: "cap-desktop", state: "recording" },
      { type: "dictation_transcript", captureId: "cap-desktop", text: "dictated text" },
      { type: "dictation_end", captureId: "cap-desktop", text: "dictated text" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.effect("closes and releases the lease after 30s of client silence", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend(() =>
          pulls++ === 0
            ? Effect.succeed([
                JSON.stringify({
                  type: "live_connect",
                  threadId: THREAD_ID,
                  sdpOffer: "v=0\r\noffer",
                }),
              ] as const)
            : Effect.never,
        ),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });

    const bridge: OmpVoiceBridgeClient = {
      probe: () => Effect.succeed({ live: true, dictation: false }),
      acquireLease: (request) =>
        Effect.gen(function* () {
          const controls = yield* makeFakeLease(request);
          yield* Effect.addFinalizer(() =>
            Deferred.succeed(released, undefined).pipe(Effect.asVoid),
          );
          return controls.lease;
        }),
    };

    yield* runOmpVoiceSocket(socket, false, bridge).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("25 seconds");
    expect(yield* Deferred.isDone(released)).toBe(false);

    yield* TestClock.adjust("10 seconds");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

it.live("releases the lease when a connected client disconnects abruptly", () => {
  const released = Promise.withResolvers<void>();
  const bridge: OmpVoiceBridgeClient = {
    probe: () => Effect.succeed({ live: true, dictation: false }),
    acquireLease: (request) =>
      Effect.gen(function* () {
        const controls = yield* makeFakeLease(request);
        yield* Effect.addFinalizer(() => Effect.sync(() => released.resolve()));
        return controls.lease;
      }),
  };

  return withServer({ allowHostMic: false, bridge }, async (url) => {
    const conn = rawClient(url);
    await conn.opened;
    conn.sendRaw(
      JSON.stringify({
        type: "live_connect",
        threadId: THREAD_ID,
        sdpOffer: "v=0\r\noffer",
      }),
    );
    expect(await conn.next()).toEqual({
      type: "connected",
      sdpAnswer: "v=0\r\nfake-answer",
    });
    conn.socket.close();
    await released.promise;
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});
