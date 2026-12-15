import {
  PlanId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { latestNativeTodoPlanForRun, readNativeTodoPlan } from "./todoPlan";

const timestamp = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const itemBase = {
  threadId: ThreadId.make("todo-thread"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "running",
  title: null,
  startedAt: timestamp,
  completedAt: null,
  updatedAt: timestamp,
} satisfies Pick<
  OrchestrationV2TurnItem,
  | "threadId"
  | "runId"
  | "nodeId"
  | "providerThreadId"
  | "providerTurnId"
  | "nativeItemRef"
  | "parentItemId"
  | "ordinal"
  | "status"
  | "title"
  | "startedAt"
  | "completedAt"
  | "updatedAt"
>;

function todoListItem(runId: RunId, id: string, text: string) {
  return {
    ...itemBase,
    id: TurnItemId.make(id),
    runId,
    type: "todo_list",
    planId: PlanId.make(`plan:${id}`),
    steps: [{ id: "step", text, status: "running" }],
  } satisfies Extract<OrchestrationV2TurnItem, { type: "todo_list" }>;
}

describe("readNativeTodoPlan", () => {
  it("maps canonical todo steps and treats the running step as current", () => {
    const plan = readNativeTodoPlan({
      ...todoListItem(RunId.make("run:active"), "flat-plan", "Update the composer"),
      explanation: "Finish the user-visible work",
    });

    expect(plan).toMatchObject({
      kind: "flat",
      explanation: "Finish the user-visible work",
      phases: [],
      tasks: [{ content: "Update the composer", status: "current" }],
    });
  });

  it("reads phased todo results but not an unreported tool request", () => {
    const toolRequest = {
      ...itemBase,
      id: TurnItemId.make("native-todo"),
      runId: RunId.make("run:active"),
      type: "dynamic_tool",
      toolName: "todo",
      input: { op: "start", task: "Not yet reported" },
    } satisfies Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
    const reportedResult = {
      ...toolRequest,
      details: {
        phases: [
          {
            name: "Implementation",
            tasks: [
              { content: "Inspect source", status: "completed" },
              { content: "Add status rows", status: "in_progress" },
              { content: "Resolve fixture", status: "blocked", blocker: "Fixture missing" },
            ],
          },
        ],
      },
    };

    expect(readNativeTodoPlan(toolRequest)).toBeNull();
    expect(readNativeTodoPlan(reportedResult)).toMatchObject({
      kind: "phased",
      phases: [
        {
          name: "Implementation",
          tasks: [
            { content: "Inspect source", status: "completed" },
            { content: "Add status rows", status: "current" },
            { content: "Resolve fixture", status: "blocked", blocker: "Fixture missing" },
          ],
        },
      ],
    });
  });
});

describe("latestNativeTodoPlanForRun", () => {
  it("uses the newest snapshot from the active run and hides settled runs", () => {
    const activeRunId = RunId.make("run:active");
    const otherRunId = RunId.make("run:other");
    const items = [
      { item: todoListItem(activeRunId, "old", "Old plan") },
      { item: todoListItem(otherRunId, "other", "Other run") },
      { item: todoListItem(activeRunId, "new", "Latest plan") },
    ];

    expect(latestNativeTodoPlanForRun(activeRunId, false, items)?.tasks).toEqual([
      { content: "Latest plan", status: "current" },
    ]);
    expect(latestNativeTodoPlanForRun(activeRunId, true, items)).toBeNull();
  });
});
