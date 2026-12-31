import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { subagentDisplayName } from "@t3tools/client-runtime/state/subagent-display";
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
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  LoaderCircleIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { AsciiLoader } from "~/components/ui/ascii-loader";
import { LiveViewPausedNote, useSubagentLiveContent } from "../../hooks/useSubagentLiveContent";
import { usePresence, usePresentList } from "~/lib/motion";
import { useChildThreadLiveStep } from "./childThreadSteps";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { AgentElapsed } from "./AgentElapsed";
import { RollingText } from "./RollingText";
import { StatusTabContent } from "./StatusTab";
import { useHeldSubagentActivity } from "./useHeldSubagentActivity";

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

const subagentId = (agent: OrchestrationV2Subagent) => agent.id;

function subagentName(agent: OrchestrationV2Subagent) {
  return (
    subagentDisplayName({
      driver: agent.driver,
      nativeAgentId: agent.nativeTaskRef?.nativeId ?? undefined,
      title: agent.title,
    }) || agent.model
  );
}

function ComposerWorkingHubPanel({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const [isOpen, setIsOpen] = useState(false);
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
  const active = liveEntries.length > 0;
  const hub = usePresence(active);
  const [previousAgents, setPreviousAgents] = useState(subagents);
  const [lastLiveEntries, setLastLiveEntries] = useState(liveEntries);
  if (subagents !== previousAgents) {
    setPreviousAgents(subagents);
    if (active) setLastLiveEntries(liveEntries);
  }
  // The tab stays through a thread switch, so it can ease to the next thread's work.
  const [shownThreadId, setShownThreadId] = useState(threadId);
  if (threadId !== shownThreadId) {
    setShownThreadId(threadId);
    setIsOpen(false);
    setIsStoppingAll(false);
    setStoppingAgentId(null);
  }
  if (!active && isOpen) setIsOpen(false);
  const turnItems = useThreadVisibleTurnItems(isOpen ? threadRef : null);
  const entries = active ? liveEntries : lastLiveEntries;
  const rows = usePresentList(entries, subagentId, isOpen);
  if (!hub.mounted) return null;
  const liveContentBySubagent = new Map<
    OrchestrationV2Subagent["id"],
    OrchestrationV2SubagentLiveContent
  >();
  for (const { item } of turnItems) {
    if (item.type === "subagent" && item.liveContent) {
      liveContentBySubagent.set(item.subagentId, item.liveContent);
    }
  }
  const first = entries[0];
  const workingSummary =
    entries.length === 1 && first
      ? gt`${{ name: subagentName(first) || gt`Subagent` }} running`
      : gt`${{ count: entries.length }} agents running`;
  let oldest = first?.startedAt;
  for (const { startedAt } of entries) {
    if (startedAt && (!oldest || DateTime.isLessThan(startedAt, oldest))) oldest = startedAt;
  }
  const hasStoppableWork = liveEntries.some(
    (agent) =>
      canStopAppOwnedSubagent(agent) || (canOperateWorkflow && canStopNativeWorkflow(agent)),
  );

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

  const stopLabel = liveEntries.length === 1 ? gt`Stop` : gt`Stop all`;
  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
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
            data-composer-status-bump-visible={hub.shown}
          />
        }
      >
        <StatusTabContent>
          <span aria-hidden className="flex shrink-0">
            <AsciiLoader />
          </span>
          <RollingText
            className="min-w-0 truncate"
            data-composer-working-label="true"
            text={workingSummary}
          />
          {oldest ? (
            <span
              data-composer-hub-elapsed="true"
              className="shrink-0 text-muted-foreground tabular-nums"
            >
              <AgentElapsed
                agent={{
                  status: "running",
                  startedAt: DateTime.formatIso(oldest),
                  completedAt: null,
                }}
                compact
              />
            </span>
          ) : null}
        </StatusTabContent>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Active subagents`}
        data-composer-status-popup="working"
        data-t3-part="popover"
        align="start"
        side="top"
        width="lg"
        padding="none"
      >
        <div
          className="cursor-composer-hub-panel"
          role="region"
          aria-label={gt`Active subagents`}
          data-composer-hub-panel="true"
        >
          <div className="cursor-composer-hub-header text-xs text-muted-foreground">
            <span>
              <T>Working</T> ·{" "}
              {entries.length === 1 ? <T>1 agent</T> : gt`${{ count: entries.length }} agents`}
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
          <ul>
            {rows.map(({ item: agent, key, exiting }) => (
              <ComposerWorkingHubRow
                key={key}
                exiting={exiting}
                environmentId={environmentId}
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
  environmentId,
  agent,
  liveContent: persisted,
  exiting,
  stopping,
  canStop,
  onStop,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: OrchestrationV2Subagent;
  readonly liveContent: OrchestrationV2SubagentLiveContent | null;
  readonly exiting: boolean;
  readonly stopping: boolean;
  readonly canStop: boolean;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const status = orchestrationV2SubagentDisplayStatus(agent);
  const name = subagentName(agent) || gt`Subagent`;
  const { liveContent, rateLimited } = useSubagentLiveContent(
    scopeThreadRef(environmentId, agent.threadId),
    {
      active: isOrchestrationV2WorkActive(status),
      subagentId: agent.id,
      persisted,
    },
  );
  const liveStep = useChildThreadLiveStep(environmentId, agent.childThreadId);
  const activity = useHeldSubagentActivity({
    subagentId: agent.id,
    status,
    liveContent,
    // An agent that runs in its own thread can report nothing here. Its last call says it.
    progress: agent.progress ?? liveStep,
    task: agent.prompt,
  });
  return (
    <li className="cursor-composer-hub-item" data-exiting={exiting || undefined} inert={exiting}>
      <div>
        <div className="cursor-composer-hub-row">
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
            {rateLimited ? <LiveViewPausedNote /> : <RollingText text={activity} />}
          </span>
          {agent.startedAt ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              <span aria-hidden className="me-1.5 text-muted-foreground/60">
                ·
              </span>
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
        </div>
      </div>
    </li>
  );
}
