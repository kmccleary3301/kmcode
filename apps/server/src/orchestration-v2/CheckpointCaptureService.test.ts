import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { VcsProcessTimeoutError } from "@t3tools/contracts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerCheckpointDatabaseTest = SqlitePersistence.layerMemory;
const layerCheckpointStoresTest = Layer.mergeAll(
  layerCheckpointDatabaseTest,
  EventStore.layer.pipe(Layer.provideMerge(layerCheckpointDatabaseTest)),
  ProjectionStore.layer.pipe(Layer.provideMerge(layerCheckpointDatabaseTest)),
);
const layerCheckpointEventSinkTest = EventSink.layer.pipe(Layer.provide(layerCheckpointStoresTest));
const layerCheckpointServiceTest = Layer.mock(CheckpointService.CheckpointServiceV2)({
  materializeBaselineCheckpoint: () =>
    Effect.die("the ready baseline prevents baseline materialization"),
  capture: (input) =>
    Effect.succeed({
      id: CheckpointId.make("checkpoint:completion-sweep-captured"),
      threadId: input.scope.threadId,
      scopeId: input.scope.id,
      runId: input.runId,
      nodeId: input.nodeId,
      parentCheckpointId: null,
      ordinalWithinScope: input.ordinalWithinScope,
      appRunOrdinal: input.appRunOrdinal,
      ref: CheckpointRef.make("checkpoint-ref:completion-sweep"),
      status: "ready",
      files: [],
      capturedAt: input.capturedAt,
    } satisfies OrchestrationV2Checkpoint),
});
const layerCheckpointCaptureTest = CheckpointCaptureService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerCheckpointStoresTest,
      layerCheckpointEventSinkTest,
      IdAllocator.layer,
      layerCheckpointServiceTest,
    ),
  ),
);

const layerProjectionStoreTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  SqlitePersistence.layerMemory,
);

const threadId = ThreadId.make("thread:checkpoint-capture-delegated");
const projectId = ProjectId.make("project:checkpoint-capture-delegated");
const runId = RunId.make("run:checkpoint-capture-delegated");
const scopeId = CheckpointScopeId.make("scope:checkpoint-capture-delegated");
const rootNodeId = NodeId.make("node:checkpoint-capture-delegated-root");
const taskId = NodeId.make("node:checkpoint-capture-task");
const deliveryMessageId = MessageId.make("message:checkpoint-capture-delivery");
const providerThreadId = ProviderThreadId.make("provider-thread:checkpoint-capture-delegated");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} as const;

