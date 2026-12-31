import { T, useGT, Var } from "gt-react";
import { use, useId, useState } from "react";
import { ListChecksIcon, ListTodoIcon } from "lucide-react";
import type { RunId } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { CursorTodoRows, TodoRing, useTodoProgress } from "./CursorTodoPanel";
import { StepChevron } from "./StepChevron";
import { StepFold } from "./StepFold";
import { TimelineRowActivityCtx } from "./timelineRowContext";
import { TodoLabel } from "./TodoLabel";
import { TranscriptStyleCtx } from "./transcriptStyle";
import {
  nativeTodoPlanTasks,
  type NativeTodoPhase,
  type NativeTodoPlan,
  type NativeTodoTask,
} from "./todoPlan";

function countCompleted(tasks: ReadonlyArray<NativeTodoTask>): number {
  let count = 0;
  for (const task of tasks) {
    if (task.status === "completed") count += 1;
  }
  return count;
}

/** The finished tasks a list starts with, once there are enough of them to stand as one line. */
function finishedStart(tasks: ReadonlyArray<NativeTodoTask>): number {
  const open = tasks.findIndex((task) => task.status !== "completed");
  return open >= 2 ? open : 0;
}

function phaseOccurrenceOrdinal(
  phases: ReadonlyArray<NativeTodoPhase>,
  phaseIndex: number,
): number {
  const targetName = phases[phaseIndex]?.name;
  let ordinal = 0;
  for (let i = 0; i < phaseIndex; i++) {
    if (phases[i]?.name === targetName) ordinal += 1;
  }
  return ordinal;
}

export function phaseDisclosureKey(
  plan: NativeTodoPlan,
  phaseName: string,
  occurrenceOrdinal = 0,
): string {
  return JSON.stringify(
    occurrenceOrdinal === 0
      ? ["native-todo", plan.key, phaseName]
      : ["native-todo", plan.key, phaseName, occurrenceOrdinal],
  );
}

