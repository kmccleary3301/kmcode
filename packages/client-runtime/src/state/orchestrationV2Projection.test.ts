import { describe, expect, it } from "vite-plus/test";
import {
  type OrchestrationV2DomainEvent,
  EventId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  MessageId,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  applyOrchestrationV2ProjectionEvent,
  applyOrchestrationV2ThreadTextDelta,
} from "./orchestrationV2Projection.ts";

const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const threadId = ThreadId.make("thread-reducer");
const runId = RunId.make("run-reducer");
const run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-reducer"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
} satisfies OrchestrationV2Run;

function commandItem(id: string, output = "done", ordinal = 1): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(id),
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
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "command_execution",
    input: "pwd",
    output,
    exitCode: 0,
  };
}
const emptyProjection = {
  thread: {
    id: threadId,
    projectId: ProjectId.make("project-reducer"),
    title: "Reducer",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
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
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: now,
} as OrchestrationV2ThreadProjection;

describe("applyOrchestrationV2ProjectionEvent", () => {
  it("keeps live token usage when the terminal provider turn omits it", () => {
    const providerTurnId = ProviderTurnId.make("provider-turn-reducer");
    const running = {
      id: providerTurnId,
      providerThreadId: ProviderThreadId.make("provider-thread-reducer"),
      nodeId: NodeId.make("provider-node-reducer"),
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running" as const,
      startedAt: now,
      completedAt: null,
      tokenUsage: {
        usedTokens: 50_000,
        maxTokens: 200_000,
        updatedAt: "2026-08-29T00:00:00.000Z",
      },
    };
    const projection = { ...emptyProjection, providerTurns: [running] };
    const event = {
      id: "event-provider-turn-terminal",
      type: "provider-turn.updated",
      threadId,
      driver: "codex",
      occurredAt: now,
      payload: {
        ...running,
        status: "completed",
        completedAt: now,
        tokenUsage: undefined,
      },
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(projection, event);

    expect(next?.providerTurns[0]?.status).toBe("completed");
    expect(next?.providerTurns[0]?.tokenUsage).toEqual(running.tokenUsage);
  });

  it("applies thread lifecycle payloads instead of leaving stale metadata", () => {
    const archivedAt = DateTime.makeUnsafe("2026-06-20T01:00:00.000Z");
    const event = {
      id: "event-archive",
      type: "thread.archived",
      threadId,
      occurredAt: archivedAt,
      payload: { ...emptyProjection.thread, archivedAt, updatedAt: archivedAt },
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(emptyProjection, event);
    expect(next?.thread.archivedAt).toEqual(archivedAt);
    expect(next?.updatedAt).toEqual(archivedAt);
  });
  it("applies thread tool overrides without moving thread activity", () => {
    const occurredAt = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
    const toolOverrides = { mcpServers: { docs: false }, skills: { review: false } };
    const event = {
      id: EventId.make("event-tool-overrides"),
      type: "thread.tool-overrides-updated",
      threadId,
      occurredAt,
      payload: { ...emptyProjection.thread, toolOverrides, updatedAt: now },
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(emptyProjection, event);

    expect(next?.thread.toolOverrides).toEqual(toolOverrides);
    expect(next?.thread.updatedAt).toEqual(now);
    expect(next?.updatedAt).toEqual(now);
  });

  it("ignores events for another thread", () => {
    const event = {
      id: "event-other",
      type: "thread.deleted",
      threadId: ThreadId.make("thread-other"),
      occurredAt: now,
      payload: { ...emptyProjection.thread, id: ThreadId.make("thread-other"), deletedAt: now },
    } as OrchestrationV2DomainEvent;

    expect(applyOrchestrationV2ProjectionEvent(emptyProjection, event)).toBe(emptyProjection);
  });

  it("preserves visible row identity when run updates do not change membership", () => {
    const item = commandItem("item-stable");
    const visibleTurnItems = [
      {
        position: 0,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      },
    ];
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [item],
      visibleTurnItems,
    };
    const event = {
      id: "event-run-update",
      type: "run.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: { ...run, status: "completed" },
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(projection, event);
    expect(next?.visibleTurnItems).toBe(visibleTurnItems);
    expect(next?.visibleTurnItems[0]).toBe(visibleTurnItems[0]);
  });

  it("replaces only the updated visible item when membership is unchanged", () => {
    const first = commandItem("item-first", "first");
    const second = commandItem("item-second", "second");
    const firstRow = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: first.id,
      item: first,
    };
    const secondRow = {
      position: 1,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: second.id,
      item: second,
    };
    const updated = commandItem("item-first", "streamed output");
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [first, second],
      visibleTurnItems: [firstRow, secondRow],
    };
    const event = {
      id: "event-item-update",
      type: "turn-item.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: updated,
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(projection, event);
    expect(next?.visibleTurnItems).not.toBe(projection.visibleTurnItems);
    expect(next?.visibleTurnItems[0]).not.toBe(firstRow);
    expect(next?.visibleTurnItems[0]?.item).toBe(updated);
    expect(next?.visibleTurnItems[1]).toBe(secondRow);
  });

  it("inserts live turn items by authoritative ordinal", () => {
    const queuedFuture = commandItem("item-queued-future", "queued", 300);
    const activeAssistant = commandItem("item-active-assistant", "done", 201);
    const queuedRow = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: queuedFuture.id,
      item: queuedFuture,
    };
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [queuedFuture],
      visibleTurnItems: [queuedRow],
    };
    const event = {
      id: "event-active-assistant",
      type: "turn-item.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: activeAssistant,
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(projection, event);
    expect(next?.visibleTurnItems.map((row) => row.item.id)).toEqual([
      activeAssistant.id,
      queuedFuture.id,
    ]);
    expect(next?.visibleTurnItems.map((row) => row.position)).toEqual([0, 1]);
  });

  it("removes only hidden local items while preserving inherited rows", () => {
    const inherited = commandItem("item-inherited");
    const local = commandItem("item-local");
    const inheritedRow = {
      position: 0,
      visibility: "inherited" as const,
      sourceThreadId: ThreadId.make("thread-source"),
      sourceItemId: inherited.id,
      item: inherited,
    };
    const localRow = {
      position: 1,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: local.id,
      item: local,
    };
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [local],
      visibleTurnItems: [inheritedRow, localRow],
    };
    const event = {
      id: "event-run-rollback",
      type: "run.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: { ...run, status: "rolled_back" },
    } as OrchestrationV2DomainEvent;

    const next = applyOrchestrationV2ProjectionEvent(projection, event);
    expect(next?.visibleTurnItems).toEqual([inheritedRow]);
    expect(next?.visibleTurnItems[0]).toBe(inheritedRow);
  });
});

it("does not scan every row against every run for a streaming item update", () => {
  let runReads = 0;
  const runs = Array.from({ length: 100 }, (_, index) => ({
    ...run,
    get id() {
      runReads++;
      return RunId.make(`run-${index}`);
    },
  }));
  const items = Array.from({ length: 1000 }, (_, index) =>
    commandItem(`item-${index}`, "before", index),
  );
  const projection = {
    ...emptyProjection,
    runs,
    turnItems: items,
    visibleTurnItems: items.map((item, position) => ({
      item,
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
    })),
  };
  const payload = commandItem("item-999", "after", 999);
  const next = applyOrchestrationV2ProjectionEvent(projection, {
    id: "stream-update",
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload,
  } as OrchestrationV2DomainEvent);
  expect(next?.visibleTurnItems.at(-1)?.item).toBe(payload);
  expect(next?.visibleTurnItems[0]).toBe(projection.visibleTurnItems[0]);
  expect(runReads).toBeLessThanOrEqual(100);
});

describe("applyOrchestrationV2ThreadTextDelta", () => {
  const later = DateTime.makeUnsafe("2026-06-20T00:00:05.000Z");
  const messageId = MessageId.make("msg-stream");
  const messageItemId = TurnItemId.make("item-msg-stream");
  const reasoningId = TurnItemId.make("item-reasoning-stream");
  const planId = PlanId.make("plan-stream");
  const planItemId = TurnItemId.make("item-plan-stream");

  const streamingProjection = (): OrchestrationV2ThreadProjection => {
    const assistantItem: OrchestrationV2TurnItem = {
      id: messageItemId,
      type: "assistant_message",
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      messageId,
      text: "Hello",
      streaming: true,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const reasoningItem: OrchestrationV2TurnItem = {
      id: reasoningId,
      type: "reasoning",
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "running",
      title: null,
      text: "Think",
      streaming: true,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const planItem: OrchestrationV2TurnItem = {
      id: planItemId,
      type: "proposed_plan",
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      status: "running",
      title: null,
      planId,
      markdown: "# Plan\n",
      streaming: true,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const turnItems = [assistantItem, reasoningItem, planItem];
    return {
      ...emptyProjection,
      runs: [run],
      messages: [
        {
          id: messageId,
          threadId,
          runId,
          nodeId: null,
          createdBy: "agent",
          creationSource: "provider",
          role: "assistant",
          text: "Hello",
          attachments: [],
          streaming: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
      plans: [
        {
          id: planId,
          threadId,
          runId,
          nodeId: NodeId.make("node-plan"),
          kind: "proposed_plan",
          status: "draft",
          markdown: "# Plan\n",
        },
      ],
      turnItems,
      visibleTurnItems: turnItems.map((item, position) => ({
        position,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      })),
    };
  };

  it("applies fused message, reasoning turn-item, and plan text deltas", () => {
    const step1 = applyOrchestrationV2ThreadTextDelta(streamingProjection(), {
      kind: "text-delta",
      sequence: 10,
      target: "message",
      id: messageId,
      mirrorItemId: messageItemId,
      offset: 5,
      chunk: " world",
      occurredAt: later,
      done: true,
    });
    expect(step1).not.toBeNull();
    expect(step1!.messages[0]?.text).toBe("Hello world");
    expect(step1!.messages[0]?.streaming).toBe(false);
    const updatedAssistant = step1!.turnItems[0];
    expect(updatedAssistant?.type === "assistant_message" && updatedAssistant.text).toBe(
      "Hello world",
    );
    expect(updatedAssistant?.status).toBe("completed");
    expect(updatedAssistant?.completedAt).toEqual(later);

    const step2 = applyOrchestrationV2ThreadTextDelta(step1, {
      kind: "text-delta",
      sequence: 11,
      target: "turn-item",
      id: reasoningId,
      offset: 5,
      chunk: "ing...",
      occurredAt: later,
    });
    expect(step2).not.toBeNull();
    const updatedReasoning = step2!.turnItems[1];
    expect(updatedReasoning?.type === "reasoning" && updatedReasoning.text).toBe("Thinking...");

    const step3 = applyOrchestrationV2ThreadTextDelta(step2, {
      kind: "text-delta",
      sequence: 12,
      target: "plan",
      id: planId,
      mirrorItemId: planItemId,
      offset: 7,
      chunk: "- done",
      occurredAt: later,
    });
    expect(step3).not.toBeNull();
    expect(step3!.plans[0]?.kind === "proposed_plan" && step3!.plans[0].markdown).toBe(
      "# Plan\n- done",
    );
    const updatedPlanItem = step3!.turnItems[2];
    expect(updatedPlanItem?.type === "proposed_plan" && updatedPlanItem.markdown).toBe(
      "# Plan\n- done",
    );
  });

  it("returns null on offset mismatch or missing base record so callers can resync", () => {
    const base = streamingProjection();
    expect(
      applyOrchestrationV2ThreadTextDelta(base, {
        kind: "text-delta",
        sequence: 10,
        target: "message",
        id: messageId,
        offset: 99,
        chunk: "x",
        occurredAt: later,
      }),
    ).toBeNull();
    expect(
      applyOrchestrationV2ThreadTextDelta(base, {
        kind: "text-delta",
        sequence: 11,
        target: "turn-item",
        id: TurnItemId.make("missing-item"),
        offset: 0,
        chunk: "x",
        occurredAt: later,
      }),
    ).toBeNull();
  });

  it("keeps already-streamed reasoning text when a compacted settled preview matches, and replaces on mismatch", () => {
    const fullText =
      "**Heading**\nFirst paragraph of detailed reasoning. Second paragraph continues.";
    const streamedItem: OrchestrationV2TurnItem = {
      id: reasoningId,
      type: "reasoning",
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "running",
      title: null,
      text: fullText,
      streaming: true,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const projection: OrchestrationV2ThreadProjection = {
      ...emptyProjection,
      turnItems: [streamedItem],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: reasoningId,
          item: streamedItem,
        },
      ],
    };

    const matchingSettled = applyOrchestrationV2ProjectionEvent(projection, {
      id: "settled-match",
      type: "turn-item.updated",
      threadId,
      occurredAt: later,
      payload: {
        ...streamedItem,
        status: "completed",
        streaming: false,
        text: "**Heading**\nFirst paragraph of detailed…",
        textOmitted: true,
        completedAt: later,
        updatedAt: later,
      },
    } as OrchestrationV2DomainEvent);
    const kept = matchingSettled?.turnItems[0];
    expect(kept?.type === "reasoning" ? kept.text : null).toBe(fullText);
    expect(kept?.type === "reasoning" ? kept.textOmitted : null).toBe(true);

    const mismatchedSettled = applyOrchestrationV2ProjectionEvent(projection, {
      id: "settled-mismatch",
      type: "turn-item.updated",
      threadId,
      occurredAt: later,
      payload: {
        ...streamedItem,
        status: "completed",
        streaming: false,
        text: "Completely rewritten final reasoning…",
        textOmitted: true,
        completedAt: later,
        updatedAt: later,
      },
    } as OrchestrationV2DomainEvent);
    const replaced = mismatchedSettled?.turnItems[0];
    expect(replaced?.type === "reasoning" ? replaced.text : null).toBe(
      "Completely rewritten final reasoning…",
    );
    expect(replaced?.type === "reasoning" ? replaced.textOmitted : null).toBe(true);
  });
});
