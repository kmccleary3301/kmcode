import {
  EventId,
  MessageId,
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  buildBoundedThreadStreamSnapshot,
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  threadReplayEncodedBytes,
  THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES,
  THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
  withLiveTextDeltas,
} from "./ThreadStream.ts";
import { compactThreadStreamItemForWire } from "./WireProjection.ts";
import { projectDomainEventForWire } from "./WireProjection.ts";

const NOW = DateTime.makeUnsafe("2026-09-08T00:00:00.000Z");
const THREAD_ID = ThreadId.make("thread-stream-test");
const LARGE_PROJECTABLE_OUTPUT_BYTES = 10 * 1_048_576;
const LARGE_PROJECTABLE_RAW_PAYLOAD_BYTES = 10_486_214;
// The first projected replay measured 821 bytes; leave room for small envelope additions.
const MAX_PROJECTED_DYNAMIC_REPLAY_BYTES = 2_048;

function timelineProjection(itemCount: number): OrchestrationV2ThreadProjection {
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = Array.from(
    { length: itemCount },
    (_, index) => {
      const id = TurnItemId.make(`item-${index}`);
      const item = {
        id,
        type: "command_execution",
        threadId: THREAD_ID,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: index + 1,
        status: "completed",
        title: `Command ${index}`,
        input: `command-${index}`,
        output: `output-${index}`,
        exitCode: 0,
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
      } satisfies OrchestrationV2TurnItem;
      return {
        position: index,
        visibility: "local",
        sourceThreadId: THREAD_ID,
        sourceItemId: id,
        item,
      };
    },
  );
  return {
    thread: {
      id: THREAD_ID,
      projectId: "project-stream-test",
      title: "Thread stream test",
      providerInstanceId: "codex",
      modelSelection: null,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: THREAD_ID,
      },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: visibleTurnItems.map((row) => row.item),
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems,
    updatedAt: NOW,
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("decideThreadResume", () => {
  it("replays when the gap is zero", () => {
    expect(
      decideThreadResume({
        afterSequence: 10,
        highWater: 10,
        replayEventCount: 0,
        replayEncodedBytes: 0,
      }),
    ).toEqual({ mode: "replay", afterSequence: 10, throughSequence: 10 });
  });

  it("replays when the event count is within the bound", () => {
    expect(
      decideThreadResume({
        afterSequence: 10,
        highWater: 20_000,
        replayEventCount: THREAD_RESUME_MAX_REPLAY_EVENTS,
        replayEncodedBytes: THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
      }),
    ).toEqual({
      mode: "replay",
      afterSequence: 10,
      throughSequence: 20_000,
    });
  });

  it("falls back to a snapshot when the event count exceeds the bound", () => {
    expect(
      decideThreadResume({
        afterSequence: 10,
        highWater: 20_000,
        replayEventCount: THREAD_RESUME_MAX_REPLAY_EVENTS + 1,
        replayEncodedBytes: 1,
      }),
    ).toEqual({ mode: "snapshot" });
  });

  it("falls back to a snapshot when encoded replay bytes exceed the bound", () => {
    expect(
      decideThreadResume({
        afterSequence: 10,
        highWater: 11,
        replayEventCount: 1,
        replayEncodedBytes: THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES + 1,
      }),
    ).toEqual({ mode: "snapshot" });
  });

  it("rejects pathological raw payloads before decoding them", () => {
    expect(isThreadReplayRawPayloadSafe(THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES)).toBe(true);
    expect(isThreadReplayRawPayloadSafe(THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES + 1)).toBe(false);

    // Raw safety and projected transport size are deliberately separate. A
    // tiny projected replay is transport-safe even when its raw source is not.
    expect(
      decideThreadResume({
        afterSequence: 9,
        highWater: 10,
        replayEventCount: 1,
        replayEncodedBytes: 1,
      }),
    ).toEqual({ mode: "replay", afterSequence: 9, throughSequence: 10 });
  });

  it("falls back to a snapshot when the client cursor is ahead of the store", () => {
    expect(
      decideThreadResume({
        afterSequence: 50,
        highWater: 40,
        replayEventCount: 0,
        replayEncodedBytes: 0,
      }),
    ).toEqual({ mode: "snapshot" });
  });

  it("counts UTF-8 bytes across projected stream items", () => {
    expect(threadReplayEncodedBytes([{ value: "a" }, { value: "🦊" }])).toBe(
      Buffer.byteLength('{"value":"a"}', "utf8") + Buffer.byteLength('{"value":"🦊"}', "utf8"),
    );
  });

  it("builds socket fallback snapshots with a bounded timeline and history cursor", () => {
    const snapshot = buildBoundedThreadStreamSnapshot({
      snapshotSequence: 44,
      projection: timelineProjection(80),
    });

    expect(snapshot.kind).toBe("snapshot");
    expect(snapshot.snapshotSequence).toBe(44);
    expect(snapshot.projection.visibleTurnItems).toHaveLength(75);
    expect(snapshot.projection.turnItems).toHaveLength(75);
    expect(snapshot.historyCursor).not.toBeNull();
    expect(snapshot.hasMoreHistory).toBe(true);
    expect(snapshot.latestLocalTurnOrdinal).toBe(80);
    expect(snapshot.payloadBudgetExceeded).toBe(false);
  });

  it("rejects a 10 MiB raw replay even when its projected form fits the wire budget", () => {
    const item = {
      id: TurnItemId.make("large-dynamic-tool"),
      type: "dynamic_tool",
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: "Large result",
      toolName: "mcp__test__large_result",
      input: { query: "small" },
      output: { text: "x".repeat(LARGE_PROJECTABLE_OUTPUT_BYTES) },
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    } satisfies OrchestrationV2TurnItem;
    const event = {
      id: EventId.make("large-dynamic-tool-event"),
      type: "turn-item.updated" as const,
      threadId: THREAD_ID,
      occurredAt: NOW,
      payload: item,
    };
    const rawReplay = [{ kind: "event" as const, sequence: 10, event }];
    const projectedReplay = [
      {
        kind: "event" as const,
        sequence: 10,
        event: projectDomainEventForWire(event),
      },
    ];

    const rawPayloadBytes = Buffer.byteLength(JSON.stringify(event.payload), "utf8");
    expect(rawPayloadBytes).toBe(LARGE_PROJECTABLE_RAW_PAYLOAD_BYTES);
    expect(rawPayloadBytes).toBeGreaterThan(THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES);
    expect(isThreadReplayRawPayloadSafe(rawPayloadBytes)).toBe(false);
    expect(threadReplayEncodedBytes(rawReplay)).toBeGreaterThan(
      THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
    );
    const projectedBytes = threadReplayEncodedBytes(projectedReplay);
    expect(projectedBytes).toBeLessThanOrEqual(MAX_PROJECTED_DYNAMIC_REPLAY_BYTES);
    expect(
      decideThreadResume({
        afterSequence: 9,
        highWater: 10,
        replayEventCount: projectedReplay.length,
        replayEncodedBytes: projectedBytes,
      }),
    ).toEqual({ mode: "replay", afterSequence: 9, throughSequence: 10 });
  });
});

describe("withLiveTextDeltas", () => {
  const RUN_ID = RunId.make("run-delta");
  const MSG_ID = MessageId.make("msg-delta");
  const MSG_ITEM_ID = TurnItemId.make("item-msg-delta");
  const REASONING_ID = TurnItemId.make("item-reasoning-delta");
  const PLAN_ID = PlanId.make("plan-delta");
  const PLAN_ITEM_ID = TurnItemId.make("item-plan-delta");
  const T1 = DateTime.makeUnsafe("2026-09-08T00:00:01.000Z");
  const T2 = DateTime.makeUnsafe("2026-09-08T00:00:02.000Z");
  const T3 = DateTime.makeUnsafe("2026-09-08T00:00:03.000Z");

  const makeMessage = (
    text: string,
    streaming: boolean,
    updatedAt: DateTime.Utc,
  ): OrchestrationV2ConversationMessage => ({
    id: MSG_ID,
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    createdBy: "agent",
    creationSource: "provider",
    role: "assistant",
    text,
    attachments: [],
    streaming,
    createdAt: NOW,
    updatedAt,
  });

  const makeAssistantItem = (
    text: string,
    streaming: boolean,
    updatedAt: DateTime.Utc,
    status: "running" | "completed" = streaming ? "running" : "completed",
  ): Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> => ({
    id: MSG_ITEM_ID,
    type: "assistant_message",
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status,
    title: null,
    messageId: MSG_ID,
    text,
    streaming,
    startedAt: NOW,
    completedAt: status === "completed" ? updatedAt : null,
    updatedAt,
  });

  const makeReasoningItem = (
    text: string,
    streaming: boolean,
    updatedAt: DateTime.Utc,
    status: "running" | "completed" | "failed" = streaming ? "running" : "completed",
  ): Extract<OrchestrationV2TurnItem, { readonly type: "reasoning" }> => ({
    id: REASONING_ID,
    type: "reasoning",
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    status,
    title: null,
    text,
    streaming,
    startedAt: NOW,
    completedAt: status === "completed" ? updatedAt : null,
    updatedAt,
  });

  const makePlan = (
    markdown: string,
    status: "draft" | "active" | "completed" = "draft",
  ): Extract<OrchestrationV2PlanArtifact, { readonly kind: "proposed_plan" }> => ({
    id: PLAN_ID,
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: NodeId.make("node-plan-delta"),
    kind: "proposed_plan",
    status,
    markdown,
  });

  const makePlanItem = (
    markdown: string,
    streaming: boolean,
    updatedAt: DateTime.Utc,
  ): Extract<OrchestrationV2TurnItem, { readonly type: "proposed_plan" }> => ({
    id: PLAN_ITEM_ID,
    type: "proposed_plan",
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 3,
    status: streaming ? "running" : "completed",
    title: null,
    planId: PLAN_ID,
    markdown,
    streaming,
    startedAt: NOW,
    completedAt: streaming ? null : updatedAt,
    updatedAt,
  });

  const runEncoder = (items: ReadonlyArray<OrchestrationV2ThreadStreamItem>) =>
    Effect.runPromise(
      withLiveTextDeltas(Stream.fromIterable(items)).pipe(
        Stream.runCollect,
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );

  it("fuses adjacent streaming message and assistant_message turn-item updates into text-delta frames", async () => {
    const items: ReadonlyArray<OrchestrationV2ThreadStreamItem> = [
      {
        kind: "event",
        sequence: 1,
        event: {
          id: EventId.make("e1"),
          type: "message.updated",
          threadId: THREAD_ID,
          occurredAt: NOW,
          payload: makeMessage("Hello", true, NOW),
        },
      },
      {
        kind: "event",
        sequence: 2,
        event: {
          id: EventId.make("e2"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: NOW,
          payload: makeAssistantItem("Hello", true, NOW),
        },
      },
      {
        kind: "event",
        sequence: 3,
        event: {
          id: EventId.make("e3"),
          type: "message.updated",
          threadId: THREAD_ID,
          occurredAt: T1,
          payload: makeMessage("Hello world", true, T1),
        },
      },
      {
        kind: "event",
        sequence: 4,
        event: {
          id: EventId.make("e4"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T1,
          payload: makeAssistantItem("Hello world", true, T1),
        },
      },
      {
        kind: "event",
        sequence: 5,
        event: {
          id: EventId.make("e5"),
          type: "message.updated",
          threadId: THREAD_ID,
          occurredAt: T2,
          payload: makeMessage("Hello world!", false, T2),
        },
      },
      {
        kind: "event",
        sequence: 6,
        event: {
          id: EventId.make("e6"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T2,
          payload: makeAssistantItem("Hello world!", false, T2),
        },
      },
    ];

    const emitted = await runEncoder(items);
    expect(emitted).toHaveLength(4);
    expect(emitted[0]?.kind).toBe("event");
    expect(emitted[1]?.kind).toBe("event");
    expect(emitted[2]).toEqual({
      kind: "text-delta",
      sequence: 4,
      target: "message",
      id: MSG_ID,
      mirrorItemId: MSG_ITEM_ID,
      offset: 5,
      chunk: " world",
      occurredAt: T1,
    });
    expect(emitted[3]).toEqual({
      kind: "text-delta",
      sequence: 6,
      target: "message",
      id: MSG_ID,
      mirrorItemId: MSG_ITEM_ID,
      offset: 11,
      chunk: "!",
      occurredAt: T2,
      done: true,
    });
  });

  it("emits turn-item text-delta for append-only reasoning and falls back to full event on non-append rewrite or failure", async () => {
    const items: ReadonlyArray<OrchestrationV2ThreadStreamItem> = [
      {
        kind: "event",
        sequence: 1,
        event: {
          id: EventId.make("r1"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: NOW,
          payload: makeReasoningItem("Step 1", true, NOW),
        },
      },
      {
        kind: "event",
        sequence: 2,
        event: {
          id: EventId.make("r2"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T1,
          payload: makeReasoningItem("Step 1. Step 2", true, T1),
        },
      },
      {
        kind: "event",
        sequence: 3,
        event: {
          id: EventId.make("r3"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T2,
          payload: makeReasoningItem("Rewritten reasoning", true, T2),
        },
      },
      {
        kind: "event",
        sequence: 4,
        event: {
          id: EventId.make("r4"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T3,
          payload: makeReasoningItem("Rewritten reasoning!", false, T3, "failed"),
        },
      },
    ];

    const emitted = await runEncoder(items);
    expect(emitted).toHaveLength(4);
    expect(emitted[0]?.kind).toBe("event");
    expect(emitted[1]).toEqual({
      kind: "text-delta",
      sequence: 2,
      target: "turn-item",
      id: REASONING_ID,
      offset: 6,
      chunk: ". Step 2",
      occurredAt: T1,
    });
    expect(emitted[2]?.kind).toBe("event");
    expect(emitted[3]?.kind).toBe("event");
  });

  it("seeds active streaming records from an initial snapshot and fuses proposed_plan deltas", async () => {
    const base = timelineProjection(0);
    const snapshot: OrchestrationV2ThreadStreamItem = {
      kind: "snapshot",
      snapshotSequence: 10,
      projection: {
        ...base,
        plans: [makePlan("# Plan\n")],
        turnItems: [makePlanItem("# Plan\n", true, NOW)],
      },
    };
    const items: ReadonlyArray<OrchestrationV2ThreadStreamItem> = [
      snapshot,
      {
        kind: "event",
        sequence: 11,
        event: {
          id: EventId.make("p1"),
          type: "plan.updated",
          threadId: THREAD_ID,
          occurredAt: T1,
          payload: makePlan("# Plan\n- step 1"),
        },
      },
      {
        kind: "event",
        sequence: 12,
        event: {
          id: EventId.make("p2"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T1,
          payload: makePlanItem("# Plan\n- step 1", true, T1),
        },
      },
    ];

    const emitted = await runEncoder(items);
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.kind).toBe("snapshot");
    expect(emitted[1]).toEqual({
      kind: "text-delta",
      sequence: 12,
      target: "plan",
      id: PLAN_ID,
      mirrorItemId: PLAN_ITEM_ID,
      offset: 7,
      chunk: "- step 1",
      occurredAt: T1,
    });
  });

  it("compacts settled reasoning after delta encoding and in bounded snapshots when enabled", async () => {
    const longReasoning = "Step 1. " + "Detailed analysis of wire frames. ".repeat(12);
    const base = timelineProjection(0);
    const settledItem = makeReasoningItem(longReasoning, false, T2, "completed");
    const snapshot = buildBoundedThreadStreamSnapshot({
      snapshotSequence: 20,
      projection: {
        ...base,
        turnItems: [settledItem],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: THREAD_ID,
            sourceItemId: REASONING_ID,
            item: settledItem,
          },
        ],
      },
      compactItemBodies: true,
    });
    const snapItem = snapshot.projection.turnItems[0];
    expect(snapItem?.type === "reasoning" && snapItem.textOmitted).toBe(true);

    const streamed: ReadonlyArray<OrchestrationV2ThreadStreamItem> = [
      {
        kind: "event",
        sequence: 1,
        event: {
          id: EventId.make("rc1"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: NOW,
          payload: makeReasoningItem("Step 1. ", true, NOW),
        },
      },
      {
        kind: "event",
        sequence: 2,
        event: {
          id: EventId.make("rc2"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T1,
          payload: makeReasoningItem(longReasoning, true, T1),
        },
      },
      {
        kind: "event",
        sequence: 3,
        event: {
          id: EventId.make("rc3"),
          type: "turn-item.updated",
          threadId: THREAD_ID,
          occurredAt: T2,
          payload: makeReasoningItem(longReasoning + " Done.", false, T2, "completed"),
        },
      },
    ];
    const emitted = await Effect.runPromise(
      withLiveTextDeltas(Stream.fromIterable(streamed)).pipe(
        Stream.map(compactThreadStreamItemForWire),
        Stream.runCollect,
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    expect(emitted[1]?.kind).toBe("text-delta");
    // Final settling update arrives as a text-delta carrying the last chunk because compaction runs after delta encoding.
    expect(emitted[2]).toEqual({
      kind: "text-delta",
      sequence: 3,
      target: "turn-item",
      id: REASONING_ID,
      offset: longReasoning.length,
      chunk: " Done.",
      occurredAt: T2,
      done: true,
    });
  });
});