export function NativeTodoPane({
  plan,
  runId,
  disclosureCache,
  bare = false,
}: {
  readonly plan: NativeTodoPlan;
  readonly runId: RunId | null;
  /** The list alone, inside a step that already names it. */
  readonly bare?: boolean;
  readonly disclosureCache?: Set<string>;
}) {
  const gt = useGT();
  const paneId = useId();
  const isTerminal = use(TranscriptStyleCtx) === "terminal";
  const activity = use(TimelineRowActivityCtx);
  const live = runId !== null && activity?.isWorking && activity.latestRunId === runId;
  const tree = useActivityDisclosure({
    cache: disclosureCache,
    disclosureKey: `native-todo-tree-expanded:${plan.key}`,
    defaultOpen: false,
  });
  const unfoldable = isTerminal || bare;
  const treeExpanded = unfoldable || tree.open;
  const tasks = nativeTodoPlanTasks(plan);
  const { completed, currentTask, progressLabel } = useTodoProgress(tasks);
  const [mountedTaskCount] = useState(tasks.length);
  // Work that finishes while the list is up stays in its place.
  const [finishedAtMount] = useState(() => finishedStart(plan.tasks));
  const finished = isTerminal ? 0 : Math.min(finishedAtMount, finishedStart(plan.tasks));
  const explanation = plan.explanation;

  function taskRows(rows: readonly NativeTodoTask[], before = 0) {
    return <CursorTodoRows tasks={rows} live={live} mountedTaskCount={mountedTaskCount - before} />;
  }

  return (
    <section
      aria-labelledby={`${paneId}-heading`}
      className={cn(
        "min-w-0 font-sans wrap-anywhere",
        isTerminal
          ? "relative my-1 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground"
          : !bare && "tool-io-pane assistant-trace borderless-step-row",
      )}
      data-native-todo-pane
      data-terminal-native-todo={isTerminal ? "true" : undefined}
    >
      {isTerminal ? (
        <div id={`${paneId}-heading`}>
          <T>
            Plan <Var>{completed}</Var> / <Var>{tasks.length}</Var>
          </T>
        </div>
      ) : bare ? (
        <span id={`${paneId}-heading`} className="sr-only">
          {progressLabel}
        </span>
      ) : (
        <div className="tool-header">
          <button
            type="button"
            className="tool-header-disclosure"
            onClick={tree.toggle}
            aria-expanded={tree.open}
            aria-controls={`${paneId}-tree`}
          >
            <div className="tool-header-left flex min-w-0 items-start gap-2">
              <span
                className="tool-status-gutter step-glyph mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                aria-hidden="true"
              >
                <ListTodoIcon className="size-3.5" />
              </span>
              <div className="tool-heading flex min-w-0 flex-1 items-baseline gap-1.5 text-sm">
                <span
                  id={`${paneId}-heading`}
                  className="shrink-0 font-medium text-foreground/90 tabular-nums"
                >
                  {tasks.length ? progressLabel : <T>No tasks</T>}
                </span>
                {!tree.open && currentTask ? (
                  <span data-tool-object className="min-w-0 truncate">
                    <TodoLabel text={currentTask.content} />
                  </span>
                ) : null}
                <StepChevron open={tree.open} />
              </div>
            </div>
          </button>
        </div>
      )}

      <ActivityDisclosurePanel
        open={treeExpanded}
        instant={tree.instant || unfoldable}
        id={`${paneId}-tree`}
      >
        <div className={isTerminal ? "px-3 pb-2.5" : bare ? undefined : "step-rail my-1.5"}>
          {explanation?.trim() ? (
            <p className="mb-2 text-xs leading-5 text-secondary-label">
              <TodoLabel text={explanation} />
            </p>
          ) : null}

          {plan.kind === "flat" ? (
            plan.tasks.length > 0 ? (
              <>
                {finished > 0 ? (
                  <StepFold
                    icon={<ListChecksIcon className="size-3.5" />}
                    label={gt`${{ count: finished }} completed`}
                    cache={disclosureCache}
                    disclosureKey={`native-todo-finished-expanded:${plan.key}`}
                    defaultOpen={false}
                  >
                    {taskRows(plan.tasks.slice(0, finished))}
                  </StepFold>
                ) : null}
                {taskRows(plan.tasks.slice(finished), finished)}
              </>
            ) : (
              <p className="py-1 text-xs text-muted-foreground">
                <T>No tasks reported.</T>
              </p>
            )
          ) : plan.phases.length > 0 ? (
            <ul className="flex min-w-0 flex-col">
              {plan.phases.map((phase, index) => {
                const occurrenceOrdinal = phaseOccurrenceOrdinal(plan.phases, index);
                const key = phaseDisclosureKey(plan, phase.name, occurrenceOrdinal);
                return (
                  <TodoPhase
                    key={key}
                    phase={phase}
                    cache={disclosureCache}
                    disclosureKey={`native-todo-expanded:${key}`}
                    terminal={isTerminal}
                  >
                    {taskRows(phase.tasks)}
                  </TodoPhase>
                );
              })}
            </ul>
          ) : (
            <p className="py-1 text-xs text-muted-foreground">
              <T>No tasks reported.</T>
            </p>
          )}
        </div>
      </ActivityDisclosurePanel>
    </section>
  );
}

function TodoPhase({
  phase,
  cache,
  disclosureKey,
  terminal,
  children,
}: {
  readonly phase: NativeTodoPhase;
  readonly cache: Set<string> | undefined;
  readonly disclosureKey: string;
  readonly terminal: boolean;
  readonly children: React.ReactNode;
}) {
  const completed = countCompleted(phase.tasks);
  const count = `${completed} / ${phase.tasks.length}`;
  return (
    <li className="min-w-0">
      {terminal ? (
        <>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 font-medium">
              <TodoLabel text={phase.name} />
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span>
          </div>
          {children}
        </>
      ) : (
        <StepFold
          icon={<TodoRing completed={completed} total={phase.tasks.length} />}
          label={<TodoLabel text={phase.name} />}
          count={count}
          cache={cache}
          disclosureKey={disclosureKey}
          defaultOpen={phase.tasks.some((task) => task.status === "current")}
        >
          {children}
        </StepFold>
      )}
    </li>
  );
}
