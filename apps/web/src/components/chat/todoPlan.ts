import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

export type NativeTodoTaskStatus = "current" | "pending" | "completed" | "blocked" | "abandoned";

export interface NativeTodoTask {
  readonly content: string;
  readonly status: NativeTodoTaskStatus;
  readonly blocker?: string;
}

export interface NativeTodoPhase {
  readonly name: string;
  readonly tasks: ReadonlyArray<NativeTodoTask>;
}

export interface NativeTodoPlan {
  readonly key: string;
  readonly kind: "flat" | "phased";
  readonly explanation?: string;
  readonly tasks: ReadonlyArray<NativeTodoTask>;
  readonly phases: ReadonlyArray<NativeTodoPhase>;
}
type NativeTodoPlanItem =
  | Pick<
      Extract<OrchestrationV2TurnItem, { type: "todo_list" }>,
      "type" | "threadId" | "runId" | "planId" | "steps" | "explanation"
    >
  | (Pick<
      Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
      "type" | "threadId" | "runId" | "id" | "toolName"
    > & {
      readonly details?: unknown;
    });

type TodoRunItem = { readonly type: string; readonly runId: string | null };

function isNativeTodoPlanItem<Item extends TodoRunItem>(
  item: Item,
): item is Item & NativeTodoPlanItem {
  return item.type === "todo_list" || item.type === "dynamic_tool";
}

function nativeTaskStatus(status: unknown): NativeTodoTaskStatus | null {
  switch (status) {
    case "pending":
      return "pending";
    case "in_progress":
      return "current";
    case "completed":
      return "completed";
    case "blocked":
      return "blocked";
    case "abandoned":
      return "abandoned";
    default:
      return null;
  }
}

function readNativePhases(details: unknown): ReadonlyArray<NativeTodoPhase> | null {
  if (
    typeof details !== "object" ||
    details === null ||
    Array.isArray(details) ||
    !("phases" in details) ||
    !Array.isArray(details.phases)
  ) {
    return null;
  }

  const phaseValues: ReadonlyArray<unknown> = details.phases;
  const phases: NativeTodoPhase[] = [];
  for (const phaseValue of phaseValues) {
    if (
      typeof phaseValue !== "object" ||
      phaseValue === null ||
      Array.isArray(phaseValue) ||
      !("name" in phaseValue) ||
      typeof phaseValue.name !== "string" ||
      !("tasks" in phaseValue) ||
      !Array.isArray(phaseValue.tasks)
    ) {
      return null;
    }

    const taskValues: ReadonlyArray<unknown> = phaseValue.tasks;
    const tasks: NativeTodoTask[] = [];
    for (const taskValue of taskValues) {
      if (
        typeof taskValue !== "object" ||
        taskValue === null ||
        Array.isArray(taskValue) ||
        !("content" in taskValue) ||
        typeof taskValue.content !== "string" ||
        !("status" in taskValue)
      ) {
        return null;
      }

      const status = nativeTaskStatus(taskValue.status);
      if (status === null) return null;
      const blocker =
        "blocker" in taskValue && typeof taskValue.blocker === "string"
          ? taskValue.blocker
          : undefined;

      tasks.push({
        content: taskValue.content,
        status,
        ...(blocker === undefined ? {} : { blocker }),
      });
    }

    phases.push({
      name: phaseValue.name,
      tasks,
    });
  }

  return phases;
}

/** Read reported snapshots only; a native todo tool request does not change displayed state. */
export function readNativeTodoPlan(item: NativeTodoPlanItem): NativeTodoPlan | null {
  if (item.type === "todo_list") {
    return {
      key: JSON.stringify(["todo-list", item.threadId, item.planId]),
      kind: "flat",
      ...(item.explanation === undefined ? {} : { explanation: item.explanation }),
      tasks: item.steps.map((step) => ({
        content: step.text,
        status: step.status === "running" ? "current" : step.status,
      })),
      phases: [],
    };
  }

  if (item.type !== "dynamic_tool" || item.toolName?.toLowerCase() !== "todo") return null;
  if (!("details" in item)) return null;
  const phases = readNativePhases(item.details);
  if (phases === null) return null;

  return {
    key: JSON.stringify(["native-todo", item.threadId, item.runId ?? item.id]),
    kind: "phased",
    tasks: [],
    phases,
  };
}

export function nativeTodoPlanTasks(plan: NativeTodoPlan): ReadonlyArray<NativeTodoTask> {
  if (plan.kind !== "phased") return plan.tasks;
  const tasks: NativeTodoTask[] = [];
  for (const phase of plan.phases) {
    for (const task of phase.tasks) tasks.push(task);
  }
  return tasks;
}

/** Use the newest reported todo snapshot from the active, still-running run. */
export function latestNativeTodoPlanForRun<Item extends TodoRunItem>(
  activeRunId: string | null,
  settled: boolean,
  items: ReadonlyArray<Item>,
): NativeTodoPlan | null {
  if (activeRunId === null || settled) return null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item || item.runId !== activeRunId || !isNativeTodoPlanItem(item)) continue;
    const plan = readNativeTodoPlan(item);
    if (plan !== null) return plan;
  }
  return null;
}
