import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  NodeId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { isCheckpointRestoreIsolated } from "./CheckpointRestoreSafety.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import { EventSinkV2 } from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";

it.effect.each([
  "nested",
  "ancestor",
  "archived-nested",
  ...(symlinksSupported ? (["aliased-nested"] as const) : []),
  "project",
  "provider",
  "scope",
  "sibling",
  "stopped-provider",
  "errored-provider",
  "shared-provider",
  "conversation",
] as const)("preserves overlapping workspace files, owner=%s", (owner) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-restore-" });
    const cwd = path.join(parent, "worktree");
    const nested = path.join(cwd, "nested");
    const sibling = path.join(parent, "worktree2");
    yield* fs.makeDirectory(nested, { recursive: true });
    yield* fs.makeDirectory(sibling);
    const otherFile = path.join(nested, "other-thread.txt");
    yield* fs.writeFileString(otherFile, "other thread's uncommitted work");
    const alias = path.join(parent, "alias");
    if (owner === "aliased-nested") yield* fs.symlink(nested, alias);
    const threadId = ThreadId.make("restore-current");
    const otherId = ThreadId.make("restore-other");
    const projectId = ProjectId.make("restore-project");
    const providerThreadId = ProviderThreadId.make("restore-provider");
    const providerSessionId = ProviderSessionId.make("restore-session");
    const instanceId = ProviderInstanceId.make("restore-instance");
    const checkpointId = CheckpointId.make("restore-checkpoint");
    const scopeId = CheckpointScopeId.make("restore-scope");
    const calls: string[] = [];
    const providerThread = {
      id: providerThreadId,
      providerSessionId,
      providerInstanceId: instanceId,
      nativeThreadRef: { nativeId: "restore-native-thread" },
    };
    const otherThread = {
      id: otherId,
      projectId,
      deletedAt: null,
      worktreePath:
        owner === "project"
          ? null
          : owner === "ancestor" || owner === "conversation"
            ? parent
            : owner === "nested" || owner === "archived-nested"
              ? nested
              : owner === "aliased-nested"
                ? alias
                : sibling,
    };
    const projection = {
      thread: {
        id: threadId,
        projectId,
        worktreePath: cwd,
        activeProviderThreadId: providerThreadId,
        modelSelection: { instanceId, model: "test" },
      },
      providerThreads: [providerThread],
      providerSessions: [],
      providerTurns: [],
      nodes: [],
      attempts: [],
      checkpoints: [{ id: checkpointId, scopeId, status: "ready", appRunOrdinal: null }],
      checkpointScopes: [{ id: scopeId, cwd }],
      runs: [{ id: "later-run", ordinal: 1, status: "completed", rootNodeId: null }],
    } as unknown as OrchestrationV2ThreadProjection;
    const layerTest = CheckpointRollbackService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          IdAllocator.layer,
          Layer.mock(ProjectStore.ProjectStoreV2)({
            get: () => Effect.succeed(Option.some({ workspaceRoot: parent } as never)),
          }),
          Layer.mock(ProjectionStoreV2)({
            getThreadRecords: () => Effect.succeed(projection),
            getShellSnapshot: () =>
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: 0,
                threads: owner === "archived-nested" ? [] : ([otherThread] as never),
                archivedThreads: owner === "archived-nested" ? ([otherThread] as never) : [],
              }),
            getCheckpointContext: () =>
              Effect.succeed({
                runs: [],
                checkpoints: [],
                checkpointScopes: owner === "scope" ? ([{ cwd: nested }] as never) : [],
              }),
            getThreadProviderContext: () =>
              Effect.succeed({
                thread: otherThread as never,
                providerThreads: [],
                providerSessions: [
                  "provider",
                  "stopped-provider",
                  "errored-provider",
                  "shared-provider",
                ].includes(owner)
                  ? ([
                      {
                        // One session shared by every thread keeps the cwd of
                        // the thread that opened it, here this thread's.
                        cwd: owner === "shared-provider" ? cwd : nested,
                        status:
                          owner === "provider" || owner === "shared-provider"
                            ? "running"
                            : owner === "errored-provider"
                              ? "error"
                              : "stopped",
                        capabilities: {
                          sessions: {
                            supportsMultipleProviderThreadsPerSession: owner === "shared-provider",
                          },
                        },
                      },
                    ] as never)
                  : [],
              }),
          }),
          Layer.mock(CheckpointServiceV2)({
            restore: () =>
              Effect.gen(function* () {
                calls.push("files");
                yield* fs.remove(otherFile).pipe(Effect.orDie);
              }),
          }),
          Layer.mock(EventSinkV2)({ write: () => Effect.succeed([]) }),
          Layer.mock(ProviderSessionManagerV2)({
            open: () =>
              Effect.succeed({
                rollbackThread: () =>
                  Effect.sync(() => {
                    calls.push("provider");
                    return { providerThread };
                  }),
              } as never),
          }),
          Layer.mock(RuntimePolicyV2)({ resolve: () => Effect.succeed({} as never) }),
        ),
      ),
    );
    const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2.pipe(
      Effect.provide(layerTest),
    );
    const restoreFiles = owner !== "conversation";
    const rejected = !["sibling", "stopped-provider", "shared-provider", "conversation"].includes(
      owner,
    );
    if (rejected) {
      const error = yield* service
        .execute({ threadId, providerThreadId, checkpointId, scopeId, restoreFiles })
        .pipe(Effect.flip);
      assert.equal(error.reason, "shared-workspace");
      assert.deepEqual(calls, []);
      assert.equal(yield* fs.readFileString(otherFile), "other thread's uncommitted work");
    } else {
      yield* service.execute({ threadId, providerThreadId, checkpointId, scopeId, restoreFiles });
      assert.deepEqual(calls, restoreFiles ? ["provider", "files"] : ["provider"]);
      assert.equal(yield* fs.exists(otherFile), !restoreFiles);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { name: "completed child", isolated: true },
  { name: "completed native child", isolated: true },
  { name: "interrupted native child", isolated: true },
  { name: "native child with failed task", isolated: false },
  { name: "cancelled child", isolated: true },
  { name: "interrupted child with running file change", isolated: false },
  { name: "native child with running tool", isolated: false },
  { name: "native child with provider background task", isolated: false },
  { name: "native child with parent background task", isolated: false },
  { name: "failed child", isolated: false },
])("subagent restore isolation: $name", ({ name, isolated }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-subagent-restore-" });
    const cwd = path.join(parent, "worktree");
    yield* fs.makeDirectory(cwd, { recursive: true });
    const parentId = ThreadId.make("restore-parent");
    const childId = ThreadId.make("restore-child");
    const projectId = ProjectId.make("restore-project");
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const taskNodeId = NodeId.make("restore-task-node");
    const isNative = name.includes("native child");
    const childShell = {
      id: childId,
      projectId,
      deletedAt: null,
      worktreePath: cwd,
      activeRunId: null,
      activityRunStatus: null,
      status:
        name === "failed child"
          ? "failed"
          : name === "interrupted child with running file change"
            ? "interrupted"
            : name === "cancelled child"
              ? "cancelled"
              : isNative
                ? "idle"
                : "completed",
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [],
      creationSource: isNative ? ("provider" as const) : ("web" as const),
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent" as const,
        rootThreadId: parentId,
      },
      forkedFrom: { type: "node" as const, nodeId: taskNodeId },
    };
    const projections = ProjectionStoreV2.of({
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: [childShell as never],
          archivedThreads: [],
        }),
      getCheckpointContext: () =>
        Effect.succeed({
          runs: [],
          checkpoints: [],
          checkpointScopes: [],
        }),
      getThreadProviderContext: () =>
        Effect.succeed({
          thread: childShell as never,
          providerThreads: [],
          providerSessions: [],
        }),
      getThreadRecords: (
        requestedId: ThreadId,
        _fields: unknown,
        filter?: { readonly turnItemStatuses?: ReadonlyArray<string> },
      ) =>
        Effect.succeed({
          thread: childShell as never,
          providerThreads:
            requestedId === parentId && name === "native child with parent background task"
              ? [
                  {
                    providerInstanceId: instanceId,
                    status: "idle",
                    pendingBackgroundTasks: [{ taskId: "bg-parent" }],
                  },
                ]
              : requestedId === childId && name === "native child with provider background task"
                ? [
                    {
                      providerInstanceId: instanceId,
                      status: "idle",
                      pendingBackgroundTasks: [{ taskId: "bg-child" }],
                    },
                  ]
                : [],
          turnItems:
            filter?.turnItemStatuses === undefined
              ? []
              : name === "native child with running tool"
                ? [{ type: "command_execution", status: "running" }]
                : name === "interrupted child with running file change"
                  ? [{ type: "file_change", status: "running" }]
                  : [],
          subagents: [
            {
              id: taskNodeId,
              childThreadId: childId,
              providerInstanceId: instanceId,
              origin: isNative ? "provider_native" : "app_owned",
              status: name.startsWith("interrupted")
                ? "interrupted"
                : name === "cancelled child"
                  ? "cancelled"
                  : name === "native child with failed task"
                    ? "failed"
                    : "completed",
            },
          ],
        } as never),
    } as never);
    const result = yield* isCheckpointRestoreIsolated(
      { id: parentId, worktreePath: cwd },
      { cwd },
      {
        fileSystem: fs,
        path,
        projections,
        projects: ProjectStore.ProjectStoreV2.of({
          get: () => Effect.succeed(Option.some({ workspaceRoot: parent } as never)),
        } as never),
      },
    );
    assert.equal(result, isolated);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
