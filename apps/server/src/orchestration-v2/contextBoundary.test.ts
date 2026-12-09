import {
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  contextBoundaryOrdinal,
  scheduledRunTaskId,
  turnItemsSinceContextBoundary,
} from "./contextBoundary.ts";

const threadId = ThreadId.make("thread:boundary");
const startedAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const run = (
  id: string,
  ordinal: number,
  options: { freshContext?: boolean; started?: boolean } = {},
) =>
  ({
    id: RunId.make(`run:${id}`),
    ordinal,
    userMessageId: MessageId.make(`message:${id}`),
    startedAt: options.started === false ? null : startedAt,
    ...(options.freshContext === undefined ? {} : { freshContext: options.freshContext }),
  }) satisfies Pick<
    OrchestrationV2Run,
    "id" | "ordinal" | "userMessageId" | "startedAt" | "freshContext"
  >;

const userItem = (id: string, runId: RunId | null, ordinal: number, scheduled = false) =>
  ({
    id: TurnItemId.make(`turn-item:${id}`),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt,
    completedAt: startedAt,
    updatedAt: startedAt,
    createdBy: "user",
    creationSource: "server",
    type: "user_message",
    messageId: MessageId.make(`message:${id}`),
    ...(scheduled ? { scheduledTaskId: ScheduledTaskId.make("scheduled-task:test") } : {}),
    inputIntent: "turn_start",
    text: id,
    attachments: [],
  }) satisfies OrchestrationV2TurnItem;

describe("context boundary", () => {
  it("uses the latest started, non-scheduled fresh-context run", () => {
    const runs = [
      run("ordinary", 1),
      run("queued-clear", 2, { freshContext: true, started: false }),
      run("scheduled-clear", 3, { freshContext: true }),
      run("clear", 4, { freshContext: true }),
    ];
    const turnItems = [
      userItem("scheduled-clear", runs[2]!.id, 300, true),
      userItem("clear", runs[3]!.id, 400),
    ];

    assert.equal(contextBoundaryOrdinal({ runs, turnItems }), 4);
  });

  it("keeps only current and later run items after a context boundary", () => {
    const runs = [run("old", 1), run("clear", 2, { freshContext: true }), run("new", 3)];
    const legacyItem = userItem("legacy", null, 10);
    const oldItem = userItem("old", runs[0]!.id, 100);
    const clearItem = userItem("clear", runs[1]!.id, 200);
    const newItem = userItem("new", runs[2]!.id, 300);

    assert.deepEqual(
      turnItemsSinceContextBoundary({ runs, turnItems: [legacyItem, oldItem, clearItem, newItem] }),
      { boundary: 2, turnItems: [clearItem, newItem] },
    );
  });

  it("extracts the schedule id from a run's earliest user prompt", () => {
    const scheduledRun = run("scheduled", 1);
    const plainRun = run("plain", 2);
    const turnItems = [
      userItem("scheduled-steer", scheduledRun.id, 102, false),
      userItem("scheduled", scheduledRun.id, 100, true),
      userItem("plain", plainRun.id, 200, false),
    ];

    assert.equal(
      scheduledRunTaskId(scheduledRun, turnItems),
      ScheduledTaskId.make("scheduled-task:test"),
    );
    assert.isUndefined(scheduledRunTaskId(plainRun, turnItems));
  });
});
