import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  isOrchestrationV2WorkActive,
  orchestrationV2SubagentDisplayStatus,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2SubagentLiveContent,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  LoaderCircleIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { AsciiLoader } from "~/components/ui/ascii-loader";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { AgentElapsed } from "./AgentElapsed";
import { RollingText } from "./RollingText";
import type { MessageResolver } from "~/i18n/messages";

const EMPTY_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

export function ComposerWorkingHub({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly threadId: ThreadId | null | undefined;
}) {
  if (environmentId === undefined || threadId == null) return null;
  return <ComposerWorkingHubPanel environmentId={environmentId} threadId={threadId} />;
}

function canStopNativeWorkflow(agent: OrchestrationV2Subagent): boolean {
  return (
    agent.origin === "provider_native" &&
    agent.driver === "claudeAgent" &&
    agent.workflow !== undefined &&
    agent.status === "running"
  );
}

function canStopAppOwnedSubagent(
  agent: OrchestrationV2Subagent,
): agent is OrchestrationV2Subagent & {
  readonly origin: "app_owned";
  readonly childThreadId: ThreadId;
} {
  return agent.origin === "app_owned" && agent.childThreadId !== null;
}

function subagentName(agent: OrchestrationV2Subagent): string {
  const title = agent.title?.trim();
  return title ? formatSubagentDisplayTitle(title) : agent.model || "subagent";
}

