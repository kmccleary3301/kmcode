import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleDashedIcon,
  CircleIcon,
  CircleStopIcon,
  ListTodoIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { nativeTodoPlanTasks, type NativeTodoPlan, type NativeTodoTask } from "./todoPlan";
import { ThreadNow, type ThreadNowItem } from "./ThreadNow";

function TodoStatusIcon({ status }: { readonly status: NativeTodoTask["status"] }) {
  switch (status) {
    case "completed":
      return <CheckIcon aria-hidden className="size-3.5 text-success-foreground" />;
    case "current":
      return <CircleDashedIcon aria-hidden className="size-3.5 text-info-foreground" />;
    case "pending":
      return <CircleIcon aria-hidden className="size-3.5 text-muted-foreground" />;
    case "blocked":
      return <TriangleAlertIcon aria-hidden className="size-3.5 text-warning-foreground" />;
    case "abandoned":
      return <CircleStopIcon aria-hidden className="size-3.5 text-muted-foreground" />;
  }
}

function ComposerTodoBump({ plan }: { readonly plan: NativeTodoPlan }) {
  const gt = useGT();
  const tasks = nativeTodoPlanTasks(plan);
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
  const occurrences = new Map<string, number>();
  const taskRows = tasks.map((task) => {
    const occurrence = occurrences.get(task.content) ?? 0;
    occurrences.set(task.content, occurrence + 1);
    const statusLabel =
      task.status === "completed"
        ? gt`Completed`
        : task.status === "current"
          ? gt`Current`
          : task.status === "blocked"
            ? gt`Blocked`
            : task.status === "abandoned"
              ? gt`Abandoned`
              : gt`Pending`;
    return { task, key: `${task.content}:${occurrence}`, statusLabel };
  });

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center px-1 pb-2 text-xs text-muted-foreground">
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={120}
          closeDelay={180}
          render={
            <InlineButton
              className="w-full min-w-0 max-w-full"
              tone="muted"
              aria-haspopup="dialog"
              aria-label={gt`To-dos: ${{ progress: progressLabel }}. ${{ current: currentTaskLabel }}. Show list`}
              data-composer-status-bump="todos"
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
          <div className="grid gap-2 p-3" data-composer-todo-details>
            <h3 className="text-sm font-medium">{gt`To-dos`}</h3>
            <ol className="grid gap-1" aria-label={gt`Active to-dos`}>
              {taskRows.map(({ task, key, statusLabel }) => (
                <li
                  key={key}
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-sm"
                >
                  <span role="img" aria-label={statusLabel} className="row-span-2 pt-0.5">
                    <TodoStatusIcon status={task.status} />
                  </span>
                  <span className="min-w-0 whitespace-pre-wrap">{task.content}</span>
                  {task.blocker ? (
                    <span className="col-start-2 min-w-0 whitespace-pre-wrap text-xs text-muted-foreground">
                      {gt`Blocked: `}
                      {task.blocker}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export function ComposerStatusBumps({
  canStartGoal,
  goal,
  onStartGoal,
  todoPlan,
  work,
}: {
  readonly canStartGoal: boolean;
  readonly goal: ThreadNowItem | null;
  readonly onStartGoal: () => void;
  readonly todoPlan: NativeTodoPlan | null;
  readonly work: ThreadNowItem | null;
}) {
  const gt = useGT();
  if (todoPlan === null && work === null && goal === null) return null;

  const goalWithStartAction: ThreadNowItem | null =
    goal === null
      ? null
      : {
          ...goal,
          actions: (
            <>
              {goal.actions}
              <InlineButton disabled={!canStartGoal} onClick={onStartGoal}>
                {gt`New goal`}
              </InlineButton>
            </>
          ),
        };

  return (
    <div data-composer-status-bumps="true">
      {todoPlan === null ? null : <ComposerTodoBump plan={todoPlan} />}
      <ThreadNow attention={null} work={work} goal={goalWithStartAction} />
    </div>
  );
}
