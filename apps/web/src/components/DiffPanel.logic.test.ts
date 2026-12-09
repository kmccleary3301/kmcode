import type { ThreadTurnRepositoryDiff } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveRepositoryFileTarget,
  selectTurnDiffPatch,
  shouldEnableTurnDiff,
} from "./DiffPanel.logic";

const apiDiff = {
  name: "API",
  repositoryPath: "/project/api",
  relativePath: "api",
  diff: "diff --git a/src/api.ts b/src/api.ts\n",
} satisfies ThreadTurnRepositoryDiff;
const webDiff = {
  name: "Web",
  repositoryPath: "/project/web",
  relativePath: "web",
  diff: "diff --git a/src/web.ts b/src/web.ts\n",
} satisfies ThreadTurnRepositoryDiff;

describe("DiffPanel turn diffs", () => {
  it("enables turns for a plain folder with repository scopes", () => {
    expect(
      shouldEnableTurnDiff({
        isGitRepo: false,
        hasRepositoryScopes: true,
        hasTurnSelection: true,
      }),
    ).toBe(true);
    expect(
      shouldEnableTurnDiff({
        isGitRepo: false,
        hasRepositoryScopes: true,
        hasTurnSelection: false,
      }),
    ).toBe(false);
  });

  it("shows all changed repository patches until one repository is selected", () => {
    const result = { diff: "", repositories: [apiDiff, webDiff] };

    expect(selectTurnDiffPatch(result, null)).toBe(`${apiDiff.diff}\n${webDiff.diff}`);
    expect(selectTurnDiffPatch(result, webDiff.repositoryPath)).toBe(webDiff.diff);
  });

  it("keeps the thread-folder patch when no repository patches are available", () => {
    expect(selectTurnDiffPatch({ diff: "thread patch" }, null)).toBe("thread patch");
  });
});

describe("resolveRepositoryFileTarget", () => {
  it("resolves nested repository files to a thread-relative path for the right panel", () => {
    expect(
      resolveRepositoryFileTarget({
        filePath: "src/api.ts",
        repositoryCwd: "/project/packages/api",
        activeCwd: "/project",
      }),
    ).toEqual({
      path: "src/api.ts",
      threadPath: "packages/api/src/api.ts",
      cwd: "/project/packages/api",
    });
  });

  it("falls back to the editor for repositories outside the thread folder or unreadable folders", () => {
    expect(
      resolveRepositoryFileTarget({
        filePath: "src/api.ts",
        repositoryCwd: "/other/api",
        activeCwd: "/project",
      }),
    ).toEqual({
      path: "src/api.ts",
      threadPath: null,
      cwd: "/other/api",
    });

    expect(
      resolveRepositoryFileTarget({
        filePath: "src/api.ts",
        repositoryCwd: "/project/~repo",
        activeCwd: "/project",
      }),
    ).toEqual({
      path: "src/api.ts",
      threadPath: null,
      cwd: "/project/~repo",
    });

    expect(
      resolveRepositoryFileTarget({
        filePath: "src/api.ts",
        repositoryCwd: "/project/a:repo",
        activeCwd: "/project",
      }),
    ).toEqual({
      path: "src/api.ts",
      threadPath: null,
      cwd: "/project/a:repo",
    });
  });
});
