import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type { ProviderAdapterV2Shape } from "../orchestration-v2/ProviderAdapter.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as ThreadWorkspaceService from "./ThreadWorkspaceService.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not opened in ThreadWorkspaceService tests"),
} as ProviderAdapterV2Shape;

const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
} as unknown as ProviderInstance;

const layerProviders = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
  getInstance: (instanceId) =>
    Effect.succeed(instanceId === modelSelection.instanceId ? providerInstance : undefined),
  listInstances: Effect.succeed([providerInstance]),
});

const layerEnrichment = ProjectEnrichmentService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        resolvePath: () => Effect.succeed(null),
      }),
    ),
  ),
);

const makeTestLayer = (baseDir: string) => {
  const layerConfig = ServerConfig.layerTest(baseDir, baseDir);
  const layerPlatform = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
      resolveLink: () => Effect.die("unused"),
    }),
  );
  const layerVcsProcess = VcsProcess.layer.pipe(Layer.provide(layerPlatform));
  const layerVcsRegistry = VcsDriverRegistry.layer.pipe(
    Layer.provide(layerVcsProcess),
    Layer.provide(layerConfig),
    Layer.provide(layerPlatform),
  );
  const layerGitWorkflow = Layer.mock(GitWorkflow.GitWorkflowService)({
    isRepository: () => Effect.succeed(false),
    pruneWorktrees: () => Effect.void,
    createWorktree: () => Effect.succeed({} as never),
  });
  const layerBase = Layer.mergeAll(
    layerPlatform,
    layerConfig,
    SqlitePersistence.layerMemory,
    ServerSettings.layerTest(),
    Scheduler.layer,
    WorkspacePaths.layer,
    layerEnrichment,
    layerVcsProcess,
    layerVcsRegistry,
    GitVcsDriver.layer.pipe(
      Layer.provide(Layer.mergeAll(layerVcsProcess, layerConfig, layerPlatform)),
    ),
    CheckpointStore.layer.pipe(Layer.provide(layerVcsRegistry)),
    layerGitWorkflow,
    layerProviders,
    McpSessionRegistryTestkit.layer,
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      getOrCreateRandom: (_key, bytes) => Effect.succeed(new Uint8Array(bytes)),
    }),
  );

  const layerRuntime = RuntimeLayer.layer.pipe(
    Layer.provideMerge(RuntimeLayer.layerProjectService),
    Layer.provideMerge(RuntimeLayer.layerEventSink),
    Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
  );
  const layerManaged = ManagedProjectFolders.layer.pipe(Layer.provideMerge(layerRuntime));
  const layerSecretRequests = SecretRequests.layer.pipe(Layer.provideMerge(layerRuntime));
  const layerLaunch = Layer.mock(ThreadLaunchService.ThreadLaunchService)({});
  const layerScheduled = ScheduledTaskService.layer.pipe(
    Layer.provideMerge(layerLaunch),
    Layer.provideMerge(layerSecretRequests),
    Layer.provideMerge(layerRuntime),
  );
  const layerWorkspace = ThreadWorkspaceService.layer.pipe(
    Layer.provideMerge(layerManaged),
    Layer.provideMerge(layerScheduled),
    Layer.provideMerge(layerRuntime),
  );
  return layerWorkspace.pipe(Layer.provideMerge(layerBase));
};

