import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  resolveThreadHistoryPrefetchDistance,
  THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
  THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS,
  THREAD_HISTORY_SETTLE_TIMEOUT_MS,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
} from "./threadHistoryAutoLoad.ts";
import {
  applyHistoryPageMeta,
  clearHistoryRequestLoading,
  EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
  isActiveHistoryRequestCursor,
  MAX_AUTO_CONTINUE_HISTORY_PAGES,
  mergeHistoryIntoProjection,
  mergeProjectionHydrationRecords,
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
        status: "completed",
        title: null,
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
        messageId: `message-${index}` as never,
        text: `Msg ${index}`,
        attachments: [],
        createdBy,
        creationSource: "web",
        inputIntent,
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

describe("threadHistoryAutoLoad", () => {
  const viewport = (
    overrides: Partial<ThreadHistoryAutoLoadViewport> = {},
  ): ThreadHistoryAutoLoadViewport => ({
    scrollOffset: 2_400,
    viewportSize: 800,
    contentSize: 3_200,
    timestampMs: 1_000,
    suppressed: false,
    ...overrides,
  });

  const boundary = (
    overrides: Partial<ThreadHistoryAutoLoadBoundary> = {},
  ): ThreadHistoryAutoLoadBoundary => ({
    hasMoreHistory: true,
    loading: false,
    error: null,
    leadingItemId: "item-100",
    gaps: [],
    ...overrides,
  });

  it("never triggers on initial open, suppressed restore, or a small nudge near the bottom, then prefetches on deeper upward scroll", () => {
    let state: ThreadHistoryAutoLoadState = INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE;
    const settled = transitionThreadHistoryAutoLoad(state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        suppressed: true,
      }),
      boundary: boundary(),
    });
    expect(settled.effect).toBeNull();
    state = settled.state;

    const afterUnsuppress = transitionThreadHistoryAutoLoad(state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_050,
      }),
      boundary: boundary(),
    });
    expect(afterUnsuppress.effect).toBeNull();
    state = afterUnsuppress.state;

    const scrollingDown = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_100,
      }),
      boundary: boundary(),
    });
    expect(scrollingDown.effect).toBeNull();
    state = scrollingDown.state;

    // A small 60px upward nudge near the bottom of a 10-turn thread must not prefetch.
    const smallNudge = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 1_868,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_200,
      }),
      boundary: boundary(),
    });
    expect(smallNudge.effect).toBeNull();
    expect(smallNudge.state.phase).toBe("idle");
    state = smallNudge.state;

    // Continuing upward into the prefetch threshold triggers a top load.
    const scrollingUp = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 900,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_700,
      }),
      boundary: boundary(),
    });
    expect(scrollingUp.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(scrollingUp.state.phase).toBe("requesting");
  });

  it("scales base lookahead to short scroll ranges and expands during fast upward flings", () => {
    expect(resolveThreadHistoryPrefetchDistance(800, 0)).toBe(1_000);
    expect(resolveThreadHistoryPrefetchDistance(748, 0, 1_928)).toBe(935);
    expect(resolveThreadHistoryPrefetchDistance(748, 0, 600)).toBe(390);
    expect(resolveThreadHistoryPrefetchDistance(800, 3_000)).toBe(2_400);

    // Slow upward scroll at 1700px stays outside the 1000px base threshold.
    const slowBase = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_800, contentSize: 4_400, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const slowUp = transitionThreadHistoryAutoLoad(slowBase, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_700, contentSize: 4_400, timestampMs: 1_350 }),
      boundary: boundary(),
    });
    expect(slowUp.effect).toBeNull();

    // Fast upward fling (~5000 px/s) expands lookahead and triggers earlier than the 1000px base.
    const fastBase = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 2_200, contentSize: 4_400, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const fastUp = transitionThreadHistoryAutoLoad(fastBase, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_700, contentSize: 4_400, timestampMs: 1_100 }),
      boundary: boundary(),
    });
    expect(fastUp.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(fastUp.state.phase).toBe("requesting");
  });

  it("loads top history on explicit intent-up when already resting at offset 0", () => {
    const result = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600 }),
      boundary: boundary(),
    });
    expect(result.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(result.state.phase).toBe("requesting");
  });

  it("ignores maintainVisibleContentPosition prepend shifts so they do not trigger downward gap loads", () => {
    const gaps = [{ seamItemId: "gap-below", offset: 8_300 }];
    let state = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_000, contentSize: 4_000, timestampMs: 1_000 }),
      boundary: boundary({ hasMoreHistory: false, gaps }),
    }).state;

    // Prepending 6000px shifts both contentSize and scrollOffset by +6000px; viewport ends at
    // 7800px so the gap at 8300px sits inside the 1000px lookahead if misread as downward scroll.
    const anchored = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 7_000, contentSize: 10_000, timestampMs: 1_050 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40", gaps }),
    });
    expect(anchored.effect).toBeNull();
    expect(anchored.state.phase).toBe("idle");
  });

  it("loads detached gaps in scroll direction and never lets a visible gap below viewportTop starve top", () => {
    const gaps = [{ seamItemId: "gap-middle", offset: 3_000 }];
    let downState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 400, contentSize: 8_000, timestampMs: 1_000 }),
      boundary: boundary({ hasMoreHistory: false, gaps }),
    }).state;
    const approachFromAbove = transitionThreadHistoryAutoLoad(downState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 800, contentSize: 8_000, timestampMs: 1_050 }),
      boundary: boundary({ hasMoreHistory: false, gaps }),
    });
    expect(approachFromAbove.effect).toEqual({
      type: "load",
      target: { kind: "gap", seamItemId: "gap-middle" },
    });

    let upState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 5_200, contentSize: 8_000, timestampMs: 1_000 }),
      boundary: boundary({ hasMoreHistory: true, gaps }),
    }).state;
    const approachFromBelow = transitionThreadHistoryAutoLoad(upState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 4_800, contentSize: 8_000, timestampMs: 1_050 }),
      boundary: boundary({ hasMoreHistory: true, gaps }),
    });
    expect(approachFromBelow.effect).toEqual({
      type: "load",
      target: { kind: "gap", seamItemId: "gap-middle" },
    });

    // Fast jump that crosses past a gap in a single scroll event still loads the crossed gap,
    // and unmeasured non-finite gap offsets are ignored safely.
    let crossedState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 8_000, timestampMs: 1_000 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [
          { seamItemId: "gap-unmeasured", offset: Number.NaN },
          { seamItemId: "gap-middle", offset: 3_000 },
        ],
      }),
    }).state;
    const crossedDown = transitionThreadHistoryAutoLoad(crossedState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 4_500, contentSize: 8_000, timestampMs: 1_050 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [
          { seamItemId: "gap-unmeasured", offset: Number.NaN },
          { seamItemId: "gap-middle", offset: 3_000 },
        ],
      }),
    });
    expect(crossedDown.effect).toEqual({
      type: "load",
      target: { kind: "gap", seamItemId: "gap-middle" },
    });

    // Scrolling up near the top with a visible gap below viewportTop must load top, not the lower gap.
    const nearTop = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 260, contentSize: 4_000, timestampMs: 1_000 }),
      boundary: boundary({
        hasMoreHistory: true,
        gaps: [{ seamItemId: "gap-visible-below-top", offset: 500 }],
      }),
    }).state;
    const upNearTop = transitionThreadHistoryAutoLoad(nearTop, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 180, contentSize: 4_000, timestampMs: 1_080 }),
      boundary: boundary({
        hasMoreHistory: true,
        gaps: [{ seamItemId: "gap-visible-below-top", offset: 500 }],
      }),
    });
    expect(upNearTop.effect).toEqual({ type: "load", target: { kind: "top" } });
  });

  it("waits for layout settle before continuing multi-page gaps and bounds consecutive auto-loads", () => {
    const expectedAutoLoadLimit = 4;
    expect(THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS).toBe(expectedAutoLoadLimit);
    let state = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_200, contentSize: 6_000, timestampMs: 1_000 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [{ seamItemId: "gap-1", offset: 2_500 }],
      }),
    }).state;

    const first = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_400, contentSize: 6_000, timestampMs: 1_050 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [{ seamItemId: "gap-1", offset: 2_500 }],
      }),
    });
    expect(first.effect).toEqual({ type: "load", target: { kind: "gap", seamItemId: "gap-1" } });
    expect(first.state.phase).toBe("requesting");
    state = first.state;

    for (let step = 2; step <= expectedAutoLoadLimit + 1; step += 1) {
      const prevGap = `gap-${step - 1}`;
      const nextGap = `gap-${step}`;
      const inFlight = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 1_400, contentSize: 6_000, timestampMs: 1_100 + step }),
        boundary: boundary({
          hasMoreHistory: false,
          loading: true,
          gaps: [{ seamItemId: prevGap, offset: 2_500 }],
        }),
      });
      expect(inFlight.state.phase).toBe("loading");
      state = inFlight.state;

      const done = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 1_400, contentSize: 6_000, timestampMs: 1_200 + step }),
        boundary: boundary({
          hasMoreHistory: false,
          loading: false,
          gaps: [{ seamItemId: nextGap, offset: 2_500 }],
        }),
      });
      expect(done.effect).toBeNull();
      expect(done.state.phase).toBe("settling");

      const settled = transitionThreadHistoryAutoLoad(done.state, {
        type: "layout-settled",
        viewport: viewport({
          scrollOffset: 1_400,
          contentSize: 6_000 + step * 1_000,
          timestampMs: 1_250 + step,
        }),
        boundary: boundary({
          hasMoreHistory: false,
          loading: false,
          gaps: [{ seamItemId: nextGap, offset: 2_500 }],
        }),
      });
      if (step <= expectedAutoLoadLimit) {
        expect(settled.effect).toEqual({
          type: "load",
          target: { kind: "gap", seamItemId: nextGap },
        });
        expect(settled.state.phase).toBe("requesting");
      } else {
        expect(settled.effect).toBeNull();
        expect(settled.state.phase).toBe("idle");
      }
      state = settled.state;
    }
  });

  it("cancels automatic continuation on user scroll reversal without treating prepend anchoring as a reversal", () => {
    // Reversal during requesting cancels continuation once the page settles.
    const startUp = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 1_000 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    });
    expect(startUp.state.phase).toBe("requesting");

    // Live replies appended at the bottom leave leadingItemId unchanged and must not complete requesting.
    const bottomAppendWhileRequesting = transitionThreadHistoryAutoLoad(startUp.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_400, timestampMs: 1_020 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    });
    expect(bottomAppendWhileRequesting.state.phase).toBe("requesting");

    const reversedWhileRequesting = transitionThreadHistoryAutoLoad(
      bottomAppendWhileRequesting.state,
      {
        type: "scroll",
        viewport: viewport({ scrollOffset: 120, contentSize: 2_400, timestampMs: 1_050 }),
        boundary: boundary({ leadingItemId: "item-100" }),
      },
    );
    expect(reversedWhileRequesting.state.phase).toBe("requesting");
    const loadingAfterReverse = transitionThreadHistoryAutoLoad(reversedWhileRequesting.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_400, timestampMs: 1_080 }),
      boundary: boundary({ loading: true, leadingItemId: "item-100" }),
    });
    expect(loadingAfterReverse.state.phase).toBe("loading");
    const settlingAfterReverse = transitionThreadHistoryAutoLoad(loadingAfterReverse.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_400, timestampMs: 1_120 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(settlingAfterReverse.state.phase).toBe("settling");
    const settledAfterReverse = transitionThreadHistoryAutoLoad(settlingAfterReverse.state, {
      type: "layout-settled",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_600, timestampMs: 1_160 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(settledAfterReverse.effect).toBeNull();
    expect(settledAfterReverse.state.phase).toBe("idle");

    // Reversal during loading and settling also cancels continuation.
    for (const reversePhase of ["loading", "settling"] as const) {
      let state = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
        type: "intent-up",
        viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 2_000 }),
        boundary: boundary({ leadingItemId: "item-100" }),
      }).state;
      state = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 2_020 }),
        boundary: boundary({ loading: true, leadingItemId: "item-100" }),
      }).state;
      if (reversePhase === "loading") {
        state = transitionThreadHistoryAutoLoad(state, {
          type: "scroll",
          viewport: viewport({ scrollOffset: 90, contentSize: 2_000, timestampMs: 2_050 }),
          boundary: boundary({ loading: true, leadingItemId: "item-100" }),
        }).state;
      }
      state = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 2_080 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      }).state;
      expect(state.phase).toBe("settling");
      if (reversePhase === "settling") {
        state = transitionThreadHistoryAutoLoad(state, {
          type: "scroll",
          viewport: viewport({ scrollOffset: 90, contentSize: 2_000, timestampMs: 2_100 }),
          boundary: boundary({ loading: false, leadingItemId: "item-80" }),
        }).state;
      }
      const settled = transitionThreadHistoryAutoLoad(state, {
        type: "layout-settled",
        viewport: viewport({ scrollOffset: 90, contentSize: 2_200, timestampMs: 2_140 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      });
      expect(settled.effect).toBeNull();
      expect(settled.state.phase).toBe("idle");
    }

    // intent-up during a downward gap load cancels downward continuation.
    let downState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_200, contentSize: 6_000, timestampMs: 3_000 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [{ seamItemId: "gap-1", offset: 2_500 }],
      }),
    }).state;
    downState = transitionThreadHistoryAutoLoad(downState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_400, contentSize: 6_000, timestampMs: 3_050 }),
      boundary: boundary({
        hasMoreHistory: false,
        gaps: [{ seamItemId: "gap-1", offset: 2_500 }],
      }),
    }).state;
    downState = transitionThreadHistoryAutoLoad(downState, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 6_000, timestampMs: 3_080 }),
      boundary: boundary({
        hasMoreHistory: false,
        loading: true,
        gaps: [{ seamItemId: "gap-1", offset: 2_500 }],
      }),
    }).state;
    downState = transitionThreadHistoryAutoLoad(downState, {
      type: "sync",
      viewport: viewport({ scrollOffset: 1_400, contentSize: 6_000, timestampMs: 3_120 }),
      boundary: boundary({
        hasMoreHistory: false,
        loading: false,
        gaps: [{ seamItemId: "gap-2", offset: 2_500 }],
      }),
    }).state;
    const downSettled = transitionThreadHistoryAutoLoad(downState, {
      type: "layout-settled",
      viewport: viewport({ scrollOffset: 1_400, contentSize: 6_400, timestampMs: 3_160 }),
      boundary: boundary({
        hasMoreHistory: false,
        loading: false,
        gaps: [{ seamItemId: "gap-2", offset: 2_500 }],
      }),
    });
    expect(downSettled.effect).toBeNull();
    expect(downSettled.state.phase).toBe("idle");

    // MVCP prepend shift (+200px offset and +200px contentSize) during settling is NOT a reversal.
    let mvcpState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 4_000 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    }).state;
    mvcpState = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 4_020 }),
      boundary: boundary({ loading: true, leadingItemId: "item-100" }),
    }).state;
    mvcpState = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 4_060 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    }).state;
    expect(mvcpState.phase).toBe("settling");
    mvcpState = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 2_200, timestampMs: 4_080 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    }).state;
    const mvcpSettled = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "layout-settled",
      viewport: viewport({ scrollOffset: 200, contentSize: 2_200, timestampMs: 4_100 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(mvcpSettled.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(mvcpSettled.state.phase).toBe("requesting");
  });

  it("recovers from settling after the settle timeout and clears lastScroll when layout-settled arrives while suppressed", () => {
    const enterSettling = (timestampMs: number) => {
      const requesting = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
        type: "intent-up",
        viewport: viewport({ scrollOffset: 0, contentSize: 1_200, timestampMs }),
        boundary: boundary({ leadingItemId: "item-100" }),
      });
      const settling = transitionThreadHistoryAutoLoad(requesting.state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 1_200, timestampMs: timestampMs + 50 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      });
      expect(settling.state.phase).toBe("settling");
      return settling.state;
    };

    const settlingState = enterSettling(1_000);
    const timedOutSync = transitionThreadHistoryAutoLoad(settlingState, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 1_200,
        timestampMs: 1_050 + THREAD_HISTORY_SETTLE_TIMEOUT_MS,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(timedOutSync.effect).toBeNull();
    expect(timedOutSync.state.phase).toBe("idle");

    const timedOutIntent = transitionThreadHistoryAutoLoad(settlingState, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 1_200,
        timestampMs: 1_050 + THREAD_HISTORY_SETTLE_TIMEOUT_MS,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(timedOutIntent.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(timedOutIntent.state.phase).toBe("requesting");

    // layout-settled arriving while suppressed must drop lastScroll rather than keep a stale baseline.
    const suppressedSettled = transitionThreadHistoryAutoLoad(settlingState, {
      type: "layout-settled",
      viewport: viewport({
        scrollOffset: 2_400,
        contentSize: 3_200,
        timestampMs: 1_100,
        suppressed: true,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(suppressedSettled.effect).toBeNull();
    expect(suppressedSettled.state).toEqual({ phase: "idle", lastScroll: null });
  });

  it("pauses on error, clears when error resolves, and recovers if a load never starts", () => {
    const started = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_000 }),
      boundary: boundary(),
    });
    expect(started.state.phase).toBe("requesting");

    const errored = transitionThreadHistoryAutoLoad(started.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_100 }),
      boundary: boundary({ error: "Network offline" }),
    });
    expect(errored.state.phase).toBe("paused-error");

    const blocked = transitionThreadHistoryAutoLoad(errored.state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_200 }),
      boundary: boundary({ error: "Network offline" }),
    });
    expect(blocked.effect).toBeNull();
    expect(blocked.state.phase).toBe("paused-error");

    const cleared = transitionThreadHistoryAutoLoad(blocked.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_300 }),
      boundary: boundary({ error: null }),
    });
    expect(cleared.state.phase).toBe("idle");

    const stuck = transitionThreadHistoryAutoLoad(cleared.state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_400 }),
      boundary: boundary(),
    });
    expect(stuck.state.phase).toBe("requesting");

    const timedOut = transitionThreadHistoryAutoLoad(stuck.state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 600,
        timestampMs: 1_400 + THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
      }),
      boundary: boundary(),
    });
    expect(timedOut.state.phase).toBe("idle");
    const recoveredOnIntent = transitionThreadHistoryAutoLoad(stuck.state, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 600,
        timestampMs: 1_400 + THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
      }),
      boundary: boundary(),
    });
    expect(recoveredOnIntent.effect).toEqual({ type: "load", target: { kind: "top" } });
    expect(transitionThreadHistoryAutoLoad(stuck.state, { type: "reset" }).state).toEqual(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
    );
  });

  it("drops stale scroll baseline across suppressed restores and manual content resizes", () => {
    const preRestore = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 2_400, contentSize: 3_200, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const suppressed = transitionThreadHistoryAutoLoad(preRestore, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 2_400,
        contentSize: 3_200,
        timestampMs: 1_050,
        suppressed: true,
      }),
      boundary: boundary(),
    }).state;
    expect(suppressed).toEqual({ phase: "idle", lastScroll: null });
    // After restore lands near top without emitting a scroll event, scrolling down must not
    // compare against the pre-restore 2400px offset and trigger a top load.
    const postRestore = transitionThreadHistoryAutoLoad(suppressed, {
      type: "sync",
      viewport: viewport({ scrollOffset: 100, contentSize: 3_200, timestampMs: 1_100 }),
      boundary: boundary(),
    }).state;
    const scrollDownAfterRestore = transitionThreadHistoryAutoLoad(postRestore, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 3_200, timestampMs: 1_150 }),
      boundary: boundary(),
    });
    expect(scrollDownAfterRestore.effect).toBeNull();

    // If a manual load grows contentSize during sync before scroll anchoring runs, the next
    // anchored scroll re-seeds lastScroll rather than reading a phantom downward jump into 8300px.
    const gaps = [{ seamItemId: "gap-below", offset: 8_300 }];
    const beforeManualSync = transitionThreadHistoryAutoLoad(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
      {
        type: "scroll",
        viewport: viewport({ scrollOffset: 1_000, contentSize: 4_000, timestampMs: 2_000 }),
        boundary: boundary({ hasMoreHistory: false, gaps }),
      },
    ).state;
    const afterManualSync = transitionThreadHistoryAutoLoad(beforeManualSync, {
      type: "sync",
      viewport: viewport({ scrollOffset: 1_000, contentSize: 10_000, timestampMs: 2_050 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40", gaps }),
    }).state;
    expect(afterManualSync).toEqual({ phase: "idle", lastScroll: null });
    const anchoredScroll = transitionThreadHistoryAutoLoad(afterManualSync, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 7_000, contentSize: 10_000, timestampMs: 2_100 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40", gaps }),
    });
    expect(anchoredScroll.effect).toBeNull();
  });

  it("ignores iOS top and bottom rubber-band overscroll rebound", () => {
    // Bottom overscroll rebound (maxScroll + 60 -> maxScroll) must not trigger an upward top load.
    const bottomOverscrolled = transitionThreadHistoryAutoLoad(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
      {
        type: "scroll",
        viewport: viewport({
          scrollOffset: 460,
          viewportSize: 800,
          contentSize: 1_200,
          timestampMs: 1_000,
        }),
        boundary: boundary({ hasMoreHistory: true }),
      },
    ).state;
    const bottomRebound = transitionThreadHistoryAutoLoad(bottomOverscrolled, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 400,
        viewportSize: 800,
        contentSize: 1_200,
        timestampMs: 1_080,
      }),
      boundary: boundary({ hasMoreHistory: true }),
    });
    expect(bottomRebound.effect).toBeNull();

    // Top overscroll rebound (-40 -> 0) during an active upward load must not cancel continuation
    // or register as downward scrolling toward a gap below.
    const topPull = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: -40,
        viewportSize: 800,
        contentSize: 4_000,
        timestampMs: 2_000,
      }),
      boundary: boundary({ hasMoreHistory: true }),
    });
    expect(topPull.effect).toEqual({ type: "load", target: { kind: "top" } });
    const topRebound = transitionThreadHistoryAutoLoad(topPull.state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 0,
        viewportSize: 800,
        contentSize: 4_000,
        timestampMs: 2_060,
      }),
      boundary: boundary({ hasMoreHistory: true, loading: true }),
    });
    expect(topRebound.state.phase).toBe("loading");
    if (topRebound.state.phase === "loading") {
      expect(topRebound.state.continueDirection).toBe("up");
    }
  });
});

