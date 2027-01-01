import { assert, describe, it } from "@effect/vitest";
import { CheckpointId, ProviderSessionId, ThreadId, type ModelSelection } from "@t3tools/contracts";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { OMP_DIALECT } from "./dialect.ts";
import {
  FAKE_SESSION_FILE,
  PI_INSTANCE_ID,
  makeFakePi,
  makeFakePiAdapter,
  pi,
  recordedIdleState,
  type FakePi,
} from "./fakePi.testkit.ts";
import {
  acquireOmpVoiceLease,
  parseOmpVoiceNativeEvent,
  probeOmpThreadVoice,
  type OmpVoiceNativeEvent,
} from "./ompVoiceBridge.ts";
import type { PiRpcRecord } from "./rpc.ts";

const layerTest = AdapterHarness.testLayer();
const BASE_POLICY = { runtimeMode: "full-access", interactionMode: "default", cwd: null } as const;
const CONTINUATION = { createdBy: "agent", creationSource: "provider" } as const;

const sel = (model: string): ModelSelection => ({
  instanceId: PI_INSTANCE_ID,
  model,
});

const openSession = Effect.fn("OmpVoiceTest.openSession")(function* (options: {
  readonly threadId: ThreadId;
  readonly dialect?: typeof OMP_DIALECT;
  readonly withOffers?: boolean;
  readonly override?: (
    record: PiRpcRecord,
    defaultResponse: PiRpcRecord,
  ) => Effect.Effect<PiRpcRecord>;
  readonly emitRef?: { emit?: FakePi["emit"] };
}) {
  const fake = yield* makeFakePi({
    ...(options.dialect === undefined ? {} : { dialect: options.dialect }),
    ...(options.override === undefined ? {} : { override: options.override }),
  });
  if (options.emitRef !== undefined) options.emitRef.emit = fake.emit;
  const offers = options.withOffers
    ? yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>()
    : undefined;
  const adapter = yield* makeFakePiAdapter(fake, {
    ...(options.dialect === undefined ? {} : { dialect: options.dialect }),
    ...(offers === undefined
      ? {}
      : { continuationRequests: { offer: (req) => Queue.offer(offers, req).pipe(Effect.asVoid) } }),
  });
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: options.threadId,
    providerSessionId: ProviderSessionId.make(`session-${options.threadId}`),
    modelSelection: sel("default"),
    runtimePolicy: BASE_POLICY,
    backgroundCompaction: Effect.succeed(false),
  });
  return { fake, harness, offers };
});

