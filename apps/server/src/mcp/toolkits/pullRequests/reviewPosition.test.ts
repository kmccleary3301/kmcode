import { describe, expect, it } from "vite-plus/test";

import { reviewPositionInPatch } from "./reviewPosition.ts";

const patch = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -10,3 +10,3 @@",
  " kept",
  "-removed",
  "+added",
  " after",
  "diff --git a/gone.ts b/gone.ts",
  "--- a/gone.ts",
  "+++ /dev/null",
  "@@ -1,1 +0,0 @@",
  "-goodbye",
  "diff --git a/added.ts b/added.ts",
  "--- /dev/null",
  "+++ b/added.ts",
  "@@ -0,0 +1,1 @@",
  "+hello",
  "diff --git a/src/old.ts b/src/new.ts",
  "--- a/src/old.ts",
  "+++ b/src/new.ts",
  "@@ -1,2 +1,2 @@",
  " kept",
  "-before",
  "+after",
].join("\n");

describe("reviewPositionInPatch", () => {
  it.each([
    ["an added line", "src/a.ts", 11, "new", { position: { kind: "added", newLine: 11 } }],
    ["a removed line", "src/a.ts", 11, "old", { position: { kind: "deleted", oldLine: 11 } }],
    [
      "a kept line by its head number",
      "src/a.ts",
      12,
      "new",
      { position: { kind: "context", oldLine: 12, newLine: 12, side: "right" } },
    ],
    [
      "a kept line by its base number",
      "src/a.ts",
      10,
      "old",
      { position: { kind: "context", oldLine: 10, newLine: 10, side: "left" } },
    ],
    ["a deleted file's line", "gone.ts", 1, "old", { position: { kind: "deleted", oldLine: 1 } }],
    [
      "a newly added file's line",
      "added.ts",
      1,
      "new",
      { position: { kind: "added", newLine: 1 } },
    ],
    [
      "a renamed file's added line",
      "src/new.ts",
      2,
      "new",
      { position: { kind: "added", newLine: 2 }, oldPath: "src/old.ts" },
    ],
    [
      "a renamed file's removed line",
      "src/new.ts",
      2,
      "old",
      { position: { kind: "deleted", oldLine: 2 }, oldPath: "src/old.ts" },
    ],
    ["a renamed file addressed by its old path", "src/old.ts", 2, "old", null],
    ["a line outside every hunk", "src/a.ts", 30, "new", null],
    ["a line of a file the patch lacks", "src/b.ts", 11, "new", null],
  ] as const)("places %s", (_name, path, line, side, expected) => {
    expect(reviewPositionInPatch(patch, path, line, side)).toStrictEqual(expected);
  });
});
