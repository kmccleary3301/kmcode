import { toServerClock } from "@t3tools/client-runtime/clock";
import { latestProviderTurnForAttempt, type EnvironmentId } from "@t3tools/contracts";
import {
  resolveThreadConnectionStatus,
  type EnvironmentThreadShell,
  type ThreadStructure,
} from "@t3tools/client-runtime/state/models";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import type { TimelineLatestRun } from "./MessagesTimeline.logic";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

export type TimelineActivityStatus =
  | "working"
  | "monitoring"
  | "waiting"
  | "waiting-for-agents"
  | "retry"
  | "finishing"
  | "disconnected";

export function deriveTimelineActivity(input: {
  readonly isWorking: boolean;
  readonly runlessWorkActive: boolean;
  readonly awaitingUser: boolean;
  readonly latestRun: TimelineLatestRun | null;
  readonly shell: EnvironmentThreadShell | null;
  readonly projection: ThreadStructure | undefined;
}): { status: TimelineActivityStatus; workCompletedAt?: string } | null {
  const { shell, projection, latestRun } = input;
  if (
    shell?.runtime?.status === "idle" &&
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
  ) {
    return { status: "monitoring" };
  }
  const open =
    latestRun !== null &&
    latestRun.completedAt === null &&
    (latestRun.status === "running" ||
      latestRun.status === "starting" ||
      latestRun.status === "waiting" ||
      latestRun.status === "preparing");
  if (!input.isWorking && !open && !input.runlessWorkActive) return null;
  const run = open
    ? projection?.runs.find((candidate) => candidate.id === latestRun.runId)
    : undefined;
  const turn =
    run && projection
      ? latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)
      : undefined;
  if (open && latestRun.turnEnded && turn?.completedAt) {
    const waitingForAgents = projection?.subagents.some(
      (agent) =>
        agent.runId === latestRun.runId &&
        agent.completionWake !== "always" &&
        (isActiveSubagentStatus(agent.status) ||
          agent.completionDelivery?.state === "pending" ||
          agent.completionDelivery?.state === "claimed"),
    );
    return {
      status: waitingForAgents ? "waiting-for-agents" : "finishing",
      workCompletedAt: DateTime.formatIso(turn.completedAt),
    };
  }
  if (input.awaitingUser) return { status: "waiting" };
  const last =
    turn && projection
      ? projection.visibleTurnItems.findLast(
          ({ item }) => item.runId === run?.id && item.providerTurnId === turn.id,
        )?.item
      : undefined;
  if (last?.type === "error" && last.retry !== undefined) return { status: "retry" };
  return {
    status:
      !input.isWorking || (shell && resolveThreadConnectionStatus(shell) !== null)
        ? "disconnected"
        : "working",
  };
}

export function formatWorkingTimerNow(
  startIso: string,
  environmentId: EnvironmentId,
  workCompletedAt?: string | null,
): string {
  const startedAtMs = Date.parse(startIso);
  const endMs =
    workCompletedAt == null
      ? toServerClock(environmentId, Date.now())
      : Date.parse(workCompletedAt);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endMs)) {
    return m(msg`${{ seconds: 0 }}s`);
  }

  const elapsedSeconds = Math.max(0, Math.floor((endMs - startedAtMs) / 1000));
  if (elapsedSeconds < 60) {
    return m(msg`${{ seconds: elapsedSeconds }}s`);
  }

  return formatDuration(elapsedSeconds * 1_000, m);
}