it.layer(layerProjectionStoreTest)("CheckpointCaptureServiceV2", (it) => {
  it.effect.each([false, true])(
    "keeps the run 2 checkpoint binding when run 4 re-upserts its missing root scope; real service=%s",
    (useRealCheckpointService) =>
      Effect.gen(function* () {
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const later = DateTime.add(now, { seconds: 1 });

        const staleDelegatedCompletion = {
          disposition: "open" as const,
          nextGeneration: 1,
          delivery: null,
        };
        const newerCohort = {
          disposition: "open" as const,
          nextGeneration: 2,
          delivery: {
            generation: 1,
            messageId: deliveryMessageId,
            taskIds: [taskId],
          },
        };
        const staleRun: OrchestrationV2Run = {
          id: runId,
          threadId,
          ordinal: 3,
          providerInstanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message:checkpoint-capture-user"),
          rootNodeId,
          activeAttemptId: null,
          status: "waiting",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
          // Snapshot taken before a concurrent cohort advanced during capture work.
          delegatedCompletion: staleDelegatedCompletion,
        };
        const rootNode = {
          id: rootNodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn" as const,
          status: "waiting" as const,
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: scopeId,
          startedAt: now,
          completedAt: null,
        };
        const scope = {
          id: scopeId,
          threadId,
          runId,
          nodeId: rootNodeId,
          parentScopeId: null,
          providerThreadId,
          kind: "root_run" as const,
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/tmp/non-git-checkpoint-capture",
          createdAt: now,
        };
        const providerThread = {
          id: providerThreadId,
          driver,
          providerInstanceId,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: rootNodeId,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle" as const,
          firstRunOrdinal: 1,
          lastRunOrdinal: 4,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        };
        const threadStartCheckpoint: OrchestrationV2Checkpoint = {
          id: CheckpointId.make("checkpoint:baseline-0"),
          threadId,
          scopeId,
          runId: null,
          nodeId: rootNodeId,
          parentCheckpointId: null,
          ordinalWithinScope: 0,
          appRunOrdinal: null,
          ref: CheckpointRef.make("checkpoint-ref:baseline-0"),
          status: "missing",
          files: [],
          capturedAt: now,
        };
        const firstRunId = RunId.make("run:checkpoint-capture-first");
        const firstRootNodeId = NodeId.make("node:checkpoint-capture-first-root");
        const firstCheckpointId = CheckpointId.make(
          `checkpoint:scope:${encodeURIComponent(scopeId)}:name:1`,
        );
        const firstRun: OrchestrationV2Run = {
          ...staleRun,
          id: firstRunId,
          ordinal: 1,
          userMessageId: MessageId.make("message:checkpoint-capture-first"),
          rootNodeId: firstRootNodeId,
          status: "completed",
          completedAt: now,
          checkpointId: firstCheckpointId,
        };
        const firstCheckpoint: OrchestrationV2Checkpoint = {
          id: firstCheckpointId,
          threadId,
          scopeId,
          runId: firstRunId,
          nodeId: firstRootNodeId,
          parentCheckpointId: threadStartCheckpoint.id,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          ref: CheckpointRef.make("checkpoint-ref:captured-1"),
          status: "missing",
          files: [],
          capturedAt: now,
        };
        const previousRunId = RunId.make("run:checkpoint-capture-previous");
        const previousRootNodeId = NodeId.make("node:checkpoint-capture-previous-root");
        const previousCheckpointId = CheckpointId.make(
          `checkpoint:scope:${encodeURIComponent(scopeId)}:name:2`,
        );
        const previousRun: OrchestrationV2Run = {
          ...staleRun,
          id: previousRunId,
          ordinal: 2,
          userMessageId: MessageId.make("message:checkpoint-capture-previous"),
          rootNodeId: previousRootNodeId,
          status: "completed",
          completedAt: now,
          checkpointId: previousCheckpointId,
        };
        const previousCheckpoint = {
          id: previousCheckpointId,
          threadId,
          scopeId,
          runId: previousRunId,
          nodeId: previousRootNodeId,
          parentCheckpointId: firstCheckpoint.id,
          ordinalWithinScope: 2,
          appRunOrdinal: 2,
          ref: CheckpointRef.make("checkpoint-ref:captured-2"),
          status: "missing",
          files: [],
          capturedAt: now,
        } satisfies OrchestrationV2Checkpoint;
        const queuedRunId = RunId.make("run:checkpoint-capture-queued");
        const queuedRootNodeId = NodeId.make("node:checkpoint-capture-queued-root");
        const queuedRun: OrchestrationV2Run = {
          ...staleRun,
          id: queuedRunId,
          ordinal: 4,
          userMessageId: MessageId.make("message:checkpoint-capture-queued"),
          rootNodeId: queuedRootNodeId,
          status: "queued",
          requestedAt: later,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
        };
        const queuedScope = {
          ...scope,
          runId: queuedRunId,
          nodeId: queuedRootNodeId,
          createdAt: later,
        };
        const captured: OrchestrationV2Checkpoint = {
          // Real capture allocates this id; the cases share one projection database.
          id: CheckpointId.make(`checkpoint:scope:${encodeURIComponent(scopeId)}:name:3`),
          threadId,
          scopeId,
          runId,
          nodeId: rootNodeId,
          parentCheckpointId: previousCheckpoint.id,
          ordinalWithinScope: 3,
          appRunOrdinal: 3,
          ref: CheckpointRef.make("checkpoint-ref:completion-sweep"),
          status: "missing",
          files: [],
          capturedAt: now,
        };

        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:thread"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId,
            title: "Checkpoint capture delegated completion",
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
        const additionalRuns = [
          { name: "first", run: firstRun },
          { name: "queued", run: queuedRun },
        ] satisfies ReadonlyArray<{ readonly name: string; readonly run: OrchestrationV2Run }>;
        for (const { name, run } of additionalRuns) {
          yield* projectionStore.apply({
            id: EventId.make(`event:checkpoint-capture:run-${name}`),
            type: "run.updated",
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId ?? undefined,
            providerInstanceId,
            occurredAt: now,
            payload: run,
          });
        }
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:run-previous"),
          type: "run.updated",
          threadId,
          runId: previousRunId,
          nodeId: rootNodeId,
          providerInstanceId,
          occurredAt: now,
          payload: previousRun,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:run-stale"),
          type: "run.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId,
          occurredAt: now,
          payload: staleRun,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:node"),
          type: "node.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId,
          occurredAt: now,
          payload: rootNode,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:provider-thread"),
          type: "provider-thread.updated",
          threadId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: providerThread,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:scope"),
          type: "checkpoint-scope.created",
          threadId,
          runId,
          nodeId: rootNodeId,
          occurredAt: now,
          payload: scope,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:baseline"),
          type: "checkpoint.captured",
          threadId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: threadStartCheckpoint,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:first-checkpoint"),
          type: "checkpoint.captured",
          threadId,
          nodeId: firstCheckpoint.nodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: firstCheckpoint,
        });
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:previous-checkpoint"),
          type: "checkpoint.captured",
          threadId,
          runId: previousRunId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId,
          occurredAt: now,
          payload: previousCheckpoint,
        });
        // Run 4 was queued while run 3 worked; its scope upsert must not erase run 2's checkpoint.
        yield* projectionStore.apply({
          id: EventId.make("event:checkpoint-capture:queued-scope"),
          type: "checkpoint-scope.created",
          threadId,
          runId: queuedRunId,
          nodeId: queuedRootNodeId,
          occurredAt: later,
          payload: queuedScope,
        });
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            parent_item_id, ordinal, type, status, updated_at, payload_json)
          VALUES ('obsolete-history', ${threadId}, ${runId}, ${rootNodeId}, NULL, NULL,
            NULL, 1, 'assistant_message', 'completed', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        yield* sql`UPDATE orchestration_v2_projection_checkpoints
          SET payload_json = json_set(payload_json, '$.files', 'obsolete file summary')
          WHERE checkpoint_id = ${threadStartCheckpoint.id}`;
        assert.equal(
          (yield* Effect.exit(projectionStore.getThreadProjection(threadId)))._tag,
          "Failure",
        );

        const committed = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
        const layerCapture = CheckpointCaptureService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              useRealCheckpointService
                ? CheckpointService.layer.pipe(
                    Layer.provide(
                      Layer.mergeAll(
                        IdAllocator.layer,
                        NodeCrypto.layer,
                        Layer.mock(CheckpointStore.CheckpointStore)({
                          isGitRepository: () => Effect.succeed(false),
                          captureCheckpoint: () => Effect.succeed("captured"),
                          copyCheckpointRefIfUnchanged: () => Effect.succeed(false),
                          hasCheckpointRef: () =>
                            Effect.fail(
                              new VcsProcessTimeoutError({
                                operation: "test.hasCheckpointRef",
                                command: "git",
                                cwd: "/repo",
                                timeoutMs: 30000,
                              }),
                            ),
                        }),
                      ),
                    ),
                  )
                : Layer.mock(CheckpointService.CheckpointServiceV2)({
                    materializeBaselineCheckpoint: () =>
                      Effect.die(
                        "existing checkpoint ordinals must prevent baseline materialization",
                      ),
                    capture: () => Effect.succeed(captured),
                  }),
              Layer.mock(EventSink.EventSinkV2)({
                commitCommand: (input) =>
                  Ref.set(committed, input.events).pipe(
                    Effect.as({
                      commandId: input.commandId,
                      committed: true,
                      sequence: 1,
                      events: input.events,
                      effects: [],
                    } as never),
                  ),
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* CheckpointCaptureService.CheckpointCaptureServiceV2;
          const incomplete = yield* service
            .execute({ threadId, runId, scopeId: CheckpointScopeId.make("missing-scope") })
            .pipe(Effect.flip);
          assert.instanceOf(incomplete, CheckpointCaptureService.CheckpointCaptureExecutionError);
          // Capture reads the waiting run while the projection still holds the stale cohort.
          yield* service.execute({ threadId, runId, scopeId });

          const events = yield* Ref.get(committed);
          const runUpdated = events.find((event) => event.type === "run.updated");
          assert.isDefined(runUpdated);
          if (runUpdated?.type !== "run.updated") return;
          const capturedEvent = events.find(
            (event) =>
              event.type === "checkpoint.captured" && event.payload.ordinalWithinScope === 3,
          );
          assert.equal(capturedEvent?.type, "checkpoint.captured");
          if (capturedEvent?.type !== "checkpoint.captured") return;
          assert.equal(
            runUpdated.payload.checkpointId,
            useRealCheckpointService ? capturedEvent.payload.id : captured.id,
          );
          assert.equal(capturedEvent.payload.status, "missing");
          assert.deepEqual(capturedEvent.payload.files, []);
          assert.isFalse(
            events.some(
              (event) =>
                event.type === "checkpoint.captured" && event.payload.ordinalWithinScope === 2,
            ),
            "run 3 capture must not materialize over run 2's existing checkpoint",
          );
          assert.isUndefined(
            runUpdated.payload.delegatedCompletion,
            "checkpoint capture must omit delegatedCompletion so ProjectionStore can keep a newer cohort",
          );

          // Race: a newer cohort lands on the projection after capture read the stale
          // waiting run and before the capture command's run.updated is applied.
          yield* projectionStore.apply({
            id: EventId.make("event:checkpoint-capture:newer-cohort"),
            type: "run.updated",
            threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId,
            occurredAt: later,
            payload: {
              ...staleRun,
              delegatedCompletion: newerCohort,
            },
          });

          // Apply the real capture-emitted run.updated through ProjectionStore.
          yield* projectionStore.apply(runUpdated);
          for (const event of events) {
            if (event.type === "checkpoint.captured") {
              yield* projectionStore.apply(event);
            }
          }
          const projectedRun = (yield* projectionStore.getCheckpointCaptureContext(threadId, {
            runId,
            scopeId,
          })).run;
          assert.isDefined(projectedRun);
          assert.equal(projectedRun?.status, "completed");
          assert.equal(projectedRun?.checkpointId, runUpdated.payload.checkpointId);
          const checkpointContext = yield* projectionStore.getCheckpointContext(threadId);
          const retainedRunCheckpoint = checkpointContext.checkpoints.find(
            (checkpoint) => checkpoint.scopeId === scopeId && checkpoint.ordinalWithinScope === 2,
          );
          assert.equal(retainedRunCheckpoint?.runId, previousRunId);
          assert.equal(retainedRunCheckpoint?.appRunOrdinal, 2);
          const queuedProjection = yield* projectionStore.getCheckpointCaptureContext(threadId, {
            runId: queuedRunId,
            scopeId,
          });
          assert.equal(queuedProjection.run?.status, "queued");
          assert.equal(queuedProjection.scope?.runId, queuedRunId);
          assert.deepEqual(queuedProjection.scope?.createdAt, later);
          const firstProjection = yield* projectionStore.getCheckpointCaptureContext(threadId, {
            runId: firstRunId,
            scopeId,
          });
          const previousProjection = yield* projectionStore.getCheckpointCaptureContext(threadId, {
            runId: previousRunId,
            scopeId,
          });
          assert.equal(firstProjection.run?.status, "completed");
          assert.equal(previousProjection.run?.status, "completed");
          assert.deepEqual(projectedRun?.delegatedCompletion?.delivery?.taskIds, [taskId]);
          // The persisted completion is the at-least-once capture receipt.
          yield* Ref.set(committed, []);
          yield* service.execute({ threadId, runId, scopeId });
          assert.deepEqual(yield* Ref.get(committed), []);
        }).pipe(Effect.provide(layerCapture));
      }),
  );

  it.layer(layerCheckpointCaptureTest)(
    "interrupts an unstarted leftover tool item while preserving live background work",
    (it) =>
      it.effect("completes the run and retains provider-tracked background bash", () =>
        Effect.gen(function* () {
          const eventSink = yield* EventSink.EventSinkV2;
          const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
          const captureService = yield* CheckpointCaptureService.CheckpointCaptureServiceV2;
          const now = yield* DateTime.now;
          const sweepThreadId = ThreadId.make("thread:checkpoint-capture-item-sweep");
          const sweepRunId = RunId.make("run:checkpoint-capture-item-sweep");
          const sweepScopeId = CheckpointScopeId.make("scope:checkpoint-capture-item-sweep");
          const sweepRootNodeId = NodeId.make("node:checkpoint-capture-item-sweep-root");
          const sweepProviderThreadId = ProviderThreadId.make(
            "provider-thread:checkpoint-capture-item-sweep",
          );
          const todoItem: OrchestrationV2TurnItem = {
            id: TurnItemId.make("turn-item:checkpoint-capture-unstarted-todo"),
            threadId: sweepThreadId,
            runId: sweepRunId,
            nodeId: sweepRootNodeId,
            providerThreadId: sweepProviderThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "pending",
            title: "todo",
            startedAt: null,
            completedAt: null,
            updatedAt: now,
            type: "dynamic_tool",
            toolName: "todo",
            input: { op: "done" },
          };
          const backgroundBash: OrchestrationV2TurnItem = {
            id: TurnItemId.make("turn-item:checkpoint-capture-live-bash"),
            threadId: sweepThreadId,
            runId: sweepRunId,
            nodeId: sweepRootNodeId,
            providerThreadId: sweepProviderThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "running",
            title: "background bash",
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "command_execution",
            input: "sleep 600",
          };
          const run: OrchestrationV2Run = {
            id: sweepRunId,
            threadId: sweepThreadId,
            ordinal: 1,
            providerInstanceId,
            modelSelection,
            providerThreadId: sweepProviderThreadId,
            userMessageId: MessageId.make("message:checkpoint-capture-item-sweep"),
            rootNodeId: sweepRootNodeId,
            activeAttemptId: null,
            status: "waiting",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          };
          const rootNode = {
            id: sweepRootNodeId,
            threadId: sweepThreadId,
            runId: sweepRunId,
            parentNodeId: null,
            rootNodeId: sweepRootNodeId,
            kind: "root_turn" as const,
            status: "waiting" as const,
            countsForRun: true,
            providerThreadId: sweepProviderThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: sweepScopeId,
            startedAt: now,
            completedAt: null,
          };
          const scope = {
            id: sweepScopeId,
            threadId: sweepThreadId,
            runId: sweepRunId,
            nodeId: sweepRootNodeId,
            parentScopeId: null,
            providerThreadId: sweepProviderThreadId,
            kind: "root_run" as const,
            ordinalWithinParent: 0,
            advancesAppRunCount: true,
            cwd: "/repo",
            createdAt: now,
          };
          const providerThread = {
            id: sweepProviderThreadId,
            driver,
            providerInstanceId,
            providerSessionId: null,
            appThreadId: sweepThreadId,
            ownerNodeId: sweepRootNodeId,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle" as const,
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [
              {
                taskId: String(backgroundBash.id),
                kind: "command" as const,
                description: "background bash",
              },
            ],
            createdAt: now,
            updatedAt: now,
          };
          const baseline = {
            id: CheckpointId.make("checkpoint:completion-sweep-baseline"),
            threadId: sweepThreadId,
            scopeId: sweepScopeId,
            runId: null,
            nodeId: sweepRootNodeId,
            parentCheckpointId: null,
            ordinalWithinScope: 0,
            appRunOrdinal: null,
            ref: CheckpointRef.make("checkpoint-ref:completion-sweep-baseline"),
            status: "ready" as const,
            files: [],
            capturedAt: now,
          };

          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-thread"),
                type: "thread.created",
                threadId: sweepThreadId,
                occurredAt: now,
                payload: {
                  createdBy: "user",
                  creationSource: "web",
                  id: sweepThreadId,
                  projectId,
                  title: "Checkpoint capture item sweep",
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
                    rootThreadId: sweepThreadId,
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
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-run"),
                type: "run.created",
                threadId: sweepThreadId,
                runId: sweepRunId,
                providerInstanceId,
                occurredAt: now,
                payload: run,
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-node"),
                type: "node.updated",
                threadId: sweepThreadId,
                runId: sweepRunId,
                nodeId: sweepRootNodeId,
                providerInstanceId,
                occurredAt: now,
                payload: rootNode,
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-provider"),
                type: "provider-thread.updated",
                threadId: sweepThreadId,
                providerInstanceId,
                occurredAt: now,
                payload: providerThread,
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-scope"),
                type: "checkpoint-scope.created",
                threadId: sweepThreadId,
                runId: sweepRunId,
                nodeId: sweepRootNodeId,
                occurredAt: now,
                payload: scope,
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-baseline"),
                type: "checkpoint.captured",
                threadId: sweepThreadId,
                nodeId: sweepRootNodeId,
                driver,
                providerInstanceId,
                occurredAt: now,
                payload: baseline,
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-todo"),
                type: "turn-item.updated",
                threadId: sweepThreadId,
                runId: sweepRunId,
                nodeId: sweepRootNodeId,
                providerInstanceId,
                occurredAt: now,
                payload: todoItem,
              },
              {
                id: EventId.make("event:checkpoint-capture-item-sweep-bash"),
                type: "turn-item.updated",
                threadId: sweepThreadId,
                runId: sweepRunId,
                nodeId: sweepRootNodeId,
                providerInstanceId,
                occurredAt: now,
                payload: backgroundBash,
              },
            ],
          });

          yield* captureService.execute({
            threadId: sweepThreadId,
            runId: sweepRunId,
            scopeId: sweepScopeId,
          });

          const completed = yield* projectionStore.getThreadProjection(sweepThreadId);
          assert.equal(
            completed.runs.find((candidate) => candidate.id === sweepRunId)?.status,
            "completed",
          );
          assert.equal(
            completed.turnItems.find((item) => item.id === todoItem.id)?.status,
            "interrupted",
          );
          assert.equal(
            completed.turnItems.find((item) => item.id === backgroundBash.id)?.status,
            "running",
          );
        }),
      ),
  );

  // Capture and rollback share the thread's effect lane, so a rollback can only
  // commit before a capture runs: while it waits out a retry, or when a restart
  // requeues it behind a pending rollback. It must not revive the run.
  it.effect("does not capture a stopped run that a rollback already discarded", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const stoppedThreadId = ThreadId.make("thread:checkpoint-capture-rolled-back");
      const stoppedRunId = RunId.make("run:checkpoint-capture-rolled-back");
      yield* projectionStore.apply({
        id: EventId.make("event:checkpoint-capture-rolled-back:thread"),
        type: "thread.created",
        threadId: stoppedThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: stoppedThreadId,
          projectId,
          title: "Checkpoint capture after rollback",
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
            rootThreadId: stoppedThreadId,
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
      const stoppedRun: OrchestrationV2Run = {
        id: stoppedRunId,
        threadId: stoppedThreadId,
        ordinal: 2,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make("message:checkpoint-capture-rolled-back"),
        rootNodeId,
        activeAttemptId: null,
        status: "interrupted",
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      };
      // The rollback's write, which landed before the capture ran.
      yield* projectionStore.apply({
        id: EventId.make("event:checkpoint-capture-rolled-back:run"),
        type: "run.updated",
        threadId: stoppedThreadId,
        runId: stoppedRunId,
        providerInstanceId,
        occurredAt: now,
        payload: { ...stoppedRun, status: "rolled_back" },
      });

      const committed = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
      const layerCapture = CheckpointCaptureService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            Layer.mock(CheckpointService.CheckpointServiceV2)({
              materializeBaselineCheckpoint: () => Effect.die("a discarded run has no baseline"),
              capture: () => Effect.die("a discarded run must not be captured"),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              commitCommand: (input) =>
                Ref.set(committed, input.events).pipe(Effect.as({ committed: true } as never)),
            }),
          ),
        ),
      );

      // Settles without retrying, and commits nothing that would revive the run.
      yield* CheckpointCaptureService.CheckpointCaptureServiceV2.pipe(
        Effect.flatMap((service) =>
          service.execute({ threadId: stoppedThreadId, runId: stoppedRunId, scopeId }),
        ),
        Effect.provide(layerCapture),
      );

      assert.deepEqual(yield* Ref.get(committed), []);
      const projected = yield* projectionStore.getCheckpointCaptureContext(stoppedThreadId, {
        runId: stoppedRunId,
        scopeId,
      });
      assert.equal(projected.run?.status, "rolled_back");
      assert.isNull(projected.run?.checkpointId ?? null);
    }),
  );

  // A cancelled run's checkpoint is the rollback point for the message after
  // it, so capture records it without reporting the run as completed.
  it.effect("records the checkpoint of a cancelled run and keeps it cancelled", () =>
    Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const cancelledAt = DateTime.add(now, { seconds: 1 });
      const cancelledThreadId = ThreadId.make("thread:checkpoint-capture-cancelled");
      const cancelledRunId = RunId.make("run:checkpoint-capture-cancelled");
      const cancelledScopeId = CheckpointScopeId.make("scope:checkpoint-capture-cancelled");
      const cancelledRootNodeId = NodeId.make("node:checkpoint-capture-cancelled-root");
      const cancelledProviderThreadId = ProviderThreadId.make(
        "provider-thread:checkpoint-capture-cancelled",
      );
      yield* projectionStore.apply({
        id: EventId.make("event:checkpoint-capture-cancelled:thread"),
        type: "thread.created",
        threadId: cancelledThreadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: cancelledThreadId,
          projectId,
          title: "Checkpoint capture after cancel",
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
            rootThreadId: cancelledThreadId,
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
      const runningRun: OrchestrationV2Run = {
        id: cancelledRunId,
        threadId: cancelledThreadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: cancelledProviderThreadId,
        userMessageId: MessageId.make("message:checkpoint-capture-cancelled"),
        rootNodeId: cancelledRootNodeId,
        activeAttemptId: null,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const runningRootNode = {
        id: cancelledRootNodeId,
        threadId: cancelledThreadId,
        runId: cancelledRunId,
        parentNodeId: null,
        rootNodeId: cancelledRootNodeId,
        kind: "root_turn" as const,
        status: "running" as const,
        countsForRun: true,
        providerThreadId: cancelledProviderThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: cancelledScopeId,
        startedAt: now,
        completedAt: null,
      };
      const scope = {
        id: cancelledScopeId,
        threadId: cancelledThreadId,
        runId: cancelledRunId,
        nodeId: cancelledRootNodeId,
        parentScopeId: null,
        providerThreadId: cancelledProviderThreadId,
        kind: "root_run" as const,
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/repo",
        createdAt: now,
      };
      yield* projectionStore.apply({
        id: EventId.make("event:checkpoint-capture-cancelled:provider-thread"),
        type: "provider-thread.updated",
        threadId: cancelledThreadId,
        nodeId: cancelledRootNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: cancelledProviderThreadId,
          driver,
          providerInstanceId,
          providerSessionId: null,
          appThreadId: cancelledThreadId,
          ownerNodeId: cancelledRootNodeId,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projectionStore.apply({
        id: EventId.make("event:checkpoint-capture-cancelled:scope"),
        type: "checkpoint-scope.created",
        threadId: cancelledThreadId,
        runId: cancelledRunId,
        nodeId: cancelledRootNodeId,
        occurredAt: now,
        payload: scope,
      });
      yield* projectionStore.apply({
        id: EventId.make("event:checkpoint-capture-cancelled:baseline"),
        type: "checkpoint.captured",
        threadId: cancelledThreadId,
        nodeId: cancelledRootNodeId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: CheckpointId.make("checkpoint:cancelled-baseline-0"),
          threadId: cancelledThreadId,
          scopeId: cancelledScopeId,
          runId: null,
          nodeId: cancelledRootNodeId,
          parentCheckpointId: null,
          ordinalWithinScope: 0,
          appRunOrdinal: null,
          ref: CheckpointRef.make("checkpoint-ref:cancelled-baseline-0"),
          status: "ready",
          files: [],
          capturedAt: now,
        },
      });
      // The turn runs, then finalizes as cancelled the way RunExecutionService
      // writes it, which also enqueues this capture.
      for (const [status, completedAt] of [
        ["running", null],
        ["cancelled", cancelledAt],
      ] as const) {
        yield* projectionStore.apply({
          id: EventId.make(`event:checkpoint-capture-cancelled:run-${status}`),
          type: "run.updated",
          threadId: cancelledThreadId,
          runId: cancelledRunId,
          nodeId: cancelledRootNodeId,
          providerInstanceId,
          occurredAt: completedAt ?? now,
          payload: { ...runningRun, status, completedAt },
        });
        yield* projectionStore.apply({
          id: EventId.make(`event:checkpoint-capture-cancelled:node-${status}`),
          type: "node.updated",
          threadId: cancelledThreadId,
          runId: cancelledRunId,
          nodeId: cancelledRootNodeId,
          providerInstanceId,
          occurredAt: completedAt ?? now,
          payload: { ...runningRootNode, status, completedAt },
        });
      }

      const captured = {
        id: CheckpointId.make("checkpoint:cancelled-captured-1"),
        threadId: cancelledThreadId,
        scopeId: cancelledScopeId,
        runId: cancelledRunId,
        nodeId: cancelledRootNodeId,
        parentCheckpointId: CheckpointId.make("checkpoint:cancelled-baseline-0"),
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("checkpoint-ref:cancelled-captured-1"),
        status: "ready" as const,
        files: [],
        capturedAt: cancelledAt,
      };
      const commits = yield* Ref.make(0);
      const layerCapture = CheckpointCaptureService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            Layer.mock(CheckpointService.CheckpointServiceV2)({
              materializeBaselineCheckpoint: () =>
                Effect.die("baseline materialization must be skipped when ordinal 0 is ready"),
              capture: () => Effect.succeed(captured),
            }),
            // Commit straight into the projection so the test reads what a
            // client would see after the capture lands.
            Layer.mock(EventSink.EventSinkV2)({
              commitCommand: (input) =>
                Effect.forEach(input.events, (event) => projectionStore.apply(event)).pipe(
                  Effect.andThen(Ref.update(commits, (count) => count + 1)),
                  Effect.as({ committed: true } as never),
                  Effect.orDie,
                ),
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const service = yield* CheckpointCaptureService.CheckpointCaptureServiceV2;
        yield* service.execute({
          threadId: cancelledThreadId,
          runId: cancelledRunId,
          scopeId: cancelledScopeId,
        });
        // A redelivered effect finds the recorded checkpoint and commits nothing.
        yield* service.execute({
          threadId: cancelledThreadId,
          runId: cancelledRunId,
          scopeId: cancelledScopeId,
        });
      }).pipe(Effect.provide(layerCapture));

      assert.equal(yield* Ref.get(commits), 1);
      const projected = yield* projectionStore.getCheckpointCaptureContext(cancelledThreadId, {
        runId: cancelledRunId,
        scopeId: cancelledScopeId,
      });
      assert.equal(projected.run?.status, "cancelled");
      assert.equal(projected.run?.checkpointId, captured.id);
      const completedAt = projected.run?.completedAt;
      assert.equal(
        completedAt ? DateTime.formatIso(completedAt) : completedAt,
        DateTime.formatIso(cancelledAt),
      );
      assert.equal(projected.rootNode?.status, "cancelled");
      assert.isTrue(projected.hasThreadStartCheckpoint);
      assert.isTrue(projected.hasBaselineCheckpoint);
    }),
  );
});
