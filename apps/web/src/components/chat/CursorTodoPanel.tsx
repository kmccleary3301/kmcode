import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import type { NativeTodoTask } from "./todoPlan";
import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  CircleXIcon,
} from "lucide-react";
import { T, Var, useGT } from "gt-react";
import { use, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { AsciiLoader } from "../ui/ascii-loader";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { GlyphSwap } from "./GlyphSwap";
import { TodoLabel } from "./TodoLabel";
import { TranscriptStyleCtx } from "./transcriptStyle";
import { nativeTodoPlanTasks, readNativeTodoPlan } from "./todoPlan";

export function useTodoProgress(tasks: readonly NativeTodoTask[]) {
  const gt = useGT();
  let completed = 0;
  let currentTask: NativeTodoTask | null = null;
  for (const task of tasks) {
    if (task.status === "completed") completed++;
    if (task.status === "current" && currentTask?.status !== "current") currentTask = task;
    if (task.status === "pending" && !currentTask) currentTask = task;
  }
  const progressLabel =
    tasks.length === 1
      ? gt`${{ completed }} of ${{ total: tasks.length }} to-do`
      : gt`${{ completed }} of ${{ total: tasks.length }} to-dos`;
  return { completed, currentTask, progressLabel };
}

/** How much of a list is done, as a ring that closes into a check. */
export function TodoRing({
  completed,
  total,
}: {
  readonly completed: number;
  readonly total: number;
}) {
  if (completed === total) return <CircleCheckIcon className="size-3.5 shrink-0" aria-hidden />;
  return (
    <svg viewBox="0 0 14 14" className="cursor-todo-ring size-3.5 shrink-0" aria-hidden>
      <circle cx="7" cy="7" r="5.75" />
      <circle
        cx="7"
        cy="7"
        r="5.75"
        pathLength="1"
        data-done={completed > 0 ? "" : undefined}
        style={{ strokeDashoffset: 1 - completed / total }}
      />
    </svg>
  );
}

const TODO_PAGE = 5;

/** The stretch of a long list the work is in. It turns like a page, so rows rarely shift. */
export function todoPageAround(tasks: readonly NativeTodoTask[]) {
  if (tasks.length <= TODO_PAGE + 3) return null;
  const next = tasks.findIndex(({ status }) => status === "current" || status === "pending");
  const start = Math.min(
    Math.max(0, Math.floor(next / TODO_PAGE) * TODO_PAGE),
    tasks.length - TODO_PAGE - 1,
  );
  // One more than a page, so what comes next shows; a single leftover row takes no more room.
  const end = start + TODO_PAGE + 1;
  return { start: start === 1 ? 0 : start, end: end === tasks.length - 1 ? tasks.length : end };
}

/**
 * A request's to-dos, under its message like Cursor's: a header counting completed items, then one
 * row per task. Open while the turn works on it; folded once it settles, unless the reader opened it.
 */
export function CursorTodoPanel(props: {
  readonly plan: OrchestrationV2ProjectedTurnItem;
  readonly live: boolean;
  /** Comes in under a message that is already there. */
  readonly entering: boolean;
  /** Each update is a new plan item; the message they sit under stays. */
  readonly disclosureKey: string;
  readonly disclosureCache: Set<string>;
}) {
  const isTerminal = use(TranscriptStyleCtx) === "terminal";
  const disclosure = useActivityDisclosure({
    cache: props.disclosureCache,
    disclosureKey: props.disclosureKey,
    defaultOpen: props.live,
  });
  const rowsId = useId();
  const item = props.plan.item;
  const todoPlan =
    item.type === "todo_list" || item.type === "dynamic_tool" ? readNativeTodoPlan(item) : null;
  const tasks = todoPlan === null ? [] : nativeTodoPlanTasks(todoPlan);
  // Items the plan gains after this panel mounted rise in; history stays still.
  const [mountedTaskCount] = useState(tasks.length);
  const { completed, currentTask, progressLabel } = useTodoProgress(tasks);
  const [listsAll, setListsAll] = useState(false);
  if (tasks.length === 0) return null;
  const page = isTerminal || listsAll ? null : todoPageAround(tasks);
  const showAll = () => setListsAll(true);
  return (
    <div
      className="cursor-todo-panel"
      data-turn-todos
      data-draws-foot
      data-entering={props.entering || undefined}
      data-terminal-todos={isTerminal ? "true" : undefined}
    >
      {isTerminal ? (
        <div className="cursor-todo-header">
          <T>
            <Var>{completed}</Var> of <Var>{tasks.length}</Var> To-dos Completed
          </T>
        </div>
      ) : (
        <button
          type="button"
          className="cursor-todo-header"
          aria-expanded={disclosure.open}
          aria-controls={rowsId}
          onClick={disclosure.toggle}
        >
          <TodoRing completed={completed} total={tasks.length} />
          <span className="shrink-0">{progressLabel}</span>
          <span className="cursor-todo-now" data-shown={disclosure.open ? undefined : ""}>
            {currentTask === null ? null : <TodoLabel text={currentTask.content} />}
          </span>
          <ChevronDownIcon data-chevron className="size-3.5 shrink-0" aria-hidden />
        </button>
      )}
      {/* The moving card edge reveals the tasks. A separate fade leaves an empty card on reversal. */}
      <ActivityDisclosurePanel
        className="[&_.activity-disclosure-content]:opacity-100!"
        open={isTerminal || disclosure.open}
        instant={isTerminal || disclosure.instant}
        id={rowsId}
      >
        {page !== null && page.start > 0 ? (
          <button type="button" className="cursor-todo-rest" onClick={showAll}>
            <T>
              <Var>{page.start}</Var> earlier
            </T>
          </button>
        ) : null}
        <CursorTodoRows
          tasks={page === null ? tasks : tasks.slice(page.start, page.end)}
          live={props.live}
          mountedTaskCount={Math.max(0, mountedTaskCount - (page?.start ?? 0))}
          terminalStyle={isTerminal}
        />
        {page !== null && page.end < tasks.length ? (
          <button type="button" className="cursor-todo-rest" onClick={showAll}>
            <T>
              <Var>{tasks.length - page.end}</Var> more
            </T>
          </button>
        ) : null}
      </ActivityDisclosurePanel>
    </div>
  );
}

export function CursorTodoRows({
  ariaLabel,
  live,
  mountedTaskCount,
  tasks,
  terminalStyle,
}: {
  readonly ariaLabel?: string;
  readonly live: boolean;
  readonly mountedTaskCount: number;
  readonly tasks: readonly NativeTodoTask[];
  readonly terminalStyle?: boolean;
}) {
  const transcriptStyle = use(TranscriptStyleCtx);
  const isTerminal = terminalStyle ?? transcriptStyle === "terminal";
  const taskOccurrences = new Map<string, number>();
  return (
    <ul className="cursor-todo-rows" aria-label={ariaLabel}>
      {tasks.map((task, index) => {
        const occurrence = taskOccurrences.get(task.content) ?? 0;
        taskOccurrences.set(task.content, occurrence + 1);
        return (
          <CursorTodoRow
            key={`${task.content.length}:${task.content}:${occurrence}`}
            task={task}
            live={live}
            entering={live && index >= mountedTaskCount}
            isTerminal={isTerminal}
          />
        );
      })}
    </ul>
  );
}

function terminalMark(mark: string) {
  return mark === "done" ? (
    <span className="terminal-todo-done">☑</span>
  ) : mark === "dropped" ? (
    <span className="terminal-todo-dropped">☒</span>
  ) : (
    <span className="terminal-todo-open">☐</span>
  );
}

function todoMark(mark: string) {
  if (mark === "working") return <AsciiLoader />;
  const Icon =
    mark === "done"
      ? CircleCheckIcon
      : mark === "current"
        ? CircleDotIcon
        : mark === "dropped"
          ? CircleXIcon
          : mark === "stopped"
            ? CircleSlashIcon
            : CircleIcon;
  return <Icon className="size-3.5" />;
}

function CursorTodoRow({
  task,
  live,
  entering,
  isTerminal,
}: {
  readonly task: NativeTodoTask;
  readonly live: boolean;
  readonly entering: boolean;
  readonly isTerminal: boolean;
}) {
  const mark =
    task.status === "completed"
      ? "done"
      : task.status === "current"
        ? live
          ? "working"
          : "current"
        : task.status === "abandoned"
          ? "dropped"
          : task.status === "blocked"
            ? "stopped"
            : "open";
  // Only finished work is struck; a dropped task reads as dropped, not done.
  const struck = task.status === "completed";
  return (
    <li
      className={cn("cursor-todo-row motion-tint", entering && "motion-enter")}
      data-status={task.status}
      data-terminal-todo-row={isTerminal ? "true" : undefined}
    >
      <GlyphSwap
        className="cursor-todo-mark"
        state={mark}
        render={isTerminal ? terminalMark : todoMark}
        aria-hidden
      />
      <span className="min-w-0">
        <span className="sr-only">{task.status}: </span>
        <span className="motion-strike" data-struck={struck ? "" : undefined}>
          <TodoLabel text={task.content} />
        </span>
        {task.status === "blocked" && task.blocker ? (
          <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">
            <TodoLabel text={task.blocker} />
          </span>
        ) : null}
      </span>
    </li>
  );
}
