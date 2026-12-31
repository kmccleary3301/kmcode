import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ListTodoIcon, TargetIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { AsciiLoader } from "../ui/ascii-loader";
import { MonitoringEye } from "../ui/monitoring-eye";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerBanner } from "./ComposerBanner";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AgentElapsed } from "./AgentElapsed";
import { ComposerWorkingHub } from "./ComposerTasksBadge";
import { nativeTodoPlanTasks, type NativeTodoPlan, type NativeTodoTask } from "./todoPlan";
import { CursorTodoRows, useTodoProgress } from "./CursorTodoPanel";
import { TodoLabel } from "./TodoLabel";
import { RollingText } from "./RollingText";
import { StatusTabContent, usePresentValue } from "./StatusTab";
import { ThreadNowTabs, type ComposerBackgroundWork, type ThreadNowItem } from "./ThreadNow";

export interface ComposerForceStopStatus {
  readonly stopping: boolean;
  readonly onForceStop: () => void;
}

export function ComposerStatusDock({ bumps, children }: { bumps: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="cursor-composer-status-bumps" data-composer-status-bumps="true">
        <ScrollArea radius="none" hideScrollbars scrollFade observeContent focusRing={false}>
          <div className="flex w-max min-w-full items-end gap-1">{bumps}</div>
        </ScrollArea>
      </div>
      <ComposerBanner.Dock>{children}</ComposerBanner.Dock>
    </>
  );
}

function ComposerForceStopBump({
  status: current,
}: {
  readonly status: ComposerForceStopStatus | null;
}) {
  const gt = useGT();
  const tab = usePresentValue(current);
  if (tab === null) return null;
  const status = tab.value;
  return (
    <SharedTooltipTrigger
      label={gt`Stop was requested, but this background run did not stop.`}
      render={
        <button
          type="button"
          aria-label={gt`Force stop unresponsive background run`}
          data-composer-status-bump="force-stop"
          data-composer-status-bump-visible={tab.shown}
          className="border-warning/30! bg-warning-surface! text-warning-foreground! hover:bg-warning/12! disabled:cursor-wait!"
          disabled={status.stopping}
          onClick={status.onForceStop}
        />
      }
    >
      <StatusTabContent>
        <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-warning" />
        <span className="min-w-0 truncate">
          <T>Stop unresponsive</T>
        </span>
        <span aria-hidden className="shrink-0 text-muted-foreground">
          ·
        </span>
        <span className="shrink-0 font-medium">
          {status.stopping ? <T>Force stopping...</T> : <T>Force stop</T>}
        </span>
      </StatusTabContent>
    </SharedTooltipTrigger>
  );
}

function ComposerTodoPresence({ plan }: { readonly plan: NativeTodoPlan | null }) {
  const tasks = plan === null ? null : nativeTodoPlanTasks(plan);
  const tab = usePresentValue(tasks?.length ? plan : null);
  return tab && <ComposerTodoBump tasks={nativeTodoPlanTasks(tab.value)} shown={tab.shown} />;
}

