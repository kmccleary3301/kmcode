import { describe, expect, it } from "vite-plus/test";

import { foldedMessageSummary } from "./FoldedMessageCard";

describe("the line a folded message shows", () => {
  it.each([
    [
      'Delegated task finished. Read the result with task_status {"taskId":"node:1"}',
      "Delegated task finished. Read the result with task_status",
    ],
    ['Answer with `{"ok":true}` when done', "Answer with"],
    ["\n\n  Check the build.\nThen the tests.", "Check the build."],
    ['{"taskId":"node:1"}\nThe task is done.', "The task is done."],
    ["Use [the plan](plan.md) and {name} as given", "Use [the plan](plan.md) and {name} as given"],
    ["", ""],
  ])("%j", (text, expected) => {
    expect(foldedMessageSummary(text)).toBe(expected);
  });
});
