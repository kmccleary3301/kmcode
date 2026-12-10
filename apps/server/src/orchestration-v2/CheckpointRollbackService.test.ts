import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import {
  ContextHandoffId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Layer from "effect/Layer";

import { resolveCodexRollbackTurnCount } from "./Adapters/CodexAdapterV2.ts";
import { isCheckpointRestoreIsolated } from "./CheckpointRestoreSafety.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import type { ProviderAdapterV2RollbackThreadInput } from "./ProviderAdapter.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

// A root that does not exist never overlaps, so other owners decide isolation.
const unrelatedProject = Option.some({
  workspaceRoot: "/nonexistent/t3-rollback-project",
} as never);
const layerCheckpointRollbackService = CheckpointRollbackService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeed(unrelatedProject) }),
    ),
  ),
);

it.effect("rejects a non-ready checkpoint before opening a session or restoring files", () => {
  const threadId = ThreadId.make("thread:rollback-non-ready");
  const providerThreadId = ProviderThreadId.make("provider-thread:rollback-non-ready");
  const providerSessionId = ProviderSessionId.make("provider-session:rollback-non-ready");
  const checkpointId = CheckpointId.make("checkpoint:rollback-non-ready");
  const scopeId = CheckpointScopeId.make("checkpoint-scope:rollback-non-ready");
  const providerInstanceId = ProviderInstanceId.make("provider_rollback_non_ready");
  const restore = vi.fn(() => Effect.die("checkpoint restore must not run"));
  const open = vi.fn(() => Effect.die("provider session open must not run"));
  const resolveRuntimePolicy = vi.fn(() => Effect.die("runtime policy resolution must not run"));
  const projection = {
    thread: {
      worktreePath: process.cwd(),
      activeProviderThreadId: providerThreadId,
      modelSelection: { instanceId: providerInstanceId, model: "test-model" },
    },
    providerThreads: [{ id: providerThreadId, providerSessionId, providerInstanceId }],
    checkpoints: [{ id: checkpointId, scopeId, status: "stale" }],
    checkpointScopes: [{ id: scopeId, cwd: process.cwd() }],
  } as unknown as OrchestrationV2ThreadProjection;
  const layerTest = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointService.CheckpointServiceV2)({ restore }),
        Layer.mock(EventSink.EventSinkV2)({}),
        IdAllocator.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: [],
              archivedThreads: [],
            }),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ open }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: resolveRuntimePolicy }),
      ),
    ),
  );

  return Effect.gen(function* () {
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const error = yield* service
      .execute({
        threadId,
        providerThreadId,
        checkpointId,
        scopeId,
        restoreFiles: true,
      })
      .pipe(Effect.flip);

    assert.equal(error.reason, "rollback-target-invalid");
    assert.equal(
      error.message,
      `Rollback target ${checkpointId} for provider thread ${providerThreadId} on thread ${threadId} is incomplete or invalid.`,
    );
    assert.equal(error.cause, undefined);
    assert.equal(resolveRuntimePolicy.mock.calls.length, 0);
    assert.equal(open.mock.calls.length, 0);
    assert.equal(restore.mock.calls.length, 0);
  }).pipe(Effect.provide(layerTest));
});

