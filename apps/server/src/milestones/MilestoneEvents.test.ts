import { assert, it } from "@effect/vitest";
import { MilestoneId, ProjectId, RunId, ThreadId, type MilestoneEvent } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as MilestoneEvents from "./MilestoneEvents.ts";
import * as MilestoneHub from "./MilestoneHub.ts";

const layerTest = Layer.merge(MilestoneHub.layer, NodeServices.layer);
const settled = (id: string): MilestoneEvent => ({
  id: MilestoneId.make(id),
  type: "thread.run_settled",
  occurredAt: "2026-11-20T00:00:00.000Z",
  projectId: ProjectId.make("project:events"),
  threadId: ThreadId.make("thread:events"),
  parentThreadId: null,
  actor: { type: "agent" },
  isSubagentChild: false,
  runId: RunId.make(`run:${id}`),
  outcome: "completed",
});

it.effect("polls and streams typed MCP milestone occurrences", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hub = yield* MilestoneHub.MilestoneHub;
      const events = yield* MilestoneEvents.make;
      const settledEvent = events.find((event) => event.name === "thread.run_settled");
      assert.isDefined(settledEvent);
      if (settledEvent === undefined) return;
      const poll = settledEvent.poll;
      const stream = settledEvent.stream;
      assert.isDefined(poll);
      assert.isDefined(stream);
      if (poll === undefined || stream === undefined) return;

      const start = yield* hub.read({ cursor: null, limit: 10 });
      yield* hub.publish(settled("run:polled"));
      const page = yield* poll({}, { cursor: start.cursor, maxEvents: 10 });
      assert.strictEqual(page.events[0]?.data.id, "run:polled");
      assert.match(page.events[0]?.eventId ?? "", /^evt_[A-Za-z0-9_-]{22}$/);
      assert.isString(page.cursor);

      const subscription = yield* stream({}, { cursor: page.cursor });
      yield* hub.publish(settled("run:streamed"));
      const [item] = yield* Stream.runCollect(Stream.take(subscription.items, 1));
      assert.strictEqual(item?._tag, "Event");
      if (item?._tag === "Event") {
        assert.strictEqual(item.data.id, "run:streamed");
        assert.isString(item.cursor);
      }
    }).pipe(Effect.provide(layerTest)),
  ),
);
