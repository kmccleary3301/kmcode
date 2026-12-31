import { subagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
  subagentCardPreview,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  isActiveSubagentStatus,
  promptTitle,
  type RuntimeSubagent,
  type SubagentWorkflowGroup,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { REASONING_EFFORT_OPTION_IDS } from "@t3tools/client-runtime/state/thread-execution";
import {
  orchestrationV2SubagentDisplayStatus,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveSelectableModel } from "@t3tools/shared/model";
import type { workEntryStep } from "@t3tools/client-runtime/work-log/thread-feed";
import { mFallback, msg, part, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export type SubagentRowTone = "working" | "completed" | "failed" | "stopped";

export interface SubagentRowPresentation {
  readonly title: string;
  readonly detail: string | null;
  readonly statusLabel: string;
  readonly tone: SubagentRowTone;
  readonly live: boolean;
  readonly canOpenThread: boolean;
  /** The linked environment the task runs in, when it runs in one. */
  readonly runsOn: string | null;
}

function rowTitle(
  subagent: Pick<OrchestrationV2Subagent, "title" | "prompt">,
  resolve: MessageResolver,
): string {
  const title = subagent.title?.trim();
  if (title) return formatSubagentDisplayTitle(title);
  const prompt = subagent.prompt.trim();
  if (prompt.length === 0) return resolve(msg("Subagent"));
  return promptTitle(prompt);
}

function rowTone(status: OrchestrationV2Subagent["status"]): SubagentRowTone {
  if (isActiveSubagentStatus(status)) return "working";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "stopped";
}

function rowStatusLabel(
  status: OrchestrationV2Subagent["status"],
  resolve: MessageResolver,
): string {
  switch (status) {
    case "pending":
    case "running":
      return resolve(msg({ context: "agent status" })`Working`);
    case "waiting":
      return resolve(msg({ context: "agent status" })`Waiting`);
    case "idle":
      return resolve(msg({ context: "agent status" })`Idle`);
    case "completed":
      return resolve(msg({ context: "agent status" })`Completed`);
    case "failed":
      return resolve(msg({ context: "agent status" })`Failed`);
    case "cancelled":
      return resolve(msg({ context: "agent status" })`Cancelled`);
    case "interrupted":
      return resolve(msg({ context: "agent status" })`Interrupted`);
  }
}

/** The server summary may contain a provider id. Use the name of the task this notice belongs to. */
export function subagentNotificationLabel(
  agent: Pick<OrchestrationV2Subagent, "title" | "prompt"> | null,
  outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown",
  resolve: MessageResolver = mFallback,
) {
  const title = agent ? rowTitle(agent, resolve) : resolve(msg("Subagent"));
  return outcome === "updated" || outcome === "unknown"
    ? title
    : [title, rowStatusLabel(outcome, resolve)].join(" · ");
}

type ToolStep = NonNullable<ReturnType<typeof workEntryStep>>;

/** An agent's return as one more line of the trace: what became of it, whose work it was, how long. */
export function agentReturnStep(
  agent: Pick<OrchestrationV2Subagent, "title" | "prompt"> | null,
  outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown",
  elapsed: string | null,
  resolve: MessageResolver = mFallback,
): ToolStep {
  const verb = resolve(
    outcome === "failed"
      ? msg({ context: "subagent task outcome" })`Failed`
      : outcome === "cancelled"
        ? msg({ context: "subagent task outcome" })`Stopped`
        : outcome === "updated"
          ? msg({ context: "subagent task outcome" })`Updated`
          : msg({ context: "subagent task outcome" })`Finished`,
  );
  const object = agent ? rowTitle(agent, resolve) : resolve(msg("Subagent"));
  return {
    verb,
    object,
    label: `${verb} ${object}`,
    outcome: elapsed,
    failed: outcome === "failed",
    folder: undefined,
    work: null,
    intent: undefined,
    path: undefined,
  };
}

export function resolveSubagentRowPresentation(
  subagent: Pick<
    OrchestrationV2Subagent,
    | "title"
    | "prompt"
    | "status"
    | "parked"
    | "progress"
    | "result"
    | "childThreadId"
    | "remoteChild"
  >,
  canOpenRemote = false,
  resolve: MessageResolver = mFallback,
): SubagentRowPresentation {
  const live = isActiveSubagentStatus(subagent.status);
  return {
    title: rowTitle(subagent, resolve),
    detail: subagentCardPreview(subagent),
    statusLabel: rowStatusLabel(orchestrationV2SubagentDisplayStatus(subagent), resolve),
    tone: rowTone(subagent.status),
    live,
    canOpenThread:
      subagent.childThreadId !== null || (subagent.remoteChild !== undefined && canOpenRemote),
    runsOn: subagent.remoteChild?.label ?? null,
  };
}

export type WorkflowRailTone = SubagentRowTone | "queued";

export interface WorkflowRailItem {
  readonly key: string;
  readonly title: string;
  readonly members: ReadonlyArray<RuntimeSubagent>;
  readonly completedCount: number;
  readonly tone: WorkflowRailTone;
}

function railTone(members: ReadonlyArray<RuntimeSubagent>): WorkflowRailTone {
  if (members.every((member) => member.status === "pending")) return "queued";
  if (members.some((member) => isActiveSubagentStatus(member.status) || member.status === "idle")) {
    return "working";
  }
  if (members.some((member) => member.status === "failed")) return "failed";
  return members.every((member) => member.status === "completed") ? "completed" : "stopped";
}

export function workflowRail(
  group: SubagentWorkflowGroup,
  resolve: MessageResolver = mFallback,
): ReadonlyArray<WorkflowRailItem> {
  const items = group.phases.map((phase) => ({
    key: String(phase.index),
    title: phase.title,
    members: phase.members,
  }));
  if (group.unphasedMembers.length > 0) {
    items.push({
      key: "unphased",
      title:
        items.length === 0
          ? resolve(msg("Agents"))
          : resolve(msg({ context: "group of agents outside any workflow phase" })`Other`),
      members: group.unphasedMembers,
    });
  }
  return items.map((item) => ({
    ...item,
    completedCount: item.members.filter((member) => member.status === "completed").length,
    tone: railTone(item.members),
  }));
}

export function nextWorkflowSelection(
  rail: ReadonlyArray<WorkflowRailItem>,
  selected: string | null,
  tapped?: string,
): string | null {
  const open = rail.some((item) => item.key === selected) ? selected : null;
  if (tapped !== undefined) return tapped === open ? null : tapped;
  if (open !== null) return null;
  const filled = rail.filter((item) => item.members.length > 0);
  return (
    (
      filled.find((item) => item.tone === "working") ??
      filled.find((item) => item.tone === "failed") ??
      filled.at(-1)
    )?.key ?? null
  );
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function workflowMemberMetadata(
  member: Pick<RuntimeSubagent, "model" | "effort" | "speed">,
  provider: Pick<ServerProvider, "driver" | "models"> | undefined,
  resolve: MessageResolver = mFallback,
) {
  const model = member.model?.trim()
    ? resolveSubagentMetadata({ model: member.model, provider }, resolve).modelLabel
    : null;
  const slug = provider
    ? resolveSelectableModel(provider.driver, member.model, provider.models)
    : null;
  const effortChoice = provider?.models
    .find((candidate) => candidate.slug === slug)
    ?.capabilities?.optionDescriptors?.flatMap((descriptor) =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || REASONING_EFFORT_OPTION_IDS.includes(descriptor.id))
        ? descriptor.options
        : [],
    )
    .find((option) => option.id === member.effort);
  return {
    model,
    effort: member.effort ? (effortChoice?.label ?? capitalize(member.effort)) : null,
    speed: member.speed ? capitalize(member.speed) : null,
    fast: member.speed === "fast",
  };
}

export function workflowMemberDetail(
  member: Pick<RuntimeSubagent, "status" | "progress" | "result" | "error">,
) {
  return {
    detail: subagentCardPreview(member),
    error: member.status === "failed" ? subagentCardDetail(member.error) : null,
  };
}

export type AgentAttention = "approval" | "input" | "disconnected";
export type MinimalAgentState = SubagentRowTone | AgentAttention | "waiting" | "idle" | "pending";

export function minimalAgentState(
  agent: Pick<OrchestrationV2Subagent, "status" | "parked">,
  attention?: AgentAttention,
): MinimalAgentState {
  const status = orchestrationV2SubagentDisplayStatus(agent);
  if (status === "failed" || status === "completed") return status;
  if (status === "cancelled" || status === "interrupted") return "stopped";
  return attention ?? (status === "running" ? "working" : status);
}

export function agentDestination(
  agent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild" | "status" | "parked">,
  environmentId: EnvironmentId,
  reach: {
    ownConnection: Parameters<typeof subagentThreadTarget>[2];
    isLinked: Parameters<typeof subagentThreadTarget>[3];
  },
  requests: readonly { id: ThreadId; environmentId: EnvironmentId; hasPendingApprovals: boolean }[],
) {
  const remote = agent.remoteChild;
  const offline =
    remote !== undefined &&
    agent.childThreadId === null &&
    remote.environmentId !== environmentId &&
    !reach.ownConnection(remote.environmentId)?.connected &&
    !reach.isLinked(remote.environmentId);
  const target = offline
    ? null
    : subagentThreadTarget(agent, environmentId, reach.ownConnection, reach.isLinked);
  const input =
    target &&
    requests.find((r) => r.id === target.threadId && r.environmentId === target.environmentId);
  return {
    target,
    offline,
    state: minimalAgentState(
      agent,
      offline
        ? "disconnected"
        : input
          ? input.hasPendingApprovals
            ? "approval"
            : "input"
          : undefined,
    ),
  };
}

/** Keep the feed preview in launch order. A child can fail before its turn item catches up. */
export function agentPreview(
  members: readonly { activity: { id: string }; state: MinimalAgentState }[],
  ids: readonly string[] | undefined,
) {
  const initial = new Set(ids);
  const visible = members.map(
    ({ activity, state }) =>
      !ids ||
      initial.has(activity.id) ||
      state === "approval" ||
      state === "input" ||
      state === "failed" ||
      state === "waiting" ||
      state === "disconnected",
  );
  return { visible, remaining: visible.filter((shown) => !shown).length };
}

export function agentStateLabel(state: MinimalAgentState, resolve: MessageResolver) {
  switch (state) {
    case "working":
      return rowStatusLabel("running", resolve);
    case "approval":
      return resolve(msg("Needs approval"));
    case "input":
      return resolve(msg("Needs input"));
    case "disconnected":
      return resolve(msg("Disconnected"));
    case "pending":
      return resolve(msg("Queued"));
    case "stopped":
      return resolve(msg("Stopped"));
    default:
      return rowStatusLabel(state, resolve);
  }
}

/** A task waiting for the user is live on the server, but is not working. */
export function agentCounts(
  states: readonly MinimalAgentState[],
  resolve: MessageResolver = mFallback,
) {
  const total = states.length;
  const counts = {
    working: 0,
    completed: 0,
    failed: 0,
    stopped: 0,
    waiting: 0,
    approval: 0,
    input: 0,
    disconnected: 0,
    pending: 0,
    idle: 0,
  };
  for (const state of states) counts[state] += 1;
  const {
    working,
    completed,
    failed,
    stopped,
    waiting,
    approval,
    input,
    disconnected,
    pending,
    idle,
  } = counts;
  const alerts = [
    failed && resolve(msg`${{ count: failed }} failed`),
    approval &&
      resolve(
        msg`${plural({ count: approval }, { one: part`${{ count: approval }} needs approval`, other: part`${{ count: approval }} need approval` })}`,
      ),
    input &&
      resolve(
        msg`${plural({ count: input }, { one: part`${{ count: input }} needs input`, other: part`${{ count: input }} need input` })}`,
      ),
    disconnected && resolve(msg`${{ count: disconnected }} disconnected`),
    waiting && resolve(msg`${{ count: waiting }} waiting`),
  ]
    .filter(Boolean)
    .join(" · ");
  const other = [
    stopped && resolve(msg`${{ count: stopped }} stopped`),
    pending && resolve(msg`${{ count: pending }} queued`),
    idle && resolve(msg`${{ count: idle }} idle`),
  ]
    .filter(Boolean)
    .join(" · ");
  const done = completed ? resolve(msg`${{ count: completed }} done`) : "";
  const active = working ? resolve(msg`${{ live: working }}/${{ total }} working`) : "";
  const spoken = working
    ? resolve(
        msg`${plural(
          { total },
          {
            one: part`${{ live: working }} of ${{ total }} agent working`,
            other: part`${{ live: working }} of ${{ total }} agents working`,
          },
        )}`,
      )
    : "";
  return {
    ...counts,
    alerts,
    label: [alerts, active, other].filter(Boolean).join(" · ") || done,
    accessibilityLabel: [alerts, spoken, other, done].filter(Boolean).join(", "),
  };
}

export function agentDetailLines(
  agent: Pick<OrchestrationV2Subagent, "prompt" | "progress" | "result">,
) {
  const seen = new Set<string>();
  return [agent.prompt, agent.progress, agent.result].filter((line): line is string => {
    const key = line?.trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The compact slot holds one unit. The detail keeps the precise duration. */
export function agentClock(elapsedMs: number, resolve: MessageResolver = mFallback) {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (seconds < 60) return resolve(msg`${{ seconds }}s`);
  if (seconds < 3600) return resolve(msg`${{ minutes: Math.floor(seconds / 60) }}m`);
  return resolve(msg`${{ hours: Math.floor(seconds / 3600) }}h`);
}

/** Only the original launch position orders siblings. Activity and completion can change. */
export function compareAgentLaunches(
  a: {
    key: string;
    startedAt: { epochMilliseconds: number } | null;
    subagent: { id: string } | null;
  },
  b: typeof a,
  position: ReadonlyMap<string, number>,
) {
  const rank = (row: typeof a) => position.get(row.subagent?.id ?? "") ?? Number.MAX_SAFE_INTEGER;
  return (
    rank(a) - rank(b) ||
    (a.startedAt?.epochMilliseconds ?? 0) - (b.startedAt?.epochMilliseconds ?? 0) ||
    a.key.localeCompare(b.key)
  );
}