describe("mergeProjectionHydrationRecords", () => {
  it("hydrates missing messages and subagents without downgrading newer local state", () => {
    const olderTime = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const newerTime = DateTime.makeUnsafe("2026-01-01T00:01:00.000Z");
    const projection = {
      ...v2Projection,
      messages: [
        {
          id: "msg-existing",
          threadId: v2ThreadId,
          runId: null,
          role: "assistant",
          text: "fresh local text",
          attachments: [],
          streaming: false,
          createdAt: olderTime,
          updatedAt: newerTime,
        },
      ],
      subagents: [],
    } as unknown as typeof v2Projection;

    const hydrated = mergeProjectionHydrationRecords(projection, {
      messages: [
        {
          id: "msg-existing",
          threadId: v2ThreadId,
          runId: null,
          role: "assistant",
          text: "stale page text",
          attachments: [],
          streaming: false,
          createdAt: olderTime,
          updatedAt: olderTime,
        },
        {
          id: "msg-interim",
          threadId: v2ThreadId,
          runId: null,
          role: "assistant",
          text: "Let me check the logs.",
          attachments: [],
          streaming: false,
          createdAt: olderTime,
          updatedAt: olderTime,
        },
      ] as unknown as typeof projection.messages,
      subagents: [
        {
          id: "subagent-1",
          threadId: v2ThreadId,
          runId: null,
          status: "completed",
          updatedAt: olderTime,
        },
      ] as unknown as typeof projection.subagents,
    });

    expect(hydrated.messages.map((message) => String(message.id))).toEqual([
      "msg-existing",
      "msg-interim",
    ]);
    expect(hydrated.messages.find((m) => String(m.id) === "msg-existing")?.text).toBe(
      "fresh local text",
    );
    expect(hydrated.subagents.map((subagent) => String(subagent.id))).toEqual(["subagent-1"]);
  });
});
