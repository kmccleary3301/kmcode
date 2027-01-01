import type { RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { computerUseFrame } from "@t3tools/shared/toolOutput";

export interface ComputerFrame {
  readonly targetKey: string;
  readonly itemId: TurnItemId;
  readonly index: number;
}

/** A suppression is a boundary, not a reason to show the preceding screenshot instead. */
export function recentComputerFrames(
  rows: readonly ThreadStructureVisibleTurnItem[],
  threadId: ThreadId,
  runId: RunId,
): ComputerFrame[] {
  const frames: ComputerFrame[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    const { item } = row;
    if (
      row.visibility !== "local" ||
      row.sourceThreadId !== threadId ||
      item.threadId !== threadId ||
      item.runId !== runId ||
      item.type !== "dynamic_tool"
    )
      continue;
    const frame = computerUseFrame(item.toolName, item.output);
    if (frame === "suppressed") break;
    if (!frame || item.status !== "completed" || frame.targetKey === frames[0]?.targetKey) continue;
    frames.push({ ...frame, itemId: row.sourceItemId });
    if (frames.length === 2) break;
  }
  return frames;
}
