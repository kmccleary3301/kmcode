import { assert, describe, it } from "@effect/vitest";
import {
  ORCHESTRATION_V2_WS_METHODS,
  TerminalAttachStreamEvent as TerminalAttachStreamEventSchema,
  WS_METHODS,
  type TerminalAttachStreamEvent,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Rpc, RpcGroup, RpcMessage, RpcSerialization, RpcServer } from "effect/rpc";

import { terminalOutputStream, withOutputWindow } from "./OutputProtocol.ts";

const eventWith = (
  field: "data" | "message" | "threadId",
  text: string,
): TerminalAttachStreamEvent =>
  field === "message"
    ? { threadId: "thread-1", terminalId: "term-1", type: "error", message: text }
    : {
        threadId: field === "threadId" ? text : "thread-1",
        terminalId: "term-1",
        type: "output",
        data: field === "data" ? text : "x",
      };

describe("terminal output window", () => {
  const setupOutputWindow = (tag: string, ackWindow: number) =>
    Effect.gen(function* () {
      const group = RpcGroup.make(
        Rpc.make(tag, { success: TerminalAttachStreamEventSchema, stream: true }),
      );
      const output = yield* Queue.unbounded<TerminalAttachStreamEvent>();
      const responses = yield* Queue.unbounded<RpcMessage.FromServerEncoded>();
      const receive = yield* Deferred.make<Parameters<RpcServer.Protocol["Service"]["run"]>[0]>();
      const protocol = yield* RpcServer.Protocol.make((write) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(receive, write);
          const serialization = yield* RpcSerialization.RpcSerialization;
          return {
            disconnects: yield* Queue.unbounded<number>(),
            send: (_clientId, response) => Queue.offer(responses, response),
            end: () => Effect.void,
            clientIds: Effect.succeed(new Set([0])),
            initialMessage: Effect.succeedNone,
            supportsAck: true,
            supportsTransferables: false,
            supportsSpanPropagation: false,
            supportsNotifications: true,
            codecFor: serialization.codecFor,
          };
        }),
      );
      yield* RpcServer.make(group).pipe(
        Effect.provide(group.toLayerHandler(tag, () => Stream.fromQueue(output))),
        Effect.provideService(
          RpcServer.Protocol,
          ackWindow === 1 ? withOutputWindow(protocol) : withOutputWindow(protocol, { ackWindow }),
        ),
        Effect.forkScoped,
      );
      const write = yield* Deferred.await(receive);
      yield* write(0, { _tag: "Request", id: "1", tag, payload: null, headers: [] });
      return { output, responses, write };
    });

  it.effect.each([
    {
      tag: WS_METHODS.terminalAttach,
      field: "data",
      size: 1,
      limit: 8,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.terminalObserve,
      field: "data",
      size: 1,
      limit: 8,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.subscribeTerminalEvents,
      field: "data",
      size: 1,
      limit: 8,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.terminalAttach,
      field: "data",
      size: 64 * 1024,
      limit: 1,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.terminalAttach,
      field: "message",
      size: 64 * 1024,
      limit: 1,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.terminalAttach,
      field: "threadId",
      size: 64 * 1024,
      limit: 1,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: ORCHESTRATION_V2_WS_METHODS.subscribeThread,
      field: "data",
      size: 64 * 1024,
      limit: 8,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.subscribeTerminalMetadata,
      field: "data",
      size: 1,
      limit: 1,
      ackWindow: 1,
      releasedPerAck: 1,
    },
    {
      tag: ORCHESTRATION_V2_WS_METHODS.subscribeThread,
      field: "data",
      size: 1,
      limit: 8,
      ackWindow: 4,
      releasedPerAck: 4,
    },
    {
      tag: WS_METHODS.subscribeTerminalMetadata,
      field: "data",
      size: 1,
      limit: 8,
      ackWindow: 4,
      releasedPerAck: 4,
    },
    {
      tag: WS_METHODS.terminalAttach,
      field: "data",
      size: 1,
      limit: 8,
      ackWindow: 4,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.terminalAttach,
      field: "data",
      size: 64 * 1024,
      limit: 1,
      ackWindow: 4,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.terminalObserve,
      field: "data",
      size: 64 * 1024,
      limit: 1,
      ackWindow: 4,
      releasedPerAck: 1,
    },
    {
      tag: WS_METHODS.subscribeTerminalEvents,
      field: "data",
      size: 64 * 1024,
      limit: 1,
      ackWindow: 4,
      releasedPerAck: 1,
    },
  ] as const)(
    "limits $tag ($size-byte $field, ackWindow=$ackWindow) to $limit pending and releases $releasedPerAck per Ack",
    ({ tag, field, size, limit, ackWindow, releasedPerAck }) =>
      Effect.gen(function* () {
        const { output, responses, write } = yield* setupOutputWindow(tag, ackWindow);

        for (let index = 0; index < limit; index++) {
          const value = eventWith(field, String(index).repeat(size));
          yield* Queue.offer(output, value);
          yield* TestClock.adjust(0);
          assert.equal(yield* Queue.size(responses), 1);
          assert.deepEqual(yield* Queue.take(responses), {
            _tag: "Chunk",
            requestId: "1",
            values: [value],
          });
        }

        const cycles = releasedPerAck > 1 ? 2 : 1;
        let nextSeq = limit;
        for (let cycle = 0; cycle < cycles; cycle++) {
          const blockedValue = eventWith(field, String(nextSeq++ % 10).repeat(size));
          yield* Queue.offer(output, blockedValue);
          yield* TestClock.adjust(0);
          assert.equal(yield* Queue.size(responses), 0);

          yield* write(0, { _tag: "Ack", requestId: "1" });
          const resumed = yield* Queue.take(responses);
          assert.equal(resumed._tag, "Chunk");
          if (resumed._tag === "Chunk") assert.deepEqual(resumed.values, [blockedValue]);

          for (let index = 1; index < releasedPerAck; index++) {
            const value = eventWith(field, String(nextSeq++ % 10).repeat(size));
            yield* Queue.offer(output, value);
            yield* TestClock.adjust(0);
            assert.equal(yield* Queue.size(responses), 1);
            assert.deepEqual(yield* Queue.take(responses), {
              _tag: "Chunk",
              requestId: "1",
              values: [value],
            });
          }
        }

        yield* Queue.offer(output, eventWith(field, "j"));
        yield* TestClock.adjust(0);
        assert.equal(yield* Queue.size(responses), 0);
        yield* write(0, { _tag: "Interrupt", requestId: "1" });
        assert.equal((yield* Queue.take(responses))._tag, "Exit");
      }).pipe(Effect.provide(RpcSerialization.layerJson), Effect.scoped),
  );

  it.effect.each([WS_METHODS.terminalAttach, WS_METHODS.terminalObserve] as const)(
    "preserves 64 KiB byte backpressure on %s across large chunks with a slow reader when ackWindow=4",
    (tag) =>
      Effect.gen(function* () {
        const { output, responses, write } = yield* setupOutputWindow(tag, 4);

        const first = eventWith("data", "a".repeat(40 * 1024));
        const second = eventWith("data", "b".repeat(40 * 1024));
        const third = eventWith("data", "c".repeat(40 * 1024));
        const fourth = eventWith("data", "d".repeat(40 * 1024));

        for (const value of [first, second]) {
          yield* Queue.offer(output, value);
          yield* TestClock.adjust(0);
          assert.deepEqual(yield* Queue.take(responses), {
            _tag: "Chunk",
            requestId: "1",
            values: [value],
          });
        }
        yield* Queue.offer(output, third);
        yield* TestClock.adjust(0);
        assert.equal(yield* Queue.size(responses), 0);

        yield* write(0, { _tag: "Ack", requestId: "1" });
        assert.deepEqual(yield* Queue.take(responses), {
          _tag: "Chunk",
          requestId: "1",
          values: [third],
        });
        yield* Queue.offer(output, fourth);
        yield* TestClock.adjust(0);
        assert.equal(yield* Queue.size(responses), 0);

        yield* write(0, { _tag: "Ack", requestId: "1" });
        assert.deepEqual(yield* Queue.take(responses), {
          _tag: "Chunk",
          requestId: "1",
          values: [fourth],
        });
        yield* write(0, { _tag: "Ack", requestId: "1" });
        yield* write(0, { _tag: "Ack", requestId: "1" });

        const medium = eventWith("data", "m".repeat(32 * 1024));
        const full = eventWith("data", "f".repeat(64 * 1024));
        const afterFull = eventWith("data", "z".repeat(32 * 1024));
        for (const value of [medium, full]) {
          yield* Queue.offer(output, value);
          yield* TestClock.adjust(0);
          assert.deepEqual(yield* Queue.take(responses), {
            _tag: "Chunk",
            requestId: "1",
            values: [value],
          });
        }
        yield* Queue.offer(output, afterFull);
        yield* TestClock.adjust(0);
        assert.equal(yield* Queue.size(responses), 0);

        yield* write(0, { _tag: "Ack", requestId: "1" });
        yield* TestClock.adjust(0);
        assert.equal(yield* Queue.size(responses), 0);

        yield* write(0, { _tag: "Ack", requestId: "1" });
        assert.deepEqual(yield* Queue.take(responses), {
          _tag: "Chunk",
          requestId: "1",
          values: [afterFull],
        });

        yield* write(0, { _tag: "Interrupt", requestId: "1" });
        assert.equal((yield* Queue.take(responses))._tag, "Exit");
      }).pipe(Effect.provide(RpcSerialization.layerJson), Effect.scoped),
  );
});

