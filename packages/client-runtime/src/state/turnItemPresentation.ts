import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import * as DateTime from "effect/DateTime";
import { requestedCommand } from "../work-log/approvalView.ts";
import type { ThreadStructureTurnItem } from "./models.ts";

/**
 * A provider can buffer a thought or an entire batch past a send. Ordinals record
 * first publication. Move only delayed output across the prompts it predates,
 * leaving the stored order and paging positions intact.
 */
export function turnItemsInDisplayOrder(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const prompts: number[] = [];
  const firstPromptByRun = new Map<string, number>();
  let moved: Map<number, OrchestrationV2ProjectedTurnItem[] | null> | undefined;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    const { item } = row;
    if (row.visibility !== "local" || item.runId === null || item.startedAt === null) continue;
    if (item.type === "user_message") {
      if (item.inputIntent === "queued_turn" && item.status === "pending") continue;
      prompts.push(index);
      if (!firstPromptByRun.has(item.runId)) firstPromptByRun.set(item.runId, index);
      continue;
    }
    // An unrelated run may have a skewed clock. Require its own prompt before
    // moving output across a run boundary.
    const firstPrompt = firstPromptByRun.get(item.runId);
    if (firstPrompt === undefined) continue;
    let before = index;
    for (let cursor = prompts.length - 1; cursor >= 0; cursor--) {
      const position = prompts[cursor]!;
      if (position < firstPrompt) break;
      const prompt = rows[position]!.item;
      if (
        prompt.type !== "user_message" ||
        prompt.startedAt === null ||
        (prompt.runId === item.runId &&
          (prompt.inputIntent === "turn_start" || prompt.inputIntent === "queued_turn")) ||
        !DateTime.isLessThan(item.startedAt, prompt.startedAt)
      )
        break;
      before = position;
    }
    if (before === index) continue;
    moved ??= new Map();
    const batch = moved.get(before) ?? [];
    batch.push(row);
    moved.set(before, batch);
    moved.set(index, null);
  }
  if (!moved) return rows;
  const ordered: OrchestrationV2ProjectedTurnItem[] = [];
  for (const [index, row] of rows.entries()) {
    const batch = moved.get(index);
    if (batch === undefined) ordered.push(row);
    else if (batch !== null) ordered.push(...batch, row);
  }
  return ordered;
}

const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT) ||
    (item.status === "cancelled" &&
      (item.type === "run_interrupt_request" ||
        item.type === "run_interrupt_result" ||
        (item.type === "error" &&
          item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE)))
  );
}

/** A reply the provider withdrew after a retry replaced it; it has nothing to show. */
export function turnItemIsWithdrawnReply(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "assistant_message" &&
    item.status === "cancelled" &&
    item.text.length === 0 &&
    !item.attachments?.length
  );
}

/**
 * Finds settled approvals whose step has a row of its own. That row says what came of the answer,
 * so the approval would only repeat its command.
 */
export function answeredApprovalIds(
  rows: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>,
  nodes: ReadonlyArray<OrchestrationV2ExecutionNode> | undefined,
): ReadonlySet<OrchestrationV2TurnItem["id"]> {
  const answered = new Set<OrchestrationV2TurnItem["id"]>();
  const settled = rows.flatMap(({ item }) =>
    item.type === "approval_request" && item.status === "completed" ? [item] : [],
  );
  if (settled.length === 0) return answered;
  const askingNodeIds = new Set(settled.map((approval) => approval.nodeId));
  // The run's own node is every item's ancestor, not the step that asked.
  const stepNodeByAskingNode = new Map(
    nodes?.flatMap((node) =>
      askingNodeIds.has(node.id) &&
      node.parentNodeId !== null &&
      node.parentNodeId !== node.rootNodeId
        ? [[node.id, node.parentNodeId] as const]
        : [],
    ),
  );
  const nativeIds = new Set<string>();
  const nodeIds = new Set<OrchestrationV2ExecutionNode["id"]>();
  const runsByCommand = new Map<string, Set<OrchestrationV2Run["id"] | null>>(
    settled.flatMap(({ prompt }) => (prompt ? [[requestedCommand(prompt), new Set()]] : [])),
  );
  for (const { item } of rows) {
    if (item.type === "approval_request") continue;
    if (item.nativeItemRef?.nativeId) nativeIds.add(item.nativeItemRef.nativeId);
    if (item.nodeId !== null) nodeIds.add(item.nodeId);
    if (item.type === "command_execution") runsByCommand.get(item.input)?.add(item.runId);
  }
  for (const { id, nativeItemRef, nodeId, prompt, runId } of settled) {
    const stepNodeId = nodeId === null ? undefined : stepNodeByAskingNode.get(nodeId);
    if (
      (nativeItemRef?.nativeId && nativeIds.has(nativeItemRef.nativeId)) ||
      (stepNodeId !== undefined && nodeIds.has(stepNodeId)) ||
      (prompt && runsByCommand.get(requestedCommand(prompt))?.has(runId))
    )
      answered.add(id);
  }
  return answered;
}

export function workspacePreparationRetryRunIds(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "status" | "startedAt" | "workspacePreparation">
  >,
  items: ReadonlyArray<ThreadStructureTurnItem>,
): ReadonlySet<OrchestrationV2Run["id"]> {
  const stoppedRuns = new Map<OrchestrationV2Run["id"], "failed" | "interrupted">();
  for (const run of runs) {
    if (run.workspacePreparation === undefined) continue;
    if (
      run.status === "failed" ||
      (run.status === "interrupted" &&
        run.startedAt === null &&
        run.workspacePreparation.type === "worktree")
    ) {
      stoppedRuns.set(run.id, run.status);
    }
  }
  const retryable = new Set<OrchestrationV2Run["id"]>();
  if (stoppedRuns.size === 0) return retryable;
  for (const item of items) {
    if (item.runId === null) continue;
    const runStatus = stoppedRuns.get(item.runId);
    if (
      (runStatus === "failed" &&
        item.type === "error" &&
        item.status === "failed" &&
        item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE) ||
      (runStatus === "interrupted" &&
        item.type === "command_execution" &&
        item.input === WORKSPACE_PREPARATION_INPUT &&
        item.status === "interrupted")
    ) {
      retryable.add(item.runId);
    }
  }
  return retryable;
}