function ComposerTodoBump({
  tasks,
  shown,
}: {
  readonly tasks: ReadonlyArray<NativeTodoTask>;
  readonly shown: boolean;
}) {
  const gt = useGT();
  const [mountedTaskCount] = useState(tasks.length);
  const { currentTask, progressLabel } = useTodoProgress(tasks);
  const currentTaskLabel =
    currentTask === null ? gt`No active task` : gt`Current task: ${{ task: currentTask.content }}`;
  const ariaLabel = gt`To-dos: ${{ progress: progressLabel }}. ${{ current: currentTaskLabel }}. Show list`;

  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={120}
        closeDelay={180}
        render={
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={ariaLabel}
            data-composer-status-bump="todos"
            data-composer-status-bump-visible={shown}
          />
        }
      >
        <StatusTabContent>
          <ListTodoIcon aria-hidden className="size-3.5 shrink-0" />
          <RollingText className="shrink-0" text={progressLabel} />
          {currentTask === null ? null : (
            <span
              key={currentTask.content}
              className="min-w-0 truncate text-muted-foreground"
              data-composer-todo-current
            >
              <TodoLabel text={currentTask.content} />
            </span>
          )}
        </StatusTabContent>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Active to-dos`}
        data-composer-status-popup="todos"
        data-t3-part="popover"
        align="start"
        side="top"
        width="md"
        padding="none"
      >
        <div className="cursor-composer-status-panel" data-composer-todo-details>
          <h3 className="cursor-composer-status-heading">
            <T>To-dos</T>
          </h3>
          <CursorTodoRows
            ariaLabel={gt`Active to-dos`}
            live
            mountedTaskCount={mountedTaskCount}
            tasks={tasks}
            terminalStyle={false}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function ComposerGoalBump({
  canStartGoal,
  goal: current,
  onStartGoal,
}: {
  readonly canStartGoal: boolean;
  readonly goal: ThreadNowItem | null;
  readonly onStartGoal: () => void;
}) {
  const gt = useGT();
  const tab = usePresentValue(current);
  const goal = tab?.value;
  const summary = goal?.composerGoal;
  if (!tab || !goal || !summary) return null;
  const ariaLabel = gt`Goal status: ${{ title: summary.title }}. ${{ objective: summary.objective }}. Show controls`;

  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={120}
        closeDelay={180}
        render={
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={ariaLabel}
            data-composer-status-bump="goal"
            data-composer-status-bump-visible={tab.shown}
          />
        }
      >
        <StatusTabContent>
          <TargetIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{summary.title}</span>
        </StatusTabContent>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Goal details and controls`}
        data-composer-status-popup="goal"
        data-t3-part="popover"
        align="start"
        side="top"
        width="md"
        padding="none"
      >
        <div className="cursor-composer-status-panel" data-composer-goal-details>
          <h3 className="cursor-composer-status-heading">{summary.title}</h3>
          <p className="cursor-composer-status-copy max-h-48 overflow-y-auto whitespace-pre-wrap">
            {summary.objective}
          </p>
          {summary.usage === null ? null : (
            <p className="cursor-composer-status-usage">{summary.usage}</p>
          )}
          <div className="cursor-composer-status-actions">
            {goal.actions}
            <Button size="xs" variant="ghost" disabled={!canStartGoal} onClick={onStartGoal}>
              <T>New goal</T>
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function ComposerBackgroundWorkBump({
  work: current,
}: {
  readonly work: ComposerBackgroundWork | null;
}) {
  const gt = useGT();
  const tab = usePresentValue(current?.items.length ? current : null);
  if (tab === null) return null;
  const work = tab.value;
  const { items } = work;
  const kindLabels = {
    subagent: gt`Subagent`,
    command: gt`Command`,
    monitor: gt`Monitor`,
    background_task: gt`Background job`,
  };
  let oldestStartedAt: string | null = null;
  for (const { startedAt } of items) {
    if (
      startedAt &&
      (oldestStartedAt === null || Date.parse(startedAt) < Date.parse(oldestStartedAt))
    ) {
      oldestStartedAt = startedAt;
    }
  }
  const only = items.length === 1 ? items[0] : undefined;
  const heading = work.waiting ? gt`Monitoring` : gt`Running`;
  const summary = only?.label ?? gt`${{ count: items.length }} tasks`;

  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={120}
        closeDelay={180}
        render={
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={gt`${{ heading }}: ${{ summary }}. Show background work`}
            data-composer-status-bump="background-work"
            data-composer-status-bump-visible={tab.shown}
          />
        }
      >
        <StatusTabContent>
          {work.waiting ? (
            <MonitoringEye className="size-3.5" />
          ) : (
            <AsciiLoader tone="current" size="micro" />
          )}
          <RollingText className="shrink-0" text={heading} />
          <RollingText className="min-w-0 truncate text-muted-foreground" text={summary} />
          {oldestStartedAt ? (
            <span className="shrink-0 text-muted-foreground tabular-nums">
              <AgentElapsed
                agent={{ status: "running", startedAt: oldestStartedAt, completedAt: null }}
                compact
              />
            </span>
          ) : null}
        </StatusTabContent>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Background work`}
        data-composer-status-popup="background-work"
        data-t3-part="popover"
        align="start"
        side="top"
        width="md"
        padding="none"
      >
        <div className="cursor-composer-status-panel" data-composer-background-work-details>
          <h3 className="cursor-composer-status-heading">{heading}</h3>
          <ul aria-label={gt`Background tasks`} className="flex flex-col gap-2.5">
            {items.map((item) => (
              <li key={item.taskId} className="flex min-w-0 flex-col gap-0.5">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="cursor-composer-status-copy line-clamp-2 min-w-0 flex-1">
                    {item.label}
                  </span>
                  {item.startedAt ? (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      <AgentElapsed
                        agent={{ status: "running", startedAt: item.startedAt, completedAt: null }}
                      />
                    </span>
                  ) : null}
                </div>
                {item.label === kindLabels[item.kind] ? null : (
                  <span className="text-xs text-muted-foreground">{kindLabels[item.kind]}</span>
                )}
                {item.activity ? (
                  <span className="line-clamp-2 text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {item.activity}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {work.stopAction ? (
            <div className="cursor-composer-status-actions">{work.stopAction}</div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function ComposerStatusBumps({
  canStartGoal,
  environmentId,
  forceStopBump,
  goal,
  onStartGoal,
  threadId,
  todoPlan,
  work,
}: {
  readonly canStartGoal: boolean;
  readonly environmentId: EnvironmentId | undefined;
  readonly forceStopBump: ComposerForceStopStatus | null;
  readonly goal: ThreadNowItem | null;
  readonly onStartGoal: () => void;
  readonly threadId: ThreadId | null;
  readonly todoPlan: NativeTodoPlan | null;
  readonly work: ThreadNowItem | null;
}) {
  const backgroundWork = work?.composerBackgroundWork ?? null;
  const otherWork = backgroundWork === null ? work : null;
  const composerGoal = goal?.composerGoal === undefined ? null : goal;
  const timelineGoal = composerGoal === null ? goal : null;

  return (
    <>
      <ComposerTodoPresence plan={todoPlan} />
      <ComposerWorkingHub environmentId={environmentId} threadId={threadId} />
      <ComposerForceStopBump status={forceStopBump} />
      <ComposerBackgroundWorkBump work={backgroundWork} />
      <ComposerGoalBump canStartGoal={canStartGoal} goal={composerGoal} onStartGoal={onStartGoal} />
      <ThreadNowTabs work={otherWork} goal={timelineGoal} />
    </>
  );
}