const output = (data: string, sequence?: number): TerminalAttachStreamEvent => ({
  type: "output",
  threadId: "thread-1",
  terminalId: "term-1",
  data,
  ...(sequence !== undefined ? { sequence } : {}),
});

const snapshot = (history: string): TerminalAttachStreamEvent => ({
  type: "snapshot",
  snapshot: {
    threadId: "thread-1",
    terminalId: "term-1",
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 1,
    history,
    exitCode: null,
    exitSignal: null,
    label: "bash",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
});

type TerminalTestListener = (event: TerminalAttachStreamEvent) => Effect.Effect<void>;
type TerminalTestPublisher = {
  readonly listeners: Set<TerminalTestListener>;
  readonly subscribe: (
    listener: TerminalTestListener,
    registerCleanup: (stop: () => void) => void,
  ) => Effect.Effect<() => void>;
  readonly publish: (event: TerminalAttachStreamEvent) => Effect.Effect<void>;
};

const makePublisher = (): TerminalTestPublisher => {
  const listeners = new Set<TerminalTestListener>();
  return {
    listeners,
    subscribe: (listener: TerminalTestListener, registerCleanup: (stop: () => void) => void) =>
      Effect.sync(() => {
        listeners.add(listener);
        const stop = () => {
          listeners.delete(listener);
        };
        registerCleanup(stop);
        return stop;
      }),
    publish: (event: TerminalAttachStreamEvent) =>
      Effect.forEach([...listeners], (listener) => listener(event), { discard: true }),
  };
};

const attach =
  (publisher: TerminalTestPublisher, history: string) =>
  (
    listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
    registerCleanup: (stop: () => void) => void,
  ) =>
    publisher
      .subscribe(listener, registerCleanup)
      .pipe(Effect.tap(() => listener(snapshot(history))));

describe("terminal output stream", () => {
  it.effect("resyncs a lagging subscriber without retaining its queued output", () =>
    Effect.gen(function* () {
      const publisher = makePublisher();
      const laggingPull = yield* Stream.toPull(
        terminalOutputStream(attach(publisher, ""), attach(publisher, "current terminal history")),
      );
      const healthyPull = yield* Stream.toPull(
        terminalOutputStream(attach(publisher, "healthy subscriber")),
      );

      assert.deepEqual(yield* laggingPull, [snapshot("")]);
      assert.deepEqual(yield* healthyPull, [snapshot("healthy subscriber")]);
      assert.equal(publisher.listeners.size, 2);

      for (let index = 0; index < 9; index += 1) {
        const event = output("x".repeat(1024 * 1024));
        yield* publisher.publish(event);
        assert.deepEqual(yield* healthyPull, [event]);
      }
      assert.equal(publisher.listeners.size, 1);

      assert.deepEqual(yield* laggingPull, [snapshot("current terminal history")]);
      assert.equal(publisher.listeners.size, 2);
      yield* TestClock.adjust("10 millis");
      const afterResync = output("current output");
      yield* publisher.publish(afterResync);
      assert.deepEqual(yield* healthyPull, [afterResync]);
      assert.deepEqual(yield* laggingPull, [afterResync]);
    }).pipe(Effect.scoped),
  );

  it.effect("emits idle output immediately and coalesces a burst until a fixed deadline", () =>
    Effect.gen(function* () {
      const publisher = makePublisher();
      const pull = yield* Stream.toPull(terminalOutputStream(attach(publisher, "")));
      assert.deepEqual(yield* pull, [snapshot("")]);

      yield* TestClock.adjust("10 millis");
      yield* publisher.publish(output("a"));
      assert.deepEqual(yield* pull, [output("a")]);

      yield* publisher.publish(output("b"));
      const burst = yield* pull.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("5 millis");
      assert.isUndefined(burst.pollUnsafe());
      // Arrivals inside the window never push the deadline back.
      yield* publisher.publish(output("c"));
      yield* publisher.publish(output("d"));
      yield* TestClock.adjust("5 millis");
      assert.deepEqual(yield* Fiber.join(burst), [output("bcd")]);
    }).pipe(Effect.scoped),
  );

  it.effect("coalesces consecutive output with latest sequence and preserves barriers", () =>
    Effect.gen(function* () {
      const publisher = makePublisher();
      const pull = yield* Stream.toPull(terminalOutputStream(attach(publisher, "")));
      assert.deepEqual(yield* pull, [snapshot("")]);

      yield* publisher.publish(output("foo", 2));
      yield* publisher.publish(output("bar", 3));
      const activity: TerminalAttachStreamEvent = {
        type: "activity",
        threadId: "thread-1",
        terminalId: "term-1",
        sequence: 4,
        hasRunningSubprocess: true,
        label: "node",
      };
      yield* publisher.publish(activity);
      yield* publisher.publish(output("baz", 5));
      yield* publisher.publish(output("qux", 6));
      yield* publisher.publish({
        type: "output",
        threadId: "thread-1",
        terminalId: "term-2",
        data: "other",
        sequence: 7,
      });

      assert.deepEqual(yield* pull, [
        output("foobar", 3),
        activity,
        output("bazqux", 6),
        {
          type: "output",
          threadId: "thread-1",
          terminalId: "term-2",
          data: "other",
          sequence: 7,
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("flushes pending output early, in order, when a lifecycle event arrives", () =>
    Effect.gen(function* () {
      const publisher = makePublisher();
      const pull = yield* Stream.toPull(terminalOutputStream(attach(publisher, "")));
      assert.deepEqual(yield* pull, [snapshot("")]);

      yield* publisher.publish(output("last words"));
      const waiting = yield* pull.pipe(Effect.forkChild({ startImmediately: true }));
      assert.isUndefined(waiting.pollUnsafe());
      const closed: TerminalAttachStreamEvent = {
        type: "closed",
        threadId: "thread-1",
        terminalId: "term-1",
      };
      yield* publisher.publish(closed);
      assert.deepEqual(yield* Fiber.join(waiting), [output("last words"), closed]);
    }).pipe(Effect.scoped),
  );
});