it.effect("rejects a rollback when another provider thread became active", () => {
  const threadId = ThreadId.make("thread:rollback-inactive-provider-thread");
  const requestedProviderThreadId = ProviderThreadId.make(
    "provider-thread:rollback-inactive-provider-thread:requested",
  );
  const activeProviderThreadId = ProviderThreadId.make(
    "provider-thread:rollback-inactive-provider-thread:active",
  );
  const providerSessionId = ProviderSessionId.make(
    "provider-session:rollback-inactive-provider-thread",
  );
  const checkpointId = CheckpointId.make("checkpoint:rollback-inactive-provider-thread");
  const scopeId = CheckpointScopeId.make("checkpoint-scope:rollback-inactive-provider-thread");
  const providerInstanceId = ProviderInstanceId.make("provider_rollback_inactive_provider_thread");
  const restore = vi.fn(() => Effect.die("checkpoint restore must not run"));
  const open = vi.fn(() => Effect.die("provider session open must not run"));
  const resolveRuntimePolicy = vi.fn(() => Effect.die("runtime policy resolution must not run"));
  const projection = {
    thread: {
      activeProviderThreadId,
      modelSelection: { instanceId: providerInstanceId, model: "test-model" },
    },
    providerThreads: [
      {
        id: requestedProviderThreadId,
        providerSessionId,
        providerInstanceId,
      },
    ],
    checkpoints: [{ id: checkpointId, scopeId, status: "ready" }],
    checkpointScopes: [{ id: scopeId, cwd: process.cwd() }],
  } as unknown as OrchestrationV2ThreadProjection;
  const layerTest = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointService.CheckpointServiceV2)({ restore }),
        Layer.mock(EventSink.EventSinkV2)({}),
        IdAllocator.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: [],
              archivedThreads: [],
            }),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ open }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: resolveRuntimePolicy }),
      ),
    ),
  );

  return Effect.gen(function* () {
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const error = yield* service
      .execute({
        threadId,
        providerThreadId: requestedProviderThreadId,
        checkpointId,
        scopeId,
      })
      .pipe(Effect.flip);

    assert.equal(error.reason, "active-provider-changed");
    assert.equal(
      error.message,
      `Active provider changed before rollback target ${checkpointId} could execute on thread ${threadId}.`,
    );
    assert.equal(error.cause, undefined);
    assert.equal(resolveRuntimePolicy.mock.calls.length, 0);
    assert.equal(open.mock.calls.length, 0);
    assert.equal(restore.mock.calls.length, 0);
  }).pipe(Effect.provide(layerTest));
});

it.effect("rejects a rollback when provider selection changed before execution", () => {
  const threadId = ThreadId.make("thread:rollback-provider-selection-changed");
  const providerThreadId = ProviderThreadId.make(
    "provider-thread:rollback-provider-selection-changed",
  );
  const providerSessionId = ProviderSessionId.make(
    "provider-session:rollback-provider-selection-changed",
  );
  const checkpointId = CheckpointId.make("checkpoint:rollback-provider-selection-changed");
  const scopeId = CheckpointScopeId.make("checkpoint-scope:rollback-provider-selection-changed");
  const originalProviderInstanceId = ProviderInstanceId.make(
    "provider_rollback_provider_selection_changed_original",
  );
  const selectedProviderInstanceId = ProviderInstanceId.make(
    "provider_rollback_provider_selection_changed_selected",
  );
  const restore = vi.fn(() => Effect.die("checkpoint restore must not run"));
  const open = vi.fn(() => Effect.die("provider session open must not run"));
  const resolveRuntimePolicy = vi.fn(() => Effect.die("runtime policy resolution must not run"));
  const projection = {
    thread: {
      worktreePath: process.cwd(),
      activeProviderThreadId: providerThreadId,
      modelSelection: { instanceId: selectedProviderInstanceId, model: "test-model" },
    },
    providerThreads: [
      {
        id: providerThreadId,
        providerSessionId,
        providerInstanceId: originalProviderInstanceId,
      },
    ],
    checkpoints: [{ id: checkpointId, scopeId, status: "ready" }],
    checkpointScopes: [{ id: scopeId, cwd: process.cwd() }],
  } as unknown as OrchestrationV2ThreadProjection;
  const layerTest = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointService.CheckpointServiceV2)({ restore }),
        Layer.mock(EventSink.EventSinkV2)({}),
        IdAllocator.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: [],
              archivedThreads: [],
            }),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ open }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: resolveRuntimePolicy }),
      ),
    ),
  );

  return Effect.gen(function* () {
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const error = yield* service
      .execute({
        threadId,
        providerThreadId,
        checkpointId,
        scopeId,
      })
      .pipe(Effect.flip);

    assert.equal(error.reason, "active-provider-changed");
    assert.equal(
      error.message,
      `Active provider changed before rollback target ${checkpointId} could execute on thread ${threadId}.`,
    );
    assert.equal(error.cause, undefined);
    assert.equal(resolveRuntimePolicy.mock.calls.length, 0);
    assert.equal(open.mock.calls.length, 0);
    assert.equal(restore.mock.calls.length, 0);
  }).pipe(Effect.provide(layerTest));
});