describe("OMP adapter voice bridge", () => {
  it.effect("never exposes plain Pi sessions and requires an attached OMP thread", () =>
    Effect.gen(function* () {
      const piThreadId = ThreadId.make("thread-plain-pi-voice");
      const ompThreadId = ThreadId.make("thread-omp-attach-voice");

      const plainPi = yield* openSession({ threadId: piThreadId });
      yield* plainPi.harness.ensureThread();
      assert.deepEqual(yield* probeOmpThreadVoice({ threadId: piThreadId, allowHostMic: true }), {
        live: false,
        dictation: false,
      });

      // Unattached OMP session (before ensureThread) is not exposed either.
      const omp = yield* openSession({ threadId: ompThreadId, dialect: OMP_DIALECT });
      assert.deepEqual(yield* probeOmpThreadVoice({ threadId: ompThreadId, allowHostMic: true }), {
        live: false,
        dictation: false,
      });

      yield* omp.harness.ensureThread();
      omp.fake.queueState({ ...recordedIdleState(FAKE_SESSION_FILE), dictationAvailable: true });
      assert.deepEqual(yield* probeOmpThreadVoice({ threadId: ompThreadId, allowHostMic: false }), {
        live: true,
        dictation: false,
      });

      omp.fake.queueState({ ...recordedIdleState(FAKE_SESSION_FILE), dictationAvailable: true });
      assert.deepEqual(yield* probeOmpThreadVoice({ threadId: ompThreadId, allowHostMic: true }), {
        live: true,
        dictation: true,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "streams live voice, enforces one lease per thread, blocks thread changes, and stops on teardown",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-omp-live-lease");
        const otherThreadId = ThreadId.make("thread-omp-other");
        const emitRef: { emit?: FakePi["emit"] } = {};
        const { fake, harness } = yield* openSession({
          threadId,
          dialect: OMP_DIALECT,
          emitRef,
          override: (record, response) =>
            Effect.gen(function* () {
              if (record["type"] === "live_connect") {
                yield* emitRef.emit!({ type: "live_phase", phase: "connecting" });
                yield* emitRef.emit!({ type: "live_phase", phase: "listening" });
                return {
                  type: "response",
                  id: record["id"],
                  command: "live_connect",
                  success: true,
                  data: { voice: record["voice"], sdpAnswer: "v=0\r\nanswer" },
                };
              }
              if (record["type"] === "live_stop") {
                yield* emitRef.emit!({ type: "live_end" });
                return {
                  type: "response",
                  id: record["id"],
                  command: "live_stop",
                  success: true,
                };
              }
              return response;
            }),
        });
        const thread = yield* harness.ensureThread();
        const providerThread = thread.currentProviderThread();

        const leaseScope = yield* Scope.make();
        const lease = yield* acquireOmpVoiceLease({ threadId, mode: "live" }).pipe(
          Scope.provide(leaseScope),
        );

        assert.isTrue(yield* harness.session.hasPendingBackgroundWork!);
        assert.isTrue(yield* harness.session.hasPendingBackgroundWorkForThread!(providerThread));

        // Second concurrent lease on the same thread is rejected.
        const secondAttempt = yield* acquireOmpVoiceLease({ threadId, mode: "live" }).pipe(
          Effect.scoped,
          Effect.result,
        );
        assert.equal(secondAttempt._tag, "Failure");
        if (secondAttempt._tag === "Failure") {
          assert.equal(secondAttempt.failure.reason, "busy");
        }

        const { sdpAnswer } = yield* lease.connectLive({
          sdpOffer: "v=0\r\noffer",
          voice: " marin ",
        });
        assert.equal(sdpAnswer, "v=0\r\nanswer");
        assert.equal(fake.requestsOf("live_start").length, 0);
        assert.deepEqual(
          fake.requestsOf("live_connect").map((req) => ({
            sdpOffer: req["sdpOffer"],
            voice: req["voice"],
          })),
          [{ sdpOffer: "v=0\r\noffer", voice: "marin" }],
        );

        // Crossing thread changes are refused while the voice lease is active.
        const switchAttempt = yield* harness.session
          .ensureThread({
            threadId: otherThreadId,
            modelSelection: sel("default"),
            runtimePolicy: BASE_POLICY,
          })
          .pipe(Effect.result);
        assert.equal(switchAttempt._tag, "Failure");

        const rollbackAttempt = yield* harness.session
          .rollbackThread({
            providerThread,
            target: {
              type: "thread_start",
              checkpointId: CheckpointId.make("cp-1"),
              appRunOrdinal: 0,
            },
            providerThreadTurns: [],
          })
          .pipe(Effect.result);
        assert.equal(rollbackAttempt._tag, "Failure");

        const forkAttempt = yield* harness.session
          .forkThread({
            sourceProviderThread: providerThread,
            targetThreadId: otherThreadId,
          })
          .pipe(Effect.result);
        assert.equal(forkAttempt._tag, "Failure");

        // Re-confirming the SAME attached thread stays allowed.
        const sameThread = yield* harness.session.ensureThread({
          threadId,
          modelSelection: sel("default"),
          runtimePolicy: BASE_POLICY,
          existingProviderThread: providerThread,
        });
        assert.equal(sameThread.id, providerThread.id);

        // Closing the lease scope stops live voice on OMP and releases the slot.
        yield* Scope.close(leaseScope, Exit.void);
        assert.equal(fake.requestsOf("live_stop").length, 1);
        assert.isFalse(yield* harness.session.hasPendingBackgroundWork!);

        const events = yield* Stream.fromQueue(lease.events).pipe(Stream.runCollect);
        assert.deepEqual(
          [...events],
          [
            { type: "live_phase", phase: "connecting" },
            { type: "live_phase", phase: "listening" },
            { type: "live_end" },
          ],
        );

        // Handoff: after ending the first call, a new lease can connect to the same thread.
        const handedOff = yield* acquireOmpVoiceLease({ threadId, mode: "live" }).pipe(
          Effect.scoped,
          Effect.result,
        );
        assert.equal(handedOff._tag, "Success");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "adopts native wake for OMP live delegation while forwarding live frames immediately",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-omp-live-delegation");
        const { fake, harness, offers } = yield* openSession({
          threadId,
          dialect: OMP_DIALECT,
          withOffers: true,
          override: (record, response) =>
            Effect.succeed(
              record["type"] === "live_connect"
                ? {
                    type: "response",
                    id: record["id"],
                    command: "live_connect",
                    success: true,
                    data: { sdpAnswer: "v=0\r\nanswer" },
                  }
                : record["type"] === "live_stop"
                  ? { type: "response", id: record["id"], command: "live_stop", success: true }
                  : response,
            ),
        });
        const thread = yield* harness.ensureThread();

        const lease = yield* acquireOmpVoiceLease({ threadId, mode: "live" });
        yield* lease.connectLive({ sdpOffer: "v=0\r\noffer" });

        // Live delegation wakes an idle OMP thread and emits live frames concurrently.
        yield* fake.emitAll(
          { type: "live_phase", phase: "working" },
          pi.agentStart,
          {
            type: "live_transcript",
            role: "user",
            turn: 1,
            text: "Run the unit tests",
            final: true,
          },
          {
            type: "message_start",
            message: {
              role: "custom",
              customType: "live-delegation",
              content: "Run the unit tests",
              display: true,
            },
          },
          {
            type: "message_end",
            message: {
              role: "custom",
              customType: "live-delegation",
              content: "Run the unit tests",
              display: true,
            },
          },
          {
            type: "message_start",
            message: { role: "assistant", content: [] },
          },
          {
            type: "message_end",
            message: {
              role: "assistant",
              stopReason: "stop",
              content: [{ type: "text", text: "Tests passed." }],
            },
          },
          { type: "agent_end", isTerminal: true },
        );

        // Live frames arrive immediately without waiting for continuation turn adoption.
        const phase = yield* Queue.take(lease.events);
        const transcript = yield* Queue.take(lease.events);
        assert.deepEqual(phase, { type: "live_phase", phase: "working" });
        assert.deepEqual(transcript, {
          type: "live_transcript",
          role: "user",
          turn: 1,
          text: "Run the unit tests",
          final: true,
        });

        // Continuation wake was offered and adopts the buffered delegation turn cleanly.
        const offer = yield* Queue.take(offers!);
        assert.equal(offer.threadId, threadId);
        assert.equal(offer.delivery, "adapter_buffered");
        assert.equal(offer.detail, "Live voice delegation");

        yield* offer.dispatchIfCurrent!(Effect.void);
        const delegatedTurn = yield* thread.startTurn("Live voice delegation", CONTINUATION);
        const terminal = yield* delegatedTurn.awaitTerminal();
        assert.equal(terminal.status, "completed");

        yield* lease.stop;
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("enforces allowHostMic for dictation and filters frames strictly by captureId", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-omp-dictation-bridge");
      const emitRef: { emit?: FakePi["emit"] } = {};
      const { fake, harness } = yield* openSession({
        threadId,
        dialect: OMP_DIALECT,
        emitRef,
        override: (record, response) =>
          Effect.gen(function* () {
            if (record["type"] === "dictation_start") {
              yield* emitRef.emit!({
                type: "dictation_state",
                captureId: record["captureId"],
                state: "recording",
              });
              return {
                type: "response",
                id: record["id"],
                command: "dictation_start",
                success: true,
              };
            }
            if (record["type"] === "dictation_stop") {
              yield* emitRef.emit!({
                type: "dictation_transcript",
                captureId: "other-capture",
                text: "should be dropped",
              });
              yield* emitRef.emit!({
                type: "dictation_end",
                captureId: "cap-1",
                text: "final dictated draft",
              });
              return {
                type: "response",
                id: record["id"],
                command: "dictation_stop",
                success: true,
                data: { text: "final dictated draft" },
              };
            }
            return response;
          }),
      });
      yield* harness.ensureThread();

      // Remote clients (allowHostMic: false) cannot start host dictation.
      const forbidden = yield* acquireOmpVoiceLease({
        threadId,
        mode: "dictation",
        captureId: "cap-1",
        allowHostMic: false,
      }).pipe(Effect.scoped, Effect.result);
      assert.equal(forbidden._tag, "Failure");
      if (forbidden._tag === "Failure") {
        assert.equal(forbidden.failure.reason, "host_mic_forbidden");
      }
      assert.equal(fake.requestsOf("dictation_start").length, 0);

      // Desktop bootstrap (allowHostMic: true) can run host dictation.
      const lease = yield* acquireOmpVoiceLease({
        threadId,
        mode: "dictation",
        captureId: "cap-1",
        allowHostMic: true,
      });
      yield* lease.startDictation({ captureId: "cap-1" });
      yield* fake.emit({ type: "live_phase", phase: "listening" }); // wrong mode -> dropped
      yield* fake.emit({ type: "dictation_levels", captureId: "cap-1", level: 1.5 }); // clamped to 1
      yield* lease.stop;

      const events = yield* Stream.fromQueue(lease.events).pipe(Stream.runCollect);
      assert.deepEqual([...events] satisfies Array<OmpVoiceNativeEvent>, [
        { type: "dictation_state", captureId: "cap-1", state: "recording" },
        { type: "dictation_levels", captureId: "cap-1", level: 1 },
        { type: "dictation_end", captureId: "cap-1", text: "final dictated draft" },
      ]);
      assert.equal(yield* Deferred.await(lease.ended), "native_end");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it("validates and strips native OMP voice frames strictly", () => {
    assert.deepEqual(
      parseOmpVoiceNativeEvent(
        { type: "live_phase", phase: "speaking", extraField: "ignored" },
        "live",
      ),
      { type: "live_phase", phase: "speaking" },
    );
    assert.isUndefined(parseOmpVoiceNativeEvent({ type: "live_phase", phase: "bogus" }, "live"));
    assert.isUndefined(parseOmpVoiceNativeEvent({ type: "bash", command: "rm -rf /" }, "live"));
    assert.deepEqual(
      parseOmpVoiceNativeEvent({ type: "live_levels", input: -0.5, output: 2.3 }, "live"),
      { type: "live_levels", input: 0, output: 1 },
    );
  });
});
