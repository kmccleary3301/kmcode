import { MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { createTurnEndHold } from "./useTurnEndHold";

const reply = MessageId.make("reply");
const row = (kind: "work" | "working" | "turn-fold", id: string = kind) =>
  ({ kind, id }) as MessagesTimelineRow;
const message = (id: string, role: "assistant" | "user", streaming = false) =>
  ({
    kind: "message",
    id,
    message: { id: MessageId.make(id), role, streaming },
  }) as MessagesTimelineRow;

const live = [
  message("ask", "user"),
  row("work"),
  message("reply", "assistant", true),
  row("working"),
];
const settled = [message("ask", "user"), row("turn-fold"), message("reply", "assistant")];
const ids = (rows: readonly MessagesTimelineRow[]) => rows.map(({ id }) => id);

describe("turn-end hold", () => {
  it("changes the end of a turn once, when its reply is drawn", () => {
    const project = createTurnEndHold();
    expect(project(live, "thread", null).rows).toBe(live);

    const held = project(settled, "thread", null);
    expect(ids(held.rows)).toEqual(["ask", "work", "reply", "working"]);
    expect(held.rows[2]).toMatchObject({ message: { streaming: false } });
    expect(held.waitsFor).toBe(reply);
    expect(project(settled, "thread", null)).toBe(held);

    expect(project(settled, "thread", reply)).toEqual({ rows: settled, waitsFor: null });
  });

  it("keeps the steps in place while a reply received in full is still appearing", () => {
    const project = createTurnEndHold();
    const steps = live.slice(0, 2);
    project([...steps, row("working")], "thread", null);
    project([...steps, message("reply", "assistant"), row("working")], "thread", null);
    expect(project(settled, "thread", null).waitsFor).toBe(reply);
    expect(project(settled, "thread", reply).rows).toBe(settled);
  });

  it("holds a reply that finished before its turn did", () => {
    const project = createTurnEndHold();
    project(live, "thread", null);
    const finished = [...live.slice(0, 2), message("reply", "assistant"), row("working")];
    expect(project(finished, "thread", null).rows).toBe(finished);
    expect(ids(project(settled, "thread", null).rows)).toEqual(["ask", "work", "reply", "working"]);
  });

  it.each([
    ["the reply is on screen already", settled, "thread", reply],
    ["another message is sent", [...settled, message("next", "user")], "thread", null],
    ["another thread opens", settled, "other", null],
    ["the turn goes on", [...settled, row("working")], "thread", null],
    [
      "the turn goes on below a prompt on its way in",
      [...settled, { kind: "thinking", id: "landing:next", reserved: 32 } as MessagesTimelineRow],
      "thread",
      null,
    ],
    ["the reply is gone", settled.slice(0, 2), "thread", null],
  ] as const)("holds nothing when %s", (_, rows, identity, drawn) => {
    const project = createTurnEndHold();
    project(live, "thread", null);
    const next = [...rows];
    expect(project(next, identity, drawn).rows).toBe(next);
  });

  it("finishes a replay reply before laying out the next prompt and its steps", () => {
    const project = createTurnEndHold();
    project(live, "thread", null, true);
    const next = [...settled, message("next", "user"), row("working", "working-next")];
    const pending = project(next, "thread", null, true);
    expect(ids(pending.rows)).toEqual(ids(live));
    expect(pending.rows[2]).toMatchObject({ message: { streaming: false } });
    const more = [...next, row("work", "second")];
    expect(project(more, "thread", null, true).waitsFor).toBe(reply);
    expect(project(more, "thread", reply, true).rows).toBe(more);
  });

  it("tracks the previous reply if the next prompt and answer arrive together", () => {
    const project = createTurnEndHold();
    project(live, "thread", null, true);
    const next = [
      ...settled,
      message("next", "user"),
      row("working", "working-next"),
      message("new-reply", "assistant", true),
    ];
    expect(project(next, "thread", null, true).waitsFor).toBe(reply);
    expect(project(next, "thread", reply, true).rows).toBe(next);
  });

  it("lets go when a message is sent while it holds", () => {
    const project = createTurnEndHold();
    project(live, "thread", null);
    project(settled, "thread", null);
    const sent = [...settled, message("next", "user"), row("working")];
    expect(project(sent, "thread", null)).toEqual({ rows: sent, waitsFor: null });
  });
});
