import type { ThreadTurnRepositoryDiff } from "@t3tools/contracts";

interface TurnDiffResult {
  readonly diff: string;
  readonly repositories?: ReadonlyArray<ThreadTurnRepositoryDiff>;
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
