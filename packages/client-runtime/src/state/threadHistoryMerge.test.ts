import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  applyHistoryPageMeta,
  clearHistoryRequestLoading,
  EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
  isActiveHistoryRequestCursor,
  MAX_AUTO_CONTINUE_HISTORY_PAGES,
  mergeHistoryIntoProjection,
  nextEarlierHistoryContinuationBudget,
  shouldShowLoadEarlierControl,
} from "./threadHistoryMerge.ts";
import { applyOrchestrationV2ProjectionEvent } from "./orchestrationV2Projection.ts";

const NOW = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");

function row(index: number): OrchestrationV2ProjectedTurnItem {
  const id = `item-${index}` as never;
  return {
    position: index,
    visibility: "local",
    sourceThreadId: v2ThreadId,
    sourceItemId: id,
    item: {
      id,
      type: "command_execution",
      threadId: v2ThreadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      status: "completed",
      title: `Command ${index}`,
      input: `cmd-${index}`,
      output: `out-${index}`,
      exitCode: 0,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    },
  };
}

describe("threadHistoryMerge", () => {
  it("prepends older rows and dedupes by source identity", () => {
    const recent = [row(2), row(3)];
    const projection = {
      ...v2Projection,
      turnItems: recent.map((entry) => entry.item),
      visibleTurnItems: recent.map((entry, position) => ({ ...entry, position })),
    };
    const older = [row(0), row(1), row(2)];
    const merged = mergeHistoryIntoProjection(projection, older);
    expect(merged.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(merged.visibleTurnItems.map((entry) => entry.position)).toEqual([0, 1, 2, 3]);
    expect(merged.turnItems.map((item) => item.id)).toEqual([
      "item-2",
      "item-3",
      "item-0",
      "item-1",
    ]);
  });

  it("retains live rows that arrived after the older page was fetched", () => {
    const live = [row(5), row(6)];
    const projection = {
      ...v2Projection,
      turnItems: live.map((entry) => entry.item),
      visibleTurnItems: live.map((entry, position) => ({ ...entry, position })),
    };
    const older = [row(3), row(4)];
    const merged = mergeHistoryIntoProjection(projection, older);
    expect(merged.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-3",
      "item-4",
      "item-5",
      "item-6",
    ]);
  });

  it("does not resurrect a local item hidden while an older page was in flight", () => {
    const hiddenRunId = "run-rolled-back" as never;
    const stalePageRow = row(1);
    const currentItem = {
      ...stalePageRow.item,
      runId: hiddenRunId,
      output: "newer live output",
      updatedAt: DateTime.makeUnsafe("2026-06-20T00:00:01.000Z"),
    };
    const projection = {
      ...v2Projection,
      runs: [
        {
          id: hiddenRunId,
          threadId: v2ThreadId,
          ordinal: 1,
          providerInstanceId: "codex" as never,
          modelSelection: { instanceId: "codex" as never, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: "message-1" as never,
          rootNodeId: "node-1" as never,
          activeAttemptId: null,
          status: "rolled_back" as const,
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: NOW,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      turnItems: [currentItem],
      visibleTurnItems: [],
    };

    const merged = mergeHistoryIntoProjection(projection, [stalePageRow]);

    expect(merged).toBe(projection);
    expect(merged.turnItems).toEqual([currentItem]);
    expect(merged.visibleTurnItems).toEqual([]);
  });

  it("marks history expanded after a successful page", () => {
    const next = applyHistoryPageMeta(
      {
        historyCursor: "cursor-a",
        hasMoreHistory: true,
        loading: true,
        error: null,
        expanded: false,
        latestLocalTurnOrdinal: 42,
      },
      { nextCursor: "cursor-b", hasMoreHistory: true },
    );
    expect(next).toEqual({
      historyCursor: "cursor-b",
      hasMoreHistory: true,
      loading: false,
      error: null,
      expanded: true,
      latestLocalTurnOrdinal: 42,
    });
  });

  it("only applies history responses for the active request cursor", () => {
    expect(isActiveHistoryRequestCursor("cursor-a", { historyCursor: "cursor-a" })).toBe(true);
    expect(isActiveHistoryRequestCursor("cursor-a", { historyCursor: "cursor-b" })).toBe(false);
    expect(isActiveHistoryRequestCursor("cursor-a", { historyCursor: null })).toBe(false);
  });

  it("clears loading on interrupt only for the active request", () => {
    const loading = {
      historyCursor: "cursor-a",
      hasMoreHistory: true,
      loading: true,
      error: null,
      expanded: false,
      latestLocalTurnOrdinal: 10,
      activeRequestId: 7,
    };
    expect(clearHistoryRequestLoading(7, loading)).toEqual({
      historyCursor: "cursor-a",
      hasMoreHistory: true,
      loading: false,
      error: null,
      expanded: false,
      latestLocalTurnOrdinal: 10,
    });
    // A replacement request owns the state; the stale request id must not mutate it.
    const replaced = { ...loading, activeRequestId: 8 };
    expect(clearHistoryRequestLoading(7, replaced)).toBe(replaced);
    // Already idle: the same object comes back.
    const idle = { ...loading, loading: false };
    expect(clearHistoryRequestLoading(7, idle)).toBe(idle);
  });

  it("shows the load-earlier control when history remains or a local error is set", () => {
    expect(
      shouldShowLoadEarlierControl({
        historyCursor: "c",
        hasMoreHistory: true,
        loading: false,
        error: null,
        expanded: false,
        latestLocalTurnOrdinal: null,
      }),
    ).toBe(true);
    expect(
      shouldShowLoadEarlierControl({
        historyCursor: null,
        hasMoreHistory: false,
        loading: false,
        error: "Could not load earlier activity.",
        expanded: true,
        latestLocalTurnOrdinal: null,
      }),
    ).toBe(true);
    expect(
      shouldShowLoadEarlierControl({
        historyCursor: null,
        hasMoreHistory: false,
        loading: false,
        error: null,
        expanded: false,
        latestLocalTurnOrdinal: null,
      }),
    ).toBe(false);
  });

  it("retains merged older rows when a live turn-item update arrives", () => {
    const recent = [row(2), row(3)];
    const projection = {
      ...v2Projection,
      turnItems: recent.map((entry) => entry.item),
      visibleTurnItems: recent.map((entry, position) => ({ ...entry, position })),
    };
    const merged = mergeHistoryIntoProjection(projection, [row(0), row(1)]);
    const liveItem = {
      ...row(3).item,
      output: "streamed",
    };
    const next = applyOrchestrationV2ProjectionEvent(merged, {
      id: "event-live-item" as never,
      type: "turn-item.updated",
      threadId: v2ThreadId,
      occurredAt: NOW,
      payload: liveItem,
    } as never);
    expect(next?.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(next?.visibleTurnItems[3]?.item).toEqual(liveItem);
  });

  it("keeps a history-page interrupt result visible when its request was retained at cold open", () => {
    // Cold bounded window: only a recent filler. Request was retained in
    // turnItems (not visible). Result arrives later via load-earlier merge.
    const runId = "run-interrupt-cold" as never;
    const nodeId = "node-interrupt-cold" as never;
    const recent = row(5);
    const requestItem = {
      id: "item-interrupt-request" as never,
      type: "run_interrupt_request" as const,
      threadId: v2ThreadId,
      runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed" as const,
      title: null,
      message: "Stopping",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    };
    const resultItem = {
      id: "item-interrupt-result" as never,
      type: "run_interrupt_result" as const,
      threadId: v2ThreadId,
      runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "completed" as const,
      title: null,
      message: "Stopped",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    };
    const resultRow = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: v2ThreadId,
      sourceItemId: resultItem.id,
      item: resultItem,
    };
    const coldOpen = {
      ...v2Projection,
      runs: [
        {
          id: runId,
          threadId: v2ThreadId,
          ordinal: 1,
          providerInstanceId: "codex" as never,
          modelSelection: { instanceId: "codex" as never, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: "message-1" as never,
          rootNodeId: nodeId,
          activeAttemptId: null,
          status: "running" as const,
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      attempts: [
        {
          id: "attempt-1" as never,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: "codex" as never,
          providerThreadId: "provider-thread-1" as never,
          providerTurnId: null,
          reason: "initial" as const,
          status: "running" as const,
          startedAt: NOW,
          completedAt: null,
        },
      ],
      // Request retained from full projection; no result yet in the window.
      turnItems: [requestItem, recent.item],
      visibleTurnItems: [{ ...recent, position: 0 }],
    };

    const requestMerged = mergeHistoryIntoProjection(coldOpen, [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: v2ThreadId,
        sourceItemId: requestItem.id,
        item: requestItem,
      },
    ]);
    expect(requestMerged.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-interrupt-request",
      "item-5",
    ]);

    const rolledBackRequestMerged = mergeHistoryIntoProjection(
      {
        ...coldOpen,
        runs: coldOpen.runs.map((run) => ({
          ...run,
          status: "rolled_back" as const,
          completedAt: NOW,
        })),
      },
      [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: v2ThreadId,
          sourceItemId: requestItem.id,
          item: requestItem,
        },
      ],
    );
    expect(
      rolledBackRequestMerged.visibleTurnItems.map((entry) => String(entry.sourceItemId)),
    ).toEqual(["item-5"]);

    const merged = mergeHistoryIntoProjection(coldOpen, [resultRow]);
    expect(merged.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-interrupt-result",
      "item-5",
    ]);
    expect(merged.turnItems.some((item) => item.type === "run_interrupt_request")).toBe(true);
    expect(merged.turnItems.some((item) => item.type === "run_interrupt_result")).toBe(true);

    const attemptSuperseded = applyOrchestrationV2ProjectionEvent(
      merged,
      {
        id: "event-attempt-superseded" as never,
        type: "run-attempt.updated",
        threadId: v2ThreadId,
        runId,
        occurredAt: NOW,
        payload: {
          id: "attempt-1" as never,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: "codex" as never,
          providerThreadId: "provider-thread-1" as never,
          providerTurnId: null,
          reason: "initial",
          status: "superseded",
          startedAt: NOW,
          completedAt: NOW,
        },
      } as never,
      { partialTimeline: true },
    );

    expect(attemptSuperseded?.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-interrupt-result",
      "item-5",
    ]);

    // Without the cold-open retained request, the same update would hide the result.
    const withoutRequest = {
      ...merged,
      turnItems: merged.turnItems.filter((item) => item.type !== "run_interrupt_request"),
    };
    const hidden = applyOrchestrationV2ProjectionEvent(
      withoutRequest,
      {
        id: "event-attempt-superseded-missing" as never,
        type: "run-attempt.updated",
        threadId: v2ThreadId,
        runId,
        occurredAt: NOW,
        payload: {
          id: "attempt-1" as never,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: "codex" as never,
          providerThreadId: "provider-thread-1" as never,
          providerTurnId: null,
          reason: "initial",
          status: "superseded",
          startedAt: NOW,
          completedAt: NOW,
        },
      } as never,
      { partialTimeline: true },
    );
    expect(hidden?.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual(["item-5"]);
  });

  it("places a direct-target row by canonical orderKey among its source's rows", () => {
    const withKey = (
      entry: OrchestrationV2ProjectedTurnItem,
      ordinal: number,
    ): OrchestrationV2ProjectedTurnItem => ({
      ...entry,
      orderKey: { sourceThreadId: v2ThreadId, ordinal, itemId: entry.sourceItemId },
    });
    const loaded = [withKey(row(2), 3), withKey(row(3), 4)];
    const projection = {
      ...v2Projection,
      turnItems: loaded.map((entry) => entry.item),
      visibleTurnItems: loaded.map((entry, position) => ({ ...entry, position })),
    };
    const merged = mergeHistoryIntoProjection(projection, [withKey(row(1), 2)]);
    expect(merged.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(merged.visibleTurnItems.map((entry) => entry.position)).toEqual([0, 1, 2]);
    expect(merged.visibleTurnItems[0]?.orderKey).toEqual({
      sourceThreadId: v2ThreadId,
      ordinal: 2,
      itemId: "item-1",
    });
  });

  it("continues earlier history paging until a human message or boundary and stops at a lone human steer", () => {
    const userMessageRow = (
      index: number,
      createdBy: "user" | "agent",
      inputIntent: "turn_start" | "steer",
    ): OrchestrationV2ProjectedTurnItem => ({
      position: index,
      visibility: "local",
      sourceThreadId: v2ThreadId,
      sourceItemId: `msg-${index}` as never,
      item: {
        id: `msg-${index}` as never,
        type: "user_message",
        threadId: v2ThreadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: index + 1,
        messageId: `message-${index}` as never,
        text: `Msg ${index}`,
        attachments: [],
        createdBy,
        creationSource: "user",
        inputIntent,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });

    // Work-only page continues.
    const afterWork = nextEarlierHistoryContinuationBudget(
      { items: [row(1)], hasMoreHistory: true },
      EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
    );
    expect(afterWork).not.toBeNull();
    expect(afterWork?.pages).toBe(1);

    // Agent turn stops when no earlier human user message exists.
    expect(
      nextEarlierHistoryContinuationBudget(
        { items: [userMessageRow(2, "agent", "turn_start")], hasMoreHistory: true },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).toBeNull();

    // Agent turn continues when server reports hasEarlierUserMessage: true.
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [userMessageRow(2, "agent", "turn_start")],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).not.toBeNull();

    // Lone human steer (#48720) stops when hasEarlierUserMessage is absent.
    expect(
      nextEarlierHistoryContinuationBudget(
        { items: [userMessageRow(3, "user", "steer")], hasMoreHistory: true },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).toBeNull();

    // Human steer continues when hasEarlierUserMessage: true (an earlier human turn exists).
    expect(
      nextEarlierHistoryContinuationBudget(
        {
          items: [userMessageRow(3, "user", "steer")],
          hasMoreHistory: true,
          hasEarlierUserMessage: true,
        },
        EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ),
    ).not.toBeNull();

    // Respects max page cap.
    expect(
      nextEarlierHistoryContinuationBudget(
        { items: [row(4)], hasMoreHistory: true, hasEarlierUserMessage: true },
        { pages: MAX_AUTO_CONTINUE_HISTORY_PAGES - 1, items: 10, bytes: 100 },
      ),
    ).toBeNull();
  });
});
