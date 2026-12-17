import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ListTodoIcon, TargetIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerBanner } from "./ComposerBanner";
import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AgentElapsed } from "./AgentElapsed";
import { ComposerWorkingHub } from "./ComposerTasksBadge";
import { nativeTodoPlanTasks, type NativeTodoPlan, type NativeTodoTask } from "./todoPlan";
import { CursorTodoRows } from "./CursorTodoPanel";
import { ThreadNow, type ComposerBackgroundWork, type ThreadNowItem } from "./ThreadNow";
import { usePresence } from "~/lib/motion";

const NO_TASKS: ReadonlyArray<NativeTodoTask> = [];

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

function ComposerForceStopBump({ status }: { readonly status: ComposerForceStopStatus }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={gt`Stop was requested, but this background run did not stop.`}
      render={
        <button
          type="button"
          aria-label={gt`Force stop unresponsive background run`}
          data-composer-status-bump="force-stop"
          className="border-warning/30! bg-warning-surface! text-warning-foreground! hover:bg-warning/12! disabled:cursor-wait!"
          disabled={status.stopping}
          onClick={status.onForceStop}
        />
      }
    >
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
    </SharedTooltipTrigger>
  );
}

function ComposerTodoPresence({ plan }: { readonly plan: NativeTodoPlan | null }) {
  const tasks = plan === null ? NO_TASKS : nativeTodoPlanTasks(plan);
  const open = tasks.length > 0;
  const presence = usePresence(open);
  const [previousPlan, setPreviousPlan] = useState(plan);
  const [shownTasks, setShownTasks] = useState(tasks);

  if (plan !== previousPlan) {
    setPreviousPlan(plan);
    if (open) setShownTasks(tasks);
  }

  if (!presence.mounted) return null;
  return <ComposerTodoBump tasks={open ? tasks : shownTasks} shown={presence.shown} />;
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
  if (tasks.length === 0) return null;

  let completed = 0;
  for (const task of tasks) if (task.status === "completed") completed += 1;
  const currentTask =
    tasks.find((task) => task.status === "current") ??
    tasks.find((task) => task.status === "pending") ??
    null;
  const progressLabel =
    tasks.length === 1
      ? gt`${{ completed }} of ${{ total: tasks.length }} to-do`
      : gt`${{ completed }} of ${{ total: tasks.length }} to-dos`;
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
            data-composer-status-bump-visible={shown ? "true" : "false"}
          />
        }
      >
        <ListTodoIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">{progressLabel}</span>
        {currentTask === null ? null : (
          <span className="min-w-0 truncate text-muted-foreground" data-composer-todo-current>
            {currentTask.content}
          </span>
        )}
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
  goal,
  onStartGoal,
}: {
  readonly canStartGoal: boolean;
  readonly goal: ThreadNowItem;
  readonly onStartGoal: () => void;
}) {
  const gt = useGT();
  const summary = goal.composerGoal;
  if (!summary) return null;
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
          />
        }
      >
        <TargetIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{summary.title}</span>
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

function ComposerBackgroundWorkBump({ work }: { readonly work: ComposerBackgroundWork }) {
  const gt = useGT();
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
  if (items.length === 0) return null;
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
          />
        }
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full bg-foreground",
            work.waiting && "animate-status-pulse",
          )}
        />
        <span className="shrink-0">{heading}</span>
        <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
        {oldestStartedAt ? (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            <AgentElapsed
              agent={{ status: "running", startedAt: oldestStartedAt, completedAt: null }}
              compact
            />
          </span>
        ) : null}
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
      {forceStopBump === null ? null : <ComposerForceStopBump status={forceStopBump} />}
      {backgroundWork === null ? null : <ComposerBackgroundWorkBump work={backgroundWork} />}
      {composerGoal === null ? null : (
        <ComposerGoalBump
          canStartGoal={canStartGoal}
          goal={composerGoal}
          onStartGoal={onStartGoal}
        />
      )}
      <ThreadNow attention={null} work={otherWork} goal={timelineGoal} variant="composer" />
    </>
  );
}
