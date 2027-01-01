import {
  SpeechConversationCommand,
  SpeechConversationEvent,
  type ThreadId,
} from "@t3tools/contracts";
import {
  acquireOmpVoiceLease,
  probeOmpThreadVoice,
  type OmpVoiceAvailability,
  type OmpVoiceError,
  type OmpVoiceLease,
  type OmpVoiceLeaseRequest,
} from "@t3tools/provider-pi/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

// Behind a proxy a vanished client never closes the server socket; clients ping every 10s.
const OMP_VOICE_SOCKET_IDLE_TIMEOUT = "30 seconds";
const OMP_VOICE_MAX_FRAME_BYTES = 128 * 1024;

const decodeCommand = Schema.decodeUnknownEffect(Schema.fromJsonString(SpeechConversationCommand));
const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(SpeechConversationEvent));

export interface OmpVoiceBridgeClient {
  readonly probe: (input: {
    readonly threadId: ThreadId;
    readonly allowHostMic: boolean;
  }) => Effect.Effect<OmpVoiceAvailability>;
  readonly acquireLease: (
    request: OmpVoiceLeaseRequest,
  ) => Effect.Effect<OmpVoiceLease, OmpVoiceError, Scope.Scope>;
}

const defaultOmpVoiceBridgeClient: OmpVoiceBridgeClient = {
  probe: probeOmpThreadVoice,
  acquireLease: acquireOmpVoiceLease,
};

/**
 * Bridges one authenticated `/ws/voice?mode=omp` socket into a matching attached
 * OMP app thread. Never opens host speakers, never forwards unrestricted RPC commands,
 * and never logs errors, SDP payloads, or transcripts.
 */
