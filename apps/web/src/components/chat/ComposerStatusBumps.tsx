import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CircleDashedIcon, ListTodoIcon, TargetIcon } from "lucide-react";
import { useState } from "react";

import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AgentElapsed } from "./AgentElapsed";
import { ComposerWorkingHub } from "./ComposerTasksBadge";
import { nativeTodoPlanTasks, type NativeTodoPlan, type NativeTodoTask } from "./todoPlan";
import { CursorTodoRows } from "./CursorTodoPanel";
import { ThreadNow, type ComposerBackgroundWork, type ThreadNowItem } from "./ThreadNow";
import { usePresence } from "~/lib/motion";

const NO_TASKS: ReadonlyArray<NativeTodoTask> = [];

function ComposerTodoPresence({ plan }: { readonly plan: NativeTodoPlan | null }) {
  const tasks = plan === null ? NO_TASKS : nativeTodoPlanTasks(plan);
  const open = tasks.length > 0;
  const presence = usePresence(open);
  const [previousPlan, setPreviousPlan] = useState(plan);
  const [shownTasks, setShownTasks] = useState(tasks);

  if (plan !== previousPlan) {
    setPreviousPlan(plan);
    if (plan !== null) setShownTasks(tasks);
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
    <div className="relative flex min-w-0 max-w-[min(100%,20rem)] items-center">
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
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-t-md border border-b-0 border-border bg-card/80 px-2 py-1 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <ListTodoIcon aria-hidden className="size-3.5" />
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
          align="start"
          side="top"
          width="md"
          padding="none"
        >
          <div className="cursor-composer-status-panel" data-composer-todo-details>
            <h3 className="cursor-composer-status-heading">{gt`To-dos`}</h3>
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
    </div>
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
            className="inline-flex min-w-0 max-w-[min(100%,20rem)] items-center gap-1.5 overflow-hidden rounded-t-md border border-b-0 border-border bg-card/80 px-2 py-1 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          />
        }
      >
        <TargetIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{summary.title}</span>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Goal details and controls`}
        data-composer-status-popup="goal"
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
            <InlineButton disabled={!canStartGoal} onClick={onStartGoal}>
              {gt`New goal`}
            </InlineButton>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function ComposerBackgroundWorkBump({ work }: { readonly work: ComposerBackgroundWork }) {
  const gt = useGT();
  const items = work.items.filter((item) => item.kind !== "subagent");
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
            className="inline-flex min-w-0 max-w-[min(100%,20rem)] items-center gap-1.5 overflow-hidden rounded-t-md border border-b-0 border-border bg-card/80 px-2 py-1 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          />
        }
      >
        <CircleDashedIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">{heading}</span>
        <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
      </PopoverTrigger>
      <PopoverPopup
        aria-label={gt`Background work`}
        data-composer-status-popup="background-work"
        align="start"
        side="top"
        width="md"
        padding="none"
      >
        <div className="cursor-composer-status-panel">
          <h3 className="cursor-composer-status-heading">{heading}</h3>
          <ul className="grid gap-2">
            {items.map((item) => (
              <li key={item.taskId} className="flex min-w-0 items-start gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block line-clamp-2 whitespace-pre-wrap wrap-anywhere">
                    {item.label}
                  </span>
                  {item.activity ? (
                    <span className="block line-clamp-2 text-xs text-muted-foreground">
                      {item.activity}
                    </span>
                  ) : null}
                </span>
                {item.startedAt ? (
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    <AgentElapsed
                      agent={{
                        status: work.waiting ? "waiting" : "running",
                        startedAt: item.startedAt,
                        completedAt: null,
                      }}
                      compact
                    />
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
  goal,
  onStartGoal,
  threadId,
  todoPlan,
  work,
}: {
  readonly canStartGoal: boolean;
  readonly environmentId: EnvironmentId | undefined;
  readonly goal: ThreadNowItem | null;
  readonly onStartGoal: () => void;
  readonly threadId: ThreadId | null;
  readonly todoPlan: NativeTodoPlan | null;
  readonly work: ThreadNowItem | null;
}) {
  const backgroundWork = work?.composerBackgroundWork ?? null;
  const hasBackgroundTasks =
    backgroundWork?.items.some((item) => item.kind !== "subagent") ?? false;
  const otherWork = backgroundWork === null ? work : null;
  const composerGoal = goal?.composerGoal === undefined ? null : goal;
  const timelineGoal = composerGoal === null ? goal : null;
  if (
    todoPlan === null &&
    goal === null &&
    otherWork === null &&
    !hasBackgroundTasks &&
    (environmentId === undefined || threadId === null)
  ) {
    return null;
  }

  return (
    <div className="cursor-composer-status-bumps" data-composer-status-bumps="true">
      <ComposerTodoPresence plan={todoPlan} />
      <ComposerWorkingHub environmentId={environmentId} threadId={threadId} />
      {backgroundWork === null ? null : <ComposerBackgroundWorkBump work={backgroundWork} />}
      {composerGoal === null ? null : (
        <ComposerGoalBump
          canStartGoal={canStartGoal}
          goal={composerGoal}
          onStartGoal={onStartGoal}
        />
      )}
      <ThreadNow attention={null} work={otherWork} goal={timelineGoal} variant="composer" />
    </div>
  );
}