it.effect("reports a missing provider turn as a structured rollback failure", () => {
  const threadId = ThreadId.make("thread:rollback-provider-turn-unavailable");
  const providerThreadId = ProviderThreadId.make(
    "provider-thread:rollback-provider-turn-unavailable",
  );
  const providerSessionId = ProviderSessionId.make(
    "provider-session:rollback-provider-turn-unavailable",
  );
  const checkpointId = CheckpointId.make("checkpoint:rollback-provider-turn-unavailable");
  const scopeId = CheckpointScopeId.make("checkpoint-scope:rollback-provider-turn-unavailable");
  const providerInstanceId = ProviderInstanceId.make("provider_rollback_provider_turn_unavailable");
  const restore = vi.fn(() => Effect.die("checkpoint restore must not run"));
  const projection = {
    thread: {
      worktreePath: process.cwd(),
      activeProviderThreadId: providerThreadId,
      modelSelection: { instanceId: providerInstanceId, model: "test-model" },
    },
    providerThreads: [{ id: providerThreadId, providerSessionId, providerInstanceId }],
    providerSessions: [],
    checkpoints: [{ id: checkpointId, scopeId, status: "ready", appRunOrdinal: 1 }],
    checkpointScopes: [{ id: scopeId, cwd: process.cwd() }],
    runs: [],
    attempts: [],
    providerTurns: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const layerTest = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointService.CheckpointServiceV2)({ restore }),
        Layer.mock(EventSink.EventSinkV2)({}),
        IdAllocator.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: [],
              archivedThreads: [],
            }),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open: () => Effect.succeed({} as never),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: () => Effect.succeed({} as never),
        }),
      ),
    ),
  );

  return Effect.gen(function* () {
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const error = yield* service
      .execute({
        threadId,
        providerThreadId,
        checkpointId,
        scopeId,
      })
      .pipe(Effect.flip);

    assert.equal(error.reason, "provider-turn-unavailable");
    assert.equal(
      error.message,
      `Provider turn for rollback target ${checkpointId} is unavailable on provider thread ${providerThreadId}.`,
    );
    assert.equal(error.cause, undefined);
    assert.equal(restore.mock.calls.length, 0);
  }).pipe(Effect.provide(layerTest));
});

