import { assert, it, vi } from "@effect/vitest";
import {
  EnvironmentId,
  ContextHandoffId,
  EventId,
  CommandId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2TurnItem,
  type OrchestrationV2AppThread,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ProviderThread,
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  buildBoundedThreadProjection,
  decodeThreadHistoryCursor,
  selectHistoryPageFromCursor,
  THREAD_HISTORY_PAGE_POLICY,
} from "./threadHistoryPaging.ts";

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  SqlitePersistence.layerMemory,
);
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = modelSelection.instanceId;
const encodeUnknownJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const addRolledBackRecoveryCandidate = Effect.fn("addRolledBackRecoveryCandidate")(function* (
  suffix: string,
) {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:${suffix}:rolled-back`);
  const runId = RunId.make(`run:${suffix}:rolled-back`);
  const rootNodeId = NodeId.make(`node:${suffix}:rolled-back`);
  const run = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message:${suffix}:rolled-back`),
    rootNodeId,
    activeAttemptId: null,
    status: "running" as const,
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };

  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:thread-created`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make(`project:${suffix}`),
      title: "Rolled-back recovery candidate",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:run-created`),
    type: "run.created",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver,
    providerInstanceId,
    occurredAt: now,
    payload: run,
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:item-running`),
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver,
    occurredAt: now,
    payload: {
      id: TurnItemId.make(`item:${suffix}:rolled-back`),
      threadId,
      runId,
      nodeId: rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: "abandoned command",
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "sleep 60",
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:run-rolled-back`),
    type: "run.updated",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver,
    occurredAt: now,
    payload: { ...run, status: "rolled_back", completedAt: now },
  });

  return threadId;
});

// A runless user turn followed by two command executions: one null-run activity group.
const addNullRunActivityThread = Effect.fn("addNullRunActivityThread")(function* (suffix: string) {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:${suffix}:null-run`);
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:thread-created`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make(`project:${suffix}`),
      title: "Null-run activity",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:user`),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: TurnItemId.make(`turn-item:${suffix}:user`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 100,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "user_message",
      messageId: MessageId.make(`message:${suffix}:user`),
      inputIntent: "turn_start",
      text: "summarize the build",
      attachments: [],
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:cmd-1`),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: TurnItemId.make(`turn-item:${suffix}:cmd-1`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 200,
      status: "completed",
      title: "bun test",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "command_execution",
      input: "bun test",
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:cmd-2`),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: TurnItemId.make(`turn-item:${suffix}:cmd-2`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 300,
      status: "completed",
      title: "bun run lint",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "command_execution",
      input: "bun run lint",
    },
  });

  return threadId;
});

const addOrphanedRecoveryCandidate = Effect.fn("addOrphanedRecoveryCandidate")(function* (
  suffix: string,
) {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:${suffix}:orphaned`);
  const runId = RunId.make(`run:${suffix}:missing`);
  const rootNodeId = NodeId.make(`node:${suffix}:orphaned`);

  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:thread-created`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make(`project:${suffix}`),
      title: "Orphaned recovery candidate",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:item-running`),
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver,
    occurredAt: now,
    payload: {
      id: TurnItemId.make(`item:${suffix}:orphaned`),
      threadId,
      runId,
      nodeId: rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: "orphaned command",
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "sleep 60",
    },
  });

  return threadId;
});

it("includes imported runless history when selecting fork context through a run", () => {
  const firstRunId = RunId.make("run:projection-imported-fork:1");
  const secondRunId = RunId.make("run:projection-imported-fork:2");
  const runOrdinalById = new Map([
    [firstRunId, 1],
    [secondRunId, 2],
  ]);

  assert.isTrue(
    ProjectionStore.isTurnItemAtOrBeforeRun({
      historyOrigin: "v1_import",
      itemRunId: null,
      runOrdinalById,
      sourceRunOrdinal: 1,
    }),
  );
  assert.isFalse(
    ProjectionStore.isTurnItemAtOrBeforeRun({
      historyOrigin: undefined,
      itemRunId: null,
      runOrdinalById,
      sourceRunOrdinal: 1,
    }),
  );
  assert.isTrue(
    ProjectionStore.isTurnItemAtOrBeforeRun({
      historyOrigin: "v1_import",
      itemRunId: firstRunId,
      runOrdinalById,
      sourceRunOrdinal: 1,
    }),
  );
  assert.isFalse(
    ProjectionStore.isTurnItemAtOrBeforeRun({
      historyOrigin: "v1_import",
      itemRunId: secondRunId,
      runOrdinalById,
      sourceRunOrdinal: 1,
    }),
  );
});

// Recovery records the work, then a run.updated snapshot taken before it lands.
const restartCancelledWorkSurvivesStaleRunUpdate = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = yield* addRolledBackRecoveryCandidate("restart-cancelled-work-stale-update");
  const run = (yield* store.getThreadProjection(threadId)).runs[0]!;
  const now = yield* DateTime.now;
  const work = [{ kind: "subagent" as const, label: "Background subagent test" }];
  yield* store.apply({
    id: EventId.make("event:restart-cancelled-work-stale-update:recorded"),
    type: "run.background-work-cancelled",
    threadId,
    runId: run.id,
    providerInstanceId,
    occurredAt: now,
    payload: { runId: run.id, restartCancelledBackgroundWork: work },
  });
  yield* store.apply({
    id: EventId.make("event:restart-cancelled-work-stale-update:completed"),
    type: "run.updated",
    threadId,
    runId: run.id,
    providerInstanceId,
    occurredAt: now,
    payload: { ...run, status: "completed", completedAt: now },
  });
  const updated = (yield* store.getThreadProjection(threadId)).runs[0];
  assert.equal(updated?.status, "completed");
  assert.deepEqual(updated?.restartCancelledBackgroundWork, work);
});

it.effect("memory projection keeps restart-cancelled work through a stale run.updated", () =>
  restartCancelledWorkSurvivesStaleRunUpdate.pipe(Effect.provide(ProjectionStore.layerMemory)),
);

it.effect("memory recovery selection ignores unfinished items from rolled-back runs", () =>
  Effect.gen(function* () {
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* addRolledBackRecoveryCandidate("memory-recovery-candidates");

    assert.notInclude(yield* projectionStore.getRecoveryThreadIds("runtime"), threadId);
  }).pipe(Effect.provide(ProjectionStore.layerMemory)),
);

it.effect("memory recovery selection includes unfinished items from missing runs", () =>
  Effect.gen(function* () {
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* addOrphanedRecoveryCandidate("memory-recovery-candidates");

    assert.include(yield* projectionStore.getRecoveryThreadIds("runtime"), threadId);
  }).pipe(Effect.provide(ProjectionStore.layerMemory)),
);

const addHandoffOnlyActivityThread = Effect.fn("addHandoffOnlyActivityThread")(function* (
  suffix: string,
) {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const completedAt = DateTime.add(now, { seconds: 20 });
  const threadId = ThreadId.make(`thread:${suffix}:handoff-only`);
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:thread-created`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make(`project:${suffix}`),
      title: "Handoff-only activity",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* projectionStore.apply({
    id: EventId.make(`event:${suffix}:handoff`),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: TurnItemId.make(`turn-item:${suffix}:handoff`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 100,
      status: "completed",
      title: "Provider handoff",
      startedAt: now,
      completedAt: completedAt,
      updatedAt: completedAt,
      type: "handoff",
      contextHandoffId: ContextHandoffId.make(`handoff:${suffix}`),
      fromProviderThreadIds: [],
      toProviderThreadId: ProviderThreadId.make(`provider-thread:${suffix}`),
      fromProviderInstanceIds: [],
      toProviderInstanceId: providerInstanceId,
      strategy: "full_thread_summary",
    },
  });
  return threadId;
});

const nullRunActivitySummaryWindow = Effect.gen(function* () {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = yield* addNullRunActivityThread("null-run-summary");
  const legacy = yield* projectionStore.getThreadSnapshotWindow(threadId, { rowLimit: 50 });
  assert.lengthOf(legacy.projection.visibleTurnItems, 3);
  assert.isUndefined(legacy.activityMode);
  assert.isUndefined(legacy.activitySummaries);
  const compact = yield* projectionStore.getThreadSnapshotWindow(threadId, {
    rowLimit: 50,
    activityMode: "summary-v1",
  });
  assert.equal(compact.activityMode, "summary-v1");
  assert.deepEqual(
    compact.projection.visibleTurnItems.map((row) => row.sourceItemId),
    [
      TurnItemId.make("turn-item:null-run-summary:user"),
      TurnItemId.make("turn-item:null-run-summary:cmd-1"),
      TurnItemId.make("turn-item:null-run-summary:cmd-2"),
    ],
  );
  assert.lengthOf(compact.activitySummaries ?? [], 1);
  const [group] = compact.activitySummaries ?? [];
  assert.equal(group?.groupStartItemId, "turn-item:null-run-summary:user");
  assert.isNull(group?.runId ?? null);
  assert.equal(group?.activityCount, 2);
  assert.equal(group?.stepCount, 2);
  assert.equal(group?.labelPreview, "bun test");
  assert.isNull(group?.intentPreview ?? null);
});

const nullRunActivityPaging = Effect.gen(function* () {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = yield* addNullRunActivityThread("null-run-paging");
  const groupStartItemId = TurnItemId.make("turn-item:null-run-paging:user");
  const summaryOnly = yield* projectionStore.getThreadActivityPage({
    threadId,
    groupStartItemId,
    summaryOnly: true,
  });
  assert.deepEqual(summaryOnly.items, []);
  assert.equal(summaryOnly.summary.activityCount, 2);
  assert.isFalse(summaryOnly.hasNext);
  const first = yield* projectionStore.getThreadActivityPage({
    threadId,
    groupStartItemId,
    limit: 2,
  });
  assert.deepEqual(
    first.items.map((row) => row.sourceItemId),
    [groupStartItemId, TurnItemId.make("turn-item:null-run-paging:cmd-1")],
  );
  assert.isFalse(first.hasPrevious);
  assert.isTrue(first.hasNext);
  assert.isNotNull(first.nextCursor);
  const second = yield* projectionStore.getThreadActivityPage({
    threadId,
    cursor: first.nextCursor!,
    limit: 2,
  });
  assert.deepEqual(
    second.items.map((row) => row.sourceItemId),
    [TurnItemId.make("turn-item:null-run-paging:cmd-2")],
  );
  assert.isTrue(second.hasPrevious);
  assert.isFalse(second.hasNext);
  assert.isNull(second.nextCursor);
});

// Many raw tool rows after one turn start: the summary window keeps only the newest activity rows.
const addManyToolRowsThread = Effect.fn("addManyToolRowsThread")(function* (
  suffix: string,
  count: number,
) {
  const threadId = yield* addNullRunActivityThread(suffix);
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  for (let index = 0; index < count; index += 1) {
    yield* projectionStore.apply({
      id: EventId.make(`event:${suffix}:tool-${index}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`turn-item:${suffix}:tool-${index}`),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1000 + index,
        status: "completed",
        title: `tool ${index}`,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "command_execution",
        input: `tool ${index}`,
      },
    });
  }
  return threadId;
});

const toolRowsSummaryWindow = Effect.gen(function* () {
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = yield* addManyToolRowsThread("tool-rows-summary", 100);
  const compact = yield* projectionStore.getThreadSnapshotWindow(threadId, {
    rowLimit: 75,
    activityMode: "summary-v1",
  });
  assert.equal(compact.projection.visibleTurnItems.length, 76);
  assert.equal(
    compact.projection.visibleTurnItems[0]?.sourceItemId,
    TurnItemId.make("turn-item:tool-rows-summary:user"),
  );
  assert.equal(
    compact.projection.visibleTurnItems.at(-1)?.sourceItemId,
    TurnItemId.make("turn-item:tool-rows-summary:tool-99"),
  );
  const [group] = compact.activitySummaries ?? [];
  assert.equal(group?.activityCount, 102);
});

it.effect("memory summary-v1 window caps raw activity rows at the row limit", () =>
  toolRowsSummaryWindow.pipe(Effect.provide(ProjectionStore.layerMemory)),
);

it.effect("memory summary-v1 window groups null-run activity and compacts rows", () =>
  nullRunActivitySummaryWindow.pipe(Effect.provide(ProjectionStore.layerMemory)),
);

it.effect("memory activity page pages a null-run group by cursor", () =>
  nullRunActivityPaging.pipe(Effect.provide(ProjectionStore.layerMemory)),
);

it.effect.each([
  ["memory", ProjectionStore.layerMemory],
  ["SQL", layerTest],
] as const)("%s summary-v1 omits handoff-only timestamps", ([, layer]) =>
  Effect.gen(function* () {
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* addHandoffOnlyActivityThread("handoff-only-summary");
    const compact = yield* projectionStore.getThreadSnapshotWindow(threadId, {
      rowLimit: 50,
      activityMode: "summary-v1",
    });
    assert.lengthOf(compact.activitySummaries ?? [], 1);
    const [summary] = compact.activitySummaries ?? [];
    assert.equal(summary?.activityCount, 0);
    assert.isNull(summary?.startedAt ?? null);
    assert.isNull(summary?.endedAt ?? null);
  }).pipe(Effect.provide(layer)),
);

it.effect.each([
  ["memory", ProjectionStore.layerMemory],
  ["SQL", layerTest],
] as const)("%s queue readiness skips held runs without bypassing active work", ([, layer]) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* addRolledBackRecoveryCandidate("held-queue");
    const { runs } = yield* store.getThreadProjection(threadId);
    const run = runs[0]!;
    const now = yield* DateTime.now;
    const held = { ...run, status: "queued" as const, queueHeld: true };
    yield* store.apply({
      id: EventId.make("held-queue:held"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: held,
    });
    assert.isFalse(yield* store.canStartQueuedRun(threadId));
    assert.deepEqual(yield* store.getHeldQueuedRuns(threadId), [held]);

    const wake = { ...run, id: RunId.make("held-queue:wake"), ordinal: 2 };
    for (const status of ["running", "queued", "completed"] as const) {
      yield* store.apply({
        id: EventId.make(`held-queue:wake:${status}`),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...wake, status },
      });
      assert.equal(yield* store.canStartQueuedRun(threadId), status === "queued");
    }
    assert.deepEqual((yield* store.getThreadProjection(threadId)).runs[0], held);
  }).pipe(Effect.provide(layer)),
);

