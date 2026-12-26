import { MessageId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { createTimelineArrivals } from "./timelineArrival";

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
