import { MessageId, RunId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow, TimelineLatestRun } from "./MessagesTimeline.logic";
import {
  agentAccepted,
  beginArrival,
  createRunHandover,
  createTimelineArrivals,
} from "./timelineArrival";

const message = (id: string, role: "assistant" | "user") =>
  ({ kind: "message", id, message: { id: MessageId.make(id), role } }) as MessagesTimelineRow;

it("only fades a prior wait over a reply to the same user message", () => {
  const ask = message("ask", "user");
  const working = { kind: "working", id: "working", createdAt: null } as const;
  const answer = message("progress", "assistant");
  const wait = {
    kind: "thinking",
    id: "wait",
    createdAt: null,
    label: "Waiting for agents",
  } as const;
  const reply = message("reply", "assistant");
  const arrivals = () => {
    const project = createTimelineArrivals();
    project([ask, working, answer, wait], "thread", true, true, "progress");
    return project;
  };
  const same = arrivals()([ask, working, answer, reply], "thread", true, true, "reply");
  expect(same.get("reply")?.wait).toBe(wait);

  // A fold and a send in one paint put the next reply at the old wait's index.
  const fold = { kind: "turn-fold", id: "fold" } as MessagesTimelineRow;
  const next = arrivals()(
    [ask, fold, message("next", "user"), reply],
    "thread",
    true,
    true,
    "reply",
  );
  expect(next.get("reply")?.wait).toBeUndefined();
});

it("fades the first line in below its header, and never fades one out that was not seen", () => {
  const ask = message("ask", "user");
  const sending = {
    kind: "thinking",
    id: "delivery:ask",
    createdAt: null,
    deliveryStartedAt: 0,
  } as const;
  const working = { kind: "working", id: "working", createdAt: null } as const;
  const wait = { kind: "thinking", id: "wait", createdAt: null } as const;
  const step = message("step", "assistant");
  const project = createTimelineArrivals();
  project([ask, sending], "one", true, true, "ask");
  const shown = [ask, working, wait];
  const first = project(shown, "one", true, true, "ask").get("wait");
  expect(first?.delay).toBeGreaterThan(
    project(shown, "one", true, true, "ask").get("working")?.delay ?? Infinity,
  );
  const tool = { kind: "work-live", id: wait.id } as MessagesTimelineRow;
  const activity = createTimelineArrivals();
  activity([ask, sending], "one", true, true, "ask");
  const delayed = activity(shown, "one", true, true, "ask").get(wait.id);
  const replacement = activity([ask, working, tool], "one", true, true, "ask").get(tool.id);
  expect(replacement).toEqual({ delay: 0 });
  expect(replacement).not.toBe(delayed);
  const next = [ask, working, step];
  expect(project(next, "one", true, true, "step").get("step")?.wait).toBeUndefined();

  const seen = createTimelineArrivals();
  seen([ask, sending], "one", true, true, "ask");
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  beginArrival(seen(shown, "one", true, true, "ask").get("wait")!);
  clock.mockReturnValue(100);
  expect(seen(next, "one", true, true, "step").get("step")?.wait).toBe(wait);
});

it("stays on the turn in view until a queued message's own run has something to show", () => {
  const entry = (id: string, role: "assistant" | "user", runId: string) =>
    ({
      kind: "message",
      id,
      message: { id: MessageId.make(id), role, runId: RunId.make(runId) },
    }) as TimelineEntry;
  const run = (id: string) => ({
    latestRun: { runId: RunId.make(id), status: "running" } as TimelineLatestRun,
    runningRunId: RunId.make(id),
    activeTurnStartedAt: `start of ${id}`,
  });
  const handOver = createRunHandover();
  const first = [entry("ask", "user", "one"), entry("reply", "assistant", "one")];
  expect(handOver(run("one"), "thread", true, first)).toEqual(run("one"));
  expect(handOver(run("two"), "thread", true, first)).toEqual(run("one"));
  expect(handOver(run("two"), "thread", true, [...first, entry("next", "user", "two")])).toEqual(
    run("two"),
  );

  // Another thread, and a turn after the last one ended, start on their own time.
  expect(handOver(run("three"), "other", true, first)).toEqual(run("three"));
  handOver(run("three"), "other", false, first);
  expect(handOver(run("four"), "other", true, first)).toEqual(run("four"));
});

it("opens a settled burst in order once, even if the run ended during flight", () => {
  const ask = message("ask", "user");
  const slot = { kind: "thinking", id: "landing:ask", reserved: 36, createdAt: null } as const;
  const project = createTimelineArrivals();
  project([ask, slot], "one", true, true, "ask");
  const rows = [
    ask,
    ...["heading", "step", "answer", "details"].map((id) => message(id, "assistant")),
  ];
  const arrivals = project(rows, "one", false, true, "details");
  expect([...arrivals.values()]).toEqual(
    [30, 75, 120, 120].map((delay) => ({ afterLanding: true, delay })),
  );
  expect(project(rows, "two", true, true, "details").size).toBe(0);
  expect(project(rows, "one", true, true, "details").size).toBe(0);
});

it("requires acceptance of this input, even when the local echo is already completed", () => {
  const ask = message("ask", "user") as Extract<MessagesTimelineRow, { kind: "message" }>;
  const accepted = (item: object) =>
    agentAccepted({
      ...ask,
      projectedItem: {
        item: { type: "user_message", messageId: "ask", status: "completed", ...item },
      },
    } as typeof ask);
  expect(accepted({})).toBe(false);
  expect(accepted({ messageId: "earlier", agentAcceptedAt: 1 })).toBe(false);
  expect(accepted({ status: "failed", agentAcceptedAt: 1 })).toBe(false);
  expect(accepted({ agentAcceptedAt: 1 })).toBe(true);
});
