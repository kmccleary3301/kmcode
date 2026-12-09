import type { ThreadTurnRepositoryDiff } from "@t3tools/contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";

import { resolveDiffPathForWorkspace } from "../diffFileActions";

interface TurnDiffResult {
  readonly diff: string;
  readonly repositories?: ReadonlyArray<ThreadTurnRepositoryDiff>;
}

export interface RepositoryFileTarget {
  readonly path: string;
  readonly threadPath: string | null;
  readonly cwd: string;
}

export function shouldEnableTurnDiff(input: {
  readonly isGitRepo: boolean;
  readonly hasRepositoryScopes: boolean;
  readonly hasTurnSelection: boolean;
}): boolean {
  return input.hasTurnSelection && (input.isGitRepo || input.hasRepositoryScopes);
}

export function selectTurnDiffPatch(result: TurnDiffResult, repositoryPath: string | null): string {
  const repositories = result.repositories ?? [];
  if (repositoryPath !== null) {
    return (
      repositories.find((repository) => repository.repositoryPath === repositoryPath)?.diff ?? ""
    );
  }
  return [result.diff, ...repositories.map((repository) => repository.diff)]
    .filter((patch) => patch.length > 0)
    .join("\n");
}

/**
 * Resolves a repository-relative diff file path for a selected repository checkout.
 * Repositories nested inside the thread folder open in the right panel using their
 * thread-relative path; repositories outside it (or unreadable paths) fall back to the editor.
 */
export function resolveRepositoryFileTarget(input: {
  readonly filePath: string;
  readonly repositoryCwd: string;
  readonly activeCwd: string | undefined;
}): RepositoryFileTarget {
  const folder = workspaceRelativeFilePath(input.repositoryCwd, input.activeCwd);
  // A leading `~` reads as the home folder and a POSIX backslash as a separator.
  const readable = folder !== null && !folder.startsWith("~") && !folder.includes("\\");
  const threadPath = !readable
    ? null
    : folder === "."
      ? input.filePath
      : `${folder}/${input.filePath}`;
  return {
    path: input.filePath,
    // A path the file action would refuse (a POSIX folder named `a:repo`) opens in the editor.
    threadPath:
      threadPath !== null &&
      resolveDiffPathForWorkspace({
        filePath: threadPath,
        workspaceRoot: input.activeCwd,
        repositoryRoot: undefined,
      }) !== null
        ? threadPath
        : null,
    cwd: input.repositoryCwd,
  };
}
