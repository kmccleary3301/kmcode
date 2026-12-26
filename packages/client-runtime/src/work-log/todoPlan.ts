import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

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
export function readNativeTodoPlan(item: OrchestrationV2TurnItem): NativeTodoPlan | null {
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
  if (item.status === "pending" || item.status === "running" || item.status === "failed")
    return null;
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

export interface PromptPlan {
  readonly plan: NativeTodoPlan;
  readonly live: boolean;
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
  // Include the next task and avoid hiding a single leftover row.
  const end = start + TODO_PAGE + 1;
  return { start: start === 1 ? 0 : start, end: end === tasks.length - 1 ? tasks.length : end };
}
