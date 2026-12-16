import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import type { EnvironmentId, OrchestrationV2TurnItem, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useThreadVisibleTurnItems } from "../../state/entities";

/** A child thread's active tool call or edit; null for anything else. */
export function childThreadStep(item: OrchestrationV2TurnItem): string | null {
  if (item.type === "command_execution") return `bash ${item.input}`.trim();
  if (item.type === "file_change") {
    return `${item.title === "write" ? "write" : "edit"} ${item.fileName}`.trim();
  }
  if (item.type === "dynamic_tool") return item.toolName ?? "tool";
  return null;
}

/** The newest active step in a child thread, or null when none is visible. */
export function useChildThreadLiveStep(
  environmentId: EnvironmentId,
  childThreadId: ThreadId | null,
): string | null {
  const items = useThreadVisibleTurnItems(
    childThreadId === null ? null : scopeThreadRef(environmentId, childThreadId),
  );
  let liveStep: string | null = null;
  for (const { item } of items) {
    if (!isOrchestrationV2WorkActive(item.status)) continue;
    const step = childThreadStep(item);
    if (step !== null) liveStep = step;
  }
  return liveStep;
}