it.effect.each([
  { restoreFiles: true, shared: "none", checkpointStatus: "ready" },
  { restoreFiles: false, shared: "root", checkpointStatus: "ready" },
  { restoreFiles: true, shared: "root", checkpointStatus: "ready" },
  { restoreFiles: true, shared: "worktree", checkpointStatus: "ready" },
  { restoreFiles: false, shared: "worktree", checkpointStatus: "ready" },
  { restoreFiles: true, shared: "historical", checkpointStatus: "ready" },
  { restoreFiles: false, shared: "none", targetOrdinal: 1, checkpointStatus: "ready" },
  { restoreFiles: false, shared: "none", targetOrdinal: 1, checkpointStatus: "missing" },
  { restoreFiles: true, shared: "none", targetOrdinal: 1, checkpointStatus: "missing" },
])("rewinds safely with %s", ({ restoreFiles, shared, targetOrdinal = 0, checkpointStatus }) => {
  const threadId = ThreadId.make("rewind-files");
  const providerThreadId = ProviderThreadId.make("rewind-provider");
  const providerSessionId = ProviderSessionId.make("rewind-session");
  const instanceId = ProviderInstanceId.make("rewind-instance");
  const checkpointId = CheckpointId.make("rewind-start");
  const scopeId = CheckpointScopeId.make("rewind-scope");
  const calls: string[] = [];
  const providerThread = {
    id: providerThreadId,
    providerSessionId,
    providerInstanceId: instanceId,
  };
  const projection = {
    thread: {
      worktreePath: shared === "root" ? null : process.cwd(),
      activeProviderThreadId: providerThreadId,
      modelSelection: { instanceId, model: "test" },
    },
    providerThreads: [providerThread],
    providerSessions: [],
    // Turn 3 remains in the audit history after an earlier rollback.
    providerTurns: [1, 2, 3].map((ordinal) => ({
      id: `turn-${ordinal}`,
      providerThreadId,
      runAttemptId: `attempt-${ordinal}`,
      ordinal,
      status: "completed",
    })),
    nodes: [],
    attempts: [1, 2, 3].map((ordinal) => ({ id: `attempt-${ordinal}`, runId: `run-${ordinal}` })),
    checkpoints: [
      {
        id: checkpointId,
        scopeId,
        status: checkpointStatus,
        ordinalWithinScope: targetOrdinal,
        appRunOrdinal: checkpointStatus === "ready" ? targetOrdinal || null : null,
      },
    ],
    checkpointScopes: [{ id: scopeId, cwd: process.cwd(), advancesAppRunCount: true }],
    runs: [1, 2, 3].map((ordinal) => ({
      id: `run-${ordinal}`,
      ordinal,
      status: ordinal === 3 ? "rolled_back" : "completed",
      rootNodeId: null,
      activeAttemptId: `attempt-${ordinal}`,
    })),
  } as unknown as OrchestrationV2ThreadProjection;
  const layerTest = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointService.CheckpointServiceV2)({
          restore: () =>
            Effect.sync(() => {
              calls.push("files");
            }),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: ({ events }) =>
            Effect.sync(() => {
              assert.ok(
                events.some(
                  (event) => event.type === "run.updated" && event.payload.status === "rolled_back",
                ),
              );
              calls.push("projection");
              return [];
            }),
        }),
        IdAllocator.layer,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
          getThreadProviderContext: () => Effect.succeed({ providerSessions: [] } as never),
          getCheckpointContext: () =>
            Effect.succeed({
              checkpointScopes: [{ cwd: process.cwd() }],
              runs: [],
              checkpoints: [],
            } as never),
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: [],
              archivedThreads:
                shared === "worktree" || shared === "historical"
                  ? [
                      {
                        id: ThreadId.make("other-thread"),
                        deletedAt: null,
                        worktreePath: shared === "worktree" ? process.cwd() : null,
                      } as never,
                    ]
                  : [],
            }),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open: () =>
            Effect.succeed({
              rollbackThread: (input: ProviderAdapterV2RollbackThreadInput) =>
                Effect.gen(function* () {
                  const count = yield* resolveCodexRollbackTurnCount(input);
                  assert.equal(count, 2 - targetOrdinal);
                  calls.push("provider");
                  return { providerThread };
                }),
            } as never),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: () => Effect.succeed({} as never) }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    if (checkpointStatus !== "ready" && restoreFiles) {
      const error = yield* Effect.flip(
        service.execute({ threadId, providerThreadId, checkpointId, scopeId, restoreFiles }),
      );
      assert.equal(error.reason, "rollback-target-invalid");
      assert.deepEqual(calls, []);
      return;
    }
    if (restoreFiles && shared !== "none") {
      const error = yield* Effect.flip(
        service.execute({ threadId, providerThreadId, checkpointId, scopeId, restoreFiles }),
      );
      assert.equal(error.reason, "shared-workspace");
      assert.deepEqual(calls, []);
      return;
    }
    yield* service.execute({ threadId, providerThreadId, checkpointId, scopeId, restoreFiles });
    assert.deepEqual(
      calls,
      restoreFiles ? ["provider", "files", "projection"] : ["provider", "projection"],
    );
  }).pipe(Effect.provide(layerTest));
});

