import { MessageId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { agentAccepted, createTimelineArrivals } from "./timelineArrival";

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

it("opens a settled burst in order once, even if the run ended during flight", () => {
  const ask = message("ask", "user");
  const slot = { kind: "thinking", id: "landing:ask", reserved: true, createdAt: null } as const;
  const project = createTimelineArrivals();
  project([ask, slot], "one", true, true, "ask");
  const rows = [
    ask,
    ...["heading", "step", "answer", "details"].map((id) => message(id, "assistant")),
  ];
  const arrivals = project(rows, "one", false, true, "details");
  expect([...arrivals.values()]).toEqual(
    [30, 60, 90, 90].map((delay) => ({ afterLanding: true, delay })),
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