function compactActivity(value: string | undefined): string | null {
  const text = value?.replace(/\s+/gu, " ").trim();
  if (!text) return null;
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function statusLabel(status: OrchestrationV2Subagent["status"], resolve: MessageResolver): string {
  switch (status) {
    case "pending":
      return resolve(msg("Queued"));
    case "running":
      return resolve(msg("Working"));
    case "waiting":
      return resolve(msg("Waiting"));
    case "completed":
      return resolve(msg("Done"));
    case "failed":
      return resolve(msg("Failed"));
    case "cancelled":
    case "interrupted":
      return resolve(msg("Stopped"));
    case "idle":
      return resolve(msg("Idle"));
  }
}

function ComposerWorkingHubPanel({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const [openWorkKey, setOpenWorkKey] = useState<string | null>(null);
  const [isStoppingAll, setIsStoppingAll] = useState(false);
  const [stoppingAgentId, setStoppingAgentId] = useState<string | null>(null);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflow = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(environmentId),
  );
  const threadRef = scopeThreadRef(environmentId, threadId);
  const subagents = useAtomValue(
    environmentThreadDetails.threadAtom(threadRef),
    (thread) => thread?.projection.subagents ?? EMPTY_SUBAGENTS,
  );
  const liveEntries = subagents.filter((agent) =>
    isOrchestrationV2WorkActive(orchestrationV2SubagentDisplayStatus(agent)),
  );
  const turnItems = useThreadVisibleTurnItems(threadRef);
  const liveContentBySubagent = new Map<
    OrchestrationV2Subagent["id"],
    OrchestrationV2SubagentLiveContent
  >();
  for (const { item } of turnItems) {
    if (item.type === "subagent" && item.liveContent) {
      liveContentBySubagent.set(item.subagentId, item.liveContent);
    }
  }
  const first = liveEntries[0];
  const workingSummary =
    liveEntries.length === 1 && first
      ? gt`Waiting on ${{ name: subagentName(first) }}`
      : gt`Waiting on ${{ count: liveEntries.length }} subagents`;
  const hasStoppableWork = liveEntries.some(
    (agent) =>
      canStopAppOwnedSubagent(agent) || (canOperateWorkflow && canStopNativeWorkflow(agent)),
  );
  const workKey = liveEntries
    .map((agent) => `${agent.id}:${agent.startedAt ? DateTime.formatIso(agent.startedAt) : ""}`)
    .join("|");
  const isOpen = liveEntries.length > 0 && openWorkKey === workKey;

  const stopAgent = (agent: OrchestrationV2Subagent) => {
    if (stoppingAgentId !== null || isStoppingAll) return;
    const result =
      canOperateWorkflow && canStopNativeWorkflow(agent)
        ? stopWorkflow({
            environmentId,
            input: { threadId: agent.threadId, subagentId: agent.id },
          })
        : canStopAppOwnedSubagent(agent)
          ? interruptTurn({
              environmentId,
              input: { threadId: agent.childThreadId },
            })
          : null;
    if (result === null) return;
    setStoppingAgentId(agent.id);
    void result.then(
      (commandResult) => {
        if (commandResult._tag === "Failure") {
          toastManager.add({ type: "error", title: gt`Could not stop work` });
        }
        setStoppingAgentId(null);
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not stop work` });
        setStoppingAgentId(null);
      },
    );
  };

  const stopAll = () => {
    if (isStoppingAll || liveEntries.length === 0) return;
    setIsStoppingAll(true);
    const childThreadIds = new Set<ThreadId>();
    const workflowTasks = new Map<OrchestrationV2Subagent["id"], OrchestrationV2Subagent>();
    for (const agent of liveEntries) {
      if (canOperateWorkflow && canStopNativeWorkflow(agent)) {
        workflowTasks.set(agent.id, agent);
      } else if (canStopAppOwnedSubagent(agent)) {
        childThreadIds.add(agent.childThreadId);
      }
    }
    const commands = [
      ...Array.from(childThreadIds, (childThreadId) =>
        interruptTurn({ environmentId, input: { threadId: childThreadId } }),
      ),
      ...Array.from(workflowTasks.values(), (agent) =>
        stopWorkflow({
          environmentId,
          input: { threadId: agent.threadId, subagentId: agent.id },
        }),
      ),
    ];
    void Promise.all(commands).then(
      (results) => {
        if (results.some((result) => result._tag === "Failure")) {
          toastManager.add({ type: "error", title: gt`Could not stop all work` });
        }
        setIsStoppingAll(false);
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not stop all work` });
        setIsStoppingAll(false);
      },
    );
  };

  if (liveEntries.length === 0) return null;
  const stopLabel = liveEntries.length === 1 ? gt`Stop` : gt`Stop all`;
  return (
    <Popover open={isOpen} onOpenChange={(open) => setOpenWorkKey(open ? workKey : null)}>
      <PopoverTrigger
        openOnHover
        delay={120}
        closeDelay={180}
        render={
          <button
            type="button"
            aria-expanded={isOpen}
            aria-haspopup="dialog"
            aria-label={gt`${{ summary: workingSummary }}. Show working details`}
            data-composer-status-bump="working"
            className="inline-flex min-w-0 max-w-[min(100%,20rem)] items-center gap-1.5 overflow-hidden rounded-t-md border border-border bg-card/80 px-2 py-1 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <AsciiLoader />
        <span className="min-w-0 truncate" data-composer-working-label="true">
          {workingSummary}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Active subagents`}
        data-composer-status-popup="working"
        align="start"
        side="top"
        width="lg"
        padding="none"
      >
        <div
          className="cursor-composer-hub-panel text-sm"
          role="region"
          aria-label={gt`Active subagents`}
          data-composer-hub-panel="true"
        >
          <div className="cursor-composer-hub-header text-xs text-muted-foreground">
            <span>
              {gt`Working`} · {liveEntries.length} {gt`subagents`}
            </span>
            {hasStoppableWork ? (
              <button
                type="button"
                disabled={isStoppingAll}
                onClick={stopAll}
                data-composer-hub-stop-all="true"
                className="font-medium text-muted-foreground transition-colors hover:text-destructive disabled:pointer-events-none disabled:opacity-50"
              >
                {isStoppingAll ? gt`Stopping…` : stopLabel}
              </button>
            ) : null}
          </div>
          <ul className="flex flex-col gap-1">
            {liveEntries.map((agent) => (
              <ComposerWorkingHubRow
                key={agent.id}
                agent={agent}
                liveContent={liveContentBySubagent.get(agent.id) ?? null}
                stopping={stoppingAgentId === agent.id || isStoppingAll}
                canStop={
                  canStopAppOwnedSubagent(agent) ||
                  (canOperateWorkflow && canStopNativeWorkflow(agent))
                }
                onStop={() => stopAgent(agent)}
              />
            ))}
          </ul>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function ComposerWorkingHubRow({
  agent,
  liveContent,
  stopping,
  canStop,
  onStop,
}: {
  readonly agent: OrchestrationV2Subagent;
  readonly liveContent: OrchestrationV2SubagentLiveContent | null;
  readonly stopping: boolean;
  readonly canStop: boolean;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = orchestrationV2SubagentDisplayStatus(agent);
  const name = subagentName(agent);
  const activity = compactActivity(
    agent.progress ?? (liveContent?.kind === "assistant" ? liveContent.text : undefined),
  );
  return (
    <li className="cursor-composer-hub-row border-t border-border/60 first:border-t-0">
      <span className="flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
        {isOrchestrationV2WorkActive(status) ? (
          <AsciiLoader />
        ) : status === "completed" ? (
          <CheckIcon className="size-3.5 text-muted-foreground" />
        ) : status === "failed" ? (
          <CircleXIcon className="size-3.5 text-destructive" />
        ) : status === "cancelled" || status === "interrupted" ? (
          <CircleXIcon className="size-3.5 text-muted-foreground" />
        ) : (
          <CircleDashedIcon className="size-3.5 text-muted-foreground" />
        )}
      </span>
      <span className="max-w-[40%] min-w-0 shrink-0 truncate font-medium text-xs text-foreground">
        {name}
      </span>
      <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">
        ·
      </span>
      <span
        className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
        data-composer-hub-activity="true"
      >
        <RollingText text={activity ?? statusLabel(status, m)} />
      </span>
      {agent.startedAt ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          <AgentElapsed
            agent={{
              status,
              startedAt: DateTime.formatIso(agent.startedAt),
              completedAt: agent.completedAt ? DateTime.formatIso(agent.completedAt) : null,
            }}
            compact
          />
        </span>
      ) : null}
      {canStop ? (
        <button
          type="button"
          aria-label={gt`Stop ${{ name }}`}
          disabled={stopping}
          onClick={onStop}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-destructive disabled:pointer-events-none disabled:opacity-50"
        >
          {stopping ? (
            <LoaderCircleIcon aria-hidden className="size-3 animate-spin" />
          ) : (
            <SquareIcon aria-hidden className="size-3 fill-current" />
          )}
        </button>
      ) : null}
    </li>
  );
}