it.effect.skipIf(!symlinksSupported)(
  "rejects an archived thread sharing a worktree through a symlink",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-restore-isolation-" });
      const path = yield* Path.Path;
      const alias = path.join(cwd, "alias");
      yield* fileSystem.symlink(cwd, alias);
      const threadId = ThreadId.make("restore-alias-current");
      const otherId = ThreadId.make("restore-alias-archived");
      const projections = ProjectionStore.ProjectionStoreV2.of({
        getShellSnapshot: () =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: 0,
            threads: [],
            archivedThreads: [{ id: otherId, deletedAt: null, worktreePath: alias } as never],
          }),
        getThreadProviderContext: () => Effect.succeed({ providerSessions: [] } as never),
        getCheckpointContext: () =>
          Effect.succeed({ runs: [], checkpointScopes: [], checkpoints: [] }),
      } as never);
      const isolated = yield* isCheckpointRestoreIsolated(
        { id: threadId, worktreePath: cwd },
        { cwd },
        {
          fileSystem,
          path,
          projections,
          projects: ProjectStore.ProjectStoreV2.of({
            get: () => Effect.succeed(unrelatedProject),
          } as never),
        },
      );
      assert.isFalse(isolated);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "commits rollback before stale ref deletion finishes, skips provider rollback when never started, and supersedes discarded plans",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-12-08T10:00:00.000Z");
      const threadId = ThreadId.make("rollback-group-c");
      const projectId = ProjectId.make("rollback-group-c-project");
      const instanceId = ProviderInstanceId.make("codex");
      const providerThreadId = ProviderThreadId.make("rollback-group-c-pt");
      const providerSessionId = ProviderSessionId.make("rollback-group-c-ps");
      const scopeId = CheckpointScopeId.make("rollback-group-c-scope");
      const baselineCheckpointId = CheckpointId.make("rollback-group-c-cp-0");
      const staleCheckpointId = CheckpointId.make("rollback-group-c-cp-1");
      const run1Id = RunId.make("rollback-group-c-run-1");
      const node1Id = NodeId.make("rollback-group-c-node-1");

      const writtenEvents: Array<OrchestrationV2DomainEvent> = [];
      const wroteEvents = yield* Deferred.make<void>();
      const releaseDeleteStaleRefs = yield* Deferred.make<void>();
      let rollbackThreadCalled = false;

      const projection = {
        thread: {
          id: threadId,
          projectId,
          worktreePath: "/tmp/rollback-group-c",
          activeProviderThreadId: providerThreadId,
          modelSelection: { instanceId, model: "gpt-5.4" },
        },
        providerThreads: [
          {
            id: providerThreadId,
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: instanceId,
            providerSessionId,
            appThreadId: threadId,
            ownerNodeId: null,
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
        ],
        providerSessions: [],
        providerTurns: [],
        attempts: [],
        nodes: [
          {
            id: node1Id,
            threadId,
            runId: run1Id,
            parentNodeId: null,
            providerThreadId,
            checkpointScopeId: scopeId,
            kind: "root_run",
            status: "interrupted",
            createdAt: now,
            startedAt: now,
            completedAt: now,
          },
        ],
        checkpoints: [
          {
            id: baselineCheckpointId,
            scopeId,
            threadId,
            runId: null,
            nodeId: node1Id,
            parentCheckpointId: null,
            ordinalWithinScope: 0,
            appRunOrdinal: 0,
            ref: "refs/t3/checkpoints/0",
            status: "ready",
            files: [],
            capturedAt: now,
          },
          {
            id: staleCheckpointId,
            scopeId,
            threadId,
            runId: run1Id,
            nodeId: node1Id,
            parentCheckpointId: baselineCheckpointId,
            ordinalWithinScope: 1,
            appRunOrdinal: 1,
            ref: "refs/t3/checkpoints/1",
            status: "ready",
            files: [],
            capturedAt: now,
          },
        ],
        checkpointScopes: [
          {
            id: scopeId,
            threadId,
            runId: run1Id,
            nodeId: node1Id,
            parentScopeId: null,
            providerThreadId,
            kind: "root_run",
            ordinalWithinParent: 0,
            advancesAppRunCount: true,
            cwd: "/tmp/rollback-group-c",
            createdAt: now,
          },
        ],
        runs: [
          {
            id: run1Id,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "gpt-5.4" },
            providerThreadId,
            userMessageId: MessageId.make("rollback-group-c-msg-1"),
            rootNodeId: node1Id,
            activeAttemptId: null,
            status: "interrupted",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: staleCheckpointId,
            contextHandoffId: null,
          },
        ],
        plans: [
          {
            id: PlanId.make("rollback-group-c-tasks"),
            threadId,
            runId: run1Id,
            nodeId: node1Id,
            status: "active",
            kind: "todo_list",
            steps: [{ id: "s1", text: "Discarded step", status: "running" }],
          },
          {
            id: PlanId.make("rollback-group-c-plan"),
            threadId,
            runId: run1Id,
            nodeId: node1Id,
            status: "active",
            kind: "proposed_plan",
            markdown: "# Discarded plan",
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;

      const layerTest = CheckpointRollbackService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            IdAllocator.layer,
            Layer.mock(ProjectStore.ProjectStoreV2)({}),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadRecords: () => Effect.succeed(projection),
            }),
            Layer.mock(CheckpointService.CheckpointServiceV2)({
              deleteStaleRefs: () => Deferred.await(releaseDeleteStaleRefs),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              write: ({ events }) =>
                Effect.gen(function* () {
                  writtenEvents.push(...events);
                  yield* Deferred.succeed(wroteEvents, undefined);
                  return [];
                }),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              open: () =>
                Effect.succeed({
                  rollbackThread: () =>
                    Effect.sync(() => {
                      rollbackThreadCalled = true;
                      return { providerThread: projection.providerThreads[0] };
                    }),
                } as never),
            }),
            Layer.mock(RuntimePolicy.RuntimePolicyV2)({
              resolve: () => Effect.succeed({} as never),
            }),
          ),
        ),
      );

      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .execute({
          threadId,
          providerThreadId,
          checkpointId: baselineCheckpointId,
          scopeId,
          restoreFiles: false,
        })
        .pipe(Effect.forkChild({ startImmediately: true }));

      // Rollback commits events before deleteStaleRefs finishes (#47372).
      yield* Deferred.await(wroteEvents);
      assert.isFalse(rollbackThreadCalled);
      const planUpdates = writtenEvents.filter((event) => event.type === "plan.updated");
      assert.deepEqual(
        planUpdates.map((event) => [event.payload.id, event.payload.status]),
        [
          ["rollback-group-c-tasks", "superseded"],
          ["rollback-group-c-plan", "superseded"],
        ],
      );

      yield* Deferred.succeed(releaseDeleteStaleRefs, undefined);
      yield* Fiber.join(fiber);
    }).pipe(Effect.scoped),
);

