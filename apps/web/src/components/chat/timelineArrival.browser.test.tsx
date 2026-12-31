import { MessageId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { beginDelivery, usePresentedRows } from "./timelineArrival";

const runId = "run-1" as never;
const ask = {
  kind: "message",
  id: "ask",
  message: { id: MessageId.make("ask"), role: "user" },
  projectedItem: { item: { type: "user_message", runId, status: "completed" } },
} as unknown as MessagesTimelineRow;
const wait = { kind: "thinking", id: "wait", createdAt: null } as const;

function Rows({ rows }: { readonly rows: MessagesTimelineRow[] }) {
  return usePresentedRows(rows, true, "thread", runId).map(({ kind }) => kind + " ");
}

it("says where a message is, instead of a clock at zero, until its run starts", async () => {
  beginDelivery("ask", false);
  const working = { kind: "working", id: "working", createdAt: null } as const;
  await using screen = await render(<Rows rows={[ask, { ...working, unstarted: true }, wait]} />);
  expect(screen.container.textContent).toBe("message thinking ");
  await screen.rerender(<Rows rows={[ask, working, wait]} />);
  expect(screen.container.textContent).toBe("message working thinking ");
});
