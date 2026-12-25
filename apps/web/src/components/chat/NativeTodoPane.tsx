import { T, Var } from "gt-react";
import { use, useId, useState } from "react";
import { ChevronRightIcon, ListTodoIcon } from "lucide-react";
import type { RunId } from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { CursorTodoRows, useTodoProgress } from "./CursorTodoPanel";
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
}: {
  readonly plan: NativeTodoPlan;
  readonly runId: RunId | null;
  readonly disclosureCache?: Set<string>;
}) {
  const paneId = useId();
  const isTerminal = use(TranscriptStyleCtx) === "terminal";
  const activity = use(TimelineRowActivityCtx);
  const live = runId !== null && activity?.isWorking && activity.latestRunId === runId;
  const tree = useActivityDisclosure({
    cache: disclosureCache,
    disclosureKey: `native-todo-tree-expanded:${plan.key}`,
    defaultOpen: false,
  });
  const treeExpanded = isTerminal || tree.open;
  const tasks = nativeTodoPlanTasks(plan);
  const { completed, currentTask, progressLabel } = useTodoProgress(tasks);
  const [mountedTaskCount] = useState(tasks.length);
  const explanation = plan.explanation;

  function taskRows(rows: readonly NativeTodoTask[]) {
    return <CursorTodoRows tasks={rows} live={live} mountedTaskCount={mountedTaskCount} />;
  }

  return (
    <section
      aria-labelledby={`${paneId}-heading`}
      className="relative my-1 min-w-0 overflow-hidden rounded-md border border-border bg-popover font-sans text-popover-foreground wrap-anywhere"
      data-native-todo-pane
      data-terminal-native-todo={isTerminal ? "true" : undefined}
    >
      {isTerminal ? (
        <div id={`${paneId}-heading`}>
          <T>
            Plan <Var>{completed}</Var> / <Var>{tasks.length}</Var>
          </T>
        </div>
      ) : (
        <button
          type="button"
          onClick={tree.toggle}
          aria-expanded={tree.open}
          aria-controls={`${paneId}-tree`}
          className="flex min-h-9 w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <ListTodoIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span id={`${paneId}-heading`} className="shrink-0 font-semibold tabular-nums">
            {tasks.length ? progressLabel : <T>No tasks</T>}
          </span>
          {!tree.open && currentTask ? (
            <span className="min-w-0 truncate text-muted-foreground">
              <TodoLabel text={currentTask.content} />
            </span>
          ) : null}
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "motion-chevron ml-auto size-3.5 shrink-0 text-muted-foreground",
              tree.open && "rotate-90",
            )}
          />
        </button>
      )}

      <ActivityDisclosurePanel
        open={treeExpanded}
        instant={tree.instant || isTerminal}
        id={`${paneId}-tree`}
      >
        <div className="px-3 pb-2.5">
          {explanation?.trim() ? (
            <p className="mb-2 text-xs leading-5 text-secondary-label">
              <TodoLabel text={explanation} />
            </p>
          ) : null}

          {plan.kind === "flat" ? (
            plan.tasks.length > 0 ? (
              taskRows(plan.tasks)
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
  const id = useId();
  const disclosure = useActivityDisclosure({
    cache,
    disclosureKey,
    defaultOpen: phase.tasks.some((task) => task.status === "current"),
  });
  const summary = (
    <>
      <span className="min-w-0 flex-1 font-medium">
        <TodoLabel text={phase.name} />
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {countCompleted(phase.tasks)} / {phase.tasks.length}
      </span>
    </>
  );
  return (
    <li className="min-w-0">
      {terminal ? (
        <div className="flex items-center gap-2">{summary}</div>
      ) : (
        <button
          type="button"
          aria-controls={id}
          aria-expanded={disclosure.open}
          className="flex min-h-8 w-full items-center gap-2 rounded-sm text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          onClick={disclosure.toggle}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "motion-chevron size-3.5 shrink-0 text-muted-foreground",
              disclosure.open && "rotate-90",
            )}
          />
          {summary}
        </button>
      )}
      <ActivityDisclosurePanel
        open={terminal || disclosure.open}
        id={id}
        instant={terminal || disclosure.instant}
      >
        <div className={terminal ? undefined : "pb-1 pl-5.5"}>{children}</div>
      </ActivityDisclosurePanel>
    </li>
  );
}
