import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadFileChangeContent,
  distinctFileFolderLabels,
  threadDiffBlocks,
  threadFileChangeCounts,
  turnPatchForFile,
  type ThreadFileChangeContentInput,
} from "./thread-file-change-diff-model";

const HUNK = "@@ -1,2 +1,2 @@\n const keep = true;\n-const before = 1;\n+const after = 2;\n";
const GIT_HEADER = "diff --git a/src/math.ts b/src/math.ts\n--- a/src/math.ts\n+++ b/src/math.ts\n";

function fileChange(
  overrides: Partial<ThreadFileChangeContentInput>,
): ThreadFileChangeContentInput {
  return { fileName: "src/math.ts", ...overrides };
}

/** Each file's lines as a reader sees them: sign, number, text. */
function shownLines(item: ThreadFileChangeContentInput, limit = 100) {
  const content = buildThreadFileChangeContent(item);
  if (content.kind !== "diff") return content;
  return content.sections.map((section) => ({
    path: section.path,
    lines: threadDiffBlocks(section.rows, limit).flatMap((block) =>
      block.kind === "gap"
        ? ["⋯"]
        : block.text.split("\n").map((text, index) => {
            const sign = { add: "+", delete: "-", context: " " }[block.change];
            return `${sign}${block.numbers[index]} ${text}`;
          }),
    ),
  }));
}

describe("a file edit in the transcript", () => {
  it.each([
    ["a full git patch", GIT_HEADER + HUNK],
    ["a patch without its git line", `--- a/src/math.ts\n+++ b/src/math.ts\n${HUNK}`],
    ["only the hunks", HUNK],
  ])("shows %s as the change", (_name, diffStr) => {
    expect(shownLines(fileChange({ diffStr }))).toEqual([
      {
        path: "src/math.ts",
        lines: [" 1 const keep = true;", "-2 const before = 1;", "+2 const after = 2;"],
      },
    ]);
  });

  it("works out the change from the text before and after", () => {
    expect(shownLines(fileChange({ oldStr: "before\n", newStr: "after\n" }))).toEqual([
      { path: "src/math.ts", lines: ["-1 before", "+1 after"] },
    ]);
  });

  it("shows written text as all new", () => {
    expect(shownLines(fileChange({ newStr: "first\n\nthird\n" }))).toEqual([
      { path: "src/math.ts", lines: ["+1 first", "+2  ", "+3 third"] },
    ]);
  });

  it("shows a provider's message as text, not as an empty change", () => {
    const reason = "no edits were applied; target content not found in the file";
    expect(shownLines(fileChange({ diffStr: reason }))).toEqual({ kind: "output", text: reason });
  });

  it("says so when the provider sent only a name", () => {
    expect(shownLines(fileChange({}))).toEqual({ kind: "empty" });
  });

  it("keeps each file of one patch apart", () => {
    const second =
      "diff --git a/lib/a.ts b/lib/a.ts\n--- a/lib/a.ts\n+++ b/lib/a.ts\n@@ -1 +1 @@\n-x\n+y\n";
    expect(shownLines(fileChange({ diffStr: GIT_HEADER + HUNK + second }))).toMatchObject([
      { path: "src/math.ts" },
      { path: "lib/a.ts", lines: ["-1 x", "+1 y"] },
    ]);
  });

  it("marks skipped code between hunks and stops at the limit", () => {
    const diffStr = `${HUNK}@@ -40 +40 @@\n-old\n+new\n`;
    expect(shownLines(fileChange({ diffStr }), 4)).toEqual([
      {
        path: "src/math.ts",
        lines: [
          " 1 const keep = true;",
          "-2 const before = 1;",
          "+2 const after = 2;",
          "⋯",
          "-40 old",
        ],
      },
    ]);
  });
});

describe("turnPatchForFile", () => {
  const section = (path: string, line: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${line}\n`;
  const patch = section("index.ts", "root") + section("src/index.ts", "nested");

  it("finds the file by its full path, and prefers the longest match", () => {
    expect(turnPatchForFile(patch, "/repo/src/index.ts")).toBe(section("src/index.ts", "nested"));
    expect(turnPatchForFile(patch, "index.ts")).toBe(section("index.ts", "root"));
    expect(turnPatchForFile(patch, "/repo/src/other.ts")).toBeNull();
  });

  it("finds a deleted file and drops the cut-off marker", () => {
    const deleted =
      "diff --git a/old.ts b/old.ts\n--- a/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n";
    expect(turnPatchForFile(`${deleted}\n[truncated]`, "/repo/old.ts")).toBe(deleted);
  });
});

describe("threadFileChangeCounts", () => {
  it("prefers the provider's counts, then reads the patch, then counts written lines", () => {
    expect(threadFileChangeCounts(fileChange({ additions: 9, diffStr: HUNK }))).toEqual({
      additions: 9,
      deletions: 0,
    });
    expect(threadFileChangeCounts(fileChange({ diffStr: GIT_HEADER + HUNK }))).toEqual({
      additions: 1,
      deletions: 1,
    });
    expect(threadFileChangeCounts(fileChange({ newStr: "a\nb\n" }))).toEqual({
      additions: 2,
      deletions: 0,
    });
  });
});

describe("distinctFileFolderLabels", () => {
  it("adds parent folders only until same-named files differ", () => {
    expect(
      distinctFileFolderLabels([
        "app/src/a/index.ts",
        "app/lib/a/index.ts",
        "tools/run.ts",
        "x.ts",
      ]),
    ).toEqual(["src/a", "lib/a", "tools", ""]);
  });
});
