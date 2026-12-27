import { MessageId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  requestThreadMessageJump,
  threadMessageJumpProgress,
} from "./threadMessageJump.ts";

it("keeps what a jump looks for until its thread has shown it", () => {
  const messageId = MessageId.make("message");
  requestThreadMessageJump("thread", messageId, "a quote");
  expect(pendingThreadMessageJump("other")).toBeNull();
  const jump = pendingThreadMessageJump("thread");
  expect(jump).toMatchObject({ messageId, text: "a quote" });
  // A store snapshot has to be the same object until it changes.
  expect(pendingThreadMessageJump("thread")).toBe(jump);
  finishThreadMessageJump("thread");
  expect(pendingThreadMessageJump("thread")).toBeNull();
});

it.each([
  ["line 0\n\nline 1\n  line 2\nline 3", "…line 2 line…", 2.5 / 4.5],
  // Nine short lines take the page, not the long one with the most letters.
  [`${"a\n".repeat(9)}${"word ".repeat(12)}`, "word word", 9 / 12],
  [`${"word ".repeat(24)}\nend`, "end", 6 / 7],
  ["line 0", "somewhere else", 0],
  ["line 0", undefined, 0],
  ["", "line", 0],
])("tells how far down a message its hit is", (message, text, progress) => {
  expect(threadMessageJumpProgress(message, text, 20)).toBeCloseTo(progress, 5);
});
