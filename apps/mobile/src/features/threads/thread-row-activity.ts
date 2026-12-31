import type { OrchestrationV2PendingRuntimeRequestSummary } from "@t3tools/contracts/orchestrationV2";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

export interface ThreadRowActivityInput {
  readonly status: ThreadListStatus;
  readonly pendingRuntimeRequest: OrchestrationV2PendingRuntimeRequestSummary | null;
  /** The first line of the newest reply, when it still describes the thread. */
  readonly reply: string | null;
  readonly lastError: string | null;
  readonly goal: string | null;
  readonly runningSubagentCount: number;
}

export type ThreadRowActivity =
  | {
      readonly kind: "approval";
      readonly requestKind: OrchestrationV2PendingRuntimeRequestSummary["kind"];
    }
  | { readonly kind: "question" }
  | { readonly kind: "connection"; readonly status: "connecting" | "reconnecting" | "offline" }
  | { readonly kind: "message"; readonly text: string; readonly subagentCount: number }
  | { readonly kind: "error"; readonly text: string };

export function resolveThreadRowActivity(input: ThreadRowActivityInput): ThreadRowActivity | null {
  if (input.status === "approval" && input.pendingRuntimeRequest) {
    return input.pendingRuntimeRequest.kind === "user_input" ||
      input.pendingRuntimeRequest.kind === "mcp-elicitation"
      ? { kind: "question" }
      : { kind: "approval", requestKind: input.pendingRuntimeRequest.kind };
  }
  if (
    input.status === "connecting" ||
    input.status === "reconnecting" ||
    input.status === "offline"
  ) {
    return { kind: "connection", status: input.status };
  }
  if (input.status === "input" || input.status === "action" || input.status === "request") {
    return { kind: "question" };
  }
  if ((input.status === "failed" || input.status === "limited") && input.lastError?.trim()) {
    return { kind: "error", text: input.lastError.trim() };
  }
  if (input.status === "working" || input.status === "preparing") {
    const text = input.reply || input.goal?.trim() || "";
    return text || input.runningSubagentCount > 0
      ? { kind: "message", text, subagentCount: input.runningSubagentCount }
      : null;
  }
  return input.status === "ready" && input.reply
    ? { kind: "message", text: input.reply, subagentCount: 0 }
    : null;
}
