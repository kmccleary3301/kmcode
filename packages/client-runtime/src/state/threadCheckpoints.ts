import type {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointFileTotals,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export function findRevertCheckpoint(
  projection:
    | Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes">
    | null
    | undefined,
  turnCount: number | undefined,
): OrchestrationV2Checkpoint | undefined {
  if (projection == null || turnCount === undefined) return undefined;
  const appRunScopeIds = new Set(
    projection.checkpointScopes
      .filter((scope) => scope.advancesAppRunCount)
      .map((scope) => scope.id),
  );
  return projection.checkpoints.findLast(
    (checkpoint) =>
      appRunScopeIds.has(checkpoint.scopeId) &&
      checkpoint.status !== "stale" &&
      (checkpoint.appRunOrdinal === turnCount ||
        (checkpoint.appRunOrdinal === null &&
          checkpoint.ordinalWithinScope === turnCount &&
          (turnCount === 0 || checkpoint.conversationOnly === true))),
  );
}

export interface ThreadCheckpointSummary {
  readonly checkpointId?: CheckpointId;
  readonly scopeId?: CheckpointScopeId;
  readonly runId: RunId;
  readonly checkpointTurnCount: number;
  readonly checkpointRef: CheckpointRef;
  readonly status: "ready" | "missing" | "error" | "stale";
  readonly runStatus?: OrchestrationV2ThreadProjection["runs"][number]["status"];
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly kind: string;
    readonly additions: number;
    readonly deletions: number;
  }>;
  /** A prefix of the changed files when `filesTotal` is set. */
  readonly filesTotal?: OrchestrationV2CheckpointFileTotals;
  readonly assistantMessageId: MessageId | null;
  readonly completedAt: string;
}

/** Derives the checkpoint/diff rows needed by review UIs from native V2 entities. */
export function deriveThreadCheckpointSummaries(
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<ThreadCheckpointSummary> {
  const appRunScopeIds = new Set(
    projection.checkpointScopes
      .filter((scope) => scope.advancesAppRunCount)
      .map((scope) => scope.id),
  );
  const runById = new Map(projection.runs.map((run) => [run.id, run] as const));
  const runByOrdinal = new Map(projection.runs.map((run) => [run.ordinal, run] as const));
  const checkpointRunId = (checkpoint: OrchestrationV2ThreadProjection["checkpoints"][number]) => {
    if (checkpoint.runId !== null) return checkpoint.runId;
    return appRunScopeIds.has(checkpoint.scopeId)
      ? (runByOrdinal.get(checkpoint.ordinalWithinScope)?.id ?? null)
      : null;
  };
  let assistantMessageIdsByRun: Map<RunId, MessageId | null | undefined> | undefined;
  let nextMessageIndex = -1;
  return projection.checkpoints.flatMap((checkpoint) => {
    const appRunScope = appRunScopeIds.has(checkpoint.scopeId);
    const runId = checkpointRunId(checkpoint);
    const checkpointTurnCount =
      checkpoint.appRunOrdinal ?? (appRunScope ? checkpoint.ordinalWithinScope : null);
    if (runId === null || checkpointTurnCount === null) return [];
    const run = runById.get(runId);
    if (assistantMessageIdsByRun === undefined) {
      assistantMessageIdsByRun = new Map();
      for (const entry of projection.checkpoints) {
        const entryRunId = checkpointRunId(entry);
        if (entryRunId !== null) {
          assistantMessageIdsByRun.set(entryRunId, undefined);
        }
      }
      nextMessageIndex = projection.messages.length - 1;
    }
    // Resume the reverse scan only as far as this checkpoint needs. Recent
    // checkpoints must not force a traversal of unrelated older history.
    while (nextMessageIndex >= 0 && assistantMessageIdsByRun.get(runId) === undefined) {
      const message = projection.messages[nextMessageIndex--]!;
      const { runId: messageRunId, role } = message;
      if (
        role === "assistant" &&
        messageRunId !== null &&
        assistantMessageIdsByRun.has(messageRunId) &&
        assistantMessageIdsByRun.get(messageRunId) === undefined
      ) {
        assistantMessageIdsByRun.set(messageRunId, message.id ?? null);
      }
    }
    const assistantMessageId = assistantMessageIdsByRun.get(runId) ?? null;
    return [
      {
        checkpointId: checkpoint.id,
        scopeId: checkpoint.scopeId,
        runId,
        checkpointTurnCount,
        checkpointRef: checkpoint.ref,
        status: checkpoint.status,
        ...(run === undefined ? {} : { runStatus: run.status }),
        files: checkpoint.files,
        ...(checkpoint.filesTotal === undefined ? {} : { filesTotal: checkpoint.filesTotal }),
        assistantMessageId,
        completedAt: DateTime.formatIso(checkpoint.capturedAt),
      },
    ];
  });
}

export function checkpointFileTotals(
  checkpoint: Pick<ThreadCheckpointSummary, "files" | "filesTotal">,
): OrchestrationV2CheckpointFileTotals {
  if (checkpoint.filesTotal !== undefined) return checkpoint.filesTotal;
  let additions = 0;
  let deletions = 0;
  for (const file of checkpoint.files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { count: checkpoint.files.length, additions, deletions };
}
