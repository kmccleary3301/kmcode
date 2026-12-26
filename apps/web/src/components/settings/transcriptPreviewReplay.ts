import type { OrchestrationV2ProjectedTurnItem, OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { TimelineLatestRun } from "../chat/MessagesTimeline.logic";
import { FEEDBACK_MS } from "../../lib/motion";
import { previewSession } from "./transcriptPreviewSession";

function project(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    item,
    position,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
  };
}

const completedItems = previewSession.map(({ item }, index) => project(item, index));

export const replayDuration = previewSession.reduce((total, event) => total + event.durationMs, 0);

function streamItem(item: OrchestrationV2TurnItem, fraction: number): OrchestrationV2TurnItem {
  const running = {
    status: "running",
    completedAt: null,
    updatedAt: item.startedAt ?? item.updatedAt,
  } as const;
  const prefix = (text: string) => text.slice(0, Math.ceil(text.length * fraction));
  switch (item.type) {
    case "reasoning":
    case "assistant_message":
      return { ...item, ...running, text: prefix(item.text), streaming: true };
    // The recording has one result per tool, not a stream of stdout deltas.
    case "command_execution":
      return { ...item, ...running, exitCode: undefined, output: undefined };
    case "dynamic_tool":
      return { ...item, ...running, output: undefined };
    case "file_change":
      return { ...item, ...running };
    default:
      return item;
  }
}

// Tool input remains identical until the result arrives, even on a slow replay.
const pendingTools = previewSession.map(({ item }, index) =>
  item.type === "command_execution" || item.type === "dynamic_tool" || item.type === "file_change"
    ? project(streamItem(item, 0), index)
    : null,
);

// Only the active row changes identity. Seeking backwards also discards later turns.
export function replayAt(positionMs: number, speed = 1) {
  let elapsed = 0;
  for (const [index, event] of previewSession.entries()) {
    const remaining = positionMs - elapsed;
    if (remaining < event.durationMs) {
      const visibleTurnItems = completedItems.slice(0, index);
      const item = event.item;
      if (remaining > 0 || item.type === "user_message") {
        const tool = pendingTools[index];
        // A tool can finish before its running label is legible. Mount the result once.
        visibleTurnItems.push(
          tool && event.durationMs / speed < FEEDBACK_MS
            ? completedItems[index]!
            : (tool ?? project(streamItem(item, remaining / event.durationMs), index)),
        );
      }
      // The recording has its own clock. Don't start a wall-clock timer from the capture date.
      const latestRun: TimelineLatestRun | null =
        item.runId === null
          ? null
          : {
              runId: item.runId,
              status: "running",
              startedAt: null,
              completedAt: null,
            };
      return { visibleTurnItems, latestRun };
    }
    elapsed += event.durationMs;
  }
  return { visibleTurnItems: completedItems, latestRun: null };
}
