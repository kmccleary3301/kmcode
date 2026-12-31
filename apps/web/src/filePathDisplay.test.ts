import { describe, expect, it } from "vite-plus/test";

import { formatStepPath, formatWorkspaceRelativePath } from "./filePathDisplay";

describe("formatStepPath", () => {
  it.each([
    ["/Users/kyle/notes/src/list/Row.tsx", "src/list/Row.tsx"],
    ["/Users/kyle/notes-old/Row.tsx", "~/notes-old/Row.tsx"],
    ["/Users/kyle/.ssh/config", "~/.ssh/config"],
    ["/etc/hosts", "/etc/hosts"],
    ["./src/Row.tsx", "src/Row.tsx"],
    ["https://www.example.com/docs/", "example.com/docs"],
  ])("names %s as %s", (path, expected) => {
    expect(formatStepPath(path, "/Users/kyle/notes/")).toBe(expected);
  });
});

describe("formatWorkspaceRelativePath", () => {
  it("labels only relative paths, not Windows paths outside the workspace", () => {
    const workspaceRoot = "C:\\Users\\mike\\dev-stuff\\t3code";
    expect(
      formatWorkspaceRelativePath("C:\\Users\\mike\\.claude\\settings.json:3", workspaceRoot),
    ).toBe("C:/Users/mike/.claude/settings.json:3");
    expect(formatWorkspaceRelativePath("D:/data/report.csv", workspaceRoot)).toBe(
      "D:/data/report.csv",
    );
    expect(formatWorkspaceRelativePath("src/app.ts", workspaceRoot)).toBe("t3code/src/app.ts");
  });
});