export const runOmpVoiceSocket = Effect.fn("speech.runOmpVoiceSocket")(function* (
  socket: Socket.Socket,
  allowHostMic: boolean,
  bridge: OmpVoiceBridgeClient = defaultOmpVoiceBridgeClient,
): Effect.fn.Return<void, never, Scope.Scope> {
  const scope = yield* Scope.Scope;
  const writer = yield* socket.writer;
  const readerResult = yield* socket.reader.pipe(Effect.result);
  if (readerResult._tag === "Failure") return;
  const reader = readerResult.success;
  const writeLock = yield* Semaphore.make(1);
  const socketDone = yield* Deferred.make<void>();
  const activity = yield* Queue.sliding<void>(1);

  let closed = false;
  let started = false;
  let stopping = false;
  let terminalEventSent = false;
  let activeLease: OmpVoiceLease | undefined;
  let eventPumpFiber: Fiber.Fiber<void, never> | undefined;

  const sendEvent = (event: SpeechConversationEvent) =>
    writeLock.withPermits(1)(
      Effect.suspend(() => {
        if (closed) return Effect.void;
        if (event.type === "live_end" || event.type === "dictation_end") {
          terminalEventSent = true;
        }
        return encodeEvent(event).pipe(
          Effect.flatMap((payload) => writer.write(payload)),
          Effect.ignore,
        );
      }),
    );

  const closeSocket = (code: number, reason?: string) =>
    writeLock
      .withPermits(1)(
        Effect.suspend(() => {
          if (closed) return Effect.void;
          closed = true;
          return writer.write(new Socket.CloseEvent(code, reason)).pipe(Effect.ignore);
        }),
      )
      .pipe(Effect.andThen(Deferred.succeed(socketDone, undefined)), Effect.asVoid);

  const failSocket = (message: string) =>
    writeLock
      .withPermits(1)(
        Effect.suspend(() => {
          if (closed) return Effect.void;
          closed = true;
          return encodeEvent({ type: "error", message }).pipe(
            Effect.flatMap((payload) => writer.write(payload)),
            Effect.andThen(writer.write(new Socket.CloseEvent(1008, "Voice session ended"))),
            Effect.ignore,
          );
        }),
      )
      .pipe(Effect.andThen(Deferred.succeed(socketDone, undefined)), Effect.asVoid);

  // Per-socket helpers share the enclosing `speech.runOmpVoiceSocket` span.
  const startLeasePumps = Effect.fnUntraced(function* (lease: OmpVoiceLease) {
    const pump = yield* Stream.fromQueue(lease.events).pipe(
      Stream.runForEach(sendEvent),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    eventPumpFiber = pump;

    yield* Deferred.await(lease.ended).pipe(
      Effect.flatMap((reason) =>
        Fiber.join(pump).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (stopping) return Effect.void;
              if (reason === "native_end") return closeSocket(1000);
              if (reason === "session_closed") {
                return terminalEventSent
                  ? closeSocket(1000)
                  : failSocket("The Oh My Pi session closed.");
              }
              return Effect.void;
            }),
          ),
        ),
      ),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    return pump;
  });

  const handleStop = Effect.fnUntraced(
    function* () {
      if (stopping || closed) return;
      stopping = true;
      const lease = activeLease;
      if (lease === undefined) {
        yield* closeSocket(1000);
        return;
      }
      const stopResult = yield* lease.stop;
      if (eventPumpFiber !== undefined) {
        yield* Fiber.join(eventPumpFiber);
      }
      if (!terminalEventSent) {
        if (lease.mode === "live") {
          yield* sendEvent({ type: "live_end" });
        } else if (lease.captureId !== undefined) {
          yield* sendEvent({
            type: "dictation_end",
            captureId: lease.captureId,
            text: stopResult.text ?? "",
          });
        }
      }
      yield* closeSocket(1000);
    },
    (effect) => effect.pipe(Effect.forkIn(scope), Effect.asVoid),
  );

  const handleCommand = Effect.fnUntraced(function* (data: string | Uint8Array) {
    if (closed) return;
    if (typeof data !== "string") {
      yield* failSocket("Voice commands must be JSON text frames.");
      return;
    }
    if (Buffer.byteLength(data, "utf8") > OMP_VOICE_MAX_FRAME_BYTES) {
      yield* failSocket("Voice command exceeds maximum size.");
      return;
    }
    const decoded = yield* decodeCommand(data).pipe(Effect.result);
    if (decoded._tag === "Failure") {
      yield* failSocket("Invalid voice command.");
      return;
    }
    const command = decoded.success;

    if (command.type === "ping") {
      yield* sendEvent({ type: "pong" });
      return;
    }

    if (command.type === "stop") {
      yield* handleStop();
      return;
    }

    if (started) {
      yield* failSocket("A voice operation is already active on this socket.");
      return;
    }
    started = true;

    if (command.type === "probe") {
      yield* bridge.probe({ threadId: command.threadId, allowHostMic }).pipe(
        Effect.flatMap((availability) =>
          sendEvent({
            type: "available",
            live: availability.live,
            dictation: allowHostMic && availability.dictation,
          }),
        ),
        Effect.andThen(closeSocket(1000)),
        Effect.forkIn(scope),
      );
      return;
    }

    if (command.type === "dictation_start") {
      if (!allowHostMic) {
        yield* failSocket("Host microphone dictation is only available on the local desktop app.");
        return;
      }
      if (command.captureId.trim().length === 0) {
        yield* failSocket("captureId must not be empty.");
        return;
      }
      const leaseResult = yield* bridge
        .acquireLease({
          threadId: command.threadId,
          mode: "dictation",
          captureId: command.captureId,
          allowHostMic,
        })
        .pipe(Scope.provide(scope), Effect.result);
      if (leaseResult._tag === "Failure") {
        yield* failSocket(leaseResult.failure.message);
        return;
      }
      const lease = leaseResult.success;
      activeLease = lease;
      const pump = yield* startLeasePumps(lease);
      yield* lease.startDictation({ captureId: command.captureId }).pipe(
        Effect.catch((error) =>
          Queue.end(lease.events).pipe(
            Effect.andThen(Fiber.join(pump)),
            Effect.andThen(
              Effect.suspend(() => {
                if (stopping) return Effect.void;
                if (terminalEventSent) return closeSocket(1000);
                return failSocket(error.message);
              }),
            ),
          ),
        ),
        Effect.forkIn(scope),
      );
      return;
    }

    // command.type === "live_connect"
    if (command.sdpOffer.trim().length === 0) {
      yield* failSocket("SDP offer must not be empty.");
      return;
    }
    const leaseResult = yield* bridge
      .acquireLease({ threadId: command.threadId, mode: "live" })
      .pipe(Scope.provide(scope), Effect.result);
    if (leaseResult._tag === "Failure") {
      yield* failSocket(leaseResult.failure.message);
      return;
    }
    const lease = leaseResult.success;
    activeLease = lease;
    const pump = yield* startLeasePumps(lease);
    yield* lease
      .connectLive({
        sdpOffer: command.sdpOffer,
        ...(command.voice === undefined ? {} : { voice: command.voice }),
      })
      .pipe(
        Effect.flatMap(({ sdpAnswer }) =>
          stopping ? Effect.void : sendEvent({ type: "connected", sdpAnswer }),
        ),
        Effect.catch((error) =>
          Queue.end(lease.events).pipe(
            Effect.andThen(Fiber.join(pump)),
            Effect.andThen(
              Effect.suspend(() => {
                if (stopping) return Effect.void;
                if (terminalEventSent) return closeSocket(1000);
                return failSocket(error.message);
              }),
            ),
          ),
        ),
        Effect.forkIn(scope),
      );
  });

  const idle = Effect.gen(function* () {
    while (true) {
      const heard = yield* Queue.take(activity).pipe(
        Effect.timeoutOption(OMP_VOICE_SOCKET_IDLE_TIMEOUT),
      );
      if (Option.isNone(heard)) return;
    }
  });

  const read = Effect.gen(function* () {
    while (true) {
      const frames = yield* reader.pull;
      yield* Queue.offer(activity, undefined);
      for (const frame of frames) {
        yield* handleCommand(frame);
      }
    }
  });

  yield* Effect.raceFirst(read, Effect.raceFirst(idle, Deferred.await(socketDone))).pipe(
    Effect.ignore,
  );
});