it.effect(
  "rewinds an intermediate baseline after a failed predecessor handoff as thread_start and clears inline delivery (#49762)",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-12-08T00:00:00.000Z");
      const threadId = ThreadId.make("thread:handoff-rewind");
      const scopeId = CheckpointScopeId.make("scope:handoff-rewind");
      const baselineCheckpointId = CheckpointId.make("checkpoint:handoff-rewind:baseline-1");
      const run2CheckpointId = CheckpointId.make("checkpoint:handoff-rewind:run-2");
      const providerAThreadId = ProviderThreadId.make("provider-thread:handoff-rewind:a");
      const providerBThreadId = ProviderThreadId.make("provider-thread:handoff-rewind:b");
      const providerSessionId = ProviderSessionId.make("provider-session:handoff-rewind:b");
      const instanceA = ProviderInstanceId.make("claude-a");
      const instanceB = ProviderInstanceId.make("codex-b");
      const run1Id = RunId.make("run:handoff-rewind:1");
      const run2Id = RunId.make("run:handoff-rewind:2");
      const run1NodeId = NodeId.make("node:handoff-rewind:1");
      const run2NodeId = NodeId.make("node:handoff-rewind:2");
      const run2AttemptId = RunAttemptId.make("attempt:handoff-rewind:2");
      const run1AttemptId = RunAttemptId.make("attempt:handoff-rewind:1");
      const run1ProviderTurnId = ProviderTurnId.make("provider-turn:handoff-rewind:1");
      const handoffId = ContextHandoffId.make("handoff:handoff-rewind:1");
      const writtenEvents: Array<OrchestrationV2DomainEvent> = [];
      let rollbackTargetSeen: unknown = null;

      const run1ProviderTurn = {
        id: run1ProviderTurnId,
        providerThreadId: providerBThreadId,
        nodeId: run1NodeId,
        runAttemptId: run1AttemptId,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: now,
        completedAt: now,
      } satisfies OrchestrationV2ProviderTurn;
      const run1Attempt = {
        id: run1AttemptId,
        nativeThreadId: "native:b",
        runId: run1Id,
        attemptOrdinal: 1,
        rootNodeId: run1NodeId,
        providerInstanceId: instanceB,
        providerThreadId: providerBThreadId,
        providerTurnId: run1ProviderTurnId,
        reason: "initial",
        status: "completed",
        startedAt: now,
        completedAt: now,
      } satisfies OrchestrationV2RunAttempt;

      const makeLayer = (
        handoffDeliveryStatus: "inline" | "injected",
        recoverableBaseline = false,
      ) => {
        const providerThread = {
          id: providerBThreadId,
          appThreadId: threadId,
          ownerNodeId: null,
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: instanceB,
          providerSessionId,
          nativeThreadRef: { nativeId: "native:b" },
          firstRunOrdinal: recoverableBaseline ? 1 : 2,
          lastRunOrdinal: 2,
          handoffIds: recoverableBaseline ? [] : [handoffId],
          forkedFrom: null,
          status: "active" as const,
          createdAt: now,
          updatedAt: now,
        };
        return CheckpointRollbackService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(CheckpointService.CheckpointServiceV2)({
                restore: () => Effect.die("restore should not run for conversation-only rewind"),
                deleteStaleRefs: () => Effect.void,
              }),
              Layer.mock(EventSink.EventSinkV2)({
                write: ({ events }) =>
                  Effect.sync(() => {
                    writtenEvents.push(...events);
                    return [];
                  }),
              }),
              IdAllocator.layer,
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadRecords: () =>
                  Effect.succeed({
                    thread: {
                      id: threadId,
                      projectId: ProjectId.make("project:handoff-rewind"),
                      title: "Handoff rewind",
                      modelSelection: { instanceId: instanceB, model: "gpt-5.4" },
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      branch: null,
                      worktreePath: null,
                      activeProviderThreadId: providerBThreadId,
                      lineage: { parentThreadId: null, origin: "root" },
                      createdBy: "user",
                      creationSource: "web",
                      createdAt: now,
                      updatedAt: now,
                      archivedAt: null,
                      deletedAt: null,
                    },
                    providerThreads: [providerThread],
                    providerSessions: [],
                    checkpointScopes: [
                      {
                        id: scopeId,
                        threadId,
                        runId: run1Id,
                        nodeId: run1NodeId,
                        parentScopeId: null,
                        providerThreadId: recoverableBaseline
                          ? providerBThreadId
                          : providerAThreadId,
                        kind: "root_run" as const,
                        ordinalWithinParent: 0,
                        advancesAppRunCount: true,
                        cwd: "/tmp/handoff-rewind",
                        createdAt: now,
                      },
                    ],
                    checkpoints: [
                      {
                        id: baselineCheckpointId,
                        threadId,
                        scopeId,
                        runId: null,
                        nodeId: run1NodeId,
                        parentCheckpointId: null,
                        ordinalWithinScope: 1,
                        appRunOrdinal: null,
                        ref: CheckpointRef.make("refs/t3/checkpoints/handoff-rewind/1"),
                        status: "ready" as const,
                        files: [],
                        capturedAt: now,
                      },
                      {
                        id: run2CheckpointId,
                        threadId,
                        scopeId,
                        runId: run2Id,
                        nodeId: run2NodeId,
                        parentCheckpointId: baselineCheckpointId,
                        ordinalWithinScope: 2,
                        appRunOrdinal: 2,
                        ref: CheckpointRef.make("refs/t3/checkpoints/handoff-rewind/2"),
                        status: "ready" as const,
                        files: [],
                        capturedAt: now,
                      },
                    ],
                    runs: [
                      {
                        id: run1Id,
                        threadId,
                        ordinal: 1,
                        providerInstanceId: recoverableBaseline ? instanceB : instanceA,
                        modelSelection: recoverableBaseline
                          ? { instanceId: instanceB, model: "gpt-5.4" }
                          : { instanceId: instanceA, model: "claude-opus-4-6" },
                        providerThreadId: recoverableBaseline
                          ? providerBThreadId
                          : providerAThreadId,
                        userMessageId: MessageId.make("msg:handoff-rewind:1"),
                        rootNodeId: run1NodeId,
                        activeAttemptId: recoverableBaseline ? run1AttemptId : null,
                        status: recoverableBaseline ? "completed" : "failed",
                        requestedAt: now,
                        startedAt: now,
                        completedAt: now,
                        queuePosition: null,
                        checkpointId: recoverableBaseline ? baselineCheckpointId : null,
                        contextHandoffId: null,
                      },
                      {
                        id: run2Id,
                        threadId,
                        ordinal: 2,
                        providerInstanceId: instanceB,
                        modelSelection: { instanceId: instanceB, model: "gpt-5.4" },
                        providerThreadId: providerBThreadId,
                        userMessageId: MessageId.make("msg:handoff-rewind:2"),
                        rootNodeId: run2NodeId,
                        activeAttemptId: run2AttemptId,
                        status: "completed" as const,
                        requestedAt: now,
                        startedAt: now,
                        completedAt: now,
                        queuePosition: null,
                        checkpointId: run2CheckpointId,
                        contextHandoffId: recoverableBaseline ? null : handoffId,
                      },
                    ],
                    attempts: recoverableBaseline ? [run1Attempt] : [],
                    nodes: [
                      {
                        id: run2NodeId,
                        threadId,
                        runId: run2Id,
                        parentNodeId: null,
                        kind: "root" as const,
                        providerInstanceId: instanceB,
                        providerThreadId: providerBThreadId,
                        checkpointScopeId: scopeId,
                        status: "completed" as const,
                        startedAt: now,
                        completedAt: now,
                        createdAt: now,
                      },
                    ],
                    providerTurns: recoverableBaseline ? [run1ProviderTurn] : [],
                    plans: [],
                    contextHandoffs: recoverableBaseline
                      ? []
                      : [
                          {
                            id: handoffId,
                            threadId,
                            transferId: null,
                            fromProviderThreadIds: [providerAThreadId],
                            toProviderThreadId: providerBThreadId,
                            fromProviderInstanceId: instanceA,
                            toProviderInstanceId: instanceB,
                            targetRunId: run2Id,
                            coveredRunOrdinals: { from: 1, to: 1 },
                            strategy: "full_thread_summary" as const,
                            status: "ready" as const,
                            summaryMessageId: null,
                            summaryText: "Run 1 context",
                            delivery: {
                              nativeThreadId: "native:b",
                              status: handoffDeliveryStatus,
                              runId: run2Id,
                              itemIds: [],
                            },
                            createdByProviderInstanceId: null,
                            createdAt: now,
                            updatedAt: now,
                          },
                        ],
                  } as never),
              }),
              Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
                open: () =>
                  Effect.succeed({
                    rollbackThread: ({ target }: { readonly target: unknown }) =>
                      Effect.sync(() => {
                        rollbackTargetSeen = target;
                        return {
                          providerThread: {
                            ...providerThread,
                            nativeThreadRef: null,
                            firstRunOrdinal: null,
                          },
                        };
                      }),
                  } as never),
              }),
              Layer.mock(RuntimePolicy.RuntimePolicyV2)({
                resolve: () => Effect.succeed({} as never),
              }),
              Layer.mock(ProjectStore.ProjectStoreV2)({
                get: () => Effect.succeed(Option.none()),
              }),
              FileSystem.layerNoop({}),
              Path.layer,
            ),
          ),
        );
      };

      // Rejects restoring files on an intermediate baseline.
      const fileRestoreErr = yield* CheckpointRollbackService.CheckpointRollbackServiceV2.pipe(
        Effect.flatMap((service) =>
          service.execute({
            threadId,
            providerThreadId: providerBThreadId,
            checkpointId: baselineCheckpointId,
            scopeId,
            restoreFiles: true,
          }),
        ),
        Effect.flip,
        Effect.provide(makeLayer("inline")),
      );
      assert.equal(fileRestoreErr.reason, "rollback-target-invalid");

      // Rejects non-inline handoff delivery on an intermediate baseline.
      const injectedErr = yield* CheckpointRollbackService.CheckpointRollbackServiceV2.pipe(
        Effect.flatMap((service) =>
          service.execute({
            threadId,
            providerThreadId: providerBThreadId,
            checkpointId: baselineCheckpointId,
            scopeId,
            restoreFiles: false,
          }),
        ),
        Effect.flip,
        Effect.provide(makeLayer("injected")),
      );
      assert.equal(injectedErr.reason, "rollback-target-invalid");

      // Succeeds for conversation-only rewind with inline handoff delivery.
      yield* CheckpointRollbackService.CheckpointRollbackServiceV2.pipe(
        Effect.flatMap((service) =>
          service.execute({
            threadId,
            providerThreadId: providerBThreadId,
            checkpointId: baselineCheckpointId,
            scopeId,
            restoreFiles: false,
          }),
        ),
        Effect.provide(makeLayer("inline")),
      );

      assert.deepEqual(rollbackTargetSeen, {
        type: "thread_start",
        checkpointId: baselineCheckpointId,
        appRunOrdinal: 0,
      });

      rollbackTargetSeen = null;
      yield* CheckpointRollbackService.CheckpointRollbackServiceV2.pipe(
        Effect.flatMap((service) =>
          service.execute({
            threadId,
            providerThreadId: providerBThreadId,
            checkpointId: baselineCheckpointId,
            scopeId,
            restoreFiles: false,
          }),
        ),
        Effect.provide(makeLayer("injected", true)),
      );
      assert.deepEqual(rollbackTargetSeen, {
        type: "provider_turn",
        checkpointId: baselineCheckpointId,
        appRunOrdinal: 1,
        providerTurn: run1ProviderTurn,
      });
      const threadUpdate = writtenEvents.find((event) => event.type === "provider-thread.updated");
      assert.equal(threadUpdate?.payload.firstRunOrdinal, 2);
      const handoffUpdate = writtenEvents.find((event) => event.type === "context-handoff.updated");
      assert.isDefined(handoffUpdate);
      assert.equal(handoffUpdate?.payload.id, handoffId);
      assert.isUndefined(handoffUpdate?.payload.delivery);
    }),
);
