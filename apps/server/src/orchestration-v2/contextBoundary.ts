import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ScheduledTaskId,
} from "@t3tools/contracts";

type BoundaryRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "userMessageId" | "freshContext" | "startedAt"
>;

/** A fresh-session schedule is a side conversation, not the thread's boundary. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): boolean {
  return run.freshContext === true && scheduledRunTaskId(run, turnItems) !== undefined;
}

/** The schedule that sent the run's prompt, when one did. */
export function scheduledRunTaskId(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): ScheduledTaskId | undefined {
  let prompt: Extract<OrchestrationV2TurnItem, { type: "user_message" }> | undefined;
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId === run.id) {
      if (prompt?.runId !== run.id || item.ordinal < prompt.ordinal) prompt = item;
    } else if (prompt === undefined && item.messageId === run.userMessageId) {
      prompt = item;
    }
  }
  return prompt?.scheduledTaskId;
}

/** Ordinal of the latest started, non-scheduled fresh-context run. */
export function contextBoundaryOrdinal(input: {
  readonly runs: ReadonlyArray<BoundaryRun>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): number {
  let boundary = 0;
  for (const run of input.runs) {
    if (
      run.freshContext !== true ||
      run.startedAt === null ||
      isScheduledFreshRun(run, input.turnItems) ||
      run.ordinal <= boundary
    )
      continue;
    boundary = run.ordinal;
  }
  return boundary;
}

/** Rows from the latest context boundary on; all rows when nothing was cleared. */
export function turnItemsSinceContextBoundary(input: {
  readonly runs: ReadonlyArray<BoundaryRun>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): { readonly boundary: number; readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem> } {
  const boundary = contextBoundaryOrdinal(input);
  if (boundary === 0) return { boundary, turnItems: input.turnItems };
  const kept = new Set(input.runs.filter((run) => run.ordinal >= boundary).map((run) => run.id));
  return {
    boundary,
    turnItems: input.turnItems.filter((item) => item.runId !== null && kept.has(item.runId)),
  };
}

/** KM currently records the exact user `/clear` command; provider session recreation is not a boundary. */
export function isClearContextCommand(text: string): boolean {
  return text.trim().toLowerCase() === "/clear";
}
