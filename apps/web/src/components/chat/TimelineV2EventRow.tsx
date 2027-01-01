import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { WorkLogBlock } from "./WorkLog";
import { use } from "react";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { SubagentTaskTracker } from "./SubagentTaskTracker";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";
import { NativeTodoPane } from "./NativeTodoPane";
import { TimelineNativeWorkflowToolRow } from "./TimelineWorkEntryRow";
import { readNativeTodoPlan } from "./todoPlan";
import { TranscriptStyleCtx } from "./transcriptStyle";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const { item, visibility } = row.projectedItem;
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  // A harness's own to-do tool says what it changed, so it stays a step like any other.
  const todoPlan =
    item.type === "todo_list" || (terminal && item.type === "dynamic_tool")
      ? readNativeTodoPlan(item)
      : null;
  if (todoPlan !== null) {
    return (
      <NativeTodoPane
        plan={todoPlan}
        runId={item.runId}
        disclosureCache={ctx.workGroupViewState.expandedEntries}
      />
    );
  }
  if (
    item.type === "dynamic_tool" ||
    item.type === "command_execution" ||
    item.type === "file_change" ||
    item.type === "web_search" ||
    item.type === "file_search" ||
    item.type === "system_notice" ||
    item.type === "notification"
  ) {
    return <TimelineNativeWorkflowToolRow row={row} />;
  }
  if (item.type === "subagent") {
    const disclosure = row.agentDisclosure;
    const members = row.subagents?.flatMap(({ item: child }) =>
      child.type === "subagent" ? [child] : [],
    ) ?? [item];
    const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
    return (
      <WorkLogBlock continues={row.continuesWorkLog}>
        <SubagentTaskTracker members={members} names={row.agentNames}>
          {(disclosure?.preview ?? members).map((child) => (
            <V2LifecycleRow
              key={child.id}
              environmentId={ctx.activeThreadEnvironmentId}
              item={child}
              runs={ctx.runs}
              onOpenThread={ctx.onOpenThread}
            />
          ))}
          {disclosure ? (
            <button
              type="button"
              aria-expanded={disclosure.expanded}
              data-scroll-anchor-ignore
              onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id, disclosure.expanded)}
              className="ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            >
              {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
              <Chevron aria-hidden className="size-3.5 shrink-0" />
            </button>
          ) : null}
        </SubagentTaskTracker>
      </WorkLogBlock>
    );
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
  return item.type === "run_interrupt_result" ? (
    <WorkLogBlock continues={row.continuesWorkLog}>{lifecycleRow}</WorkLogBlock>
  ) : (
    lifecycleRow
  );
}