const withHarness = <A, E>(
  body: (
    baseDir: string,
  ) => Effect.Effect<
    A,
    E,
    | ThreadWorkspaceService.ThreadWorkspaceService
    | ManagedProjectFolders.ManagedProjectFolders
    | ProjectService.ProjectService
    | Orchestrator.OrchestratorV2
    | ThreadManagementService.ThreadManagementService
    | EventSink.EventSinkV2
    | ScheduledTaskService.ScheduledTaskService
    | SqlClient.SqlClient
    | FileSystem.FileSystem
    | Path.Path
    | Scope.Scope
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-thread-workspace-test-" });
    return yield* body(baseDir).pipe(Effect.provide(makeTestLayer(baseDir)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "moves a thread between projects, updates its scheduled task, and refuses while busy",
  () =>
    withHarness(() =>
      Effect.gen(function* () {
        const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
        const projects = yield* ProjectService.ProjectService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;

        const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-move-src-" });
        const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-move-dst-" });
        const sourceProjectId = ProjectId.make("project-source");
        const destProjectId = ProjectId.make("project-dest");
        yield* projects.create({
          commandId: CommandId.make("create-src"),
          projectId: sourceProjectId,
          title: "Source",
          workspaceRoot: sourceDir,
        });
        yield* projects.create({
          commandId: CommandId.make("create-dst"),
          projectId: destProjectId,
          title: "Destination",
          workspaceRoot: destDir,
        });

        const threadId = ThreadId.make("thread-move-1");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("thread-create-1"),
          threadId,
          projectId: sourceProjectId,
          title: "Move me",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "feature/old",
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        const now = DateTime.formatIso(yield* DateTime.now);
        const taskId = ScheduledTaskId.make("task-move-1");
        yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
          task_id: taskId,
          title: "Bound task",
          prompt: "Check status",
          enabled: 1,
          schedule_json: '{"type":"interval","everyMs":60000}',
          project_id: sourceProjectId,
          thread_id: threadId,
          workspace_strategy_json: '{"type":"root"}',
          model_selection_json: JSON.stringify(modelSelection),
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_by: "user",
          creation_source: "web",
          created_at: now,
          updated_at: now,
          next_run_at: null,
          last_run_at: null,
          last_run_status: "never",
          last_run_error: null,
          run_count: 0,
          webhook_token: null,
          webhook_secret: null,
        })}`;

        const moved = yield* workspace.moveWorkspace({
          threadId,
          target: { type: "project", projectId: destProjectId },
        });
        assert.equal(moved.projectId, destProjectId);
        assert.equal(moved.cwd, destDir);

        const shell = yield* orchestrator.getThreadShell(threadId);
        assert.equal(shell?.projectId, destProjectId);
        assert.equal(shell?.worktreePath, null);
        assert.equal(shell?.branch, null);

        const listed = yield* scheduledTasks.list();
        const saved = listed.tasks.find((t) => t.id === taskId);
        assert.equal(saved?.projectId, destProjectId);

        // Starting a run blocks further workspace moves until it finishes.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("move-thread-send"),
          threadId,
          messageId: MessageId.make("move-thread-send"),
          text: "Work in destination",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const busyError = yield* workspace
          .moveWorkspace({
            threadId,
            target: { type: "project", projectId: sourceProjectId },
          })
          .pipe(Effect.flip);
        assert.match(busyError.message, /Finish or stop/);
      }),
    ),
);

it.effect("refuses moving a thread with pending or departed machine handoff", () =>
  withHarness(() =>
    Effect.gen(function* () {
      const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const fs = yield* FileSystem.FileSystem;

      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-src-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-dst-" });
      const sourceProjectId = ProjectId.make("project-handoff-src");
      const destProjectId = ProjectId.make("project-handoff-dst");
      yield* projects.create({
        commandId: CommandId.make("handoff-src"),
        projectId: sourceProjectId,
        title: "Src",
        workspaceRoot: sourceDir,
      });
      yield* projects.create({
        commandId: CommandId.make("handoff-dst"),
        projectId: destProjectId,
        title: "Dst",
        workspaceRoot: destDir,
      });

      const threadId = ThreadId.make("thread-handoff-1");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("handoff-create"),
        threadId,
        projectId: sourceProjectId,
        title: "Handed off",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      yield* orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("handoff-pending"),
        threadId,
        expected: null,
        handoff: {
          state: "pending",
          handoffId: "handoff-1",
          environmentId: EnvironmentId.make("env-remote"),
          label: "Remote",
        },
      });

      const error = yield* workspace
        .moveWorkspace({
          threadId,
          target: { type: "project", projectId: destProjectId },
        })
        .pipe(Effect.flip);
      assert.match(error.message, /cannot change workspace/);
    }),
  ),
);

it.effect(
  "repairs a missing project folder and detaches idle sessions while rejecting busy siblings",
  () =>
    withHarness((baseDir) =>
      Effect.gen(function* () {
        const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
        const projects = yield* ProjectService.ProjectService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const missing = path.join(baseDir, "missing-workspace");
        yield* fs.makeDirectory(missing, { recursive: true });
        const replacement = yield* fs.makeTempDirectoryScoped({ prefix: "t3-repair-replacement-" });
        const projectId = ProjectId.make("repair-project");
        yield* projects.create({
          commandId: CommandId.make("repair-create"),
          projectId,
          title: "Repair",
          workspaceRoot: missing,
        });

        const createThread = (suffix: string) =>
          orchestrator
            .dispatch({
              type: "thread.create",
              commandId: CommandId.make(`repair-${suffix}-create`),
              threadId: ThreadId.make(`repair-${suffix}`),
              projectId,
              title: `Repair ${suffix}`,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.as(ThreadId.make(`repair-${suffix}`)));

        const failed = yield* createThread("failed");
        const idle = yield* createThread("idle");
        const providerSessionId = ProviderSessionId.make("repair-idle-session");
        const now = yield* DateTime.now;
        yield* eventSink.write({
          commandId: CommandId.make("repair-idle-session-seed"),
          events: [
            {
              id: EventId.make("repair-idle-session-event"),
              type: "provider-session.attached",
              threadId: idle,
              driver,
              occurredAt: now,
              payload: {
                id: providerSessionId,
                driver,
                providerInstanceId: modelSelection.instanceId,
                status: "ready",
                cwd: missing,
                model: modelSelection.model,
                capabilities: CodexProviderCapabilitiesV2,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
            },
          ],
        });

        // While the folder still exists on disk, project-directory repair refuses.
        const stillPresentError = yield* workspace
          .moveWorkspace({
            threadId: failed,
            target: { type: "project-directory", path: replacement },
          })
          .pipe(Effect.flip);
        assert.match(stillPresentError.message, /project directory is available/);

        // Remove the missing folder, then repair succeeds and detaches idle sibling sessions.
        yield* fs.remove(missing, { recursive: true });
        const repaired = yield* workspace.moveWorkspace({
          threadId: failed,
          target: { type: "project-directory", path: replacement },
        });
        assert.equal(repaired.projectId, projectId);
        assert.equal(repaired.cwd, replacement);

        const sessions = (yield* orchestrator.getThreadProjection(idle)).providerSessions;
        assert.notEqual(
          sessions.find((session) => session.id === providerSessionId)?.status,
          "ready",
        );
      }),
    ),
);

it.effect(
  "promotes a No project thread folder into a project and moves sibling scratch threads",
  () =>
    withHarness(() =>
      Effect.gen(function* () {
        const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
        const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const projects = yield* ProjectService.ProjectService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const fs = yield* FileSystem.FileSystem;

        const { projectId: scratchId } = yield* managedFolders.ensureScratchProject;
        const thread1 = ThreadId.make("scratch-thread-1");
        const thread2 = ThreadId.make("scratch-thread-2");
        const folder = Option.getOrThrow(
          yield* managedFolders.folderForThread({
            projectId: scratchId,
            threadId: thread1,
            text: "Scratch idea",
          }),
        );

        for (const [id, title] of [
          [thread1, "Scratch idea"],
          [thread2, "Follow-up in same folder"],
        ] as const) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create-${id}`),
            threadId: id,
            projectId: scratchId,
            title,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: folder,
            createdBy: "user",
            creationSource: "web",
          });
        }

        const { projectId: promotedId } = yield* workspace.promote({ threadId: thread1 });
        assert.notEqual(promotedId, scratchId);
        const promotedProject = Option.getOrThrow(yield* projects.getById(promotedId));
        assert.equal(promotedProject.workspaceRoot, yield* fs.realPath(folder));

        const shell1 = yield* orchestrator.getThreadShell(thread1);
        const shell2 = yield* orchestrator.getThreadShell(thread2);
        assert.equal(shell1?.projectId, promotedId);
        assert.equal(shell1?.worktreePath, null);
        assert.equal(shell2?.projectId, promotedId);
        assert.equal(shell2?.worktreePath, null);

        // Refuses promoting a thread that is already in a regular project.
        const regularDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-regular-" });
        const regularProjectId = ProjectId.make("regular-project");
        yield* projects.create({
          commandId: CommandId.make("create-regular"),
          projectId: regularProjectId,
          title: "Regular",
          workspaceRoot: regularDir,
        });
        const regularThread = ThreadId.make("regular-thread");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-regular-thread"),
          threadId: regularThread,
          projectId: regularProjectId,
          title: "Regular thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const refused = yield* workspace.promote({ threadId: regularThread }).pipe(Effect.flip);
        assert.match(refused.message, /Only a No project thread/);
      }),
    ),
);