it.layer(layerTest)("ProjectionStoreV2", (it) => {
  it.effect(
    "keeps restart-cancelled work through a stale run.updated",
    () => restartCancelledWorkSurvivesStaleRunUpdate,
  );
  it.effect("records restart-cancelled work without regressing a run that completed since", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* addRolledBackRecoveryCandidate("restart-cancelled-work");
      const run = (yield* store.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      // Recovery read the run as waiting; its checkpoint completed it before the commit.
      yield* store.apply({
        id: EventId.make("event:restart-cancelled-work:completed"),
        type: "run.updated",
        threadId,
        runId: run.id,
        providerInstanceId,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      });
      const work = [{ kind: "subagent" as const, label: "Background subagent test" }];
      yield* store.apply({
        id: EventId.make("event:restart-cancelled-work:recorded"),
        type: "run.background-work-cancelled",
        threadId,
        runId: run.id,
        providerInstanceId,
        occurredAt: now,
        payload: { runId: run.id, restartCancelledBackgroundWork: work },
      });
      const recorded = (yield* store.getThreadProjection(threadId)).runs[0];
      assert.equal(recorded?.status, "completed");
      assert.deepEqual(recorded?.restartCancelledBackgroundWork, work);
      const [recovery] = (yield* store.getThreadRecords(threadId, ["runs"], {
        runIds: [run.id],
      })).runs;
      assert.equal(recovery?.status, "completed");
      assert.deepEqual(recovery?.restartCancelledBackgroundWork, work);
    }),
  );
  it.effect(
    "loads a completed parent tool for recovery of an active provider-native subagent",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:recovery-parent-tool");
        const runId = RunId.make("run:recovery-parent-tool");
        const rootNodeId = NodeId.make("node:recovery-parent-tool");
        const childNodeId = NodeId.make("node:recovery-parent-tool:child");
        const parentItemId = TurnItemId.make("item:recovery-parent-tool");
        const childItemId = TurnItemId.make("item:recovery-parent-tool:child");
        const run = {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:recovery-parent-tool"),
          rootNodeId,
          activeAttemptId: null,
          status: "running" as const,
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        };

        yield* store.apply({
          id: EventId.make("event:recovery-parent-tool:thread"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project:recovery-parent-tool"),
            title: "Recovery parent tool",
            providerInstanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: {
              parentThreadId: null,
              relationshipToParent: null,
              rootThreadId: threadId,
            },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });
        yield* store.apply({
          id: EventId.make("event:recovery-parent-tool:run"),
          type: "run.created",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: run,
        });
        yield* store.apply({
          id: EventId.make("event:recovery-parent-tool:parent"),
          type: "turn-item.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: {
            id: parentItemId,
            type: "dynamic_tool",
            threadId,
            runId,
            nodeId: rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "eval",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            toolName: "eval",
            input: "await workpool",
          },
        });
        yield* store.apply({
          id: EventId.make("event:recovery-parent-tool:child"),
          type: "turn-item.updated",
          threadId,
          runId,
          nodeId: childNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: {
            id: childItemId,
            type: "subagent",
            threadId,
            runId,
            nodeId: childNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId,
            ordinal: 2,
            status: "running",
            title: "workpool child",
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            subagentId: childNodeId,
            origin: "provider_native",
            driver,
            providerInstanceId,
            childThreadId: null,
            prompt: "Complete the assigned work.",
            result: null,
          },
        });
        yield* store.apply({
          id: EventId.make("event:recovery-parent-tool:run-completed"),
          type: "run.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        });

        const projection = yield* store.getRuntimeRecoveryProjection(threadId);
        assert.deepEqual(
          projection.turnItems.map((item) => item.id),
          [parentItemId, childItemId],
        );
      }),
  );
  it.effect("limits turn-start history to the requested runs, including an empty selection", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* addRolledBackRecoveryCandidate("selected-turn-start-history");
      const runId = (yield* store.getThreadProjection(threadId)).runs[0]!.id;
      const history = yield* store.getTurnStartHistory(threadId);
      assert.isNotEmpty(history);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [runId]), history);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, []), []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [RunId.make("run:other")]), []);
    }),
  );
  it.effect("preserves stored provider usage when a terminal update omits it", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:provider-usage-reload");
      const providerThreadId = ProviderThreadId.make("provider-thread:provider-usage-reload");
      const providerTurnId = ProviderTurnId.make("provider-turn:provider-usage-reload");
      const nodeId = NodeId.make("node:provider-usage-reload");
      const initialUsage = {
        usedTokens: 12_000,
        maxTokens: 200_000,
        inputTokens: 11_000,
        outputTokens: 1_000,
        updatedAt: "2026-08-29T12:00:00.000Z",
      } as const;
      const replacementUsage = {
        usedTokens: 18_000,
        maxTokens: 200_000,
        inputTokens: 16_000,
        outputTokens: 2_000,
        updatedAt: "2026-08-29T12:00:01.000Z",
      } as const;

      yield* projectionStore.apply({
        id: EventId.make("event:provider-usage-reload:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:provider-usage-reload"),
          title: "Provider usage reload",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      const providerTurn = {
        id: providerTurnId,
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running" as const,
        startedAt: now,
        completedAt: null,
      };
      yield* projectionStore.apply({
        id: EventId.make("event:provider-usage-reload:running"),
        type: "provider-turn.updated",
        threadId,
        nodeId,
        driver,
        occurredAt: now,
        payload: { ...providerTurn, tokenUsage: initialUsage },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:provider-usage-reload:completed"),
        type: "provider-turn.updated",
        threadId,
        nodeId,
        driver,
        occurredAt: now,
        payload: { ...providerTurn, status: "completed", completedAt: now },
      });

      const reloaded = yield* projectionStore.getThreadProjection(threadId);
      assert.deepEqual(reloaded.providerTurns[0]?.tokenUsage, initialUsage);
      assert.strictEqual(reloaded.providerTurns[0]?.status, "completed");

      yield* projectionStore.apply({
        id: EventId.make("event:provider-usage-reload:replacement"),
        type: "provider-turn.updated",
        threadId,
        nodeId,
        driver,
        occurredAt: now,
        payload: {
          ...providerTurn,
          status: "completed",
          completedAt: now,
          tokenUsage: replacementUsage,
        },
      });

      const replaced = yield* projectionStore.getThreadProjection(threadId);
      assert.deepEqual(replaced.providerTurns[0]?.tokenUsage, replacementUsage);
    }),
  );

  it.effect("pages complete user turns through SQL regardless of tool count or payload size", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread:user-turn-pages");
      yield* projectionStore.apply({
        id: EventId.make("event:user-turn-pages:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:user-turn-pages"),
          title: "Bounded SQL history",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      const allIds: string[] = [];
      let lastToolPayload = "";
      for (let turn = 1; turn <= 55; turn += 1) {
        const rows = Array.from({ length: 102 }, (_, offset) => {
          const ordinal = (turn - 1) * 102 + offset + 1;
          const id = `item:user-turn-pages:${ordinal}`;
          allIds.push(id);
          const base = {
            id,
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal,
            status: "completed",
            title: null,
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
          };
          const item =
            offset < 2
              ? {
                  ...base,
                  type: "user_message",
                  createdBy: "user",
                  creationSource: "web",
                  messageId: `message:${id}`,
                  inputIntent: offset === 0 ? "turn_start" : "steer",
                  text: `Turn ${turn}`,
                  attachments: [],
                }
              : {
                  ...base,
                  type: "command_execution",
                  input: "command",
                  output: "x".repeat(2048),
                  exitCode: 0,
                };
          const payloadJson = encodeUnknownJsonString(item);
          if (offset >= 2) lastToolPayload = payloadJson;
          return {
            turn_item_id: id,
            thread_id: threadId,
            run_id: null,
            node_id: null,
            provider_thread_id: null,
            provider_turn_id: null,
            parent_item_id: null,
            ordinal,
            type: item.type,
            status: "completed",
            updated_at: nowIso,
            payload_json: payloadJson,
          };
        });
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert(rows)}`;
      }
      const statements: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (endTime, exit) => {
            end(endTime, exit);
            const query = span.attributes.get("db.query.text");
            if (typeof query === "string") statements.push(query);
          };
          return span;
        },
      });
      const initial = yield* Effect.acquireUseRelease(
        Effect.sync(() => vi.spyOn(JSON, "parse")),
        (parse) =>
          projectionStore
            .getThreadSnapshotWindow(threadId, { rowLimit: 77, userTurnLimit: 10 })
            .pipe(
              Effect.withTracer(tracer),
              Effect.tap(() =>
                Effect.sync(() => {
                  // Tool outputs must not be allocated again just to collect cohort IDs.
                  assert.lengthOf(
                    parse.mock.calls.filter(([input]) => input === lastToolPayload),
                    1,
                  );
                }),
              ),
            ),
        (parse) => Effect.sync(() => parse.mockRestore()),
      );
      const windowStatement = statements.find((statement) => statement.includes("turn_anchors"));
      assert.isDefined(windowStatement);
      const windowPlan = yield* sql.unsafe<{ readonly parent: number; readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${windowStatement}`,
      );
      const topLevel = windowPlan.filter((row) => row.parent === 0).map((row) => row.detail);
      assert.include(
        topLevel,
        "SEARCH item USING INDEX sqlite_autoindex_orchestration_v2_projection_turn_items_1 (turn_item_id=?)",
      );
      assert.notInclude(topLevel, "USE TEMP B-TREE FOR ORDER BY");
      const nodesStatement = statements.find((statement) =>
        statement.includes("WITH RECURSIVE retained"),
      );
      assert.isDefined(nodesStatement);
      const nodePlan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${nodesStatement}`,
      );
      assert.isTrue(
        nodePlan.some(({ detail }) =>
          detail.includes("orchestration_v2_projection_nodes_live_idx"),
        ),
        JSON.stringify(nodePlan),
      );
      assert.isFalse(
        nodePlan.some(({ detail }) => detail.startsWith("SCAN live")),
        JSON.stringify(nodePlan),
      );
      // Only the selected turn cohort and two lookahead anchors are decoded.
      assert.lengthOf(initial.projection.turnItems, 12 * 102);
      const bounded = buildBoundedThreadProjection({
        projection: initial.projection,
        snapshotSequence: 0,
      });
      assert.lengthOf(bounded.projection.visibleTurnItems, 10 * 102);
      assert.strictEqual(bounded.projection.visibleTurnItems[0]?.sourceItemId, allIds[45 * 102]);
      const loaded = bounded.projection.visibleTurnItems.map((row) => String(row.sourceItemId));
      let cursor = bounded.historyCursor;
      for (const turns of [40, 5]) {
        assert.isNotNull(cursor);
        const anchor = decodeThreadHistoryCursor(cursor!);
        const snapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
          rowLimit: 77,
          userTurnLimit: 40,
          anchorItemId: TurnItemId.make(anchor.si),
          anchorThreadId: ThreadId.make(anchor.st),
        });
        const page = selectHistoryPageFromCursor({
          items: snapshot.projection.visibleTurnItems,
          cursor: cursor!,
          snapshotSequence: 0,
        });
        assert.lengthOf(page.items, turns * 102);
        loaded.unshift(...page.items.map((row) => String(row.sourceItemId)));
        cursor = page.nextCursor;
      }
      assert.isNull(cursor);
      assert.deepEqual(loaded, allIds);
    }),
  );

  it.effect("keeps older turns reachable behind an oversized latest summary turn", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread:oversized-latest-turn");
      yield* projectionStore.apply({
        id: EventId.make("event:oversized-latest-turn:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:oversized-latest-turn"),
          title: "Oversized latest turn",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      // Turn 1 is a short exchange; turn 2 (ordinal 3) streams far more replies than the row limit.
      const ids = Array.from(
        { length: 203 },
        (_, index) => `item:oversized-latest-turn:${index + 1}`,
      );
      const rows = ids.map((id, index) => {
        const ordinal = index + 1;
        const base = {
          id,
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "completed",
          title: null,
          startedAt: nowIso,
          completedAt: nowIso,
          updatedAt: nowIso,
          messageId: `message:${id}`,
        };
        const item =
          ordinal === 1 || ordinal === 3
            ? {
                ...base,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                inputIntent: "turn_start",
                text: `Turn ${ordinal === 1 ? 1 : 2}`,
                attachments: [],
              }
            : { ...base, type: "assistant_message", text: `reply ${ordinal}`, streaming: false };
        return {
          turn_item_id: id,
          thread_id: threadId,
          run_id: null,
          node_id: null,
          provider_thread_id: null,
          provider_turn_id: null,
          parent_item_id: null,
          ordinal,
          type: item.type,
          status: "completed",
          updated_at: nowIso,
          payload_json: encodeUnknownJsonString(item),
        };
      });
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert(rows)}`;

      const initial = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: 77,
        userTurnLimit: 10,
        activityMode: "summary-v1",
      });
      const initialIds = initial.projection.visibleTurnItems.map((row) => String(row.sourceItemId));
      assert.notInclude(initialIds, ids[0]);
      assert.isTrue(initial.hasOlderTimelineRows);
      const bounded = buildBoundedThreadProjection({
        projection: initial.projection,
        snapshotSequence: 0,
        hasOlderTimelineRows: initial.hasOlderTimelineRows,
      });
      assert.isTrue(bounded.hasMoreHistory);

      const loaded = bounded.projection.visibleTurnItems.map((row) => String(row.sourceItemId));
      let cursor = bounded.historyCursor;
      for (let page = 0; cursor !== null && page < 5; page += 1) {
        const anchor = decodeThreadHistoryCursor(cursor);
        const snapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
          rowLimit: 77,
          userTurnLimit: 20,
          anchorItemId: TurnItemId.make(anchor.si),
          anchorThreadId: ThreadId.make(anchor.st),
        });
        const older = selectHistoryPageFromCursor({
          items: snapshot.projection.visibleTurnItems,
          cursor,
          snapshotSequence: 0,
        });
        loaded.unshift(...older.items.map((row) => String(row.sourceItemId)));
        cursor = older.nextCursor;
      }
      assert.isNull(cursor);
      assert.deepEqual(loaded.slice(0, 3), ids.slice(0, 3));
    }),
  );

  it.effect("pages local timeline windows without loading the full thread", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = yield* addNullRunActivityThread("local-timeline-page");
      const toolRows = Array.from({ length: 400 }, (_, index) => {
        const ordinal = 1000 + index;
        const id = `turn-item:local-timeline-page:tool-${index}`;
        return {
          turn_item_id: id,
          thread_id: threadId,
          run_id: null,
          node_id: null,
          provider_thread_id: null,
          provider_turn_id: null,
          parent_item_id: null,
          ordinal,
          type: "command_execution",
          status: "completed",
          updated_at: nowIso,
          payload_json: encodeUnknownJsonString({
            id,
            type: "command_execution",
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal,
            status: "completed",
            title: `tool ${index}`,
            input: `tool ${index}`,
            output: "ok",
            exitCode: 0,
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
          }),
        };
      });
      const messages = Array.from({ length: 4 }, (_, index) => {
        const ordinal = 2000 + index;
        const id = `turn-item:local-timeline-page:message-${index}`;
        const messageId = MessageId.make(`message:local-timeline-page:${index}`);
        return {
          turn_item_id: id,
          thread_id: threadId,
          run_id: null,
          node_id: null,
          provider_thread_id: null,
          provider_turn_id: null,
          parent_item_id: null,
          ordinal,
          type: "assistant_message",
          status: "completed",
          updated_at: nowIso,
          payload_json: encodeUnknownJsonString({
            id,
            type: "assistant_message",
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal,
            status: "completed",
            title: null,
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            messageId,
            text: `reply ${index}`,
            streaming: false,
          }),
        };
      });
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert([
        ...toolRows,
        ...messages,
      ])}`;

      const full = yield* projectionStore.getThreadSnapshot(threadId);
      const allRows = full.projection.visibleTurnItems;
      const expectedActivity = allRows
        .map((row, position) => ({ sourceItemId: String(row.sourceItemId), position }))
        .filter((row) => row.position > 350)
        .slice(0, 20);
      const expectedMessages = allRows
        .map((row, position) => ({
          sourceItemId: String(row.sourceItemId),
          position,
          item: row.item,
        }))
        .filter(
          (row) =>
            row.position > 400 &&
            ["user_message", "assistant_message", "proposed_plan"].includes(row.item.type),
        )
        .slice(0, 20)
        .map(({ sourceItemId, position }) => ({ sourceItemId, position }));
      const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      const observe: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          statements.push(statement.compile());
          return statement;
        });
      const activityPage = yield* projectionStore
        .getTimelinePage(threadId, { afterPosition: 350, limit: 20, view: "activity" })
        .pipe(Effect.provideService(Statement.CurrentTransformer, observe));
      const messagesPage = yield* projectionStore
        .getTimelinePage(threadId, { afterPosition: 400, limit: 20, view: "messages" })
        .pipe(Effect.provideService(Statement.CurrentTransformer, observe));
      assert.deepEqual(
        activityPage.items.map(({ sourceItemId, position }) => ({
          sourceItemId: String(sourceItemId),
          position,
        })),
        expectedActivity,
      );
      assert.deepEqual(
        messagesPage.items.map(({ sourceItemId, position }) => ({
          sourceItemId: String(sourceItemId),
          position,
        })),
        expectedMessages,
      );
      assert.strictEqual(activityPage.totalItems, allRows.length);
      assert.strictEqual(messagesPage.totalItems, allRows.length);
      assert.isTrue(activityPage.hasMore);
      assert.isFalse(messagesPage.hasMore);

      const itemReads = statements.filter(([query]) =>
        query.includes("orchestration_v2_projection_turn_items"),
      );
      assert.isNotEmpty(itemReads);
      assert.isTrue(
        itemReads.every(([query]) => {
          const normalized = query.toLowerCase().replace(/\s+/g, " ");
          return (
            normalized.includes("count(*)") ||
            normalized.includes("offset") ||
            normalized.includes("turn_item_id =") ||
            (normalized.includes("ordinal >=") && normalized.includes("ordinal <=")) ||
            (normalized.includes("item.ordinal >=") && normalized.includes("limit"))
          );
        }),
      );
      const indexOnlyReads = itemReads.filter(([query]) => /count\(\*\)|offset/i.test(query));
      assert.isNotEmpty(indexOnlyReads);
      for (const [query, parameters] of indexOnlyReads) {
        const plan = yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${query}`,
          parameters,
        );
        assert.isTrue(plan.some((row) => row.detail.includes("COVERING INDEX")));
      }
    }),
  );

  it.effect(
    "bounds completed nodes within one long run while preserving ancestry and live work",
    () =>
      Effect.gen(function* () {
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:bounded-node-history");
        yield* projectionStore.apply({
          id: EventId.make("event:bounded-node-history:thread"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project:bounded-node-history"),
            title: "Bounded SQL history",
            providerInstanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });
        const runId = RunId.make("run:bounded-node-history");
        const rootNodeId = NodeId.make("node:bounded-node-history:root");
        yield* projectionStore.apply({
          id: EventId.make("event:bounded-node-history:run"),
          type: "run.created",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make("message:bounded-node-history"),
            rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        });
        const parentNodeId = NodeId.make("node:bounded-node-history:parent");
        const liveNodeId = NodeId.make("node:bounded-node-history:live");
        for (let index = -3; index < 1000; index++) {
          const id =
            index === -3
              ? rootNodeId
              : index === -2
                ? parentNodeId
                : index === -1
                  ? liveNodeId
                  : NodeId.make(`node:bounded-node-history:${index}`);
          yield* projectionStore.apply({
            id: EventId.make(`event:bounded-node-history:node:${index}`),
            type: "node.updated",
            threadId,
            runId,
            nodeId: id,
            driver,
            occurredAt: now,
            payload: {
              id,
              threadId,
              runId,
              rootNodeId,
              parentNodeId: index === -3 ? null : index === -2 ? rootNodeId : parentNodeId,
              kind: index === -3 ? "root_turn" : "assistant_message",
              status: index === -1 ? "running" : "completed",
              countsForRun: index === -3,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt: now,
              completedAt: index === -1 ? null : now,
            },
          });
          if (index < 0) continue;
          yield* projectionStore.apply({
            id: EventId.make(`event:bounded-node-history:item:${index}`),
            type: "turn-item.updated",
            threadId,
            runId,
            nodeId: id,
            driver,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`item:bounded-node-history:${index}`),
              threadId,
              runId,
              nodeId: id,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: index,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "command_execution",
              input: `echo ${index}`,
              output: "ok",
              exitCode: 0,
            },
          });
        }
        const requestNodeId = NodeId.make("node:bounded-node-history:0");
        yield* projectionStore.apply({
          id: EventId.make("event:bounded-node-history:request"),
          type: "runtime-request.updated",
          threadId,
          runId,
          nodeId: requestNodeId,
          driver,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make("request:bounded-node-history"),
            nodeId: requestNodeId,
            providerTurnId: ProviderTurnId.make("provider-turn:bounded-node-history"),
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: {
              type: "live",
              providerSessionId: ProviderSessionId.make("session:bounded-node-history"),
            },
            createdAt: now,
            resolvedAt: null,
          },
        });
        const snapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, { rowLimit: 75 });
        assert.lengthOf(snapshot.projection.visibleTurnItems, 75);
        assert.lengthOf(snapshot.projection.nodes, 79);
        const retained = new Set(snapshot.projection.nodes.map((node) => node.id));
        assert.isTrue(retained.has(rootNodeId));
        assert.isTrue(retained.has(parentNodeId));
        assert.isTrue(retained.has(liveNodeId));
        assert.isTrue(retained.has(requestNodeId));
        assert.lengthOf(snapshot.projection.runtimeRequests, 1);
        assert.isFalse(retained.has(NodeId.make("node:bounded-node-history:1")));
        for (const row of snapshot.projection.visibleTurnItems)
          assert.isTrue(retained.has(row.item.nodeId!));
        const older = yield* projectionStore.getThreadSnapshotWindow(threadId, {
          rowLimit: 75,
          anchorItemId: TurnItemId.make("item:bounded-node-history:925"),
        });
        assert.lengthOf(older.projection.nodes, 79);
        assert.isTrue(
          older.projection.nodes.some(
            (node) => node.id === NodeId.make("node:bounded-node-history:851"),
          ),
        );
        const full = yield* projectionStore.getThreadSnapshot(threadId);
        assert.lengthOf(full.projection.nodes, 1003);
      }),
  );

  it.effect("reads a fixed SQL turn-item window for long histories and repeated clients", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread:bounded-sql-history");
      yield* projectionStore.apply({
        id: EventId.make("event:bounded-sql-history:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:bounded-sql-history"),
          title: "Bounded SQL history",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      for (let ordinal = 1; ordinal <= 1_000; ordinal += 1) {
        const id = `turn-item:bounded-sql-history:${ordinal}`;
        const runId = `run:bounded-sql-history:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status,
            requested_at, completed_at, payload_json
          ) VALUES (
            ${runId}, ${threadId}, ${ordinal}, 'codex', NULL, 'completed', ${nowIso}, ${nowIso},
            ${encodeUnknownJsonString({
              id: runId,
              threadId,
              ordinal,
              providerInstanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: `message:bounded-sql-history:${ordinal}`,
              rootNodeId: `node:bounded-sql-history:${ordinal}`,
              activeAttemptId: null,
              status: "completed",
              requestedAt: nowIso,
              startedAt: nowIso,
              completedAt: nowIso,
              checkpointId: null,
              contextHandoffId: null,
            })}
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${threadId}, ${runId}, NULL, NULL, NULL, NULL, ${ordinal},
            'command_execution', 'completed', ${nowIso},
            ${encodeUnknownJsonString({
              id,
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: `command ${ordinal}`,
              input: `echo ${ordinal}`,
              output: "ok",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "command_execution",
            })}
          )
        `;
      }

      const snapshots = yield* Effect.all(
        Array.from({ length: 4 }, () =>
          projectionStore.getThreadSnapshotWindow(threadId, { rowLimit: 76 }),
        ),
        { concurrency: 4 },
      );
      for (const snapshot of snapshots) {
        assert.lengthOf(snapshot.projection.turnItems, 76);
        assert.lengthOf(snapshot.projection.runs, 76);
        assert.lengthOf(snapshot.projection.visibleTurnItems, 76);
        assert.strictEqual(snapshot.projection.turnItems[0]?.ordinal, 925);
        assert.strictEqual(snapshot.projection.turnItems.at(-1)?.ordinal, 1_000);
      }
      const retainedRequestPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        WITH selected AS (
          SELECT run_id, type
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId}
          ORDER BY ordinal DESC, turn_item_id DESC
          LIMIT 77
        )
        SELECT request.payload_json
        FROM orchestration_v2_projection_turn_items AS request
        WHERE request.run_id IN (
            SELECT run_id FROM selected
            WHERE type = 'run_interrupt_result' AND run_id IS NOT NULL
          )
          AND request.type = 'run_interrupt_request'
      `;
      assert.isTrue(
        retainedRequestPlan.some((row) =>
          row.detail.includes("orchestration_v2_projection_turn_items_run_ordinal_idx"),
        ),
      );

      const older = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: 76,
        anchorItemId: TurnItemId.make("turn-item:bounded-sql-history:925"),
      });
      assert.lengthOf(older.projection.turnItems, 76);
      assert.lengthOf(older.projection.runs, 76);
      assert.strictEqual(older.projection.turnItems[0]?.ordinal, 850);
      assert.strictEqual(older.projection.turnItems.at(-1)?.ordinal, 925);

      // A single item reads back with its full output, scoped to its thread.
      const itemId = TurnItemId.make("turn-item:bounded-sql-history:925");
      const stored = yield* projectionStore.getTurnItem({ threadId, itemId });
      assert.strictEqual(stored?.type === "command_execution" ? stored.output : undefined, "ok");
      assert.isNull(
        yield* projectionStore.getTurnItem({ threadId: ThreadId.make("thread:other"), itemId }),
      );

      const sqlPageLimit = THREAD_HISTORY_PAGE_POLICY.maxItems + 2;
      const initialSnapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: sqlPageLimit,
      });
      const initialPage = buildBoundedThreadProjection({
        policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
        projection: initialSnapshot.projection,
        snapshotSequence: initialSnapshot.snapshotSequence,
      });
      const loadedIds = initialPage.projection.visibleTurnItems.map((row) =>
        String(row.sourceItemId),
      );
      let cursor = initialPage.historyCursor;
      let pageCount = 1;
      while (cursor !== null) {
        const anchorItemId = TurnItemId.make(decodeThreadHistoryCursor(cursor).si);
        const snapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
          rowLimit: sqlPageLimit,
          anchorItemId,
        });
        const page = selectHistoryPageFromCursor({
          policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
          items: snapshot.projection.visibleTurnItems,
          cursor,
          snapshotSequence: snapshot.snapshotSequence,
        });
        loadedIds.push(...page.items.map((row) => String(row.sourceItemId)));
        pageCount += 1;
        cursor = page.nextCursor;
      }

      assert.isAtLeast(pageCount, 4);
      assert.lengthOf(loadedIds, 1_000);
      assert.strictEqual(new Set(loadedIds).size, 1_000);
      assert.deepEqual(
        loadedIds.toSorted(
          (left, right) => Number(left.split(":").at(-1)) - Number(right.split(":").at(-1)),
        ),
        Array.from({ length: 1_000 }, (_, index) => `turn-item:bounded-sql-history:${index + 1}`),
      );

      const hiddenRunId = RunId.make("run:bounded-sql-history:hidden-suffix");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json
        ) VALUES (
          ${hiddenRunId}, ${threadId}, 1001, 'codex', NULL, 'rolled_back', ${nowIso}, ${nowIso},
          ${encodeUnknownJsonString({
            id: hiddenRunId,
            threadId,
            ordinal: 1001,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: "message:bounded-sql-history:hidden-suffix",
            rootNodeId: "node:bounded-sql-history:hidden-suffix",
            activeAttemptId: null,
            status: "rolled_back",
            requestedAt: nowIso,
            startedAt: nowIso,
            completedAt: nowIso,
            checkpointId: null,
            contextHandoffId: null,
          })}
        )
      `;
      for (let ordinal = 1_001; ordinal <= 1_100; ordinal += 1) {
        const id = `turn-item:bounded-sql-history:hidden:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${threadId}, ${hiddenRunId}, NULL, NULL, NULL, NULL, ${ordinal},
            'command_execution', 'completed', ${nowIso},
            ${encodeUnknownJsonString({
              id,
              threadId,
              runId: hiddenRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "rolled back",
              input: "echo hidden",
              output: "hidden",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "command_execution",
            })}
          )
        `;
      }

      const hiddenSuffixSnapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: sqlPageLimit,
      });
      const hiddenSuffixPage = buildBoundedThreadProjection({
        policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
        projection: hiddenSuffixSnapshot.projection,
        snapshotSequence: hiddenSuffixSnapshot.snapshotSequence,
      });
      assert.lengthOf(hiddenSuffixPage.projection.visibleTurnItems, 75);
      assert.strictEqual(hiddenSuffixPage.latestLocalTurnOrdinal, 1_100);
      assert.isTrue(hiddenSuffixPage.hasMoreHistory);
      assert.isFalse(
        hiddenSuffixPage.projection.visibleTurnItems.some((row) =>
          String(row.sourceItemId).includes(":hidden:"),
        ),
      );
      const hiddenSuffixCursor = hiddenSuffixPage.historyCursor;
      assert.isNotNull(hiddenSuffixCursor);
      const hiddenSuffixAnchor = TurnItemId.make(decodeThreadHistoryCursor(hiddenSuffixCursor!).si);
      const hiddenSuffixOlderSnapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: sqlPageLimit,
        anchorItemId: hiddenSuffixAnchor,
      });
      const hiddenSuffixOlderPage = selectHistoryPageFromCursor({
        policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
        items: hiddenSuffixOlderSnapshot.projection.visibleTurnItems,
        cursor: hiddenSuffixCursor!,
        snapshotSequence: hiddenSuffixOlderSnapshot.snapshotSequence,
      });
      assert.lengthOf(hiddenSuffixOlderPage.items, 75);
      assert.isTrue(hiddenSuffixOlderPage.hasMoreHistory);

      const cancelledRunId = RunId.make("run:bounded-sql-history:cancelled-suffix");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json
        ) VALUES (
          ${cancelledRunId}, ${threadId}, 1002, 'codex', NULL, 'cancelled', ${nowIso}, ${nowIso},
          ${encodeUnknownJsonString({
            id: cancelledRunId,
            threadId,
            ordinal: 1002,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: "message:bounded-sql-history:cancelled-suffix",
            rootNodeId: "node:bounded-sql-history:cancelled-suffix",
            activeAttemptId: null,
            status: "cancelled",
            requestedAt: nowIso,
            startedAt: nowIso,
            completedAt: nowIso,
            checkpointId: null,
            contextHandoffId: null,
          })}
        )
      `;
      for (let ordinal = 1_101; ordinal <= 1_200; ordinal += 1) {
        const id = `turn-item:bounded-sql-history:cancelled:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${threadId}, ${cancelledRunId}, NULL, NULL, NULL, NULL, ${ordinal},
            'user_message', 'completed', ${nowIso},
            ${encodeUnknownJsonString({
              createdBy: "user",
              creationSource: "web",
              id,
              threadId,
              runId: cancelledRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "cancelled queued message",
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "user_message",
              messageId: `message:bounded-sql-history:cancelled:${ordinal}`,
              inputIntent: "queued_turn",
              text: "cancelled",
              attachments: [],
            })}
          )
        `;
      }
      const runlessQueuedId = "turn-item:bounded-sql-history:runless-queued";
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          ${runlessQueuedId}, ${threadId}, NULL, NULL, NULL, NULL, NULL, 1201,
          'user_message', 'completed', ${nowIso},
          ${encodeUnknownJsonString({
            createdBy: "user",
            creationSource: "web",
            id: runlessQueuedId,
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1201,
            status: "completed",
            title: "runless queued message",
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            type: "user_message",
            messageId: "message:bounded-sql-history:runless-queued",
            inputIntent: "queued_turn",
            text: "still visible",
            attachments: [],
          })}
        )
      `;
      const laterCancelledId = "turn-item:bounded-sql-history:cancelled:1202";
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          ${laterCancelledId}, ${threadId}, ${cancelledRunId}, NULL, NULL, NULL, NULL, 1202,
          'user_message', 'completed', ${nowIso},
          ${encodeUnknownJsonString({
            createdBy: "user",
            creationSource: "web",
            id: laterCancelledId,
            threadId,
            runId: cancelledRunId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1202,
            status: "completed",
            title: "later cancelled queued message",
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            type: "user_message",
            messageId: "message:bounded-sql-history:cancelled:1202",
            inputIntent: "queued_turn",
            text: "cancelled",
            attachments: [],
          })}
        )
      `;
      const cancelledSuffixSnapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: sqlPageLimit,
      });
      const cancelledSuffixPage = buildBoundedThreadProjection({
        policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
        projection: cancelledSuffixSnapshot.projection,
        snapshotSequence: cancelledSuffixSnapshot.snapshotSequence,
      });
      assert.strictEqual(cancelledSuffixPage.latestLocalTurnOrdinal, 1_202);
      assert.lengthOf(cancelledSuffixPage.projection.visibleTurnItems, 75);
      assert.isFalse(
        cancelledSuffixPage.projection.visibleTurnItems.some((row) =>
          String(row.sourceItemId).includes(":cancelled:"),
        ),
      );
      assert.isTrue(
        cancelledSuffixPage.projection.visibleTurnItems.some(
          (row) => row.sourceItemId === runlessQueuedId,
        ),
      );

      const interruptRunId = RunId.make("run:bounded-sql-history:interrupt");
      const interruptNodeId = NodeId.make("node:bounded-sql-history:interrupt");
      const interruptRequestId = TurnItemId.make("turn-item:bounded-sql-history:interrupt-request");
      const interruptResultId = TurnItemId.make("turn-item:bounded-sql-history:interrupt-result");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json
        ) VALUES (
          ${interruptRunId}, ${threadId}, 1003, 'codex', 'provider-thread:interrupt', 'completed',
          ${nowIso}, ${nowIso},
          ${encodeUnknownJsonString({
            id: interruptRunId,
            threadId,
            ordinal: 1003,
            providerInstanceId,
            modelSelection,
            providerThreadId: "provider-thread:interrupt",
            userMessageId: "message:interrupt",
            rootNodeId: interruptNodeId,
            activeAttemptId: "attempt:bounded-sql-history:interrupt",
            status: "completed",
            requestedAt: nowIso,
            startedAt: nowIso,
            completedAt: nowIso,
            checkpointId: null,
            contextHandoffId: null,
          })}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_instance_id, provider_thread_id, provider_turn_id, status, payload_json
        ) VALUES (
          'attempt:bounded-sql-history:interrupt', ${threadId}, ${interruptRunId}, 1,
          ${interruptNodeId}, 'codex', ${providerInstanceId}, 'provider-thread:interrupt', NULL,
          'superseded',
          ${encodeUnknownJsonString({
            id: "attempt:bounded-sql-history:interrupt",
            runId: interruptRunId,
            attemptOrdinal: 1,
            rootNodeId: interruptNodeId,
            providerInstanceId,
            providerThreadId: "provider-thread:interrupt",
            providerTurnId: null,
            reason: "initial",
            status: "superseded",
            startedAt: nowIso,
            completedAt: nowIso,
          })}
        )
      `;
      const insertInterruptItem = (input: {
        id: TurnItemId;
        ordinal: number;
        type: "run_interrupt_request" | "run_interrupt_result";
      }) => sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          ${input.id}, ${threadId}, ${interruptRunId}, ${interruptNodeId}, NULL, NULL, NULL,
          ${input.ordinal}, ${input.type}, 'completed', ${nowIso},
          ${encodeUnknownJsonString({
            id: input.id,
            threadId,
            runId: interruptRunId,
            nodeId: interruptNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: input.ordinal,
            status: "completed",
            title: input.type,
            message: input.type === "run_interrupt_request" ? "Stopping" : "Stopped",
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            type: input.type,
          })}
        )
      `;
      yield* insertInterruptItem({
        id: interruptRequestId,
        ordinal: 1_201,
        type: "run_interrupt_request",
      });
      for (let ordinal = 1_202; ordinal <= 1_281; ordinal += 1) {
        const id = `turn-item:bounded-sql-history:interrupt-filler:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${threadId}, NULL, NULL, NULL, NULL, NULL, ${ordinal},
            'command_execution', 'completed', ${nowIso},
            ${encodeUnknownJsonString({
              id,
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "filler",
              input: "echo filler",
              output: "ok",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "command_execution",
            })}
          )
        `;
      }
      yield* insertInterruptItem({
        id: interruptResultId,
        ordinal: 1_282,
        type: "run_interrupt_result",
      });

      const interruptSnapshot = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: sqlPageLimit,
      });
      assert.isTrue(
        interruptSnapshot.projection.turnItems.some((item) => item.id === interruptRequestId),
      );
      assert.isTrue(
        interruptSnapshot.projection.visibleTurnItems.some(
          (row) => row.sourceItemId === interruptResultId,
        ),
      );

      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET payload_json = json_set(payload_json, '$.createdBy', 'agent')
        WHERE thread_id = ${threadId} AND type = 'user_message'
      `;
      const agentPromptId = TurnItemId.make("turn-item:bounded-sql-history:interrupt-filler:1281");
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET type = 'user_message',
          payload_json = json_set(payload_json,
            '$.type', 'user_message', '$.inputIntent', 'turn_start',
            '$.createdBy', 'agent', '$.creationSource', 'provider',
            '$.messageId', 'message:bounded-sql-history:agent-prompt',
            '$.text', 'Continue the child task', '$.attachments', json('[]'))
        WHERE turn_item_id = ${agentPromptId}
      `;
      const agentWindow = yield* projectionStore.getThreadSnapshotWindow(threadId, {
        rowLimit: sqlPageLimit,
        userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
      });
      assert.lengthOf(
        agentWindow.projection.visibleTurnItems.filter(
          (row) => row.item.type !== "run_interrupt_request",
        ),
        sqlPageLimit,
      );
      assert.isTrue(
        agentWindow.projection.visibleTurnItems.some((row) => row.sourceItemId === agentPromptId),
      );
    }),
  );

  it.effect("bounds long-turn summary snapshots with conversation and message indexes", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread:cold-long-turn");
      const finishedRunId = RunId.make("run:cold-long-turn:finished");
      const finishedRootNodeId = NodeId.make("node:cold-long-turn:finished-root");
      const todoNodeId = NodeId.make("node:cold-long-turn:finished-todo");
      const scopeId = CheckpointScopeId.make("scope:cold-long-turn:finished");
      const checkpointId = CheckpointId.make("checkpoint:cold-long-turn:finished");
      const checkpointRef = CheckpointRef.make("refs/t3/cold-long-turn/1");
      const currentRunId = RunId.make("run:cold-long-turn:current");
      const currentRootNodeId = NodeId.make("node:cold-long-turn:current-root");
      const userMessageId = MessageId.make("message:cold-long-turn:user");
      const liveMessageId = MessageId.make("message:cold-long-turn:live");

      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:cold-long-turn"),
          title: "Cold long turn",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:finished-run"),
        type: "run.created",
        threadId,
        runId: finishedRunId,
        nodeId: finishedRootNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: finishedRunId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:cold-long-turn:finished"),
          rootNodeId: finishedRootNodeId,
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId,
          contextHandoffId: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:current-run"),
        type: "run.created",
        threadId,
        runId: currentRunId,
        nodeId: currentRootNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: currentRunId,
          threadId,
          ordinal: 2,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId,
          rootNodeId: currentRootNodeId,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:stale-todo"),
        type: "node.updated",
        threadId,
        runId: finishedRunId,
        nodeId: todoNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: todoNodeId,
          threadId,
          runId: finishedRunId,
          rootNodeId: finishedRootNodeId,
          parentNodeId: finishedRootNodeId,
          kind: "todo_list",
          status: "running",
          countsForRun: false,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:stale-plan"),
        type: "plan.updated",
        threadId,
        runId: finishedRunId,
        nodeId: todoNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: PlanId.make("plan:cold-long-turn:stale"),
          threadId,
          runId: finishedRunId,
          nodeId: todoNodeId,
          status: "active",
          kind: "todo_list",
          steps: [],
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:checkpoint-scope"),
        type: "checkpoint-scope.created",
        threadId,
        occurredAt: now,
        payload: {
          id: scopeId,
          threadId,
          runId: finishedRunId,
          nodeId: finishedRootNodeId,
          parentScopeId: null,
          providerThreadId: null,
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/repo/worktree",
          createdAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:checkpoint"),
        type: "checkpoint.captured",
        threadId,
        occurredAt: now,
        payload: {
          id: checkpointId,
          threadId,
          scopeId,
          runId: finishedRunId,
          nodeId: finishedRootNodeId,
          parentCheckpointId: null,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          ref: checkpointRef,
          status: "ready",
          files: [],
          capturedAt: now,
        },
      });
      // Baseline materialization used to overwrite a run's root-scope row and
      // drop its run binding. The window must still load the visible run's row
      // and its rewind anchor by ordinal, and nothing older.
      const unboundCheckpoint = (ordinal: number): OrchestrationV2Checkpoint => ({
        id: CheckpointId.make(`checkpoint:cold-long-turn:unbound:${ordinal}`),
        threadId,
        scopeId,
        runId: null,
        nodeId: NodeId.make(`node:cold-long-turn:baseline:${ordinal}`),
        parentCheckpointId: null,
        ordinalWithinScope: ordinal,
        appRunOrdinal: null,
        ref: CheckpointRef.make(`refs/t3/cold-long-turn/baseline/${ordinal}`),
        status: "missing",
        files: [],
        capturedAt: now,
      });
      for (const ordinal of [0, 2]) {
        yield* projectionStore.apply({
          id: EventId.make(`event:cold-long-turn:unbound-checkpoint:${ordinal}`),
          type: "checkpoint.captured",
          threadId,
          occurredAt: now,
          payload: unboundCheckpoint(ordinal),
        });
      }
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:user-message"),
        type: "message.updated",
        threadId,
        runId: currentRunId,
        nodeId: currentRootNodeId,
        driver,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: userMessageId,
          threadId,
          runId: currentRunId,
          nodeId: currentRootNodeId,
          role: "user",
          text: "Run many commands",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:cold-long-turn:live-message"),
        type: "message.updated",
        threadId,
        runId: currentRunId,
        nodeId: currentRootNodeId,
        driver,
        occurredAt: now,
        payload: {
          createdBy: "agent",
          creationSource: "provider",
          id: liveMessageId,
          threadId,
          runId: currentRunId,
          nodeId: currentRootNodeId,
          role: "assistant",
          text: "Still working",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });

      const userItemId = TurnItemId.make("item:cold-long-turn:user");
      const items = [
        {
          turn_item_id: userItemId,
          thread_id: threadId,
          run_id: currentRunId,
          node_id: currentRootNodeId,
          provider_thread_id: null,
          provider_turn_id: null,
          parent_item_id: null,
          ordinal: 1,
          type: "user_message",
          status: "completed",
          updated_at: nowIso,
          payload_json: encodeUnknownJsonString({
            id: userItemId,
            type: "user_message",
            threadId,
            runId: currentRunId,
            nodeId: currentRootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            createdBy: "user",
            creationSource: "web",
            messageId: userMessageId,
            inputIntent: "turn_start",
            text: "Run many commands",
            attachments: [],
          }),
        },
        ...Array.from({ length: 1_000 }, (_, index) => {
          const ordinal = index + 2;
          const id = `item:cold-long-turn:command:${ordinal}`;
          return {
            turn_item_id: id,
            thread_id: threadId,
            run_id: currentRunId,
            node_id: currentRootNodeId,
            provider_thread_id: null,
            provider_turn_id: null,
            parent_item_id: null,
            ordinal,
            type: "command_execution",
            status: "completed",
            updated_at: nowIso,
            payload_json: encodeUnknownJsonString({
              id,
              type: "command_execution",
              threadId,
              runId: currentRunId,
              nodeId: currentRootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: `command ${ordinal}`,
              input: "command",
              output: "ok",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
            }),
          };
        }),
      ];
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert(items)}`;
      const unrelatedMessages = Array.from({ length: 1_000 }, (_, index) => ({
        message_id: `message:cold-long-turn:unrelated:${index}`,
        thread_id: threadId,
        run_id: null,
        node_id: null,
        role: "user",
        streaming: 0,
        created_at: nowIso,
        updated_at: nowIso,
        payload_json: "{}",
      }));
      yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert(unrelatedMessages)}`;

      const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      const observe: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          statements.push(statement.compile());
          return statement;
        });
      const snapshot = yield* projectionStore
        .getThreadSnapshotWindow(threadId, {
          rowLimit: THREAD_HISTORY_PAGE_POLICY.maxItems + 2,
          userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
          activityMode: "summary-v1",
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, observe));

      assert.lengthOf(snapshot.projection.turnItems, THREAD_HISTORY_PAGE_POLICY.maxItems + 3);
      assert.strictEqual(snapshot.projection.turnItems[0]?.id, userItemId);
      assert.strictEqual(snapshot.projection.turnItems[1]?.ordinal, 925);
      assert.strictEqual(snapshot.projection.turnItems.at(-1)?.ordinal, 1_001);
      assert.isEmpty(snapshot.projection.nodes);
      assert.isEmpty(snapshot.projection.plans);
      assert.deepEqual(
        snapshot.projection.checkpoints.map((checkpoint) => checkpoint.id),
        [checkpointId, unboundCheckpoint(2).id],
      );
      assert.deepEqual(
        snapshot.projection.messages.map((message) => String(message.id)).toSorted(),
        [String(userMessageId), String(liveMessageId)].toSorted(),
      );

      const turnWindow = statements.find(([query]) => query.includes("turn_anchors"));
      assert.isDefined(turnWindow);
      const turnPlan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${turnWindow![0]}`,
        turnWindow![1],
      );
      assert.isTrue(
        turnPlan.some((row) =>
          row.detail.includes("orchestration_v2_projection_turn_items_conversation_idx"),
        ),
        JSON.stringify(turnPlan),
      );
      const messageWindow = statements.find(
        ([query]) =>
          query.includes("FROM json_each(") &&
          query.includes("orchestration_v2_projection_messages AS message") &&
          query.includes("orchestration_v2_projection_runs AS run"),
      );
      assert.isDefined(messageWindow);
      const messagePlan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${messageWindow![0]}`,
        messageWindow![1],
      );
      assert.isTrue(
        messagePlan.some((row) => row.detail.includes("SEARCH message USING")),
        JSON.stringify(messagePlan),
      );
      assert.isFalse(
        messagePlan.some((row) => row.detail.includes("SCAN message")),
        JSON.stringify(messagePlan),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("scopes actionable provider state to the requested bounded thread", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:bounded-provider-scope");
      const targetThreadId = ThreadId.make("thread:bounded-provider-scope:target");
      const unrelatedThreadId = ThreadId.make("thread:bounded-provider-scope:unrelated");
      const makeThread = (threadId: ThreadId) => ({
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId,
        title: String(threadId),
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });
      for (const threadId of [targetThreadId, unrelatedThreadId]) {
        yield* projectionStore.apply({
          id: EventId.make(`event:bounded-provider-scope:thread:${threadId}`),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: makeThread(threadId),
        });
        const sessionId = ProviderSessionId.make(`provider-session:${threadId}`);
        const providerThreadId = ProviderThreadId.make(`provider-thread:${threadId}`);
        yield* projectionStore.apply({
          id: EventId.make(`event:bounded-provider-scope:session:${threadId}`),
          type: "provider-session.attached",
          threadId,
          driver,
          occurredAt: now,
          payload: {
            id: sessionId,
            driver,
            providerInstanceId,
            status: "running",
            cwd: "/workspace",
            model: modelSelection.model,
            capabilities: CodexProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make(`event:bounded-provider-scope:provider-thread:${threadId}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId,
            providerSessionId: sessionId,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        });
      }

      const snapshot = yield* projectionStore.getThreadSnapshotWindow(targetThreadId, {
        rowLimit: 10,
      });

      assert.deepEqual(
        snapshot.projection.providerSessions.map((session) => session.id),
        [ProviderSessionId.make(`provider-session:${targetThreadId}`)],
      );
      assert.deepEqual(
        snapshot.projection.providerThreads.map((thread) => thread.id),
        [ProviderThreadId.make(`provider-thread:${targetThreadId}`)],
      );
    }),
  );

  it.effect("projects root provider owners into the shell in first-use order", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:provider-history");
      const threadId = ThreadId.make("thread:provider-history");
      const claudeInstanceId = ProviderInstanceId.make("claude");
      const claudeDriver = ProviderDriverKind.make("claudeAgent");
      yield* projectionStore.apply({
        id: EventId.make("event:provider-history:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId,
          title: "Provider history",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      const providerThreads = [
        // The root Codex conversation, then a Claude subagent it delegated to
        // (owned by a node, so not a handoff), then the handoff target.
        { suffix: "codex", instanceId: providerInstanceId, ownerNodeId: null, seconds: 0 },
        {
          suffix: "claude-subagent",
          instanceId: claudeInstanceId,
          ownerNodeId: NodeId.make("node:provider-history"),
          seconds: 1,
        },
        { suffix: "claude", instanceId: claudeInstanceId, ownerNodeId: null, seconds: 2 },
        // A second Codex conversation after handing back: no duplicate entry.
        { suffix: "codex-again", instanceId: providerInstanceId, ownerNodeId: null, seconds: 3 },
        // A previous idle subagent is not part of the current dispatch projection.
        {
          suffix: "claude-idle-subagent-old",
          instanceId: claudeInstanceId,
          ownerNodeId: NodeId.make("node:provider-history:idle-old"),
          seconds: 3,
        },
        {
          suffix: "claude-idle-subagent",
          instanceId: claudeInstanceId,
          ownerNodeId: NodeId.make("node:provider-history:idle"),
          seconds: 4,
        },
      ] as const;
      for (const providerThread of providerThreads) {
        const createdAt = DateTime.add(now, { seconds: providerThread.seconds });
        yield* projectionStore.apply({
          id: EventId.make(`event:provider-history:${providerThread.suffix}`),
          type: "provider-thread.updated",
          threadId,
          driver: providerThread.instanceId === claudeInstanceId ? claudeDriver : driver,
          occurredAt: createdAt,
          payload: {
            id: ProviderThreadId.make(`provider-thread:provider-history:${providerThread.suffix}`),
            driver: providerThread.instanceId === claudeInstanceId ? claudeDriver : driver,
            providerInstanceId: providerThread.instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: providerThread.ownerNodeId,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt,
            updatedAt: createdAt,
          },
        });
      }

      const shell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.deepEqual(shell?.providerInstanceHistory, [providerInstanceId, claudeInstanceId]);
      const activeRunId = RunId.make("run:provider-history:active");
      const activeRootNodeId = NodeId.make("node:provider-history:active");
      const activeProviderThreadId = ProviderThreadId.make(
        "provider-thread:provider-history:claude-subagent",
      );
      yield* projectionStore.apply({
        id: EventId.make("event:provider-history:active-run"),
        type: "run.created",
        threadId,
        runId: activeRunId,
        nodeId: activeRootNodeId,
        driver: claudeDriver,
        providerInstanceId: claudeInstanceId,
        occurredAt: now,
        payload: {
          id: activeRunId,
          threadId,
          ordinal: 1,
          providerInstanceId: claudeInstanceId,
          modelSelection: { ...modelSelection, instanceId: claudeInstanceId },
          providerThreadId: activeProviderThreadId,
          userMessageId: MessageId.make("message:provider-history:active"),
          rootNodeId: activeRootNodeId,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      const dispatchRecords = yield* projectionStore.getThreadRecords(
        threadId,
        ["providerThreads"],
        { dispatchProviderThreadsOnly: true },
      );
      assert.deepEqual(
        dispatchRecords.providerThreads
          .map(({ id, ownerNodeId }) => ({ id, ownerNodeId }))
          .toSorted((left, right) => left.id.localeCompare(right.id)),
        [
          {
            id: ProviderThreadId.make("provider-thread:provider-history:claude"),
            ownerNodeId: null,
          },
          {
            id: activeProviderThreadId,
            ownerNodeId: NodeId.make("node:provider-history"),
          },
          {
            id: ProviderThreadId.make("provider-thread:provider-history:claude-idle-subagent"),
            ownerNodeId: NodeId.make("node:provider-history:idle"),
          },
          {
            id: ProviderThreadId.make("provider-thread:provider-history:codex"),
            ownerNodeId: null,
          },
          {
            id: ProviderThreadId.make("provider-thread:provider-history:codex-again"),
            ownerNodeId: null,
          },
        ].toSorted((left, right) => left.id.localeCompare(right.id)),
      );
    }),
  );
  it.effect("projects handoff and linked-environment provenance into both shell reads", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:linked-shell");
      const environmentId = EnvironmentId.make("environment:linked-shell");
      const parentThreadId = ThreadId.make("thread:linked-shell-parent");
      const projectId = ProjectId.make("project:linked-shell");
      const thread = {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId,
        title: "Linked shell",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        historyOrigin: "v1_import",
        linkOrigin: { sessionId: "session:linked-shell", label: "Linked environment" },
        delegatedFrom: {
          environmentId,
          threadId: parentThreadId,
          title: "Parent thread",
        },
        handoff: {
          state: "pending",
          handoffId: "handoff:linked-shell",
          environmentId,
          label: "Linked environment",
          projectId,
          continuationPrompt: "Continue the thread",
        },
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      } satisfies OrchestrationV2AppThread;

      yield* store.apply({
        id: EventId.make("event:linked-shell:created"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      });

      const assertShellMetadata = (handoff: OrchestrationV2AppThread["handoff"]) =>
        Effect.gen(function* () {
          const projection = yield* store.getThreadProjection(threadId);
          const sqlShell = (yield* store.getShellSnapshot()).threads.find(
            (shell) => shell.id === threadId,
          );
          const shells = [ProjectionStore.threadShellFromProjection(projection), sqlShell];
          for (const shell of shells) {
            assert.isDefined(shell);
            assert.deepEqual(shell.linkOrigin, thread.linkOrigin);
            assert.deepEqual(shell.delegatedFrom, thread.delegatedFrom);
            assert.equal(shell.historyOrigin, "v1_import");
            assert.deepEqual(shell.handoff, handoff);
          }
        });

      yield* assertShellMetadata(thread.handoff);
      const activeEntry = (yield* store.listActiveShellIndex()).find(
        (entry) => entry.id === threadId,
      );
      assert.deepEqual(activeEntry?.delegatedFrom, thread.delegatedFrom);

      const handoffStates = [
        {
          state: "departing",
          handoffId: "handoff:linked-shell",
          environmentId,
          label: "Linked environment",
          projectId,
          continuationPrompt: "Continue the thread",
        },
        {
          state: "departed",
          handoffId: "handoff:linked-shell",
          environmentId,
          label: "Linked environment",
          threadId: ThreadId.make("thread:linked-shell-destination"),
        },
        {
          state: "failed",
          handoffId: "handoff:linked-shell",
          environmentId,
          label: "Linked environment",
          lastError: "The destination did not accept the thread.",
        },
      ] satisfies ReadonlyArray<NonNullable<OrchestrationV2AppThread["handoff"]>>;
      for (const [index, handoff] of handoffStates.entries()) {
        const occurredAt = DateTime.add(now, { seconds: index + 1 });
        yield* store.apply({
          id: EventId.make(`event:linked-shell:handoff:${handoff.state}`),
          type: "thread.metadata-updated",
          threadId,
          occurredAt,
          payload: { ...thread, handoff, updatedAt: occurredAt },
        });
        yield* assertShellMetadata(handoff);
      }
    }),
  );

  it.effect("shows the native goal of the active provider thread on the shell", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:provider-goal");
      yield* projectionStore.apply({
        id: EventId.make("event:provider-goal:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:provider-goal"),
          title: "Provider goal",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      const applyProviderThread = (
        suffix: string,
        goal: OrchestrationV2ProviderThread["goal"],
        seconds: number,
      ) =>
        projectionStore.apply({
          id: EventId.make(`event:provider-goal:${suffix}:${seconds}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          occurredAt: DateTime.add(now, { seconds }),
          payload: {
            id: ProviderThreadId.make(`provider-thread:provider-goal:${suffix}`),
            driver,
            providerInstanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            goal,
            createdAt: now,
            updatedAt: DateTime.add(now, { seconds }),
          },
        });
      const shellGoal = Effect.map(
        projectionStore.getShellSnapshot(),
        (snapshot) => snapshot.threads.find((thread) => thread.id === threadId)?.goal,
      );
      const goal = { objective: "Ship it", status: "active" as const, tokensUsed: 10 };

      yield* applyProviderThread("first", goal, 0);
      assert.deepEqual(yield* shellGoal, goal);
      // A handoff moves the conversation; the previous provider's goal stays behind.
      yield* applyProviderThread("second", null, 1);
      assert.isNull(yield* shellGoal);
    }),
  );

  it.effect("does not treat visited or marked-unread state as thread activity", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const createdAt = yield* DateTime.now;
      const visitedOccurredAt = DateTime.add(createdAt, { seconds: 1 });
      const markedUnreadOccurredAt = DateTime.add(createdAt, { seconds: 2 });
      const threadId = ThreadId.make("thread:projection-read-state");
      const projectId = ProjectId.make("project:projection-read-state");
      const thread = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId,
        title: "Projection read state",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt,
        updatedAt: createdAt,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };

      yield* projectionStore.apply({
        id: EventId.make("event:projection-read-state:created"),
        type: "thread.created",
        threadId,
        occurredAt: createdAt,
        payload: thread,
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-read-state:visited"),
        type: "thread.visited",
        threadId,
        occurredAt: visitedOccurredAt,
        payload: { ...thread, lastVisitedAt: createdAt },
      });

      const visited = yield* projectionStore.getThreadProjection(threadId);
      assert.deepEqual(visited.thread.lastVisitedAt, createdAt);
      assert.deepEqual(visited.thread.updatedAt, createdAt);

      yield* projectionStore.apply({
        id: EventId.make("event:projection-read-state:marked-unread"),
        type: "thread.marked-unread",
        threadId,
        occurredAt: markedUnreadOccurredAt,
        payload: thread,
      });

      const markedUnread = yield* projectionStore.getThreadProjection(threadId);
      assert.isNull(markedUnread.thread.lastVisitedAt);
      assert.deepEqual(markedUnread.thread.updatedAt, createdAt);
    }),
  );

  it.effect("preserves delegated completion ownership across stale run and task updates", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const later = DateTime.add(now, { seconds: 1 });
      const threadId = ThreadId.make("thread:projection-delegated-completion");
      const projectId = ProjectId.make("project:projection-delegated-completion");
      const runId = RunId.make("run:projection-delegated-completion");
      const rootNodeId = NodeId.make("node:projection-delegated-completion-root");
      const taskId = NodeId.make("node:projection-delegated-completion-task");
      const thread = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId,
        title: "Delegated completion projection",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const run = {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:projection-delegated-completion"),
        rootNodeId,
        activeAttemptId: null,
        status: "running" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
        delegatedCompletion: {
          disposition: "stopped" as const,
          nextGeneration: 2,
          delivery: null,
        },
      };
      const task = {
        id: taskId,
        threadId,
        runId,
        parentNodeId: rootNodeId,
        origin: "app_owned" as const,
        createdBy: "agent" as const,
        driver,
        providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Inspect the stop barrier.",
        title: null,
        model: null,
        completionWake: "always" as const,
        completionDelivery: {
          state: "disposed" as const,
          observedByRunId: null,
        },
        status: "running" as const,
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };

      yield* projectionStore.apply({
        id: EventId.make("event:projection-delegated-completion:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-delegated-completion:run"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId,
        occurredAt: now,
        payload: run,
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-delegated-completion:task"),
        type: "subagent.updated",
        threadId,
        runId,
        nodeId: taskId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: task,
      });

      const { delegatedCompletion: _delegatedCompletion, ...staleRun } = run;
      const { completionDelivery: _completionDelivery, ...staleTask } = task;
      yield* projectionStore.apply({
        id: EventId.make("event:projection-delegated-completion:stale-run"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId,
        occurredAt: later,
        payload: { ...staleRun, status: "interrupted", completedAt: later },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-delegated-completion:stale-task"),
        type: "subagent.updated",
        threadId,
        runId,
        nodeId: taskId,
        driver,
        providerInstanceId,
        occurredAt: later,
        payload: {
          ...staleTask,
          status: "interrupted",
          completedAt: later,
          updatedAt: later,
        },
      });

      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.deepEqual(projection.runs[0]?.delegatedCompletion, run.delegatedCompletion);
      assert.deepEqual(projection.subagents[0]?.completionDelivery, task.completionDelivery);
    }),
  );

  it.effect("patches thread activity without reading the whole payload", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const createdAt = yield* DateTime.now;
      const runOccurredAt = DateTime.add(createdAt, { seconds: 5 });
      const threadId = ThreadId.make("thread:projection-activity-patch");
      const runId = RunId.make("run:projection-activity-patch");
      const rootNodeId = NodeId.make("node:projection-activity-patch");
      const thread = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId: ProjectId.make("project:projection-activity-patch"),
        title: "Projection activity patch",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: "feature/activity",
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt,
        updatedAt: createdAt,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: createdAt,
        deletedAt: null,
      };

      yield* projectionStore.apply({
        id: EventId.make("event:projection-activity-patch:created"),
        type: "thread.created",
        threadId,
        occurredAt: createdAt,
        payload: thread,
      });
      const created = (yield* projectionStore.getThreadProjection(threadId)).thread;

      const statements: Array<string> = [];
      const recordStatements: Statement.Transformer = (statement) => {
        statements.push(statement.compile()[0]);
        return Effect.succeed(statement);
      };
      yield* projectionStore
        .apply({
          id: EventId.make("event:projection-activity-patch:run-created"),
          type: "run.created",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: runOccurredAt,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make("message:projection-activity-patch"),
            rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: runOccurredAt,
            startedAt: runOccurredAt,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, recordStatements));
      assert.isEmpty(
        statements.filter(
          (statement) =>
            /^\s*SELECT/i.test(statement) &&
            statement.includes("orchestration_v2_projection_threads"),
        ),
      );

      const active = (yield* projectionStore.getThreadProjection(threadId)).thread;
      assert.deepEqual(active, { ...created, updatedAt: runOccurredAt });
    }),
  );

  it.effect("keeps activity work completion distinct from a newer queued latest run", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:projection-shell-interruptible");
      const projectId = ProjectId.make("project:projection-shell-interruptible");
      const runId = RunId.make("run:projection-shell-interruptible");
      const rootNodeId = NodeId.make("node:projection-shell-interruptible");
      const providerThreadId = ProviderThreadId.make(
        "provider-thread:projection-shell-interruptible",
      );
      const backgroundJobWaitSignal = {
        taskId: "omp:async:provider-turn",
        kind: "background_task" as const,
        description: "Background job",
      };
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [backgroundJobWaitSignal],
        createdAt: now,
        updatedAt: now,
      };
      const run = {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make("message:projection-shell-interruptible"),
        rootNodeId,
        activeAttemptId: null,
        status: "running" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };

      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId,
          title: "Interruptible shell run",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThreadId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:provider-thread"),
        type: "provider-thread.updated",
        threadId,
        driver,
        occurredAt: now,
        payload: providerThread,
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:running"),
        type: "run.created",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: run,
      });

      let shell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.equal(shell?.status, "running");
      assert.equal(shell?.activeRunId, runId);
      assert.equal(
        shell?.latestRunRequestedAt && DateTime.toEpochMillis(shell.latestRunRequestedAt),
        DateTime.toEpochMillis(now),
      );
      assert.equal(
        shell?.latestRunStartedAt && DateTime.toEpochMillis(shell.latestRunStartedAt),
        DateTime.toEpochMillis(now),
      );
      assert.isNull(shell?.latestRunCompletedAt);
      assert.deepEqual(shell?.pendingBackgroundTasks, [backgroundJobWaitSignal]);
      const activeProjection = yield* projectionStore.getThreadProjection(threadId);
      assert.deepEqual(
        ProjectionStore.threadShellFromProjection(activeProjection).pendingBackgroundTasks,
        [backgroundJobWaitSignal],
      );
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:provider-thread-cleared"),
        type: "provider-thread.updated",
        threadId,
        driver,
        occurredAt: now,
        payload: { ...providerThread, pendingBackgroundTasks: [] },
      });
      const clearedShell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.deepEqual(clearedShell?.pendingBackgroundTasks ?? [], []);
      const workCompletedAt = DateTime.add(now, { seconds: 5 });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:execution-ended"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: workCompletedAt,
        payload: { ...run, status: "running", workCompletedAt },
      });
      shell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.equal(shell?.status, "running");
      assert.equal(shell?.activeRunId, runId);
      assert.isNull(shell?.latestRunCompletedAt);
      assert.equal(
        shell?.latestRunWorkCompletedAt && DateTime.toEpochMillis(shell.latestRunWorkCompletedAt),
        DateTime.toEpochMillis(workCompletedAt),
      );

      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:waiting"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: { ...run, status: "waiting", workCompletedAt },
      });

      shell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.equal(shell?.status, "waiting");
      assert.isNull(shell?.activeRunId);
      const later = DateTime.add(now, { hours: 1 });
      for (const status of ["queued", "cancelled"] as const) {
        yield* projectionStore.apply({
          id: EventId.make(`event:clock:newer:${status}`),
          type: "run.updated",
          threadId,
          occurredAt: later,
          payload: {
            ...run,
            id: RunId.make("run:clock:newer"),
            ordinal: 2,
            status,
            requestedAt: later,
            startedAt: null,
            completedAt: status === "cancelled" ? later : null,
          },
        });
        for (const activityStatus of ["preparing", "running", "waiting", "completed"] as const) {
          yield* projectionStore.apply({
            id: EventId.make(`event:clock:${status}:${activityStatus}`),
            type: "run.updated",
            threadId,
            occurredAt: later,
            payload: {
              ...run,
              status: activityStatus,
              startedAt: activityStatus === "preparing" ? null : now,
              completedAt: activityStatus === "completed" ? later : null,
              ...(activityStatus === "running" || activityStatus === "waiting"
                ? { workCompletedAt }
                : {}),
            },
          });
          const projection = yield* projectionStore.getThreadProjection(threadId);
          const sqlShell = (yield* projectionStore.getShellSnapshot()).threads.find(
            (row) => row.id === threadId,
          )!;
          const memoryShell = ProjectionStore.threadShellFromProjection(projection);
          const expected = activityStatus === "completed" ? null : DateTime.toEpochMillis(now);
          const timestamp = (value: DateTime.Utc | null | undefined) =>
            value == null ? null : DateTime.toEpochMillis(value);
          assert.equal(timestamp(sqlShell.activityRunStartedAt), expected);
          assert.equal(timestamp(memoryShell.activityRunStartedAt), expected);
          const expectedWorkCompletedAt =
            activityStatus === "running" || activityStatus === "waiting" ? workCompletedAt : null;
          assert.equal(
            timestamp(sqlShell.activityRunWorkCompletedAt),
            timestamp(expectedWorkCompletedAt),
          );
          assert.equal(
            timestamp(memoryShell.activityRunWorkCompletedAt),
            timestamp(expectedWorkCompletedAt),
          );
          if (status === "queued" && activityStatus === "waiting") {
            assert.isNull(sqlShell.latestRunWorkCompletedAt);
          }
          assert.equal(sqlShell.latestRunId, "run:clock:newer");
        }
      }

      // A held queue waits for the user, so both shells present the run before
      // it rather than reporting queued work.
      yield* projectionStore.apply({
        id: EventId.make("event:clock:newer:held"),
        type: "run.updated",
        threadId,
        occurredAt: later,
        payload: {
          ...run,
          id: RunId.make("run:clock:newer"),
          ordinal: 2,
          status: "queued",
          queueHeld: true,
          requestedAt: later,
          startedAt: null,
          completedAt: null,
        },
      });
      const heldProjection = yield* projectionStore.getThreadProjection(threadId);
      const heldSqlShell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (row) => row.id === threadId,
      )!;
      for (const heldShell of [
        heldSqlShell,
        ProjectionStore.threadShellFromProjection(heldProjection),
      ]) {
        assert.equal(heldShell.latestRunId, runId);
        assert.equal(heldShell.status, "completed");
      }

      // With only held runs, nothing has executed: both shells read idle.
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:held-first"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: later,
        payload: { ...run, status: "queued", queueHeld: true, startedAt: null, completedAt: null },
      });
      const onlyHeldProjection = yield* projectionStore.getThreadProjection(threadId);
      const onlyHeldSqlShell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (row) => row.id === threadId,
      )!;
      for (const onlyHeldShell of [
        onlyHeldSqlShell,
        ProjectionStore.threadShellFromProjection(onlyHeldProjection),
      ]) {
        assert.isNull(onlyHeldShell.latestRunId);
        assert.equal(onlyHeldShell.status, "idle");
      }

      // A wake run counts from the start of the work it continues.
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-interruptible:wake"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: later,
        payload: {
          ...run,
          status: "running",
          requestedAt: later,
          startedAt: later,
          workStartedAt: now,
        },
      });
      const wakeProjection = yield* projectionStore.getThreadProjection(threadId);
      const wakeSqlShell = (yield* projectionStore.getShellSnapshot()).threads.find(
        (row) => row.id === threadId,
      )!;
      for (const wakeShell of [
        wakeSqlShell,
        ProjectionStore.threadShellFromProjection(wakeProjection),
      ]) {
        assert.equal(
          wakeShell.activityRunStartedAt && DateTime.toEpochMillis(wakeShell.activityRunStartedAt),
          DateTime.toEpochMillis(now),
        );
      }
    }),
  );

  it.effect("selects only threads with runtime state that needs recovery", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const settledThreadId = ThreadId.make("thread:recovery-candidates:settled");
      const runningThreadId = ThreadId.make("thread:recovery-candidates:running");
      const rolledBackThreadId = yield* addRolledBackRecoveryCandidate("recovery-candidates");
      const orphanedThreadId = yield* addOrphanedRecoveryCandidate("recovery-candidates");
      const projectId = ProjectId.make("project:recovery-candidates");
      const makeThread = (threadId: ThreadId) => ({
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId,
        title: "Recovery candidate",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });

      for (const threadId of [settledThreadId, runningThreadId]) {
        yield* projectionStore.apply({
          id: EventId.make(`event:recovery-candidates:${threadId}:created`),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: makeThread(threadId),
        });
      }

      const runId = RunId.make("run:recovery-candidates:running");
      const rootNodeId = NodeId.make("node:recovery-candidates:running");
      yield* projectionStore.apply({
        id: EventId.make("event:recovery-candidates:run-created"),
        type: "run.created",
        threadId: runningThreadId,
        runId,
        nodeId: rootNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId: runningThreadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:recovery-candidates:running"),
          rootNodeId,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });

      const recoveryThreadIds = yield* projectionStore.getRecoveryThreadIds("runtime");
      assert.include(recoveryThreadIds, runningThreadId);
      assert.include(recoveryThreadIds, orphanedThreadId);
      assert.notInclude(recoveryThreadIds, settledThreadId);
      assert.notInclude(recoveryThreadIds, rolledBackThreadId);
    }),
  );

  it.effect("projects only the latest failed root turn's limit into SQL and memory shells", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* addRolledBackRecoveryCandidate("limit-shell");
      const otherThreadId = yield* addRolledBackRecoveryCandidate("other-limit-shell");
      const original = (yield* store.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      const limitItem = {
        id: TurnItemId.make("limit-shell:error"),
        threadId,
        runId: original.id,
        nodeId: original.rootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "failed" as const,
        title: "Usage limit reached",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "error" as const,
        failure: {
          class: "usage_limit" as const,
          message: "Plan limit reached.",
          resetAt: "2099-01-01T00:00:00.000Z",
          code: "usageLimitExceeded",
          retryable: null,
        },
      };
      const applyRun = (status: typeof original.status, rootNodeId = original.rootNodeId) =>
        store.apply({
          id: EventId.make(`event:limit-shell:run:${status}:${rootNodeId}`),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...original, rootNodeId, status },
        });
      const assertSummary = Effect.fnUntraced(function* (
        lastError: string | null,
        lastErrorClass: string | null,
      ) {
        const projection = yield* store.getThreadProjection(threadId);
        const memoryShell = ProjectionStore.threadShellFromProjection(projection);
        const shells = yield* store.getShellSnapshot();
        const sqlShell = shells.threads.find((row) => row.id === threadId)!;
        for (const shell of [memoryShell, sqlShell]) {
          assert.equal(shell.lastError, lastError);
          assert.equal(shell.lastErrorClass, lastErrorClass);
          assert.equal(
            shell.usageLimitResetAt,
            lastErrorClass === "usage_limit" ? "2099-01-01T00:00:00.000Z" : null,
          );
        }
        assert.isNull(shells.threads.find((row) => row.id === otherThreadId)!.lastErrorClass);
        const candidates = yield* store.getLimitRecoveryCandidates({
          now,
          autoResume: true,
          snooze: false,
        });
        const candidate = candidates.find((row) => row.id === threadId);
        if (lastErrorClass === "usage_limit") {
          assert.deepEqual(candidate, {
            id: sqlShell.id,
            status: sqlShell.status,
            lastErrorClass: sqlShell.lastErrorClass,
            usageLimitResetAt: sqlShell.usageLimitResetAt,
            latestRunId: sqlShell.latestRunId,
            latestRunCompletedAt: sqlShell.latestRunCompletedAt,
            updatedAt: sqlShell.updatedAt,
            archivedAt: sqlShell.archivedAt,
            settledOverride: sqlShell.settledOverride,
            pendingRuntimeRequest: null,
            limitRecovery: sqlShell.limitRecovery,
            snoozedUntil: sqlShell.snoozedUntil,
          });
        } else assert.isUndefined(candidate);
        assert.isUndefined(candidates.find((row) => row.id === otherThreadId));
      });
      yield* store.apply({
        id: EventId.make("event:limit-shell:error"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: limitItem,
      });
      yield* applyRun("failed");
      yield* assertSummary("Plan limit reached.", "usage_limit");
      const queuedRunId = RunId.make("run:limit-shell:queued");
      yield* store.apply({
        id: EventId.make("event:limit-shell:queued"),
        type: "run.created",
        threadId,
        runId: queuedRunId,
        nodeId: NodeId.make("node:limit-shell:queued"),
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          ...original,
          id: queuedRunId,
          ordinal: original.ordinal + 1,
          rootNodeId: NodeId.make("node:limit-shell:queued"),
          userMessageId: MessageId.make("message:limit-shell:queued"),
          status: "queued",
          startedAt: null,
          completedAt: null,
        },
      });
      yield* assertSummary("Plan limit reached.", "usage_limit");
      const queuedProjection = yield* store.getThreadProjection(threadId);
      const queuedMemoryShell = ProjectionStore.threadShellFromProjection(queuedProjection);
      const queuedSqlShell = (yield* store.getShellSnapshot()).threads.find(
        (row) => row.id === threadId,
      )!;
      assert.equal(queuedMemoryShell.status, "failed");
      assert.equal(queuedMemoryShell.latestRunId, original.id);
      assert.equal(queuedSqlShell.status, "failed");
      assert.equal(queuedSqlShell.latestRunId, original.id);
      assert.equal(queuedProjection.runs.find((run) => run.id === queuedRunId)?.status, "queued");
      const cancelledRunId = RunId.make("run:limit-shell:cancelled-queued");
      yield* store.apply({
        id: EventId.make("event:limit-shell:cancelled-queued"),
        type: "run.created",
        threadId,
        runId: cancelledRunId,
        nodeId: NodeId.make("node:limit-shell:cancelled-queued"),
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          ...original,
          id: cancelledRunId,
          ordinal: original.ordinal + 2,
          rootNodeId: NodeId.make("node:limit-shell:cancelled-queued"),
          userMessageId: MessageId.make("message:limit-shell:cancelled-queued"),
          status: "cancelled",
          startedAt: null,
          completedAt: now,
        },
      });
      yield* store.apply({
        id: EventId.make("event:limit-shell:cancelled-queued-message"),
        type: "turn-item.updated",
        threadId,
        runId: cancelledRunId,
        nodeId: NodeId.make("node:limit-shell:cancelled-queued"),
        driver,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: TurnItemId.make("limit-shell:cancelled-queued-message"),
          threadId,
          runId: cancelledRunId,
          nodeId: NodeId.make("node:limit-shell:cancelled-queued"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId: MessageId.make("message:limit-shell:cancelled-queued"),
          inputIntent: "turn_start",
          text: "cancelled before the provider started",
          attachments: [],
        },
      });
      yield* assertSummary("Plan limit reached.", "usage_limit");
      // A restart continuation ran ahead of the held queue and ended before the
      // resumed failed run: the failure is still the latest executed run.
      const aheadRunId = RunId.make("run:limit-shell:ran-ahead");
      yield* store.apply({
        id: EventId.make("event:limit-shell:ran-ahead"),
        type: "run.created",
        threadId,
        runId: aheadRunId,
        nodeId: NodeId.make("node:limit-shell:ran-ahead"),
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          ...original,
          id: aheadRunId,
          ordinal: original.ordinal + 3,
          rootNodeId: NodeId.make("node:limit-shell:ran-ahead"),
          userMessageId: MessageId.make("message:limit-shell:ran-ahead"),
          status: "completed",
          startedAt: DateTime.subtract(now, { minutes: 10 }),
          completedAt: DateTime.subtract(now, { minutes: 5 }),
        },
      });
      yield* assertSummary("Plan limit reached.", "usage_limit");
      const sql = yield* SqlClient.SqlClient;
      // The rest of this case treats the failed run as the latest run.
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${aheadRunId}`;
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${queuedRunId}`;
      yield* assertSummary("Plan limit reached.", "usage_limit");
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${cancelledRunId}`;
      const [originalRow] = yield* sql<{
        payload_json: string;
      }>`SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
      for (const [field, value] of [
        ["archivedAt", DateTime.formatIso(now)],
        ["settledOverride", "settled"],
      ]) {
        yield* sql`UPDATE orchestration_v2_projection_threads
          SET payload_json = json_set(payload_json, ${`$.${field}`}, ${value})
          WHERE thread_id = ${threadId}`;
        assert.isUndefined(
          (yield* store.getLimitRecoveryCandidates({ now, autoResume: true, snooze: false })).find(
            (row) => row.id === threadId,
          ),
        );
        yield* sql`UPDATE orchestration_v2_projection_threads
          SET payload_json = ${originalRow!.payload_json} WHERE thread_id = ${threadId}`;
      }
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${DateTime.formatIso(now)} WHERE thread_id = ${threadId}`;
      assert.isUndefined(
        (yield* store.getLimitRecoveryCandidates({ now, autoResume: true, snooze: false })).find(
          (row) => row.id === threadId,
        ),
      );
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = NULL WHERE thread_id = ${threadId}`;
      const recoveryOptions = { now, autoResume: false, snooze: false };
      assert.isUndefined(
        (yield* store.getLimitRecoveryCandidates(recoveryOptions)).find(
          (row) => row.id === threadId,
        ),
      );
      const reset = DateTime.makeUnsafe(limitItem.failure.resetAt);
      const recovery = {
        runId: original.id,
        resetAt: limitItem.failure.resetAt,
        autoResume: true,
        requestId: CommandId.make("recovery:choice"),
      };
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.limitRecovery', json(${encodeUnknownJsonString(recovery)}))
        WHERE thread_id = ${threadId}`;
      // Armed future retries need no state decoding until they become due.
      assert.isUndefined(
        (yield* store.getLimitRecoveryCandidates({ ...recoveryOptions, autoResume: true })).find(
          (row) => row.id === threadId,
        ),
      );
      const due = (yield* store.getLimitRecoveryCandidates({
        ...recoveryOptions,
        now: reset,
      })).find((row) => row.id === threadId)!;
      assert.deepEqual(due.limitRecovery, recovery);
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests
        (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
        VALUES ('limit-shell:pending-request', ${threadId}, ${original.rootNodeId}, 'approval', 'pending', ${DateTime.formatIso(now)}, '{}')`;
      assert.isUndefined(
        (yield* store.getLimitRecoveryCandidates({ ...recoveryOptions, now: reset })).find(
          (row) => row.id === threadId,
        ),
      );
      yield* sql`DELETE FROM orchestration_v2_projection_runtime_requests WHERE runtime_request_id = 'limit-shell:pending-request'`;
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.snoozedUntil', ${DateTime.formatIso(DateTime.add(reset, { minutes: 1 }))})
        WHERE thread_id = ${threadId}`;
      assert.isUndefined(
        (yield* store.getLimitRecoveryCandidates({ ...recoveryOptions, now: reset })).find(
          (row) => row.id === threadId,
        ),
      );
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.snoozedUntil', NULL, '$.limitRecovery.autoResume', json('false'))
        WHERE thread_id = ${threadId}`;
      assert.isUndefined(
        (yield* store.getLimitRecoveryCandidates({
          ...recoveryOptions,
          now: reset,
          autoResume: true,
        })).find((row) => row.id === threadId),
      );
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${originalRow!.payload_json} WHERE thread_id = ${threadId}`;
      const session = {
        id: ProviderSessionId.make("session:limit-shell:shared"),
        driver,
        providerInstanceId,
        status: "ready" as const,
        cwd: "/workspace",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      for (const boundThreadId of [threadId, otherThreadId]) {
        yield* store.apply({
          id: EventId.make(`event:limit-shell:bind:${boundThreadId}`),
          type: "provider-session.attached",
          threadId: boundThreadId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: session,
        });
      }
      yield* assertSummary("Plan limit reached.", "usage_limit");
      yield* store.apply({
        id: EventId.make("event:limit-shell:session-failed"),
        type: "provider-session.updated",
        threadId,
        occurredAt: now,
        payload: { ...session, status: "error", lastError: "Provider process exited." },
      });
      yield* assertSummary("Provider process exited.", null);
      yield* store.apply({
        id: EventId.make("event:limit-shell:session-recovered"),
        type: "provider-session.updated",
        threadId,
        occurredAt: now,
        payload: session,
      });
      yield* assertSummary("Plan limit reached.", "usage_limit");
      // A failed child is visible in history but does not replace the root's reason.
      yield* store.apply({
        id: EventId.make("event:limit-shell:child-error"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...limitItem,
          id: TurnItemId.make("limit-shell:child-error"),
          nodeId: NodeId.make("child-node"),
          ordinal: 3,
          failure: { ...limitItem.failure, class: "provider_error", message: "Child failed." },
        },
      });
      yield* assertSummary("Plan limit reached.", "usage_limit");
      // A later ordinary root error replaces the limit classification.
      yield* store.apply({
        id: EventId.make("event:limit-shell:replacement"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...limitItem,
          id: TurnItemId.make("limit-shell:replacement"),
          ordinal: 4,
          failure: { ...limitItem.failure, class: "provider_error", message: "Provider failed." },
        },
      });
      yield* assertSummary("Provider failed.", "provider_error");
      for (const status of [
        "running",
        "completed",
        "interrupted",
        "cancelled",
        "rolled_back",
      ] as const) {
        yield* applyRun(status);
        yield* assertSummary(null, null);
      }
      // A new attempt's root cannot inherit an earlier attempt's limit.
      yield* applyRun("failed", NodeId.make("new-attempt-root"));
      yield* assertSummary(null, null);
    }),
  );

  it.effect("projects one shared provider session into multiple thread bindings", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:projection-shared-provider-session");
      const firstThreadId = ThreadId.make("thread:projection-shared-provider-session:first");
      const secondThreadId = ThreadId.make("thread:projection-shared-provider-session:second");
      const providerSessionId = ProviderSessionId.make(
        "provider-session:projection-shared-provider-session",
      );
      const makeThread = (threadId: ThreadId) => ({
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId,
        title: "Shared provider session",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });
      const session = {
        id: providerSessionId,
        driver,
        providerInstanceId,
        status: "error" as const,
        cwd: "/workspace",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: "provider process exited",
      };

      yield* projectionStore.apply({
        id: EventId.make("event:projection-shared-provider-session:first-thread"),
        type: "thread.created",
        threadId: firstThreadId,
        occurredAt: now,
        payload: makeThread(firstThreadId),
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-shared-provider-session:second-thread"),
        type: "thread.created",
        threadId: secondThreadId,
        occurredAt: now,
        payload: makeThread(secondThreadId),
      });
      for (const [threadId, suffix] of [
        [firstThreadId, "first"],
        [secondThreadId, "second"],
      ] as const) {
        yield* projectionStore.apply({
          id: EventId.make(`event:projection-shared-provider-session:${suffix}-binding`),
          type: "provider-session.attached",
          threadId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: session,
        });
      }

      assert.deepEqual(
        (yield* projectionStore.getThreadProjection(firstThreadId)).providerSessions.map(
          (value) => value.id,
        ),
        [providerSessionId],
      );
      assert.deepEqual(
        (yield* projectionStore.getThreadProjection(secondThreadId)).providerSessions.map(
          (value) => value.id,
        ),
        [providerSessionId],
      );
      assert.deepEqual(
        (yield* projectionStore.getShellSnapshot()).threads
          .filter((thread) => thread.id === firstThreadId || thread.id === secondThreadId)
          .map((thread) => ({
            id: thread.id,
            lastError: thread.lastError,
          })),
        [
          { id: firstThreadId, lastError: "provider process exited" },
          { id: secondThreadId, lastError: "provider process exited" },
        ],
      );

      yield* projectionStore.apply({
        id: EventId.make("event:projection-shared-provider-session:first-detached"),
        type: "provider-session.detached",
        threadId: firstThreadId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: { providerSessionId, detachedAt: now },
      });

      assert.lengthOf(
        (yield* projectionStore.getThreadProjection(firstThreadId)).providerSessions,
        0,
      );
      assert.lengthOf(
        (yield* projectionStore.getThreadProjection(secondThreadId)).providerSessions,
        1,
      );
    }),
  );

  it.effect(
    "reads checkpoint context without decoding transcript or checkpoint file payloads",
    () =>
      Effect.gen(function* () {
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:checkpoint-context");
        const runId = RunId.make("run:checkpoint-context");
        const nodeId = NodeId.make("node:checkpoint-context");
        const scopeId = CheckpointScopeId.make("scope:checkpoint-context");
        const checkpointId = CheckpointId.make("checkpoint:checkpoint-context");
        const ref = CheckpointRef.make("refs/t3/checkpoint-context/1");
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-context:thread"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project:checkpoint-context"),
            title: "Checkpoint context",
            providerInstanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: "feature",
            worktreePath: "/repo/worktree",
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-context:run"),
          type: "run.created",
          threadId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make("message:checkpoint-context"),
            rootNodeId: nodeId,
            activeAttemptId: null,
            status: "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId,
            contextHandoffId: null,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-context:scope"),
          type: "checkpoint-scope.created",
          threadId,
          occurredAt: now,
          payload: {
            id: scopeId,
            threadId,
            runId,
            nodeId,
            parentScopeId: null,
            providerThreadId: null,
            kind: "root_run",
            ordinalWithinParent: 0,
            advancesAppRunCount: true,
            cwd: "/repo/worktree",
            label: "Application",
            repositoryPath: "/repo",
            createdAt: now,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-context:checkpoint"),
          type: "checkpoint.captured",
          threadId,
          occurredAt: now,
          payload: {
            id: checkpointId,
            threadId,
            scopeId,
            runId,
            nodeId,
            parentCheckpointId: null,
            ordinalWithinScope: 1,
            appRunOrdinal: 1,
            ref,
            status: "ready",
            files: [],
            capturedAt: now,
          },
        });
        // Old transcript shapes must not make a metadata-only diff unreadable.
        yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          'turn-item:checkpoint-context:obsolete', ${threadId}, ${runId}, ${nodeId}, NULL, NULL,
          NULL, 1, 'assistant_message', 'completed', ${DateTime.formatIso(now)},
          ${encodeUnknownJsonString({ obsolete: "transcript shape" })}
        )
      `;
        assert.strictEqual(
          (yield* Effect.exit(projectionStore.getThreadProjection(threadId)))._tag,
          "Failure",
        );
        yield* sql`
        UPDATE orchestration_v2_projection_checkpoints
        SET payload_json = json_set(payload_json, '$.files', 'obsolete file summary')
        WHERE checkpoint_id = ${checkpointId}
      `;
        assert.deepEqual(yield* projectionStore.getCheckpointContext(threadId), {
          runs: [{ id: runId, ordinal: 1, status: "completed" }],
          checkpointScopes: [
            {
              id: scopeId,
              runId,
              kind: "root_run",
              cwd: "/repo/worktree",
              label: "Application",
              repositoryPath: "/repo",
            },
          ],
          checkpoints: [
            { scopeId, runId, ordinalWithinScope: 1, appRunOrdinal: 1, status: "ready", ref },
          ],
        });
        const missing = yield* projectionStore
          .getCheckpointContext(ThreadId.make("thread:checkpoint-context:missing"))
          .pipe(Effect.flip);
        assert.instanceOf(missing, ProjectionStore.ProjectionStoreThreadNotFoundError);
      }),
  );

  it.effect("selects the latest waiting secret only from active runs", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const suffix = "shell-pending-secret";
      const threadId = yield* addRolledBackRecoveryCandidate(suffix);
      const runId = RunId.make(`run:${suffix}:rolled-back`);
      const nodeId = NodeId.make(`node:${suffix}:rolled-back`);
      const now = yield* DateTime.now;
      const addSecret = (id: string, ordinal: number, status: "waiting" | "completed") =>
        projectionStore.apply({
          id: EventId.make(`event:${id}`),
          type: "turn-item.updated",
          threadId,
          runId,
          nodeId,
          driver,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(id),
            threadId,
            runId,
            nodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal,
            status,
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "secret_request",
            label: "Test credential",
            reason: "Test pending input",
            secretStatus: status === "waiting" ? "pending" : "saved",
          },
        });
      yield* addSecret("secret:a", 2, "waiting");
      yield* addSecret("secret:b", 3, "waiting");
      yield* addSecret("secret:c", 4, "completed");

      for (const status of [
        "preparing",
        "starting",
        "running",
        "waiting",
        "completed",
        "rolled_back",
      ]) {
        yield* sql`
          UPDATE orchestration_v2_projection_runs
          SET status = ${status}, payload_json = json_set(payload_json, '$.status', ${status})
          WHERE run_id = ${runId}
        `;
        const shell = yield* projectionStore.getShellSnapshot();
        const thread = shell.threads.find((candidate) => candidate.id === threadId);
        assert.isDefined(thread);
        assert.equal(
          thread?.pendingRuntimeRequest?.id ?? null,
          status === "completed" || status === "rolled_back" ? null : "secret:b",
        );
      }
    }),
  );

  it.effect("returns the active shell index and thread count", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const initialCount = yield* store.countThreads();
      const threadId = yield* addRolledBackRecoveryCandidate("active-shell-index");
      const [snapshot, index, count, scoped] = yield* Effect.all([
        store.getShellSnapshot({ location: "active" }),
        store.listActiveShellIndex(),
        store.countThreads(),
        store.getShellSnapshot({
          projectId: ProjectId.make("project:active-shell-index"),
          threadIds: [threadId],
        }),
      ]);

      assert.strictEqual(count, initialCount + 1);
      assert.deepEqual(
        index.map((thread) => thread.id),
        snapshot.threads.map((thread) => thread.id),
      );
      const shell = snapshot.threads.find((thread) => thread.id === threadId);
      const indexedThread = index.find((thread) => thread.id === threadId);
      assert.isDefined(shell);
      assert.isDefined(indexedThread);
      assert.strictEqual(indexedThread?.projectId, shell?.projectId);
      assert.deepEqual(indexedThread?.lineage, shell?.lineage);
      assert.strictEqual(indexedThread?.settledOverride, shell?.settledOverride);
      assert.strictEqual(indexedThread?.settledAt, shell?.settledAt);
      assert.strictEqual(indexedThread?.pinnedAt, shell?.pinnedAt);
      assert.strictEqual(indexedThread?.snoozedUntil, shell?.snoozedUntil);
      assert.strictEqual(typeof indexedThread?.mayBeLive, "boolean");
      assert.deepEqual(
        scoped.threads.map((thread) => thread.id),
        [threadId],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("filters settled subagents from command reads", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:settled-subagents");
      const settledRootNodeId = NodeId.make("node:settled-subagents:settled-root");
      const activeRootNodeId = NodeId.make("node:settled-subagents:active-root");
      const settledRun = {
        id: RunId.make("run:settled-subagents:settled"),
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:settled-subagents:settled"),
        rootNodeId: settledRootNodeId,
        activeAttemptId: null,
        status: "completed" as const,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      };
      const activeRun = {
        ...settledRun,
        id: RunId.make("run:settled-subagents:active"),
        ordinal: 2,
        userMessageId: MessageId.make("message:settled-subagents:active"),
        rootNodeId: activeRootNodeId,
        status: "running" as const,
        completedAt: null,
      };
      yield* store.apply({
        id: EventId.make("event:settled-subagents:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:settled-subagents"),
          title: "Settled subagents",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      for (const run of [settledRun, activeRun]) {
        yield* store.apply({
          id: EventId.make(`event:${run.id}:created`),
          type: "run.created",
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: run,
        });
      }

      const tasks = [
        ["delivered", settledRun, "completed", "delivered"],
        ["acknowledged", settledRun, "failed", "acknowledged"],
        ["disposed", settledRun, "cancelled", "disposed"],
        ["pending-delivery", settledRun, "completed", "pending"],
        ["claimed", settledRun, "completed", "claimed"],
        ["no-delivery", settledRun, "interrupted", null],
        ["running", settledRun, "running", null],
        ["active-run-delivered", activeRun, "completed", "delivered"],
      ] as const;
      for (const [index, [name, run, status, delivery]] of tasks.entries()) {
        const id = NodeId.make(`node:settled-subagents:${name}`);
        const taskStatus = status === "running" ? "running" : "completed";
        yield* store.apply({
          id: EventId.make(`event:settled-subagents:node:${name}`),
          type: "node.updated",
          threadId,
          runId: run.id,
          nodeId: id,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: {
            id,
            threadId,
            runId: run.id,
            parentNodeId: run.rootNodeId,
            rootNodeId: run.rootNodeId,
            kind: "subagent",
            status: taskStatus,
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: taskStatus === "running" ? null : now,
          },
        });
        yield* store.apply({
          id: EventId.make(`event:settled-subagents:item:${name}`),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          nodeId: id,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`item:settled-subagents:${name}`),
            type: "subagent",
            threadId,
            runId: run.id,
            nodeId: id,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 100 + index,
            status: taskStatus,
            title: name,
            startedAt: now,
            completedAt: taskStatus === "running" ? null : now,
            updatedAt: now,
            subagentId: id,
            origin: "app_owned",
            driver,
            providerInstanceId,
            childThreadId: null,
            prompt: "Do the work",
            result: null,
          },
        });
        yield* store.apply({
          id: EventId.make(`event:settled-subagents:${name}`),
          type: "subagent.updated",
          threadId,
          runId: run.id,
          nodeId: id,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: {
            id,
            threadId,
            runId: run.id,
            parentNodeId: run.rootNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Do the work",
            title: name,
            model: null,
            completionWake: "settled_only",
            ...(delivery === null
              ? {}
              : { completionDelivery: { state: delivery, observedByRunId: null } }),
            status,
            result: null,
            startedAt: now,
            completedAt: status === "running" ? null : now,
            updatedAt: now,
          },
        });
      }

      const subagentNames = (records: {
        readonly subagents: ReadonlyArray<{ readonly title: string | null }>;
      }) => records.subagents.map((subagent) => subagent.title ?? "").toSorted();
      assert.deepEqual(
        subagentNames(
          yield* store.getThreadRecords(threadId, ["subagents"], {
            omitSettledSubagents: true,
          }),
        ),
        ["active-run-delivered", "claimed", "no-delivery", "pending-delivery", "running"],
      );
      assert.deepEqual(
        subagentNames(yield* store.getThreadRecords(threadId, ["subagents"])),
        tasks.map(([name]) => name).toSorted(),
      );
      assert.deepEqual(
        subagentNames(
          yield* store.getThreadRecords(threadId, ["subagents"], {
            subagentRunIds: [activeRun.id],
          }),
        ),
        ["active-run-delivered"],
      );

      const deliveredId = NodeId.make("node:settled-subagents:delivered");
      const forTask = yield* store.getThreadRecords(threadId, ["subagents", "nodes", "turnItems"], {
        omitSettledSubagents: { except: [deliveredId] },
        nodeIds: [deliveredId],
        turnItemNodeIds: [deliveredId],
      });
      assert.deepEqual(subagentNames(forTask), [
        "active-run-delivered",
        "claimed",
        "delivered",
        "no-delivery",
        "pending-delivery",
        "running",
      ]);
      assert.deepEqual(
        forTask.nodes.map((node) => node.id),
        [deliveredId],
      );
      assert.deepEqual(
        forTask.turnItems.map((item) => (item.type === "subagent" ? item.title : null)),
        ["delivered"],
      );
      assert.strictEqual(yield* store.getSubagentCount(threadId), tasks.length);
    }),
  );

  // SQLite rejects statements binding more than 32,766 variables.
  it.effect("lists every thread in the shell snapshot past SQLite's bound variable limit", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const templateId = ThreadId.make("thread:many:00000");
      yield* store.apply({
        id: EventId.make(`event:${templateId}:created`),
        type: "thread.created",
        threadId: templateId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: templateId,
          projectId: ProjectId.make("project:many"),
          title: "Many",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: templateId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      const baselineActiveThreadCount = (yield* store.getShellSnapshot({ location: "active" }))
        .threads.length;
      const threadCount = 32_767;
      yield* sql`
        CREATE TEMP TABLE many_threads AS
        WITH RECURSIVE n(i) AS (
          SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${threadCount - 1}
        )
        SELECT t.*, n.i AS clone_index
        FROM orchestration_v2_projection_threads t, n
        WHERE t.thread_id = ${templateId}
      `;
      yield* sql`
        UPDATE many_threads SET
          thread_id = printf('thread:many:%05d', clone_index),
          payload_json = json_set(
            payload_json,
            '$.id', printf('thread:many:%05d', clone_index),
            '$.lineage.rootThreadId', printf('thread:many:%05d', clone_index)
          )
      `;
      yield* sql`ALTER TABLE many_threads DROP COLUMN clone_index`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads SELECT * FROM many_threads`;

      const [unscoped, active] = yield* Effect.all([
        store.getShellSnapshot(),
        store.getShellSnapshot({ location: "active" }),
      ]);
      const expectedThreadCount = baselineActiveThreadCount + threadCount - 1;
      assert.strictEqual(unscoped.threads.length, expectedThreadCount);
      assert.strictEqual(active.threads.length, expectedThreadCount);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("builds shell snapshots without decoding full turn item payloads", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread:projection-shell-stale-item");
      const projectId = ProjectId.make("project:projection-shell");

      yield* projectionStore.apply({
        id: EventId.make("event:projection-shell-thread-created"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId,
          title: "Projection shell",
          providerInstanceId,
          modelSelection: modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id,
          thread_id,
          run_id,
          node_id,
          provider_thread_id,
          provider_turn_id,
          parent_item_id,
          ordinal,
          type,
          status,
          updated_at,
          payload_json
        )
        VALUES (
          ${"turn-item:stale-user-message"},
          ${threadId},
          ${null},
          ${null},
          ${null},
          ${null},
          ${null},
          ${0},
          ${"user_message"},
          ${"completed"},
          ${nowIso},
          ${encodeUnknownJsonString({
            id: "turn-item:stale-user-message",
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "completed",
            title: null,
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            type: "user_message",
            messageId: "message:stale-user-message",
            text: "stale user message",
            attachments: [],
          })}
        )
      `;

      const shell = yield* projectionStore.getShellSnapshot();
      const fullProjectionExit = yield* Effect.exit(projectionStore.getThreadProjection(threadId));

      assert.deepEqual(
        shell.threads
          .filter((thread) => thread.id === threadId)
          .map((thread) => ({
            id: thread.id,
            itemCount: thread.itemCount,
            visibleItemCount: thread.visibleItemCount,
            status: thread.status,
          })),
        [
          {
            id: threadId,
            itemCount: 1,
            visibleItemCount: 1,
            status: "idle",
          },
        ],
      );
      assert.equal(fullProjectionExit._tag, "Failure");
    }),
  );

  it.effect("counts imported runless history inherited by fork shells", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:projection-imported-fork-shell");
      const sourceThreadId = ThreadId.make("thread:projection-imported-fork-shell:source");
      const targetThreadId = ThreadId.make("thread:projection-imported-fork-shell:target");
      const sourceRunId = RunId.make("run:projection-imported-fork-shell:source");
      const rootNodeId = NodeId.make("node:projection-imported-fork-shell:source");

      yield* projectionStore.apply({
        id: EventId.make("event:projection-imported-fork-shell:source-thread"),
        type: "thread.created",
        threadId: sourceThreadId,
        occurredAt: now,
        payload: {
          createdBy: "system",
          creationSource: "server",
          id: sourceThreadId,
          projectId,
          title: "Imported fork source",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          historyOrigin: "v1_import",
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: sourceThreadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-imported-fork-shell:target-thread"),
        type: "thread.created",
        threadId: targetThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: targetThreadId,
          projectId,
          title: "Imported fork target",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: sourceThreadId,
            relationshipToParent: "fork",
            rootThreadId: sourceThreadId,
          },
          forkedFrom: {
            type: "run",
            threadId: sourceThreadId,
            runId: sourceRunId,
          },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-imported-fork-shell:source-run"),
        type: "run.created",
        threadId: sourceThreadId,
        runId: sourceRunId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: sourceRunId,
          threadId: sourceThreadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:projection-imported-fork-shell:run"),
          rootNodeId,
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });

      const applyAssistantItem = (suffix: string, runId: RunId | null, ordinal: number) =>
        projectionStore.apply({
          id: EventId.make(`event:projection-imported-fork-shell:item:${suffix}`),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          ...(runId === null ? {} : { runId }),
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`turn-item:projection-imported-fork-shell:${suffix}`),
            threadId: sourceThreadId,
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
            type: "assistant_message",
            messageId: MessageId.make(`message:projection-imported-fork-shell:${suffix}`),
            text: suffix,
            streaming: false,
          },
        });

      yield* applyAssistantItem("imported-one", null, 1);
      yield* applyAssistantItem("imported-two", null, 2);
      yield* applyAssistantItem("native-run", sourceRunId, 3);

      const shell = yield* projectionStore.getShellSnapshot();
      const targetShell = shell.threads.find((thread) => thread.id === targetThreadId);
      const targetProjection = yield* projectionStore.getThreadProjection(targetThreadId);

      assert.isDefined(targetShell);
      assert.equal(targetShell.itemCount, 0);
      assert.equal(targetShell.visibleItemCount, 4);
      assert.equal(targetProjection.visibleTurnItems.length, 4);
    }),
  );

  it.effect("removes rolled back runs from the active visible projection", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:projection-rollback-prune");
      const projectId = ProjectId.make("project:projection-rollback-prune");
      const runId = RunId.make("run:projection-rollback-prune");
      const attemptId = RunAttemptId.make("attempt:projection-rollback-prune");
      const rootNodeId = NodeId.make("node:projection-rollback-prune:root");
      const assistantNodeId = NodeId.make("node:projection-rollback-prune:assistant");
      const providerThreadId = ProviderThreadId.make("provider-thread:projection-rollback-prune");
      const providerTurnId = ProviderTurnId.make("provider-turn:projection-rollback-prune");
      const userMessageId = MessageId.make("message:projection-rollback-prune:user");
      const assistantMessageId = MessageId.make("message:projection-rollback-prune:assistant");
      const userTurnItemId = TurnItemId.make("turn-item:projection-rollback-prune:user");
      const assistantTurnItemId = TurnItemId.make("turn-item:projection-rollback-prune:assistant");
      const backgroundTurnItemId = TurnItemId.make(
        "turn-item:projection-rollback-prune:background",
      );

      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:thread-created"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId,
          title: "Projection rollback prune",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThreadId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:provider-thread"),
        type: "provider-thread.updated",
        threadId,
        driver,
        occurredAt: now,
        payload: {
          id: providerThreadId,
          driver,
          providerInstanceId,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:run-created"),
        type: "run.created",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId,
          userMessageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:attempt-created"),
        type: "run-attempt.created",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:root-node"),
        type: "node.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: rootNodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "completed",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:assistant-node"),
        type: "node.updated",
        threadId,
        runId,
        nodeId: assistantNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: assistantNodeId,
          threadId,
          runId,
          parentNodeId: rootNodeId,
          rootNodeId,
          kind: "assistant_message",
          status: "completed",
          countsForRun: false,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:provider-turn"),
        type: "provider-turn.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId: rootNodeId,
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:user-message"),
        type: "message.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: userMessageId,
          threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: "rolled back user",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:assistant-message"),
        type: "message.updated",
        threadId,
        runId,
        nodeId: assistantNodeId,
        driver,
        occurredAt: now,
        payload: {
          createdBy: "agent",
          creationSource: "provider",
          id: assistantMessageId,
          threadId,
          runId,
          nodeId: assistantNodeId,
          role: "assistant",
          text: "rolled back assistant",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:user-item"),
        type: "turn-item.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: userTurnItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 100,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId: userMessageId,
          inputIntent: "turn_start",
          text: "rolled back user",
          attachments: [],
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:assistant-item"),
        type: "turn-item.updated",
        threadId,
        runId,
        nodeId: assistantNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: assistantTurnItemId,
          threadId,
          runId,
          nodeId: assistantNodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 101,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "assistant_message",
          messageId: assistantMessageId,
          text: "rolled back assistant",
          streaming: false,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:background-item"),
        type: "turn-item.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: backgroundTurnItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 300,
          status: "running",
          title: "rolled back background command",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input: "sleep 60",
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:run-rolled-back"),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId,
          userMessageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "rolled_back",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-rollback-prune:root-rolled-back"),
        type: "node.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: rootNodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "rolled_back",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: now,
        },
      });

      const projection = yield* projectionStore.getThreadProjection(threadId);

      assert.deepEqual(
        projection.runs.map((run) => run.status),
        ["rolled_back"],
      );
      assert.deepEqual(
        projection.nodes.map((node) => [node.id, node.status]),
        [
          [assistantNodeId, "completed"],
          [rootNodeId, "rolled_back"],
        ],
      );
      assert.lengthOf(projection.providerTurns, 1);
      assert.lengthOf(projection.messages, 2);
      assert.lengthOf(projection.turnItems, 3);
      assert.lengthOf(projection.visibleTurnItems, 0);

      // A rolled-back run's background item is abandoned, not pending. The
      // shell must not report it as Waiting, or the sidebar shows Waiting for
      // work nothing will ever finish.
      const shell = yield* projectionStore.getShellSnapshot();
      const rolledBackShellThread = shell.threads.find((entry) => entry.id === threadId);
      assert.isDefined(rolledBackShellThread);
      assert.isNull(rolledBackShellThread.latestVisibleMessage);
      assert.deepEqual(rolledBackShellThread?.pendingBackgroundTasks ?? [], []);
    }),
  );

  it.effect("keeps fork visible items stable after a source run is rolled back", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("project:projection-fork-source-rollback");
      const sourceThreadId = ThreadId.make("thread:projection-fork-source-rollback:source");
      const targetThreadId = ThreadId.make("thread:projection-fork-source-rollback:target");
      const sourceProviderThreadId = ProviderThreadId.make(
        "provider-thread:projection-fork-source-rollback:source",
      );
      const targetProviderThreadId = ProviderThreadId.make(
        "provider-thread:projection-fork-source-rollback:target",
      );
      const sourceRun1Id = RunId.make("run:projection-fork-source-rollback:source:1");
      const sourceRun2Id = RunId.make("run:projection-fork-source-rollback:source:2");
      const sourceRun3Id = RunId.make("run:projection-fork-source-rollback:source:3");
      const sourceRun1NodeId = NodeId.make("node:projection-fork-source-rollback:source:1");
      const sourceRun2NodeId = NodeId.make("node:projection-fork-source-rollback:source:2");
      const sourceRun3NodeId = NodeId.make("node:projection-fork-source-rollback:source:3");

      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:source-thread"),
        type: "thread.created",
        threadId: sourceThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: sourceThreadId,
          projectId,
          title: "Projection fork source rollback source",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: sourceProviderThreadId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: sourceThreadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:target-thread"),
        type: "thread.created",
        threadId: targetThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: targetThreadId,
          projectId,
          title: "Projection fork source rollback target",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: targetProviderThreadId,
          lineage: {
            parentThreadId: sourceThreadId,
            relationshipToParent: "fork",
            rootThreadId: sourceThreadId,
          },
          forkedFrom: {
            type: "run",
            threadId: sourceThreadId,
            runId: sourceRun2Id,
          },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      for (const [ordinal, runId, nodeId, promptText, responseText] of [
        [1, sourceRun1Id, sourceRun1NodeId, "source one", "one"],
        [2, sourceRun2Id, sourceRun2NodeId, "source two", "two"],
      ] as const) {
        yield* projectionStore.apply({
          id: EventId.make(`event:projection-fork-source-rollback:run-${ordinal}`),
          type: "run.created",
          threadId: sourceThreadId,
          runId,
          nodeId,
          driver,
          occurredAt: now,
          payload: {
            id: runId,
            threadId: sourceThreadId,
            ordinal,
            providerInstanceId,
            modelSelection,
            providerThreadId: sourceProviderThreadId,
            userMessageId: MessageId.make(
              `message:projection-fork-source-rollback:user:${ordinal}`,
            ),
            rootNodeId: nodeId,
            activeAttemptId: null,
            status: "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        });
        yield* projectionStore.apply({
          id: EventId.make(`event:projection-fork-source-rollback:user-item-${ordinal}`),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          runId,
          nodeId,
          driver,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: TurnItemId.make(`turn-item:projection-fork-source-rollback:user:${ordinal}`),
            threadId: sourceThreadId,
            runId,
            nodeId,
            providerThreadId: sourceProviderThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinal * 100,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId: MessageId.make(`message:projection-fork-source-rollback:user:${ordinal}`),
            inputIntent: "turn_start",
            text: promptText,
            attachments: [],
          },
        });
        yield* projectionStore.apply({
          id: EventId.make(`event:projection-fork-source-rollback:assistant-item-${ordinal}`),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          runId,
          nodeId,
          driver,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`turn-item:projection-fork-source-rollback:assistant:${ordinal}`),
            threadId: sourceThreadId,
            runId,
            nodeId,
            providerThreadId: sourceProviderThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinal * 100 + 1,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "assistant_message",
            messageId: MessageId.make(
              `message:projection-fork-source-rollback:assistant:${ordinal}`,
            ),
            text: responseText,
            streaming: false,
          },
        });
      }

      const targetBeforeRollback = yield* projectionStore.getThreadProjection(targetThreadId);
      assert.deepEqual(
        targetBeforeRollback.visibleTurnItems.map((row) => row.item.type),
        ["user_message", "assistant_message", "user_message", "assistant_message", "fork"],
      );

      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:run-2-rolled-back"),
        type: "run.updated",
        threadId: sourceThreadId,
        runId: sourceRun2Id,
        nodeId: sourceRun2NodeId,
        driver,
        occurredAt: now,
        payload: {
          id: sourceRun2Id,
          threadId: sourceThreadId,
          ordinal: 2,
          providerInstanceId,
          modelSelection,
          providerThreadId: sourceProviderThreadId,
          userMessageId: MessageId.make("message:projection-fork-source-rollback:user:2"),
          rootNodeId: sourceRun2NodeId,
          activeAttemptId: null,
          status: "rolled_back",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });

      const sourceMessages = (yield* projectionStore.getThreadRecords(sourceThreadId, ["messages"]))
        .messages;
      assert.deepEqual(
        sourceMessages,
        (yield* projectionStore.getThreadProjection(sourceThreadId)).messages,
      );
      const targetAfterRollback = yield* projectionStore.getThreadProjection(targetThreadId);
      // Both shell reads drop the rolled-back run from the source count, while
      // the fork keeps the prefix it inherited.
      const shellSnapshot = yield* projectionStore.getShellSnapshot();
      for (const shell of [
        yield* projectionStore.getThreadShell(sourceThreadId),
        shellSnapshot.threads.find((thread) => thread.id === sourceThreadId),
      ]) {
        assert.equal(shell?.itemCount, 2);
      }
      for (const shell of [
        yield* projectionStore.getThreadShell(targetThreadId),
        shellSnapshot.threads.find((thread) => thread.id === targetThreadId),
      ]) {
        assert.equal(shell?.visibleItemCount, targetAfterRollback.visibleTurnItems.length);
      }
      const forwardPage = yield* projectionStore.getTimelinePage(targetThreadId, {
        view: "activity",
        limit: 2,
      });
      assert.deepEqual(forwardPage.items, targetAfterRollback.visibleTurnItems.slice(0, 2));
      assert.equal(forwardPage.totalItems, targetAfterRollback.visibleTurnItems.length);
      assert.isTrue(forwardPage.hasMore);
      const followingPage = yield* projectionStore.getTimelinePage(targetThreadId, {
        view: "activity",
        limit: 10,
        afterPosition: 1,
      });
      assert.deepEqual(followingPage.items, targetAfterRollback.visibleTurnItems.slice(2));
      assert.isFalse(followingPage.hasMore);
      const newestPage = yield* projectionStore.getTimelinePage(targetThreadId, {
        view: "activity",
        limit: 2,
        beforePosition: Number.POSITIVE_INFINITY,
      });
      assert.deepEqual(newestPage.items, targetAfterRollback.visibleTurnItems.slice(-2));
      assert.isFalse(newestPage.hasMore);
      const earlierPage = yield* projectionStore.getTimelinePage(targetThreadId, {
        view: "activity",
        limit: 10,
        beforePosition: newestPage.items[0]!.position,
      });
      assert.deepEqual(earlierPage.items, targetAfterRollback.visibleTurnItems.slice(0, -2));
      assert.isTrue(earlierPage.hasMore);

      assert.deepEqual(
        targetAfterRollback.visibleTurnItems.map((row) => [
          row.visibility,
          row.item.type,
          row.item.type === "user_message" || row.item.type === "assistant_message"
            ? row.item.text
            : row.item.title,
        ]),
        [
          ["inherited", "user_message", "source one"],
          ["inherited", "assistant_message", "one"],
          ["inherited", "user_message", "source two"],
          ["inherited", "assistant_message", "two"],
          ["synthetic", "fork", "Forked from conversation"],
        ],
      );

      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:run-3"),
        type: "run.updated",
        threadId: sourceThreadId,
        runId: sourceRun3Id,
        nodeId: sourceRun3NodeId,
        driver,
        occurredAt: now,
        payload: {
          id: sourceRun3Id,
          threadId: sourceThreadId,
          ordinal: 4,
          providerInstanceId,
          modelSelection,
          providerThreadId: sourceProviderThreadId,
          userMessageId: MessageId.make("message:projection-fork-source-rollback:user:3"),
          rootNodeId: sourceRun3NodeId,
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      const nowIso = DateTime.formatIso(now);
      for (let index = 0; index < 300; index += 1) {
        const id = `turn-item:projection-fork-source-rollback:post-fork:${index}`;
        const ordinal = index < 10 ? 190 + index : 300 + index;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${sourceThreadId}, ${sourceRun3Id}, ${sourceRun3NodeId},
            ${sourceProviderThreadId}, NULL, NULL, ${ordinal}, 'command_execution',
            'completed', ${nowIso}, ${encodeUnknownJsonString({
              id,
              threadId: sourceThreadId,
              runId: sourceRun3Id,
              nodeId: sourceRun3NodeId,
              providerThreadId: sourceProviderThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "post fork",
              input: "echo later",
              output: "later",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "command_execution",
            })}
          )
        `;
      }

      const boundedFork = yield* projectionStore.getThreadSnapshotWindow(targetThreadId, {
        rowLimit: 2,
      });
      assert.lengthOf(boundedFork.projection.turnItems, 0);
      assert.deepEqual(
        boundedFork.projection.visibleTurnItems.map((row) => [row.visibility, row.item.type]),
        [
          ["inherited", "user_message"],
          ["inherited", "assistant_message"],
          ["synthetic", "fork"],
        ],
      );
      const parentPage = yield* projectionStore.getThreadSnapshotWindow(targetThreadId, {
        rowLimit: 2,
        anchorItemId: TurnItemId.make("turn-item:projection-fork-source-rollback:assistant:1"),
      });
      assert.deepEqual(
        parentPage.projection.visibleTurnItems.map((row) =>
          row.item.type === "user_message" || row.item.type === "assistant_message"
            ? row.item.text
            : row.item.type,
        ),
        ["source one", "one", "fork"],
      );

      const emptyBoundaryRunId = RunId.make(
        "run:projection-fork-source-rollback:source:empty-boundary",
      );
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:empty-boundary-run"),
        type: "run.updated",
        threadId: sourceThreadId,
        runId: emptyBoundaryRunId,
        nodeId: NodeId.make("node:projection-fork-source-rollback:source:empty-boundary"),
        driver,
        occurredAt: now,
        payload: {
          id: emptyBoundaryRunId,
          threadId: sourceThreadId,
          ordinal: 3,
          providerInstanceId,
          modelSelection,
          providerThreadId: sourceProviderThreadId,
          userMessageId: MessageId.make(
            "message:projection-fork-source-rollback:user:empty-boundary",
          ),
          rootNodeId: NodeId.make("node:projection-fork-source-rollback:source:empty-boundary"),
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.forkedFrom.runId', ${emptyBoundaryRunId})
        WHERE thread_id = ${targetThreadId}
      `;
      const emptyBoundaryFork = yield* projectionStore.getThreadSnapshotWindow(targetThreadId, {
        rowLimit: 2,
      });
      assert.deepEqual(
        emptyBoundaryFork.projection.visibleTurnItems.map((row) =>
          row.item.type === "user_message" || row.item.type === "assistant_message"
            ? row.item.text
            : row.item.type,
        ),
        ["source two", "two", "fork"],
      );
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.forkedFrom.runId', ${sourceRun2Id})
        WHERE thread_id = ${targetThreadId}
      `;

      const targetRunId = RunId.make("run:projection-fork-source-rollback:target:1");
      const targetNodeId = NodeId.make("node:projection-fork-source-rollback:target:1");
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:target-run"),
        type: "run.updated",
        threadId: targetThreadId,
        runId: targetRunId,
        nodeId: targetNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: targetRunId,
          threadId: targetThreadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: targetProviderThreadId,
          userMessageId: MessageId.make("message:projection-fork-source-rollback:target:1"),
          rootNodeId: targetNodeId,
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      for (let ordinal = 1; ordinal <= 102; ordinal += 1) {
        const id = `turn-item:projection-fork-source-rollback:target:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${targetThreadId}, ${targetRunId}, ${targetNodeId}, ${targetProviderThreadId},
            NULL, NULL, ${ordinal}, 'command_execution', 'completed', ${nowIso},
            ${encodeUnknownJsonString({
              id,
              threadId: targetThreadId,
              runId: targetRunId,
              nodeId: targetNodeId,
              providerThreadId: targetProviderThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: `target ${ordinal}`,
              input: `echo target ${ordinal}`,
              output: "target",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "command_execution",
            })}
          )
        `;
      }
      const nestedThreadId = ThreadId.make("thread:projection-fork-source-rollback:nested");
      for (const ordinal of [
        ...Array.from({ length: 99 }, (_, index) => index + 1),
        ...Array.from({ length: 99 }, (_, index) => index + 101),
      ]) {
        const runId = ordinal < 100 ? sourceRun1Id : sourceRun2Id;
        const id = `turn-item:projection-fork-source-rollback:lineage:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${sourceThreadId}, ${runId}, NULL, NULL, NULL, NULL, ${ordinal},
            'command_execution', 'completed', ${nowIso},
            ${encodeUnknownJsonString({
              id,
              threadId: sourceThreadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: `lineage ${ordinal}`,
              input: "echo lineage",
              output: "lineage",
              exitCode: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "command_execution",
            })}
          )
        `;
      }
      const inheritedSupersededNodeId = NodeId.make(
        "node:projection-fork-source-rollback:inherited-superseded",
      );
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_instance_id, provider_thread_id, provider_turn_id, status, payload_json
        ) VALUES (
          'attempt:projection-fork-source-rollback:inherited-superseded',
          ${sourceThreadId}, ${sourceRun2Id}, 2, ${inheritedSupersededNodeId}, 'codex',
          ${providerInstanceId}, ${sourceProviderThreadId}, NULL, 'superseded',
          ${encodeUnknownJsonString({
            id: "attempt:projection-fork-source-rollback:inherited-superseded",
            runId: sourceRun2Id,
            attemptOrdinal: 2,
            rootNodeId: inheritedSupersededNodeId,
            providerInstanceId,
            providerThreadId: sourceProviderThreadId,
            providerTurnId: null,
            reason: "retry",
            status: "superseded",
            startedAt: nowIso,
            completedAt: nowIso,
          })}
        )
      `;
      for (let ordinal = 201; ordinal <= 300; ordinal += 1) {
        const id = `turn-item:projection-fork-source-rollback:hidden-interrupt:${ordinal}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, ${sourceThreadId}, ${sourceRun2Id}, ${inheritedSupersededNodeId},
            ${sourceProviderThreadId}, NULL, NULL, ${ordinal}, 'run_interrupt_result',
            'completed', ${nowIso},
            ${encodeUnknownJsonString({
              id,
              threadId: sourceThreadId,
              runId: sourceRun2Id,
              nodeId: inheritedSupersededNodeId,
              providerThreadId: sourceProviderThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "Stopped",
              message: "Stopped",
              startedAt: nowIso,
              completedAt: nowIso,
              updatedAt: nowIso,
              type: "run_interrupt_result",
            })}
          )
        `;
      }
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:nested-thread"),
        type: "thread.created",
        threadId: nestedThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: nestedThreadId,
          projectId,
          title: "Nested bounded fork",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: targetThreadId,
            relationshipToParent: "fork",
            rootThreadId: sourceThreadId,
          },
          forkedFrom: { type: "run", threadId: targetThreadId, runId: targetRunId },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      const boundedNested = yield* projectionStore.getThreadSnapshotWindow(nestedThreadId, {
        rowLimit: 2,
      });
      assert.deepEqual(
        boundedNested.projection.visibleTurnItems.map((row) => row.item.type),
        [
          "user_message",
          "assistant_message",
          "fork",
          "command_execution",
          "command_execution",
          "fork",
        ],
      );

      const nestedInitial = buildBoundedThreadProjection({
        policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
        projection: yield* projectionStore
          .getThreadSnapshotWindow(nestedThreadId, {
            rowLimit: THREAD_HISTORY_PAGE_POLICY.maxItems + 2,
          })
          .pipe(Effect.map((snapshot) => snapshot.projection)),
        snapshotSequence: 1,
      });
      const expectedNestedIds = (yield* projectionStore.getThreadProjection(
        nestedThreadId,
      )).visibleTurnItems.map((row) => String(row.sourceItemId));
      const nestedIds = nestedInitial.projection.visibleTurnItems.map((row) =>
        String(row.sourceItemId),
      );
      let nestedCursor = nestedInitial.historyCursor;
      let nestedPages = 1;
      while (nestedCursor !== null) {
        const decoded = decodeThreadHistoryCursor(nestedCursor);
        const snapshot = yield* projectionStore.getThreadSnapshotWindow(nestedThreadId, {
          rowLimit: THREAD_HISTORY_PAGE_POLICY.maxItems + 2,
          anchorItemId: TurnItemId.make(decoded.si),
          anchorThreadId: ThreadId.make(decoded.st),
        });
        const page = selectHistoryPageFromCursor({
          policy: { ...THREAD_HISTORY_PAGE_POLICY, maxUserTurns: undefined },
          items: snapshot.projection.visibleTurnItems,
          cursor: nestedCursor,
          snapshotSequence: snapshot.snapshotSequence,
        });
        nestedIds.unshift(...page.items.map((row) => String(row.sourceItemId)));
        nestedCursor = page.nextCursor;
        nestedPages += 1;
      }
      assert.isAtLeast(nestedPages, 3);
      assert.lengthOf(nestedIds, expectedNestedIds.length);
      assert.deepEqual(nestedIds, expectedNestedIds);

      const nestedTurnWindow = yield* projectionStore.getThreadSnapshotWindow(nestedThreadId, {
        rowLimit: 77,
        userTurnLimit: 10,
      });
      const nestedTurnPage = buildBoundedThreadProjection({
        projection: nestedTurnWindow.projection,
        snapshotSequence: 1,
      });
      const turnPagedIds = nestedTurnPage.projection.visibleTurnItems.map((row) =>
        String(row.sourceItemId),
      );
      let turnCursor = nestedTurnPage.historyCursor;
      while (turnCursor !== null) {
        const anchor = decodeThreadHistoryCursor(turnCursor);
        const snapshot = yield* projectionStore.getThreadSnapshotWindow(nestedThreadId, {
          rowLimit: 77,
          userTurnLimit: 20,
          anchorItemId: TurnItemId.make(anchor.si),
          anchorThreadId: ThreadId.make(anchor.st),
        });
        const page = selectHistoryPageFromCursor({
          items: snapshot.projection.visibleTurnItems,
          cursor: turnCursor,
          snapshotSequence: 1,
        });
        turnPagedIds.unshift(...page.items.map((row) => String(row.sourceItemId)));
        turnCursor = page.nextCursor;
      }
      assert.deepEqual(turnPagedIds, expectedNestedIds);
      const fullNested = yield* projectionStore.getThreadProjection(nestedThreadId);
      const nestedForward = yield* projectionStore.getTimelinePage(nestedThreadId, {
        view: "activity",
        limit: expectedNestedIds.length + 1,
      });
      assert.deepEqual(nestedForward.items, fullNested.visibleTurnItems);
      const messagePage = yield* projectionStore.getTimelinePage(nestedThreadId, {
        view: "messages",
        limit: 2,
      });
      assert.deepEqual(
        messagePage.items,
        fullNested.visibleTurnItems
          .filter((row) =>
            ["user_message", "assistant_message", "proposed_plan"].includes(row.item.type),
          )
          .slice(0, 2),
      );

      const emptyMiddleThreadId = ThreadId.make(
        "thread:projection-fork-source-rollback:empty-middle",
      );
      const emptyMiddleRunId = RunId.make("run:projection-fork-source-rollback:empty-middle");
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:empty-middle-thread"),
        type: "thread.created",
        threadId: emptyMiddleThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: emptyMiddleThreadId,
          projectId,
          title: "Empty middle fork",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: sourceThreadId,
            relationshipToParent: "fork",
            rootThreadId: sourceThreadId,
          },
          forkedFrom: { type: "run", threadId: sourceThreadId, runId: sourceRun2Id },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:empty-middle-run"),
        type: "run.updated",
        threadId: emptyMiddleThreadId,
        runId: emptyMiddleRunId,
        nodeId: NodeId.make("node:projection-fork-source-rollback:empty-middle"),
        driver,
        occurredAt: now,
        payload: {
          id: emptyMiddleRunId,
          threadId: emptyMiddleThreadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:projection-fork-source-rollback:empty-middle"),
          rootNodeId: NodeId.make("node:projection-fork-source-rollback:empty-middle"),
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      const emptyLeafThreadId = ThreadId.make("thread:projection-fork-source-rollback:empty-leaf");
      yield* projectionStore.apply({
        id: EventId.make("event:projection-fork-source-rollback:empty-leaf-thread"),
        type: "thread.created",
        threadId: emptyLeafThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: emptyLeafThreadId,
          projectId,
          title: "Leaf after empty fork",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: emptyMiddleThreadId,
            relationshipToParent: "fork",
            rootThreadId: sourceThreadId,
          },
          forkedFrom: {
            type: "run",
            threadId: emptyMiddleThreadId,
            runId: emptyMiddleRunId,
          },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      const emptyMiddleSnapshot = yield* projectionStore.getThreadSnapshotWindow(
        emptyLeafThreadId,
        { rowLimit: 2 },
      );
      assert.deepEqual(
        emptyMiddleSnapshot.projection.visibleTurnItems.map((row) => [
          row.sourceThreadId,
          row.item.type,
        ]),
        [
          [sourceThreadId, "user_message"],
          [sourceThreadId, "assistant_message"],
          [sourceThreadId, "fork"],
          [emptyMiddleThreadId, "fork"],
        ],
      );

      yield* sql`
        DELETE FROM orchestration_v2_projection_turn_items
        WHERE run_id IN (${sourceRun1Id}, ${sourceRun2Id})
      `;
      const importedItemId = "turn-item:projection-fork-source-rollback:legacy-import";
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          ${importedItemId}, ${sourceThreadId}, NULL, NULL, NULL, NULL, NULL, 50,
          'assistant_message', 'completed', ${nowIso}, ${encodeUnknownJsonString({
            id: importedItemId,
            threadId: sourceThreadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 50,
            status: "completed",
            title: null,
            startedAt: nowIso,
            completedAt: nowIso,
            updatedAt: nowIso,
            type: "assistant_message",
            messageId: MessageId.make("message:projection-fork-source-rollback:legacy-import"),
            text: "legacy import before empty fork",
            streaming: false,
            historyOrigin: "v1_import",
          })}
        )
      `;
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.historyOrigin', 'v1_import')
        WHERE thread_id = ${sourceThreadId}
      `;
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.forkedFrom.runId', ${emptyBoundaryRunId})
        WHERE thread_id = ${targetThreadId}
      `;
      const importedEmptyBoundary = yield* projectionStore.getThreadSnapshotWindow(targetThreadId, {
        rowLimit: 2,
      });
      assert.deepEqual(
        importedEmptyBoundary.projection.visibleTurnItems.map((row) => [
          row.visibility,
          row.sourceThreadId,
          row.item.type === "assistant_message" ? row.item.text : row.item.type,
        ]),
        [
          ["inherited", sourceThreadId, "legacy import before empty fork"],
          ["synthetic", sourceThreadId, "fork"],
          ["local", targetThreadId, "command_execution"],
          ["local", targetThreadId, "command_execution"],
        ],
      );
    }),
  );

  it.effect("a pull request watch keeps a finished thread working until it ends", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:watched-pull-request");
      const runId = RunId.make("run:watched-pull-request");
      const at = DateTime.makeUnsafe("2026-10-05T12:00:00.000Z");
      const thread = {
        createdBy: "user" as const,
        creationSource: "web" as const,
        id: threadId,
        projectId: ProjectId.make("project:watched-pull-request"),
        title: "Babysit the PR",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      yield* store.apply({
        id: EventId.make("event:watched-pull-request:thread"),
        type: "thread.created",
        threadId,
        occurredAt: at,
        payload: thread,
      });
      yield* store.apply({
        id: EventId.make("event:watched-pull-request:run"),
        type: "run.created",
        threadId,
        runId,
        driver,
        providerInstanceId,
        occurredAt: at,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make("message:watched-pull-request"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "completed",
          requestedAt: at,
          startedAt: at,
          completedAt: at,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      const link = {
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 7,
        url: "https://github.com/pingdotgg/t3code/pull/7",
        source: "agent" as const,
        linkedAt: DateTime.formatIso(at),
        snapshot: null,
        stack: null,
      };
      const syncPullRequests = (id: string, pullRequests: ReadonlyArray<ThreadPullRequestLink>) =>
        store.apply({
          id: EventId.make(`event:watched-pull-request:${id}`),
          type: "thread.pull-request-synced",
          threadId,
          occurredAt: at,
          payload: { ...thread, pullRequests },
        });
      const project = { title: "Project" };
      const environmentId = EnvironmentId.make("environment:watched-pull-request");
      const phase = Effect.gen(function* () {
        const shell = yield* store.getThreadShell(threadId);
        const listed = (yield* store.getShellSnapshot()).threads.find(
          (candidate) => candidate.id === threadId,
        );
        assert.deepEqual(listed?.pendingBackgroundTasks, shell?.pendingBackgroundTasks);
        return shell && projectThreadAwarenessV2({ environmentId, project, thread: shell })?.phase;
      });

      yield* syncPullRequests("watched", [
        {
          ...link,
          watch: {
            startedAt: DateTime.formatIso(at),
            headSha: null,
            failedChecks: [],
            passed: false,
            passedChecks: [],
            remarksThrough: DateTime.formatIso(at),
            remarkIds: [],
            conflicting: false,
            wakes: 0,
          },
        },
      ]);
      assert.deepEqual((yield* store.getThreadShell(threadId))?.pendingBackgroundTasks, [
        {
          taskId: "pull-request-watch:github.com/pingdotgg/t3code#7",
          description: "Watching pull request #7",
          kind: "monitor",
          awaited: true,
        },
      ]);
      assert.equal(yield* phase, "running");

      yield* syncPullRequests("unwatched", [link]);
      assert.deepEqual((yield* store.getThreadShell(threadId))?.pendingBackgroundTasks, []);
      assert.equal(yield* phase, "completed");
    }),
  );

  it.effect("dates a completion released by held background work at the release", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:held-completion");
      const runId = RunId.make("run:held-completion");
      const providerThreadId = ProviderThreadId.make("provider-thread:held-completion");
      const completedAt = DateTime.makeUnsafe("2026-09-28T12:00:00.000Z");
      const releasedAt = DateTime.makeUnsafe("2026-09-28T12:05:00.000Z");
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [{ taskId: "watch", kind: "monitor", awaited: true }],
        contextUsage: null,
        nativeMetadata: null,
        createdAt: completedAt,
        updatedAt: completedAt,
      };
      yield* store.apply({
        id: EventId.make("event:held-completion:thread"),
        type: "thread.created",
        threadId,
        occurredAt: completedAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:held-completion"),
          title: "Watch the build",
          providerInstanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: completedAt,
          updatedAt: completedAt,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* store.apply({
        id: EventId.make("event:held-completion:run"),
        type: "run.created",
        threadId,
        runId,
        driver,
        providerInstanceId,
        occurredAt: completedAt,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message:held-completion"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "completed",
          requestedAt: completedAt,
          startedAt: completedAt,
          completedAt,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* store.apply({
        id: EventId.make("event:held-completion:monitor-running"),
        type: "provider-thread.updated",
        threadId,
        driver,
        providerInstanceId,
        occurredAt: completedAt,
        payload: providerThread,
      });
      const project = { title: "Project" };
      const environmentId = EnvironmentId.make("environment:held-completion");
      const held = yield* store.getThreadShell(threadId);
      assert.equal(
        held && projectThreadAwarenessV2({ environmentId, project, thread: held })?.phase,
        "running",
      );

      // The monitor ends five minutes after the run: the push must not look stale.
      yield* store.apply({
        id: EventId.make("event:held-completion:monitor-ended"),
        type: "provider-thread.updated",
        threadId,
        driver,
        providerInstanceId,
        occurredAt: releasedAt,
        payload: { ...providerThread, pendingBackgroundTasks: [], updatedAt: releasedAt },
      });
      const released = yield* store.getThreadShell(threadId);
      const state =
        released && projectThreadAwarenessV2({ environmentId, project, thread: released });
      assert.equal(state?.phase, "completed");
      assert.equal(state?.updatedAt, DateTime.formatIso(releasedAt));

      // A later provider must not hide this owner's roster from restart recovery.
      yield* store.apply({
        id: EventId.make("event:held-completion:monitor-restarted"),
        type: "provider-thread.updated",
        threadId,
        occurredAt: releasedAt,
        payload: { ...providerThread, updatedAt: releasedAt },
      });
      const newerRunId = RunId.make("run:held-completion:new-provider");
      yield* store.apply({
        id: EventId.make("event:held-completion:new-provider"),
        type: "run.created",
        threadId,
        runId: newerRunId,
        occurredAt: releasedAt,
        payload: {
          ...(yield* store.getThreadProjection(threadId)).runs[0]!,
          id: newerRunId,
          ordinal: 2,
          providerThreadId: ProviderThreadId.make("provider-thread:held-completion:new-provider"),
          requestedAt: releasedAt,
          startedAt: releasedAt,
          completedAt: releasedAt,
        },
      });
      const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      const record: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          statements.push(statement.compile());
          return statement;
        });
      const projection = yield* store
        .getRuntimeRecoveryProjection(threadId)
        .pipe(Effect.provideService(Statement.CurrentTransformer, record));
      assert.deepEqual(
        projection.runs.map((run) => run.id),
        [runId, newerRunId],
      );
      const sql = yield* SqlClient.SqlClient;
      const nodeStatements = statements.filter(([statement]) =>
        statement.includes("SELECT node.payload_json"),
      );
      assert.lengthOf(nodeStatements, 1);
      const nodePlan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${nodeStatements[0]![0]}`,
        nodeStatements[0]![1],
      );
      assert.isTrue(
        nodePlan.some(({ detail }) =>
          detail.includes("orchestration_v2_projection_nodes_live_idx"),
        ),
        JSON.stringify(nodePlan),
      );
      assert.isFalse(
        nodePlan.some(({ detail }) => detail.includes("SCAN node")),
        JSON.stringify(nodePlan),
      );
      for (const [query, parameters] of statements.filter(([statement]) =>
        statement.includes("turn_items"),
      )) {
        const plan = yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${query}`,
          parameters,
        );
        for (const { detail } of plan) {
          assert.notMatch(detail, /turn_items_(thread_ordinal|thread_run)_idx \(thread_id=\?\)$/);
        }
      }
    }),
  );
});
const traceProjectionSql = () => {
  const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
  const transformer: Statement.Transformer = (statement) =>
    Effect.sync(() => {
      statements.push(statement.compile());
      return statement;
    });
  return { statements, transformer };
};

it.effect(
  "command record reads seek turn items, settled records, and both context-transfer directions",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const suffix = "command-record-indexes";
      const threadId = yield* addRolledBackRecoveryCandidate(suffix);
      const runId = RunId.make(`run:${suffix}:rolled-back`);
      const rootNodeId = NodeId.make(`node:${suffix}:rolled-back`);
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const addNode = (input: {
        readonly id: NodeId;
        readonly kind: "root_turn" | "tool_call";
        readonly status: "completed" | "running";
        readonly parentNodeId: NodeId | null;
      }) =>
        store.apply({
          id: EventId.make(`event:${suffix}:node:${input.id}`),
          type: "node.updated",
          threadId,
          runId,
          nodeId: input.id,
          driver,
          occurredAt: now,
          payload: {
            ...input,
            threadId,
            runId,
            rootNodeId,
            countsForRun: input.kind === "root_turn",
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: input.status === "running" ? null : now,
          },
        });
      const settledLeafId = NodeId.make(`node:${suffix}:settled-leaf`);
      const runningLeafId = NodeId.make(`node:${suffix}:running-leaf`);
      yield* addNode({
        id: rootNodeId,
        kind: "root_turn",
        status: "completed",
        parentNodeId: null,
      });
      yield* addNode({
        id: settledLeafId,
        kind: "tool_call",
        status: "completed",
        parentNodeId: rootNodeId,
      });
      yield* addNode({
        id: runningLeafId,
        kind: "tool_call",
        status: "running",
        parentNodeId: rootNodeId,
      });

      const userMessageId = MessageId.make(`message:${suffix}:user`);
      const userItemId = TurnItemId.make(`turn-item:${suffix}:user`);
      yield* store.apply({
        id: EventId.make(`event:${suffix}:message`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: userMessageId,
          threadId,
          runId,
          nodeId: null,
          role: "user",
          text: "Keep this conversation turn.",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:user-item`),
        type: "turn-item.updated",
        threadId,
        runId,
        driver,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: userItemId,
          type: "user_message",
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          messageId: userMessageId,
          inputIntent: "turn_start",
          text: "Keep this conversation turn.",
          attachments: [],
        },
      });
      const secondUserMessageId = MessageId.make(`message:${suffix}:second-user`);
      const secondUserItemId = TurnItemId.make(`turn-item:${suffix}:second-user`);
      const secondMessageAt = DateTime.add(now, { minutes: 1 });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:second-message`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: secondMessageAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: secondUserMessageId,
          threadId,
          runId,
          nodeId: null,
          role: "user",
          text: "Keep this follow-up turn.",
          attachments: [],
          streaming: false,
          createdAt: secondMessageAt,
          updatedAt: secondMessageAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:second-user-item`),
        type: "turn-item.updated",
        threadId,
        runId,
        driver,
        occurredAt: secondMessageAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: secondUserItemId,
          type: "user_message",
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: null,
          startedAt: secondMessageAt,
          completedAt: secondMessageAt,
          updatedAt: secondMessageAt,
          messageId: secondUserMessageId,
          inputIntent: "turn_start",
          text: "Keep this follow-up turn.",
          attachments: [],
        },
      });

      const otherThreadId = ThreadId.make(`thread:${suffix}:other`);
      const transferPayload = (input: {
        readonly id: string;
        readonly sourceThreadId: ThreadId;
        readonly targetThreadId: ThreadId;
        readonly status: "pending" | "failed";
      }) =>
        encodeUnknownJsonString({
          ...input,
          type: "fork",
          sourcePoint: { threadId: input.sourceThreadId },
          basePoint: null,
          sourceProviderInstanceId: null,
          targetProviderInstanceId: null,
          targetRunId: null,
          resolution: null,
          createdBy: "user",
          error: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          consumedAt: null,
        });
      const addTransfer = (input: {
        readonly id: string;
        readonly sourceThreadId: ThreadId;
        readonly targetThreadId: ThreadId;
        readonly status: "pending" | "failed";
      }) =>
        sql`
        INSERT INTO orchestration_v2_projection_context_transfers (
          context_transfer_id, source_thread_id, target_thread_id, target_run_id,
          type, status, source_provider, target_provider, updated_at, payload_json
        ) VALUES (
          ${input.id}, ${input.sourceThreadId}, ${input.targetThreadId}, NULL,
          'fork', ${input.status}, NULL, NULL, ${nowIso}, ${transferPayload(input)}
        )
      `;
      const outboundId = `context-transfer:${suffix}:outbound`;
      const inboundId = `context-transfer:${suffix}:inbound`;
      yield* addTransfer({
        id: outboundId,
        sourceThreadId: threadId,
        targetThreadId: otherThreadId,
        status: "pending",
      });
      yield* addTransfer({
        id: `context-transfer:${suffix}:outbound-failed`,
        sourceThreadId: threadId,
        targetThreadId: otherThreadId,
        status: "failed",
      });
      yield* addTransfer({
        id: inboundId,
        sourceThreadId: otherThreadId,
        targetThreadId: threadId,
        status: "pending",
      });
      yield* addTransfer({
        id: `context-transfer:${suffix}:inbound-failed`,
        sourceThreadId: otherThreadId,
        targetThreadId: threadId,
        status: "failed",
      });

      const trace = traceProjectionSql();
      const records = yield* store
        .getThreadRecords(threadId, ["nodes", "subagents", "turnItems", "contextTransfers"], {
          turnItemTypes: ["user_message", "error"],
          omitSettledLeafNodes: true,
          omitSettledSubagents: true,
          omitSettledSubagentRecords: true,
          contextTransferStatuses: ["pending"],
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, trace.transformer));
      assert.deepEqual(
        records.nodes.map((node) => node.id).toSorted(),
        [rootNodeId, runningLeafId].toSorted(),
      );
      assert.deepEqual(
        records.contextTransfers.map((transfer) => transfer.id).toSorted(),
        [outboundId, inboundId].toSorted(),
      );
      const planFor = (table: string, alias?: string) =>
        Effect.gen(function* () {
          const statement = trace.statements.find(([query]) =>
            query.includes(alias ?? `FROM orchestration_v2_projection_${table}`),
          );
          assert.isDefined(statement);
          const plan = yield* sql.unsafe<{ readonly detail: string }>(
            `EXPLAIN QUERY PLAN ${statement[0]}`,
            statement[1],
          );
          return plan.map((row) => row.detail).join("\n");
        });
      for (const [table, alias, seeks] of [
        ["turn_items", undefined, ["orchestration_v2_projection_turn_items_conversation_idx"]],
        [
          "nodes",
          "FROM orchestration_v2_projection_nodes AS node",
          ["nodes_settled_leaf_idx (thread_id=? AND <expr>=?)"],
        ],
        [
          "subagents",
          "FROM orchestration_v2_projection_subagents AS subagent",
          ["orchestration_v2_projection_subagents_settled_idx"],
        ],
        [
          "context_transfers",
          undefined,
          [
            "source_thread_status_idx (source_thread_id=? AND status=?)",
            "target_thread_idx (target_thread_id=? AND status=?)",
          ],
        ],
      ] as const) {
        const plan = yield* planFor(table, alias);
        for (const seek of seeks) assert.include(plan, seek);
        assert.notInclude(plan, `SCAN orchestration_v2_projection_${table}`);
      }

      const orderedTrace = traceProjectionSql();
      const ordered = yield* store
        .getThreadRecords(threadId, ["messages", "turnItems"], {
          messageRoles: ["user"],
          turnItemTypes: ["user_message"],
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, orderedTrace.transformer));
      assert.deepEqual(
        ordered.messages.map((message) => message.id),
        [userMessageId, secondUserMessageId],
      );
      assert.isFalse(
        orderedTrace.statements.some(([statement]) => statement.includes("MIN(ordinal)")),
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("single-run, multi-run, and active-status turn item reads seek narrow indexes", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const suffix = "single-run-turn-items";
    const threadId = yield* addRolledBackRecoveryCandidate(suffix);
    const runId = RunId.make(`run:${suffix}:rolled-back`);
    const explainTurnItems = (filter: Parameters<typeof store.getThreadRecords>[2]) =>
      Effect.gen(function* () {
        const trace = traceProjectionSql();
        yield* store
          .getThreadRecords(threadId, ["turnItems"], filter)
          .pipe(Effect.provideService(Statement.CurrentTransformer, trace.transformer));
        const statement = trace.statements.find(([query]) =>
          query.includes("FROM orchestration_v2_projection_turn_items"),
        );
        assert.isDefined(statement);
        if (statement === undefined) return "";
        return (yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${statement[0]}`,
          statement[1],
        ))
          .map((row) => row.detail)
          .join("\n");
      });

    // Active single-run reads use the partial active_run_idx.
    const activeRunPlan = yield* explainTurnItems({
      turnItemTypes: ["secret_request"],
      turnItemRunId: runId,
      turnItemStatuses: ["waiting"],
    });
    assert.include(activeRunPlan, "turn_items_active_run_idx (thread_id=? AND run_id=?)");

    // Non-active single-run conversation reads seek thread_run_idx instead of conversation_idx.
    const singleRunPlan = yield* explainTurnItems({
      turnItemTypes: ["assistant_message", "error"],
      turnItemRunId: runId,
    });
    assert.include(singleRunPlan, "turn_items_thread_run_idx (thread_id=? AND run_id=?)");

    // Multi-run non-null turnItemRunIds reads seek thread_run_idx.
    const multiRunPlan = yield* explainTurnItems({
      turnItemTypes: ["run_interrupt_request", "run_interrupt_result"],
      turnItemRunIds: [runId, RunId.make(`run:${suffix}:other`)],
    });
    assert.include(multiRunPlan, "turn_items_thread_run_idx (thread_id=? AND run_id=?)");

    // Thread-wide active status reads (including conversation types like link_request) seek active_ordinal_idx.
    const activeOrdinalPlan = yield* explainTurnItems({
      turnItemTypes: ["link_request"],
      turnItemStatuses: ["waiting"],
    });
    assert.include(activeOrdinalPlan, "turn_items_active_ordinal_idx (thread_id=?)");

    // getTurnStartContext turnItems query also seeks thread_run_idx.
    const startTrace = traceProjectionSql();
    yield* store
      .getTurnStartContext(threadId, runId)
      .pipe(Effect.provideService(Statement.CurrentTransformer, startTrace.transformer));
    const startItemsStatement = startTrace.statements.find(([query]) =>
      query.includes("FROM orchestration_v2_projection_turn_items"),
    );
    assert.isDefined(startItemsStatement);
    if (startItemsStatement === undefined) return;
    const startPlan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${startItemsStatement[0]}`,
      startItemsStatement[1],
    ))
      .map((row) => row.detail)
      .join("\n");
    assert.include(startPlan, "turn_items_thread_run_idx (thread_id=? AND run_id=?)");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("providerTurns attempt reads seek thread_idx and messageOrdinals stay bounded", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const suffix = "provider-turns-and-message-ordinals";
    const threadId = yield* addRolledBackRecoveryCandidate(suffix);
    const runId = RunId.make(`run:${suffix}:rolled-back`);

    // providerTurns filtered by attempt must use thread_idx, never full-scan provider_turns.
    const ptTrace = traceProjectionSql();
    yield* store
      .getThreadRecords(threadId, ["providerTurns"], {
        providerTurnAttemptIds: [RunAttemptId.make(`attempt:${suffix}:1`)],
      })
      .pipe(Effect.provideService(Statement.CurrentTransformer, ptTrace.transformer));
    const ptStatement = ptTrace.statements.find(([query]) =>
      query.includes("FROM orchestration_v2_projection_provider_turns"),
    );
    assert.isDefined(ptStatement);
    if (ptStatement === undefined) return;
    const ptPlan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${ptStatement[0]}`,
      ptStatement[1],
    ))
      .map((row) => row.detail)
      .join("\n");
    assert.include(ptPlan, "orchestration_v2_projection_provider_turns_thread_idx (thread_id=?)");
    assert.notInclude(ptPlan, "SCAN orchestration_v2_projection_provider_turns");

    // Seed two assistant messages on the same run to exercise messageOrdinals paths.
    const createdAt = DateTime.makeUnsafe("2026-04-02T00:00:00.000Z");
    const firstMsgId = MessageId.make(`message:${suffix}:a1`);
    const secondMsgId = MessageId.make(`message:${suffix}:a2`);
    const messageRows: ReadonlyArray<readonly [number, MessageId]> = [
      [10, firstMsgId],
      [11, secondMsgId],
    ];
    for (const [idx, messageId] of messageRows) {
      yield* store.apply({
        id: EventId.make(`event:${suffix}:msg:${idx}`),
        type: "message.updated",
        threadId,
        occurredAt: createdAt,
        payload: {
          id: messageId,
          threadId,
          runId,
          nodeId: null,
          role: "assistant",
          createdBy: "agent",
          creationSource: "provider",
          text: `reply ${idx}`,
          attachments: [],
          streaming: false,
          createdAt,
          updatedAt: createdAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:item:${idx}`),
        type: "turn-item.updated",
        threadId,
        occurredAt: createdAt,
        payload: {
          id: TurnItemId.make(`item:${suffix}:a:${idx}`),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: idx,
          status: "completed",
          title: null,
          startedAt: createdAt,
          completedAt: createdAt,
          updatedAt: createdAt,
          type: "assistant_message",
          messageId,
          text: `reply ${idx}`,
          streaming: false,
        },
      });
    }

    // 1. Single-run assistant messages + assistant_message turnItems skips MIN(ordinal) completely.
    const coveredTrace = traceProjectionSql();
    const covered = yield* store
      .getThreadRecords(threadId, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: [runId],
        turnItemRunId: runId,
        turnItemTypes: ["assistant_message", "error"],
      })
      .pipe(Effect.provideService(Statement.CurrentTransformer, coveredTrace.transformer));
    assert.deepEqual(
      covered.messages.map((message) => message.id),
      [firstMsgId, secondMsgId],
    );
    assert.isFalse(
      coveredTrace.statements.some(([statement]) => statement.includes("MIN(ordinal)")),
    );

    // 2. Bounded non-null run messages without turnItems seeks thread_run_idx instead of conversation_idx.
    const boundedTrace = traceProjectionSql();
    const bounded = yield* store
      .getThreadRecords(threadId, ["messages"], {
        messageRoles: ["assistant"],
        messageRunIds: [runId],
      })
      .pipe(Effect.provideService(Statement.CurrentTransformer, boundedTrace.transformer));
    assert.deepEqual(
      bounded.messages.map((message) => message.id),
      [firstMsgId, secondMsgId],
    );
    const ordinalStatement = boundedTrace.statements.find(([statement]) =>
      statement.includes("MIN(ordinal)"),
    );
    assert.isDefined(ordinalStatement);
    if (ordinalStatement === undefined) return;
    const ordinalPlan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${ordinalStatement[0]}`,
      ordinalStatement[1],
    ))
      .map((row) => row.detail)
      .join("\n");
    assert.include(ordinalPlan, "turn_items_thread_run_idx (thread_id=? AND run_id=?)");
    assert.include(ordinalStatement[0], "type = 'assistant_message'");
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "shell and limit recovery last_error subqueries seek bindings by thread instead of scanning provider sessions",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const shellTrace = traceProjectionSql();
      yield* store
        .getShellSnapshot({ location: "active" })
        .pipe(Effect.provideService(Statement.CurrentTransformer, shellTrace.transformer));
      const shellStatement = shellTrace.statements.find(([query]) =>
        query.includes("AS last_error"),
      );
      assert.isDefined(shellStatement);
      if (shellStatement === undefined) return;
      const shellPlan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${shellStatement[0]}`,
        shellStatement[1],
      ))
        .map((row) => row.detail)
        .join("\n");
      assert.include(
        shellPlan,
        "orchestration_v2_projection_provider_session_bindings_thread_idx (thread_id=?)",
      );
      assert.notInclude(
        shellPlan,
        "orchestration_v2_projection_provider_sessions_instance_status_idx",
      );

      const recoveryTrace = traceProjectionSql();
      yield* store
        .getLimitRecoveryCandidates({
          now: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
          autoResume: true,
          snooze: false,
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, recoveryTrace.transformer));
      const recoveryStatement = recoveryTrace.statements.find(([query]) =>
        query.includes("AS last_error"),
      );
      assert.isDefined(recoveryStatement);
      if (recoveryStatement === undefined) return;
      const recoveryPlan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${recoveryStatement[0]}`,
        recoveryStatement[1],
      ))
        .map((row) => row.detail)
        .join("\n");
      assert.include(
        recoveryPlan,
        "orchestration_v2_projection_provider_session_bindings_thread_idx (thread_id=?)",
      );
      assert.notInclude(
        recoveryPlan,
        "orchestration_v2_projection_provider_sessions_instance_status_idx",
      );
      assert.include(
        recoveryPlan,
        "orchestration_v2_projection_turn_items_thread_run_idx (thread_id=? AND run_id=?)",
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("runtime recovery candidate selection scans only indexed unfinished rows", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const trace = traceProjectionSql();
    yield* store
      .getRecoveryThreadIds("runtime")
      .pipe(Effect.provideService(Statement.CurrentTransformer, trace.transformer));

    const statement = trace.statements.find(([query]) =>
      query.includes("WITH pending_provider_threads AS MATERIALIZED"),
    );
    assert.isDefined(statement);
    if (statement === undefined) return;
    const plan = yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${statement[0]}`,
      statement[1],
    );
    const details = plan.map((row) => row.detail).join("\n");
    for (const index of [
      "orchestration_v2_projection_runs_runtime_recovery_idx",
      "orchestration_v2_projection_runs_unheld_queue_recovery_idx",
      "orchestration_v2_projection_provider_sessions_recovery_idx",
      "orchestration_v2_projection_provider_threads_recovery_idx",
      "orchestration_v2_projection_subagents_recovery_idx",
      "orchestration_v2_projection_subagents_child_recovery_idx",
    ]) {
      assert.include(details, index);
    }
    for (const table of [
      "orchestration_v2_projection_runs",
      "orchestration_v2_projection_provider_sessions",
      "orchestration_v2_projection_provider_threads",
    ]) {
      assert.notMatch(details, new RegExp(`SCAN ${table}(?:$|\\n)`));
    }
    assert.notMatch(details, /SCAN sessions(?:$|\n)/);
    assert.notMatch(details, /SCAN subagent(?:$|\n)/);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("recentCommandRuns reads stay bounded without compaction", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* addRolledBackRecoveryCandidate("compaction-window");
    const now = yield* DateTime.now;
    const at = (minutes: number) => DateTime.add(now, { minutes });
    const runId = (ordinal: number) => RunId.make(`run:compaction-window:${ordinal}`);
    const nodeId = (ordinal: number) => NodeId.make(`node:compaction-window:${ordinal}`);
    const attemptId = (ordinal: number) =>
      RunAttemptId.make(`attempt:compaction-window:${ordinal}`);
    const providerThreadId = ProviderThreadId.make("provider-thread:compaction-window");
    const messageId = (ordinal: number) => MessageId.make(`message:compaction-window:${ordinal}`);
    const itemId = (ordinal: number) => TurnItemId.make(`turn-item:compaction-window:${ordinal}`);
    const runCases = [
      {
        ordinal: 2,
        status: "queued",
        requestedAt: at(2),
        startedAt: null,
        completedAt: null,
      },
      {
        ordinal: 3,
        status: "completed",
        requestedAt: at(3),
        startedAt: at(3),
        completedAt: at(3.5),
      },
      {
        ordinal: 4,
        status: "completed",
        requestedAt: at(4),
        startedAt: at(4),
        // This held run finished after the compaction was requested.
        completedAt: at(8),
      },
      {
        ordinal: 5,
        status: "completed",
        requestedAt: at(5),
        startedAt: at(5),
        completedAt: at(5.5),
      },
      {
        ordinal: 6,
        status: "completed",
        requestedAt: at(6),
        startedAt: at(6),
        completedAt: at(6.5),
      },
      {
        ordinal: 7,
        status: "completed",
        requestedAt: at(7),
        startedAt: at(7),
        completedAt: at(7.5),
      },
      {
        ordinal: 8,
        status: "completed",
        requestedAt: at(8),
        startedAt: at(8),
        completedAt: at(8.5),
      },
      {
        ordinal: 9,
        status: "running",
        requestedAt: at(9),
        startedAt: at(9),
        completedAt: null,
      },
    ] as const;

    for (const runCase of runCases) {
      const id = runId(runCase.ordinal);
      const rootNodeId = nodeId(runCase.ordinal);
      const attempt = attemptId(runCase.ordinal);
      const message = messageId(runCase.ordinal);
      const runStatus = runCase.status;
      const executionStatus =
        runStatus === "queued" ? "pending" : runStatus === "running" ? "running" : "completed";
      const isOpen = runStatus !== "completed";
      yield* store.apply({
        id: EventId.make(`event:compaction-window:run:${runCase.ordinal}`),
        type: "run.created",
        threadId,
        runId: id,
        nodeId: rootNodeId,
        driver,
        providerInstanceId,
        occurredAt: runCase.requestedAt,
        payload: {
          id,
          threadId,
          ordinal: runCase.ordinal,
          providerInstanceId,
          modelSelection,
          providerThreadId,
          userMessageId: message,
          rootNodeId,
          activeAttemptId: attempt,
          status: runStatus,
          requestedAt: runCase.requestedAt,
          startedAt: runCase.startedAt,
          completedAt: runCase.completedAt,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:compaction-window:attempt:${runCase.ordinal}`),
        type: "run-attempt.created",
        threadId,
        runId: id,
        nodeId: rootNodeId,
        driver,
        occurredAt: runCase.requestedAt,
        payload: {
          id: attempt,
          runId: id,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId,
          providerThreadId,
          providerTurnId: null,
          reason: "initial",
          status: executionStatus,
          startedAt: runCase.startedAt,
          completedAt: runCase.completedAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:compaction-window:node:${runCase.ordinal}`),
        type: "node.updated",
        threadId,
        runId: id,
        nodeId: rootNodeId,
        driver,
        occurredAt: runCase.requestedAt,
        payload: {
          id: rootNodeId,
          threadId,
          runId: id,
          rootNodeId,
          parentNodeId: null,
          kind: "root_turn",
          status: executionStatus,
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: runCase.startedAt,
          completedAt: runCase.completedAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:compaction-window:provider-turn:${runCase.ordinal}`),
        type: "provider-turn.updated",
        threadId,
        nodeId: rootNodeId,
        driver,
        occurredAt: runCase.requestedAt,
        payload: {
          id: ProviderTurnId.make(`provider-turn:compaction-window:${runCase.ordinal}`),
          providerThreadId,
          nodeId: rootNodeId,
          runAttemptId: attempt,
          nativeTurnRef: null,
          ordinal: runCase.ordinal,
          status: isOpen ? "running" : "completed",
          startedAt: runCase.startedAt,
          completedAt: isOpen ? null : runCase.completedAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:compaction-window:message:${runCase.ordinal}`),
        type: "message.updated",
        threadId,
        runId: id,
        occurredAt: runCase.requestedAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: message,
          threadId,
          runId: id,
          nodeId: rootNodeId,
          role: "user",
          text: `Prompt ${runCase.ordinal}`,
          attachments: [],
          streaming: false,
          createdAt: runCase.requestedAt,
          updatedAt: runCase.requestedAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:compaction-window:prompt:${runCase.ordinal}`),
        type: "turn-item.updated",
        threadId,
        runId: id,
        nodeId: rootNodeId,
        driver,
        occurredAt: runCase.requestedAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: itemId(runCase.ordinal),
          type: "user_message",
          threadId,
          runId: id,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: runCase.ordinal * 10,
          status: runStatus === "queued" ? "pending" : "completed",
          title: null,
          startedAt: runCase.requestedAt,
          completedAt: runStatus === "queued" ? null : runCase.completedAt,
          updatedAt: runCase.requestedAt,
          messageId: message,
          inputIntent: runStatus === "queued" ? "queued_turn" : "turn_start",
          text: `Prompt ${runCase.ordinal}`,
          attachments: [],
        },
      });
    }
    const keepMessageId = messageId(5);
    const keepRunId = runId(3);
    const read = () =>
      store.getThreadRecords(
        threadId,
        ["runs", "attempts", "nodes", "providerTurns", "messages", "turnItems"],
        {
          messageRoles: ["user"],
          recentCommandRuns: { keepRunIds: [keepRunId], keepMessageId },
        },
      );
    const retainedOrdinals = [2, 3, 5, 9];
    const beforeCompaction = yield* read();
    assert.lengthOf(beforeCompaction.runs, 9);
    assert.deepEqual(
      beforeCompaction.attempts.map((attempt) => attempt.runId).toSorted(),
      retainedOrdinals.map(runId).toSorted(),
    );
    assert.deepEqual(
      beforeCompaction.nodes.map((node) => node.runId).toSorted(),
      retainedOrdinals.map(runId).toSorted(),
    );
    assert.deepEqual(
      beforeCompaction.providerTurns.map((turn) => turn.id).toSorted(),
      retainedOrdinals.map((ordinal) => `provider-turn:compaction-window:${ordinal}`).toSorted(),
    );
    assert.deepEqual(
      beforeCompaction.messages.map((message) => message.id).toSorted(),
      retainedOrdinals.map(messageId).toSorted(),
    );
    assert.lengthOf(beforeCompaction.turnItems, 9);

    const compactionAt = at(7.5);
    yield* store.apply({
      id: EventId.make("event:compaction-window:compaction"),
      type: "turn-item.updated",
      threadId,
      runId: runId(7),
      nodeId: nodeId(7),
      driver,
      occurredAt: compactionAt,
      payload: {
        id: TurnItemId.make("turn-item:compaction-window:compaction"),
        type: "compaction",
        threadId,
        runId: runId(7),
        nodeId: nodeId(7),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 71,
        status: "completed",
        title: null,
        startedAt: at(7),
        completedAt: compactionAt,
        updatedAt: compactionAt,
        driver,
      },
    });

    // Compaction items do not widen recentCommandRuns back out to older completed runs.
    const compacted = yield* read();
    assert.lengthOf(compacted.runs, 9);
    assert.deepEqual(
      compacted.attempts.map((attempt) => attempt.runId).toSorted(),
      retainedOrdinals.map(runId).toSorted(),
    );
    assert.deepEqual(
      compacted.nodes.map((node) => node.runId).toSorted(),
      retainedOrdinals.map(runId).toSorted(),
    );
    assert.deepEqual(
      compacted.providerTurns.map((turn) => turn.id).toSorted(),
      retainedOrdinals.map((ordinal) => `provider-turn:compaction-window:${ordinal}`).toSorted(),
    );
    assert.deepEqual(
      compacted.messages.map((message) => message.id).toSorted(),
      retainedOrdinals.map(messageId).toSorted(),
    );
    assert.deepEqual(
      compacted.turnItems.map((item) => item.id).toSorted(),
      [
        ...runCases.map((runCase) => itemId(runCase.ordinal)),
        TurnItemId.make("item:compaction-window:rolled-back"),
        TurnItemId.make("turn-item:compaction-window:compaction"),
      ].toSorted(),
    );
    assert.isTrue(compacted.messages.some((message) => message.id === keepMessageId));
    assert.isTrue(compacted.runs.some((run) => run.id === keepRunId));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("omitting settled subagents retains their shared provider session thread", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const suffix = "settled-subagent-records";
    const threadId = yield* addRolledBackRecoveryCandidate(suffix);
    const runId = RunId.make(`run:${suffix}:rolled-back`);
    const rootNodeId = NodeId.make(`node:${suffix}:rolled-back`);
    const now = yield* DateTime.now;
    const sharedSessionId = ProviderSessionId.make(`session:${suffix}:shared`);
    const tasks = [
      { name: "acknowledged", status: "completed", delivery: "acknowledged", shared: true },
      { name: "settled-unshared", status: "completed", delivery: "delivered", shared: false },
      { name: "pending", status: "running", delivery: "pending", shared: false },
    ] as const;
    for (const task of tasks) {
      const taskNodeId = NodeId.make(`node:${suffix}:${task.name}`);
      const taskProviderThreadId = ProviderThreadId.make(`provider-thread:${suffix}:${task.name}`);
      const childThreadId = ThreadId.make(`thread:${suffix}:child:${task.name}`);
      const settled = task.status === "completed";
      const completedAt = settled ? now : null;
      yield* store.apply({
        id: EventId.make(`event:${suffix}:subagent:${task.name}`),
        type: "subagent.updated",
        threadId,
        runId,
        nodeId: taskNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: taskNodeId,
          threadId,
          runId,
          parentNodeId: rootNodeId,
          origin: "app_owned",
          createdBy: "agent",
          driver,
          providerInstanceId,
          providerThreadId: taskProviderThreadId,
          childThreadId,
          nativeTaskRef: null,
          prompt: "Complete the assigned work.",
          title: task.name,
          model: null,
          completionDelivery: { state: task.delivery, observedByRunId: null },
          status: task.status,
          result: null,
          startedAt: now,
          completedAt,
          updatedAt: now,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:node:${task.name}`),
        type: "node.updated",
        threadId,
        runId,
        nodeId: taskNodeId,
        driver,
        occurredAt: now,
        payload: {
          id: taskNodeId,
          threadId,
          runId,
          rootNodeId,
          parentNodeId: rootNodeId,
          kind: "subagent",
          status: task.status,
          countsForRun: false,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt,
        },
      });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:provider-thread:${task.name}`),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: taskProviderThreadId,
          appThreadId: childThreadId,
          driver,
          providerInstanceId,
          providerSessionId: task.shared ? sharedSessionId : null,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          status: "idle",
          firstRunOrdinal: null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_session_bindings
        (provider_session_id, thread_id)
      VALUES (${sharedSessionId}, ${threadId})
    `;

    const trace = traceProjectionSql();
    const records = yield* store
      .getThreadRecords(threadId, ["nodes", "subagents", "providerThreads"], {
        omitSettledLeafNodes: true,
        omitSettledSubagents: true,
        omitSettledSubagentRecords: true,
      })
      .pipe(Effect.provideService(Statement.CurrentTransformer, trace.transformer));
    assert.deepEqual(
      records.nodes.map((node) => node.id),
      [NodeId.make(`node:${suffix}:pending`)],
    );
    assert.deepEqual(
      records.subagents.map((subagent) => subagent.title),
      ["pending"],
    );
    assert.deepEqual(
      records.providerThreads
        .map((providerThread) => providerThread.id.split(":").at(-1))
        .toSorted(),
      ["acknowledged", "pending"],
    );

    const planFor = (table: string, alias?: string) =>
      Effect.gen(function* () {
        const statement = trace.statements.find(([query]) =>
          query.includes(alias ?? `FROM orchestration_v2_projection_${table}`),
        );
        assert.isDefined(statement);
        const plan = yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${statement[0]}`,
          statement[1],
        );
        return plan.map((row) => row.detail).join("\n");
      });
    const subagentPlan = yield* planFor(
      "subagents",
      "FROM orchestration_v2_projection_subagents AS subagent",
    );
    assert.include(subagentPlan, "orchestration_v2_projection_subagents_settled_idx");
    assert.notInclude(subagentPlan, "SCAN orchestration_v2_projection_subagents");
    const nodePlan = yield* planFor("nodes", "FROM orchestration_v2_projection_nodes AS node");
    for (const seek of [
      "SEARCH node USING INTEGER PRIMARY KEY",
      "SEARCH settled USING COVERING INDEX",
      "SEARCH settled_node USING COVERING INDEX",
      "subagents_settled_idx (thread_id=?)",
    ]) {
      assert.include(nodePlan, seek);
    }
    assert.notInclude(nodePlan, "SCAN orchestration_v2_projection_nodes");
    const providerThreadPlan = yield* planFor("provider_threads");
    assert.include(providerThreadPlan, "MULTI-INDEX OR");
    assert.include(providerThreadPlan, "provider_threads_session_idx (provider_session_id=?)");
    assert.notInclude(providerThreadPlan, "SCAN orchestration_v2_projection_provider_threads");
  }).pipe(Effect.provide(layerTest)),
);
it.effect("compaction items do not widen recentCommandRuns", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const suffix = "latest-compaction";
    const threadId = yield* addRolledBackRecoveryCandidate(suffix);
    const baseRun = (yield* store.getThreadProjection(threadId)).runs[0];
    assert.isDefined(baseRun);
    const now = yield* DateTime.now;
    const at = (ordinal: number) => DateTime.add(now, { minutes: ordinal });
    const runId = (ordinal: number) => RunId.make(`run:${suffix}:${ordinal}`);
    const nodeId = (ordinal: number) => NodeId.make(`node:${suffix}:${ordinal}`);
    const messageId = (ordinal: number) => MessageId.make(`message:${suffix}:${ordinal}`);

    for (const ordinal of [2, 3, 4, 5, 6, 7, 8]) {
      const id = runId(ordinal);
      const rootNodeId = nodeId(ordinal);
      const userMessageId = messageId(ordinal);
      const requestedAt = at(ordinal);
      const status = ordinal === 6 ? "rolled_back" : "completed";
      yield* store.apply({
        id: EventId.make(`event:${suffix}:run:${ordinal}`),
        type: "run.created",
        threadId,
        runId: id,
        nodeId: rootNodeId,
        driver,
        providerInstanceId,
        occurredAt: requestedAt,
        payload: {
          ...baseRun,
          id,
          ordinal,
          userMessageId,
          rootNodeId,
          activeAttemptId: null,
          status,
          requestedAt,
          startedAt: requestedAt,
          completedAt: at(ordinal + 0.5),
        },
      });
      yield* store.apply({
        id: EventId.make(`event:${suffix}:message:${ordinal}`),
        type: "message.updated",
        threadId,
        runId: id,
        occurredAt: requestedAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: userMessageId,
          threadId,
          runId: id,
          nodeId: rootNodeId,
          role: "user",
          text: `Prompt ${ordinal}`,
          attachments: [],
          streaming: false,
          createdAt: requestedAt,
          updatedAt: requestedAt,
        },
      });
    }
    const addCompaction = (ordinal: number, status: "completed" | "failed" | "running") => {
      const updatedAt = at(ordinal + 0.5);
      return store.apply({
        id: EventId.make(`event:${suffix}:compaction:${ordinal}`),
        type: "turn-item.updated",
        threadId,
        runId: runId(ordinal),
        nodeId: nodeId(ordinal),
        driver,
        occurredAt: updatedAt,
        payload: {
          id: TurnItemId.make(`turn-item:${suffix}:compaction:${ordinal}`),
          type: "compaction",
          threadId,
          runId: runId(ordinal),
          nodeId: nodeId(ordinal),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 10 + 1,
          status,
          title: null,
          startedAt: at(ordinal),
          completedAt: status === "running" ? null : updatedAt,
          updatedAt,
          driver,
        },
      });
    };
    const readMessageIds = () =>
      store
        .getThreadRecords(threadId, ["messages"], {
          messageRoles: ["user"],
          recentCommandRuns: {
            keepRunIds: [],
            keepMessageId: MessageId.make(`message:${suffix}:missing`),
          },
        })
        .pipe(Effect.map((records) => records.messages.map((message) => message.id)));

    assert.deepEqual(yield* readMessageIds(), [8].map(messageId));
    yield* addCompaction(3, "completed");
    assert.deepEqual(yield* readMessageIds(), [8].map(messageId));

    yield* addCompaction(5, "completed");
    assert.deepEqual(yield* readMessageIds(), [8].map(messageId));

    yield* addCompaction(6, "completed");
    yield* addCompaction(7, "failed");
    yield* addCompaction(8, "running");
    assert.deepEqual(yield* readMessageIds(), [8].map(messageId));
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "defers completed folded turn rows on cold open and hydrates interim assistant messages on activity expand",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-04-01T12:00:00.000Z");
      const suffix = "deferred-completed-turn-hydration";
      const threadId = yield* addRolledBackRecoveryCandidate(suffix);
      const baseRun = (yield* store.getThreadProjection(threadId)).runs[0];
      assert.isDefined(baseRun);
      const runId = RunId.make(`run:${suffix}:completed`);
      const rootNodeId = NodeId.make(`node:${suffix}:completed`);
      const userMsgId = MessageId.make(`message:${suffix}:user`);
      const interimMsgId = MessageId.make(`message:${suffix}:interim`);
      const finalMsgId = MessageId.make(`message:${suffix}:final`);
      const userItemId = TurnItemId.make(`item:${suffix}:user`);
      const cmd1ItemId = TurnItemId.make(`item:${suffix}:cmd-1`);
      const interimItemId = TurnItemId.make(`item:${suffix}:interim`);
      const cmd2ItemId = TurnItemId.make(`item:${suffix}:cmd-2`);
      const finalItemId = TurnItemId.make(`item:${suffix}:final`);

      yield* store.apply({
        id: EventId.make(`event:${suffix}:run`),
        type: "run.created",
        threadId,
        runId,
        nodeId: rootNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          ...baseRun!,
          id: runId,
          ordinal: 2,
          userMessageId: userMsgId,
          rootNodeId,
          activeAttemptId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
        },
      });
      for (const [id, role, msgText] of [
        [userMsgId, "user", "Fix the bug"],
        [interimMsgId, "assistant", "Let me inspect the failing test."],
        [finalMsgId, "assistant", "Fixed the root cause and verified tests."],
      ] as const) {
        yield* store.apply({
          id: EventId.make(`event:${suffix}:msg:${id}`),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            createdBy: role === "user" ? "user" : "agent",
            creationSource: "web",
            id,
            threadId,
            runId,
            nodeId: rootNodeId,
            role,
            text: msgText,
            attachments: [],
            streaming: false,
            createdAt: now,
            updatedAt: now,
          },
        });
      }
      const items: ReadonlyArray<OrchestrationV2TurnItem> = [
        {
          id: userItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 10,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          createdBy: "user",
          creationSource: "web",
          type: "user_message",
          messageId: userMsgId,
          inputIntent: "turn_start",
          text: "Fix the bug",
          attachments: [],
        },
        {
          id: cmd1ItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 11,
          status: "completed",
          title: "pnpm test",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "command_execution",
          input: "pnpm test",
        },
        {
          id: interimItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 12,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "assistant_message",
          messageId: interimMsgId,
          text: "Let me inspect the failing test.",
          streaming: false,
        },
        {
          id: cmd2ItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 13,
          status: "completed",
          title: "pnpm typecheck",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "command_execution",
          input: "pnpm typecheck",
        },
        {
          id: finalItemId,
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 14,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "assistant_message",
          messageId: finalMsgId,
          text: "Fixed the root cause and verified tests.",
          streaming: false,
        },
      ];
      for (const item of items) {
        yield* store.apply({
          id: EventId.make(`event:${suffix}:item:${item.id}`),
          type: "turn-item.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: item,
        });
      }

      const snapshot = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 50,
        activityMode: "summary-v1",
      });
      assert.equal(snapshot.activityMode, "summary-v1");
      const bounded = buildBoundedThreadProjection({
        projection: snapshot.projection,
        snapshotSequence: snapshot.snapshotSequence,
        hasOlderTimelineRows: snapshot.hasOlderTimelineRows,
        activitySummaries: snapshot.activitySummaries,
      });
      assert.deepEqual(
        bounded.projection.visibleTurnItems.map((row) => row.sourceItemId),
        [userItemId, finalItemId],
      );
      assert.isTrue(bounded.projection.messages.some((message) => message.id === userMsgId));
      assert.isTrue(bounded.projection.messages.some((message) => message.id === finalMsgId));
      assert.isFalse(bounded.projection.messages.some((message) => message.id === interimMsgId));
      const completedSummary = bounded.activitySummaries?.find(
        (summary) => summary.groupStartItemId === userItemId,
      );
      assert.equal(completedSummary?.deferredTurn, true);

      // Expanding the fold hydrates commands + deferred interim assistant message + its message record.
      const expanded = yield* store.getThreadActivityPage({
        threadId,
        groupStartItemId: userItemId,
      });
      assert.deepEqual(
        expanded.items.map((row) => row.sourceItemId),
        [cmd1ItemId, interimItemId, cmd2ItemId],
      );
      assert.deepEqual(
        expanded.messages?.map((message) => message.id),
        [interimMsgId],
      );

      // Anchoring directly on the deferred interim assistant message also resolves it,
      // and turn-start / assistant-count probes use conversation_idx instead of walking tools.
      const sql = yield* SqlClient.SqlClient;
      const activityTrace = traceProjectionSql();
      const anchored = yield* store
        .getThreadActivityPage({
          threadId,
          anchorItemId: interimItemId,
        })
        .pipe(Effect.provideService(Statement.CurrentTransformer, activityTrace.transformer));
      assert.include(
        anchored.items.map((row) => row.sourceItemId),
        interimItemId,
      );
      assert.deepEqual(
        anchored.messages?.map((message) => message.id),
        [interimMsgId],
      );
      const conversationProbes = activityTrace.statements.filter(
        ([query]) =>
          query.includes("FROM orchestration_v2_projection_turn_items AS item") &&
          (query.includes("IN ('turn_start', 'queued_turn')") ||
            (query.includes("SELECT COUNT(*) AS count") &&
              query.includes("item.type = 'assistant_message'"))),
      );
      assert.isAtLeast(conversationProbes.length, 3);
      for (const [query, params] of conversationProbes) {
        const plan = (yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${query}`,
          params,
        ))
          .map((row) => row.detail)
          .join("\n");
        assert.include(plan, "orchestration_v2_projection_turn_items_conversation_idx");
      }
    }).pipe(Effect.provide(layerTest)),
);
