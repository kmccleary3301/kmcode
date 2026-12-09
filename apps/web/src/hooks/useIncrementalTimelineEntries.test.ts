import {
  MessageId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { createTimelineProjector } from "./useIncrementalTimelineEntries";

const NOW = DateTime.makeUnsafe("2026-12-08T00:00:00.000Z");

function userRow(threadId: string, id: string, text: string): OrchestrationV2ProjectedTurnItem {
  const itemId = TurnItemId.make(id);
  const tid = ThreadId.make(threadId);
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: tid,
    sourceItemId: itemId,
    item: {
      id: itemId,
      type: "user_message",
      threadId: tid,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      messageId: MessageId.make(`msg-${id}`),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    },
  };
}

describe("createTimelineProjector", () => {
  it("reuses the exact cached timeline entries array when switching back to a remembered thread", () => {
    const project = createTimelineProjector();
    const rowsA = [userRow("thread-a", "item-a", "hello a")];
    const rowsB = [userRow("thread-b", "item-b", "hello b")];

    const entriesA = project(
      "env:thread-a",
      {
        visibleTurnItems: rowsA,
        optimisticMessages: [],
        anchoredMessages: [],
        attachmentUrlById: new Map(),
      },
      null,
    );
    expect(entriesA).toHaveLength(1);

    // Switch to thread B (caches thread A under WeakMap keyed by rowsA + entriesA).
    const entriesB = project(
      "env:thread-b",
      {
        visibleTurnItems: rowsB,
        optimisticMessages: [],
        anchoredMessages: [],
        attachmentUrlById: new Map(),
      },
      null,
    );
    expect(entriesB).toHaveLength(1);

    // Switch back to thread A with fresh empty array/map instances and remembered entriesA.
    const restoredA = project(
      "env:thread-a",
      {
        visibleTurnItems: rowsA,
        optimisticMessages: [],
        anchoredMessages: [],
        attachmentUrlById: new Map(),
      },
      entriesA,
    );
    expect(restoredA).toBe(entriesA);
  });
});
