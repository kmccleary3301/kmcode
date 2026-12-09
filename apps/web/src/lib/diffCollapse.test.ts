import { describe, expect, it } from "vite-plus/test";

import { areAllDiffFilesCollapsed, toggleAllDiffFiles, withNewFilesFolded } from "./diffCollapse";

const FILE_KEYS = ["src/app.ts", "src/index.ts"];
const FIRST_FILE_KEY = FILE_KEYS[0]!;

describe("diff collapse controls", () => {
  it("reports whether every rendered file is collapsed", () => {
    expect(areAllDiffFilesCollapsed(FILE_KEYS, new Set(FILE_KEYS))).toBe(true);
    expect(areAllDiffFilesCollapsed(FILE_KEYS, new Set([FIRST_FILE_KEY]))).toBe(false);
    expect(areAllDiffFilesCollapsed([], new Set())).toBe(false);
  });

  it("collapses all files when any rendered file is expanded", () => {
    expect(toggleAllDiffFiles(FILE_KEYS, new Set([FIRST_FILE_KEY]))).toEqual(new Set(FILE_KEYS));
  });

  it("expands all files when every rendered file is collapsed", () => {
    expect(toggleAllDiffFiles(FILE_KEYS, new Set(FILE_KEYS))).toEqual(new Set());
  });

  it("folds only files that appear after a fold change when the default collapses", () => {
    const defaults = new Set(["a.ts", "b.ts"]);
    expect(withNewFilesFolded(undefined, undefined, defaults)).toBe(defaults);
    expect(withNewFilesFolded(new Set(), new Set(["a.ts"]), defaults)).toEqual(new Set(["b.ts"]));
    expect(withNewFilesFolded(new Set(), new Set(["a.ts", "b.ts"]), defaults)).toEqual(new Set());
  });
});
