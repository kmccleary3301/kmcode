import { describe, expect, it } from "vite-plus/test";

import { classifyToolActivity, dynamicToolTitle, mergeToolActivityData } from "./toolActivity.ts";

describe("toolActivity", () => {
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it.each([
    ["Run manage_task", { Action: "kill" }, "Stopped a background task"],
    ["Run manage_task", { Action: "status" }, "Checked a background task"],
    ["Run manage_task", { Action: "list" }, "Listed background tasks"],
    ["Run manage_task", {}, "Managed a background task"],
    ["Run schedule", { DurationSeconds: 3080 }, "Set a timer for 51 min"],
    ["Run schedule", { CronExpression: "0 9 * * *" }, "Set a timer"],
    ["Run update_steps", { steps: [] }, "Updated to-dos"],
    ["Run ask_question", {}, "Asked a question"],
    ["Run something_else", {}, undefined],
  ])("says what Antigravity's %s did for %j", (toolName, input, title) => {
    expect(dynamicToolTitle(toolName, input)).toBe(title);
  });
});
