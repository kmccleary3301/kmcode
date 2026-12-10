import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import type { OrchestrationV2ThreadLiveItem } from "@t3tools/contracts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import { ChildProcessSpawner } from "effect/process";

import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ThreadLiveOverlay from "./orchestration-v2/ThreadLiveOverlay.ts";
import {
  hasCompatibleOrchestrationProtocol,
  resolveAvailableEditorsForConfig,
  shouldUseBoundedThreadSnapshot,
  withConfigDeltas,
  withLateEditorConfig,
  subscribeOrchestrationV2Shell,
  subscribeOrchestrationV2Thread,
  getThreadProjectionForWs,
  resolveSearchThreadInputForWs,
  subscribeOrchestrationV2ThreadLive,
} from "./ws.ts";

const ReplayTestLayer = OrchestrationEventStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it("accepts only the current orchestration protocol before websocket RPC setup", () => {
  assert.isTrue(
    hasCompatibleOrchestrationProtocol(
      new URL(`https://host.test/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}`),
    ),
  );
  assert.isFalse(hasCompatibleOrchestrationProtocol(new URL("https://host.test/ws")));
  assert.isFalse(
    hasCompatibleOrchestrationProtocol(
      new URL(`https://host.test/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION - 1}`),
    ),
  );
});

it("keeps full thread snapshot fallback unless the client opts into bounded history or summary mode", () => {
  assert.isFalse(shouldUseBoundedThreadSnapshot({}));
  assert.isFalse(shouldUseBoundedThreadSnapshot({ acceptBoundedSnapshot: false }));
  assert.isTrue(shouldUseBoundedThreadSnapshot({ acceptBoundedSnapshot: true }));
  assert.isTrue(shouldUseBoundedThreadSnapshot({ activityMode: "summary-v1" }));
});

it.effect("does not block server config when editor discovery never resolves", () =>
  Effect.gen(function* () {
    const discoveryInterrupted = yield* Deferred.make<void>();
    const responseFiber = yield* resolveAvailableEditorsForConfig(
      Effect.never.pipe(
        Effect.onInterrupt(() => Deferred.succeed(discoveryInterrupted, undefined)),
      ),
    ).pipe(Effect.forkChild);

    yield* TestClock.adjust(Duration.seconds(5));

    const availableEditors = yield* Fiber.join(responseFiber);
    yield* Deferred.await(discoveryInterrupted);
    assert.deepEqual(availableEditors, []);
  }),
);

// Only the fields the late-editor fold reads or rewrites.
const snapshotConfig = (fields: Partial<ServerConfig>) =>
  ({ availableEditors: [], settings: {}, ...fields }) as unknown as ServerConfig;

const settingsUpdated = (settings: object): ServerConfigStreamEvent => ({
  version: 1,
  type: "settingsUpdated",
  payload: { settings: settings as ServerConfig["settings"] },
});

it.effect("resends late editors without rolling back updates already sent", () =>
  Effect.gen(function* () {
    const settingsSent = yield* Deferred.make<void>();
    const events = yield* withLateEditorConfig(
      snapshotConfig({ settings: { enableProviderUpdateChecks: true } as never }),
      Stream.make(settingsUpdated({ enableProviderUpdateChecks: false })),
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        // Holds the late snapshot until the settings change has gone out.
        resolveFileManagerRevealKind: () =>
          Deferred.await(settingsSent).pipe(Effect.as("file-explorer" as const)),
      },
    ).pipe(
      Stream.tap((event) =>
        event.type === "settingsUpdated" ? Deferred.succeed(settingsSent, undefined) : Effect.void,
      ),
      Stream.runCollect,
    );

    const [first, second] = Array.from(events);
    assert.equal(events.length, 2);
    assert.equal(first?.type, "settingsUpdated");
    assert.equal(second?.type, "snapshot");
    if (second?.type === "snapshot") {
      assert.deepEqual(second.config.availableEditors, ["file-manager"]);
      assert.equal(second.config.shellRevealInFileManagerKind, "file-explorer");
      assert.deepEqual(second.config.settings, { enableProviderUpdateChecks: false } as never);
    }
  }),
);

it.effect("sends no late snapshot when the scan matches the snapshot", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["vscode"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["vscode"]),
        resolveFileManagerRevealKind: () => Effect.succeed(undefined),
      },
    ).pipe(Stream.runCollect);

    assert.equal(events.length, 0);
  }),
);

it.effect("delivers refreshed editors when the snapshot saw an expired cache", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: [] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveSettledAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () => Effect.succeed(undefined),
        resolveSettledFileManagerRevealKind: () => Effect.succeed("file-explorer"),
      },
    ).pipe(Stream.runCollect);

    const [late] = Array.from(events);
    assert.equal(events.length, 1);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.deepEqual(late.config.availableEditors, ["file-manager"]);
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }),
);

it.effect("resends a file manager reveal kind that missed the snapshot", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["file-manager"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () => Effect.succeed("file-explorer"),
      },
    ).pipe(Stream.runCollect);

    const [late] = Array.from(events);
    assert.equal(events.length, 1);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }),
);

it.effect("pushes refreshed remote open targets when they differ from the snapshot", () =>
  Effect.gen(function* () {
    const refreshedTargets = [{ kind: "tailscale" as const, host: "workstation.ts.net" }];
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["vscode"], remoteOpenTargets: [] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["vscode"]),
        resolveFileManagerRevealKind: () => Effect.succeed(undefined),
      },
      Effect.succeedNone,
      undefined,
      {
        resolveTargets: () => Effect.succeed(refreshedTargets),
      },
    ).pipe(Stream.runCollect);

    const [late] = Array.from(events);
    assert.equal(events.length, 1);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.deepEqual(late.config.remoteOpenTargets, refreshedTargets);
    }
  }),
);

// The real launcher on Windows over a filesystem whose probes park until
// released, like a host too busy to finish discovery inside the snapshot timeout.
const makeParkedWindowsLauncher = Effect.gen(function* () {
  const parkedProbes = yield* Queue.unbounded<void>();
  const release = yield* Deferred.make<void>();
  const launcher = yield* ExternalLauncher.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          stat: () =>
            Queue.offer(parkedProbes, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ type: "File" } as FileSystem.File.Info),
            ),
        }),
        Path.layer,
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("unexpected spawn")),
        ),
      ),
    ),
  );
  const onWindows = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcessPlatform, "win32"),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { PATH: "C:\\t3-late-editors-test", PATHEXT: ".EXE" },
          }),
        ),
      ),
    );
  return {
    editors: {
      resolveAvailableEditors: () => onWindows(launcher.resolveAvailableEditors()),
      resolveFileManagerRevealKind: () => onWindows(launcher.resolveFileManagerRevealKind()),
    },
    probeParked: Queue.take(parkedProbes),
    releaseProbes: Deferred.succeed(release, undefined),
  };
});

it.effect("recovers editors after a real scan outlasts the config timeout", () =>
  Effect.gen(function* () {
    const { editors, probeParked, releaseProbes } = yield* makeParkedWindowsLauncher;

    const snapshotFiber = yield* resolveAvailableEditorsForConfig(
      editors.resolveAvailableEditors(),
    ).pipe(Effect.forkChild);
    yield* probeParked;
    yield* TestClock.adjust(Duration.seconds(5));
    const snapshotEditors = yield* Fiber.join(snapshotFiber);
    assert.deepEqual(snapshotEditors, []);

    const lateFiber = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: snapshotEditors }),
      Stream.empty,
      editors,
    ).pipe(Stream.runCollect, Effect.forkChild);
    yield* releaseProbes;

    const [late] = Array.from(yield* Fiber.join(lateFiber));
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.availableEditors.includes("vscode"), true);
    }
  }).pipe(Effect.scoped),
);

it.effect("recovers a reveal kind whose real probe outlasts the config timeout", () =>
  Effect.gen(function* () {
    const { editors, probeParked, releaseProbes } = yield* makeParkedWindowsLauncher;

    // The snapshot's bounded probe timed out: file manager, but no reveal kind.
    const lateFiber = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["file-manager"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: editors.resolveFileManagerRevealKind,
      },
    ).pipe(Stream.runCollect, Effect.forkChild);
    yield* probeParked;
    yield* TestClock.adjust(Duration.seconds(6));
    yield* releaseProbes;

    const [late] = Array.from(yield* Fiber.join(lateFiber));
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }).pipe(Effect.scoped),
);

it.effect("delivers a scratch root once a slow startup Git check recovers", () =>
  Effect.gen(function* () {
    const gitAnswers = yield* Deferred.make<void>();
    const lateFiber = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: [] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.succeed(undefined),
      },
      Deferred.await(gitAnswers).pipe(Effect.as(Option.some("/t3/scratch"))),
    ).pipe(Stream.runCollect, Effect.forkChild);

    yield* Deferred.succeed(gitAnswers, undefined);
    const [recovered] = Array.from(yield* Fiber.join(lateFiber));
    assert.equal(recovered?.type, "snapshot");
    if (recovered?.type === "snapshot") {
      assert.equal(recovered.config.scratchWorkspaceRoot, "/t3/scratch");
    }
  }),
);

it.effect("streams thread live items while registering a viewer for the stream lifetime", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread-live-overlay-test");
    const liveOverlay = yield* ThreadLiveOverlay.ThreadLiveOverlay;
    const received = yield* Queue.unbounded<OrchestrationV2ThreadLiveItem>();
    const liveStream = yield* subscribeOrchestrationV2ThreadLive({ threadId });
    const streamFiber = yield* liveStream.pipe(
      Stream.runForEach((item) => Queue.offer(received, item)),
      Effect.forkScoped,
    );

    const viewedWhileOpen = yield* liveOverlay.viewed(threadId).pipe(
      Stream.filter((isViewed) => isViewed),
      Stream.runHead,
    );
    assert.equal(Option.getOrNull(viewedWhileOpen), true);

    const item: OrchestrationV2ThreadLiveItem = {
      kind: "live-mode",
      mode: "events",
      reason: "viewing",
    };
    yield* liveOverlay.publish(threadId, item);
    assert.deepEqual(yield* Queue.take(received), item);

    yield* Fiber.interrupt(streamFiber);
    yield* TestClock.adjust(Duration.seconds(15));
    const viewedAfterLinger = yield* liveOverlay.viewed(threadId).pipe(
      Stream.filter((isViewed) => !isViewed),
      Stream.runHead,
    );
    assert.equal(Option.getOrNull(viewedAfterLinger), false);
  }).pipe(Effect.scoped, Effect.provide(ThreadLiveOverlay.layer)),
);

it.effect("coalesces streaming replay before synchronization and the live tail", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:streaming-replay");
    const now = "2026-10-27T00:00:00.000Z";
    const insert = (version: number, text: string, streaming: boolean) => sql<{
      sequence: number;
    }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`streaming-replay:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
        ${now}, 'server', ${JSON.stringify({
          createdBy: "agent",
          creationSource: "web",
          id: "message:streaming-replay",
          threadId,
          runId: null,
          nodeId: null,
          role: "assistant",
          text,
          attachments: [],
          streaming,
          createdAt: now,
          updatedAt: now,
        })}, '{}', 2
      ) RETURNING sequence
    `;
    yield* insert(0, "H", true);
    yield* insert(1, "He", true);
    const [latest] = yield* insert(2, "Hello", true);
    const [completed] = yield* insert(3, "Hello!", false);
    const items = yield* subscribeOrchestrationV2Thread({
      threadId,
      afterSequence: 0,
      requestCompletionMarker: true,
    }).pipe(
      Effect.flatMap(Stream.runCollect),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () =>
          Stream.unwrap(
            insert(4, "Next", false).pipe(
              Effect.map(() =>
                store.readAgentEvents({ threadId, afterSequence: completed!.sequence }),
              ),
            ),
          ),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    );
    assert.deepEqual(
      items.map((item) =>
        item.kind === "event"
          ? [item.sequence, item.event.type === "message.updated" ? item.event.payload.text : null]
          : [item.kind],
      ),
      [
        [latest!.sequence, "Hello"],
        [completed!.sequence, "Hello!"],
        ["synchronized"],
        [completed!.sequence + 1, "Next"],
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("emits discoveryUpdated instead of a full snapshot when discoveryDeltas is enabled", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({}),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () => Effect.succeed("file-explorer" as const),
      },
      undefined,
      { discoveryDeltas: true },
    ).pipe(Stream.runCollect);

    assert.equal(events.length, 1);
    const first = events[0];
    assert.equal(first?.type, "discoveryUpdated");
    if (first?.type === "discoveryUpdated") {
      assert.deepEqual(first.payload.availableEditors, ["file-manager"]);
      assert.equal(first.payload.shellRevealInFileManagerKind, "file-explorer");
    }
  }),
);

it.effect("emits checkStampsUpdated for checkedAt-only provider polls", () =>
  Effect.gen(function* () {
    const initialProvider = {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    } as unknown as ServerConfig["providers"][number];
    const polledProvider = {
      ...initialProvider,
      checkedAt: "2026-04-10T00:05:00.000Z",
    };

    const event: ServerConfigStreamEvent = {
      version: 1,
      type: "providerStatuses",
      payload: { providers: [polledProvider] },
    };
    const events = yield* Stream.make(event).pipe(
      withConfigDeltas([initialProvider], {
        providerStatusDeltas: true,
        checkStampDeltas: true,
      }),
      Stream.runCollect,
    );

    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      version: 1,
      type: "checkStampsUpdated",
      payload: {
        providers: [
          { instanceId: ProviderInstanceId.make("codex"), checkedAt: "2026-04-10T00:05:00.000Z" },
        ],
      },
    });
  }),
);

it.effect(
  "getThreadProjectionForWs serves targeted slices without materializing full snapshots and keeps full legacy reads working",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-11-05T00:00:00.000Z");
      const threadId = ThreadId.make("thread-targeted-projection");
      const projectId = ProjectId.make("project-targeted-projection");
      const providerInstanceId = ProviderInstanceId.make("claudeAgent");
      const thread: OrchestrationV2AppThread = {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId,
        title: "Targeted",
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "claude-sonnet-4-5" },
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
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
      };
      const session: OrchestrationV2ProviderSession = {
        id: ProviderSessionId.make("session-targeted"),
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId,
        status: "ready",
        cwd: "/workspace/targeted",
        model: "claude-sonnet-4-5",
        capabilities: {
          sessions: {
            supportsMultipleProviderThreadsPerSession: false,
            supportsModelSwitchInSession: false,
            supportsProviderSwitchingViaHandoff: false,
            supportsRuntimeModeSwitchInSession: false,
            pendingRequestsSurviveRestart: false,
          },
          threads: {
            canCreateEmptyThread: false,
            canReadThreadSnapshot: false,
            canRollbackThread: false,
            canForkThread: false,
            canForkFromTurn: false,
            canForkFromSubagentThread: false,
            exposesNativeThreadId: false,
          },
          turns: {
            exposesNativeTurnId: false,
            emitsTurnStarted: false,
            emitsTurnCompleted: false,
            supportsInterrupt: false,
            supportsActiveSteering: false,
            supportsSteeringByInterruptRestart: false,
            supportsQueuedMessages: false,
            terminalStatusQuality: "none",
          },
          streaming: {
            streamsAssistantText: false,
            streamsReasoning: false,
            streamsToolOutput: false,
            streamsPlanText: false,
            emitsMessageCompleted: false,
          },
          tools: {
            exposesToolItemIds: false,
            emitsToolStarted: false,
            emitsToolCompleted: false,
            emitsToolOutput: false,
            supportsMcpTools: false,
            supportsDynamicToolCallbacks: false,
          },
          approvals: {
            supportsCommandApproval: false,
            supportsFileReadApproval: false,
            supportsFileChangeApproval: false,
            supportsApplyPatchApproval: false,
            approvalsHaveNativeRequestIds: false,
            approvalCallbacksAreLiveOnly: false,
            approvalsCanOriginateFromSubagents: false,
          },
          planning: {
            emitsPlanUpdated: false,
            emitsTodoList: false,
            emitsProposedPlan: false,
            supportsStructuredQuestions: false,
            planDeltasHaveItemIds: false,
          },
          subagents: {
            supportsSubagents: false,
            exposesSubagentThreadIds: false,
            emitsSubagentLifecycle: false,
            canWaitForSubagents: false,
            canCloseSubagents: false,
            canForkSubagentThread: false,
          },
          context: {
            acceptsSystemContext: false,
            acceptsDeveloperContext: false,
            acceptsSyntheticUserContext: false,
            canGenerateSummaries: false,
            canConsumeHandoffSummaries: false,
            supportsDeltaHandoff: false,
            supportsFullThreadHandoff: false,
            maxRecommendedHandoffChars: null,
          },
          checkpointing: {
            appCanCheckpointFilesystem: false,
            supportsNestedCheckpointScopes: false,
            providerCanRollbackConversation: false,
            providerRollbackReturnsSnapshot: false,
            providerCanReadConversationSnapshot: false,
          },
          identity: {
            nativeThreadIds: "none",
            nativeTurnIds: "none",
            nativeItemIds: "none",
            nativeRequestIds: "none",
          },
          runtimePolicy: { enforcement: "client-boundary" },
        },
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const subagentA: OrchestrationV2Subagent = {
        id: NodeId.make("subagent-a"),
        threadId,
        runId: RunId.make("run-a"),
        parentNodeId: NodeId.make("node-root"),
        origin: "provider_native",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Task A",
        title: null,
        model: null,
        result: null,
        status: "running",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const subagentB: OrchestrationV2Subagent = {
        ...subagentA,
        id: NodeId.make("subagent-b"),
        prompt: "Task B",
      };
      const scope: OrchestrationV2CheckpointScope = {
        id: CheckpointScopeId.make("scope-1"),
        threadId,
        runId: null,
        nodeId: NodeId.make("node-root"),
        parentScopeId: null,
        providerThreadId: null,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/workspace/targeted",
        createdAt: now,
      };
      const checkpoint: OrchestrationV2Checkpoint = {
        id: CheckpointId.make("checkpoint-1"),
        threadId,
        scopeId: scope.id,
        runId: null,
        nodeId: NodeId.make("node-root"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("refs/t3/1"),
        status: "ready",
        files: [{ path: "src/index.ts", kind: "modified", additions: 10, deletions: 2 }],
        capturedAt: now,
      };
      const messageId = MessageId.make("msg-1");
      const userTurnItem = {
        createdBy: "user",
        creationSource: "web",
        id: TurnItemId.make("item-msg-1"),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        messageId,
        inputIntent: "turn_start",
        text: "Heavy history message",
        attachments: [],
      } as const;
      const checkpointTurnItem = {
        createdBy: "system",
        creationSource: "server",
        id: TurnItemId.make("item-checkpoint-1"),
        threadId,
        runId: null,
        nodeId: NodeId.make("node-root"),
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
        type: "checkpoint",
        checkpointId: checkpoint.id,
        scopeId: scope.id,
        files: checkpoint.files,
      } as const;
      const fullProjection: OrchestrationV2ThreadProjection = {
        thread,
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [subagentA, subagentB],
        providerSessions: [session],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [
          {
            createdBy: "user",
            creationSource: "web",
            id: messageId,
            threadId,
            runId: null,
            nodeId: null,
            role: "user",
            text: "Heavy history message",
            attachments: [],
            streaming: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
        plans: [],
        turnItems: [userTurnItem, checkpointTurnItem],
        checkpointScopes: [scope],
        checkpoints: [checkpoint],
        contextHandoffs: [],
        contextTransfers: [],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: userTurnItem.id,
            item: userTurnItem,
          },
          {
            position: 1,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: checkpointTurnItem.id,
            item: checkpointTurnItem,
          },
        ],
        updatedAt: now,
      };
      const recordCalls: Array<{
        readonly fields: ReadonlyArray<string>;
        readonly filter: unknown;
      }> = [];
      let snapshotWindowCalls = 0;
      const deletedThreadId = ThreadId.make("thread-targeted-deleted");

      const threadManagement: Pick<
        ThreadManagement.ThreadManagementService["Service"],
        "getThreadRecords" | "getThreadSnapshotWindow"
      > = {
        getThreadRecords: ((requestedThreadId, fields, filter) =>
          Effect.sync(() => {
            recordCalls.push({ fields, filter });
            return (
              requestedThreadId === deletedThreadId
                ? {
                    ...fullProjection,
                    thread: { ...thread, id: deletedThreadId, deletedAt: now },
                  }
                : fullProjection
            ) as never;
          })) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
        getThreadSnapshotWindow: () =>
          Effect.sync(() => {
            snapshotWindowCalls += 1;
            return {
              schemaVersion: 1,
              snapshotSequence: 1,
              projection: fullProjection,
              historyCursor: null,
              hasMoreHistory: false,
              latestLocalTurnOrdinal: null,
            };
          }),
      };

      const sessionsOnly = yield* getThreadProjectionForWs(
        { threadId, fields: ["providerSessions"] },
        threadManagement,
      );
      assert.deepEqual(
        sessionsOnly.providerSessions.map((entry) => entry.id),
        [session.id],
      );
      assert.deepEqual(sessionsOnly.messages, []);
      assert.deepEqual(sessionsOnly.checkpoints, []);

      const singleSubagent = yield* getThreadProjectionForWs(
        { threadId, fields: ["subagents"], subagentId: subagentB.id },
        threadManagement,
      );
      assert.deepEqual(
        singleSubagent.subagents.map((entry) => entry.id),
        [subagentB.id],
      );
      assert.deepEqual(singleSubagent.providerSessions, []);

      const expectedFilesTotal = { count: 1, additions: 10, deletions: 2 };
      const checkpointsLight = yield* getThreadProjectionForWs(
        { threadId, fields: ["checkpoints", "checkpointScopes"], omitCheckpointFiles: true },
        threadManagement,
      );
      assert.deepEqual(
        checkpointsLight.checkpoints.map((entry) => [entry.id, entry.files, entry.filesTotal]),
        [[checkpoint.id, [], expectedFilesTotal]],
      );
      assert.deepEqual(
        checkpointsLight.checkpointScopes.map((entry) => entry.id),
        [scope.id],
      );
      assert.equal(snapshotWindowCalls, 0);
      assert.deepEqual(recordCalls, [
        { fields: ["providerSessions"], filter: undefined },
        { fields: ["subagents"], filter: { subagentIds: [subagentB.id] } },
        { fields: ["checkpoints", "checkpointScopes"], filter: undefined },
      ]);

      const deletedError = yield* getThreadProjectionForWs(
        { threadId: deletedThreadId, fields: [] },
        threadManagement,
      ).pipe(Effect.flip);
      assert.strictEqual(deletedError._tag, "OrchestrationV2GetThreadProjectionError");

      const transcriptSlice = yield* getThreadProjectionForWs(
        { threadId, fields: ["runs", "providerThreads", "turnItems"], omitCheckpointFiles: true },
        threadManagement,
      );
      assert.equal(snapshotWindowCalls, 1);
      assert.deepEqual(transcriptSlice.messages, []);
      assert.deepEqual(transcriptSlice.checkpoints, []);
      assert.deepEqual(transcriptSlice.providerSessions, []);
      const slicedCheckpointItem = transcriptSlice.turnItems.find(
        (item) => item.type === "checkpoint",
      );
      assert.deepEqual(slicedCheckpointItem?.files, []);
      assert.deepEqual(slicedCheckpointItem?.filesTotal, expectedFilesTotal);

      const legacyFull = yield* getThreadProjectionForWs({ threadId }, threadManagement);
      assert.equal(snapshotWindowCalls, 2);
      assert.equal(legacyFull.messages.length, 1);
      const legacyFullCheckpointItem = legacyFull.turnItems.find(
        (item) => item.type === "checkpoint",
      );
      const legacyFullVisibleCheckpointItem = legacyFull.visibleTurnItems.find(
        (row) => row.item.type === "checkpoint",
      )?.item;
      assert.deepEqual(
        [
          legacyFull.checkpoints[0]?.files.length,
          legacyFullCheckpointItem?.files.length,
          legacyFullVisibleCheckpointItem?.type === "checkpoint"
            ? legacyFullVisibleCheckpointItem.files.length
            : -1,
        ],
        [1, 1, 1],
      );

      const legacyWithoutCheckpointFiles = yield* getThreadProjectionForWs(
        { threadId, omitCheckpointFiles: true },
        threadManagement,
      );
      assert.equal(snapshotWindowCalls, 3);
      assert.equal(legacyWithoutCheckpointFiles.messages.length, 1);
      const omittedTurnCheckpointItem = legacyWithoutCheckpointFiles.turnItems.find(
        (item) => item.type === "checkpoint",
      );
      const omittedVisibleCheckpointItem = legacyWithoutCheckpointFiles.visibleTurnItems.find(
        (row) => row.item.type === "checkpoint",
      )?.item;
      assert.deepEqual(
        [
          legacyWithoutCheckpointFiles.checkpoints[0]?.files.length,
          omittedTurnCheckpointItem?.files.length,
          omittedVisibleCheckpointItem?.type === "checkpoint"
            ? omittedVisibleCheckpointItem.files.length
            : -1,
        ],
        [0, 0, 0],
      );
      assert.deepEqual(legacyWithoutCheckpointFiles.checkpoints[0]?.filesTotal, expectedFilesTotal);
      assert.deepEqual(omittedTurnCheckpointItem?.filesTotal, expectedFilesTotal);
      assert.strictEqual(omittedVisibleCheckpointItem?.type, "checkpoint");
      if (omittedVisibleCheckpointItem?.type === "checkpoint") {
        assert.deepEqual(omittedVisibleCheckpointItem.filesTotal, expectedFilesTotal);
      }
    }),
);

it.effect(
  "resolveSearchThreadInputForWs resolves skills from ProviderRegistry when omitted and preserves explicit client skills",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-11-05T00:00:00.000Z");
      const threadId = ThreadId.make("thread-search-skills");
      const projectId = ProjectId.make("project-search-skills");
      const defaultProviderId = ProviderInstanceId.make("claudeAgent");
      const overrideProviderId = ProviderInstanceId.make("codex");
      let worktreePath: string | null = "/workspace/worktree-a";
      const providers: ReadonlyArray<ServerProvider> = [
        {
          instanceId: defaultProviderId,
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-05T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [
            {
              name: "global-skill",
              displayName: "Global Skill",
              path: "/skills/global/SKILL.md",
              enabled: true,
            },
          ],
          workspaceSnapshots: [
            {
              cwd: "/workspace/worktree-a",
              checkedAt: "2026-11-05T00:00:00.000Z",
              slashCommands: [],
              skills: [
                {
                  name: "worktree-skill",
                  displayName: "Worktree Skill",
                  path: "/workspace/worktree-a/.agents/skills/worktree-skill/SKILL.md",
                  enabled: true,
                },
              ],
            },
            {
              cwd: "/workspace/project-root",
              checkedAt: "2026-11-05T00:00:00.000Z",
              slashCommands: [],
              skills: [
                {
                  name: "project-skill",
                  displayName: "Project Skill",
                  path: "/workspace/project-root/.agents/skills/project-skill/SKILL.md",
                  enabled: true,
                },
              ],
            },
          ],
        },
        {
          instanceId: overrideProviderId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-11-05T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [
            {
              name: "codex-skill",
              displayName: "Codex Skill",
              path: "/skills/codex/SKILL.md",
              enabled: true,
            },
          ],
        },
      ];
      const deps = {
        providerRegistry: { getProviders: Effect.succeed(providers) },
        projectService: {
          getById: (id: ProjectId) =>
            Effect.succeed(
              Option.some({
                id,
                title: "Search",
                workspaceRoot: "/workspace/project-root",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-11-05T00:00:00.000Z",
                updatedAt: "2026-11-05T00:00:00.000Z",
                deletedAt: null,
              }),
            ),
        },
        threadManagement: {
          getThreadRecords: (() =>
            Effect.succeed({
              thread: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId,
                title: "Search",
                providerInstanceId: defaultProviderId,
                modelSelection: { instanceId: defaultProviderId, model: "claude-sonnet-4-5" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath,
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
                deletedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
              },
            } as never)) as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
        },
      };

      const worktreeResolved = yield* resolveSearchThreadInputForWs(
        { threadId, query: "Worktree Skill" },
        deps,
      );
      worktreePath = null;
      const projectResolved = yield* resolveSearchThreadInputForWs(
        { threadId, query: "Project Skill" },
        deps,
      );
      const overrideResolved = yield* resolveSearchThreadInputForWs(
        { threadId, providerInstanceId: overrideProviderId, query: "Codex Skill" },
        deps,
      );
      const legacyResolved = yield* resolveSearchThreadInputForWs(
        {
          threadId,
          query: "Legacy",
          skills: [{ name: "legacy-skill", displayName: "Legacy Skill" }],
        },
        deps,
      );

      assert.deepEqual(
        [
          worktreeResolved.skills,
          projectResolved.skills,
          overrideResolved.skills,
          legacyResolved.skills,
        ],
        [
          [{ name: "worktree-skill", displayName: "Worktree Skill" }],
          [{ name: "project-skill", displayName: "Project Skill" }],
          [{ name: "codex-skill", displayName: "Codex Skill" }],
          [{ name: "legacy-skill", displayName: "Legacy Skill" }],
        ],
      );
    }),
);

it.effect("batches thread replay items and synchronized marker into one initial chunk", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:single-chunk-replay");
    const now = "2026-10-27T00:00:00.000Z";
    const insert = (version: number, text: string) => sql<{
      sequence: number;
    }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`single-chunk-replay:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
        ${now}, 'server', ${JSON.stringify({
          createdBy: "agent",
          creationSource: "web",
          id: `message:single-chunk-${version}`,
          threadId,
          runId: null,
          nodeId: null,
          role: "assistant",
          text,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        })}, '{}', 2
      ) RETURNING sequence
    `;
    const [first] = yield* insert(0, "One");
    const [second] = yield* insert(1, "Two");
    const chunks = yield* subscribeOrchestrationV2Thread({
      threadId,
      afterSequence: 0,
      requestCompletionMarker: true,
    }).pipe(
      Effect.flatMap((stream) => stream.pipe(Stream.chunks, Stream.runCollect)),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () =>
          store.readAgentEvents({ threadId, afterSequence: second!.sequence }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    );
    assert.equal(chunks.length, 1);
    assert.deepEqual(
      chunks[0]?.map((item) => (item.kind === "event" ? item.sequence : item.kind)),
      [first!.sequence, second!.sequence, "synchronized"],
    );
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect(
  "certifies highWater on shell synchronized markers after filtered replay and omits it on full snapshots",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:shell-cursor");
      const now = "2026-10-27T00:00:00.000Z";
      // Insert non-shell message events that advance the application sequence without emitting shell deltas.
      for (let version = 0; version < 4; version += 1) {
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${`shell-cursor:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
            ${now}, 'server', ${JSON.stringify({
              createdBy: "agent",
              creationSource: "web",
              id: "message:shell-cursor",
              threadId,
              runId: null,
              nodeId: null,
              role: "assistant",
              text: `chunk-${version}`,
              attachments: [],
              streaming: version < 3,
              createdAt: now,
              updatedAt: now,
            })}, '{}', 2
          )
        `;
      }
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const highWater = yield* store.latestApplicationSequence;
      assert.isAbove(highWater, 1);

      const shellDeps = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            getShellSnapshot: () =>
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: highWater,
                threads: [],
                archivedThreads: [],
              }),
            getThreadShell: () => Effect.succeed(null),
          } as unknown as ThreadManagement.ThreadManagementService["Service"]),
          Effect.provideService(ProjectStore.ProjectStoreV2, {
            listShells: () => Effect.succeed([]),
          } as unknown as ProjectStore.ProjectStoreV2["Service"]),
          Effect.provideService(ProjectService.ProjectService, {
            getShell: () => Effect.succeed(Option.none()),
          } as unknown as ProjectService.ProjectService["Service"]),
          Effect.provideService(ProjectEnrichmentService.ProjectEnrichmentService, {
            subscribeChanges: PubSub.unbounded<never>().pipe(Effect.flatMap(PubSub.subscribe)),
            getAvailable: () =>
              Effect.succeed({
                repositoryIdentity: null,
                repositoryIdentityResolved: true,
              }),
          } as unknown as ProjectEnrichmentService.ProjectEnrichmentService["Service"]),
        );

      // Resumed subscription where events in (1, highWater] yield no active thread shells.
      const resumedItems = yield* shellDeps(
        subscribeOrchestrationV2Shell({
          afterSequence: 1,
          requestCompletionMarker: true,
        }).pipe(
          Effect.flatMap((stream) =>
            stream.pipe(
              Stream.takeUntil((item) => item.kind === "synchronized"),
              Stream.runCollect,
            ),
          ),
        ),
      );
      const resumedSync = resumedItems.find((item) => item.kind === "synchronized");
      assert.deepEqual(resumedSync, { kind: "synchronized", throughSequence: highWater });

      // Initial subscription sends an authoritative snapshot and omits throughSequence on synchronized.
      const fullItems = yield* shellDeps(
        subscribeOrchestrationV2Shell({
          requestCompletionMarker: true,
        }).pipe(
          Effect.flatMap((stream) =>
            stream.pipe(
              Stream.takeUntil((item) => item.kind === "synchronized"),
              Stream.runCollect,
            ),
          ),
        ),
      );
      const fullSync = fullItems.find((item) => item.kind === "synchronized");
      assert.deepEqual(fullSync, { kind: "synchronized" });
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect(
  "subscribeOrchestrationV2Shell marks compactShell and idTable on initial snapshot when requested",
  () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const highWater = yield* store.latestApplicationSequence;
      const shellDeps = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            getShellSnapshot: () =>
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: highWater,
                threads: [],
                archivedThreads: [],
              }),
            getThreadShell: () => Effect.succeed(null),
          } as unknown as ThreadManagement.ThreadManagementService["Service"]),
          Effect.provideService(ProjectStore.ProjectStoreV2, {
            listShells: () => Effect.succeed([]),
          } as unknown as ProjectStore.ProjectStoreV2["Service"]),
          Effect.provideService(ProjectService.ProjectService, {
            getShell: () => Effect.succeed(Option.none()),
          } as unknown as ProjectService.ProjectService["Service"]),
          Effect.provideService(ProjectEnrichmentService.ProjectEnrichmentService, {
            subscribeChanges: PubSub.unbounded<never>().pipe(Effect.flatMap(PubSub.subscribe)),
            getAvailable: () =>
              Effect.succeed({
                repositoryIdentity: null,
                repositoryIdentityResolved: true,
              }),
          } as unknown as ProjectEnrichmentService.ProjectEnrichmentService["Service"]),
        );

      const items = yield* shellDeps(
        subscribeOrchestrationV2Shell({
          requestCompletionMarker: true,
          compactShell: true,
          compactIds: true,
          acceptShellDeltas: true,
        }).pipe(
          Effect.flatMap((stream) =>
            stream.pipe(
              Stream.takeUntil((item) => item.kind === "synchronized"),
              Stream.runCollect,
            ),
          ),
        ),
      );
      const snapshotItem = items.find((item) => item.kind === "snapshot");
      assert.isDefined(snapshotItem);
      assert.strictEqual(snapshotItem?.kind, "snapshot");
      if (snapshotItem?.kind === "snapshot") {
        assert.strictEqual(snapshotItem.compactShell, true);
        assert.strictEqual(snapshotItem.idTable, true);
      }
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);


it.effect(
  "subscribeOrchestrationV2Thread forces a snapshot when afterSequence is below the prune watermark",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:pruned-watermark-resync");
      const now = DateTime.makeUnsafe("2026-10-27T00:00:00.000Z");
      const nowIso = DateTime.formatIso(now);
      for (let version = 0; version < 3; version += 1) {
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${`pruned-thread:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
            ${nowIso}, 'server', ${JSON.stringify({
              createdBy: "agent",
              creationSource: "web",
              id: "message:pruned-thread",
              threadId,
              runId: null,
              nodeId: null,
              role: "assistant",
              text: `msg-${version}`,
              attachments: [],
              streaming: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            })}, '{}', 2
          )
        `;
      }
      const rows = yield* sql<{ readonly sequence: number }>`
        SELECT sequence FROM orchestration_events WHERE stream_id = ${threadId} ORDER BY sequence ASC
      `;
      const firstSeq = rows[0]?.sequence ?? 0;
      const secondSeq = rows[1]?.sequence ?? 0;
      const highWater = rows[2]?.sequence ?? 0;

      // Publish prune watermark at secondSeq.
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name, schema_version, last_sequence, updated_at
        )
        VALUES (${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}, 1, ${secondSeq}, ${nowIso})
        ON CONFLICT(projection_name) DO UPDATE SET last_sequence = excluded.last_sequence
      `;

      const providerInstanceId = ProviderInstanceId.make("codex");
      const emptyProjection: OrchestrationV2ThreadProjection = {
        thread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:pruned-watermark"),
          title: "Pruned Watermark Thread",
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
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
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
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
      };

      const threadDeps = Layer.mock(ThreadManagement.ThreadManagementService)({
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () => Stream.empty,
        getThreadSnapshot: () =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: highWater,
            projection: emptyProjection,
          }),
      });

      // Cursor below watermark (< secondSeq) must force a snapshot.
      const resynced = yield* subscribeOrchestrationV2Thread({
        threadId,
        afterSequence: firstSeq,
        requestCompletionMarker: true,
      }).pipe(Effect.flatMap(Stream.runCollect), Effect.provide(threadDeps));
      assert.equal(resynced[0]?.kind, "snapshot");

      // Cursor at watermark (=== secondSeq) replays the newer event without a snapshot.
      const replayed = yield* subscribeOrchestrationV2Thread({
        threadId,
        afterSequence: secondSeq,
        requestCompletionMarker: true,
      }).pipe(Effect.flatMap(Stream.runCollect), Effect.provide(threadDeps));
      assert.equal(replayed[0]?.kind, "event");

      // Cursor already at highWater (even if watermark advances to highWater) sends no snapshot.
      yield* sql`
        UPDATE orchestration_v2_projection_metadata
        SET last_sequence = ${highWater}
        WHERE projection_name = ${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}
      `;
      const idle = yield* subscribeOrchestrationV2Thread({
        threadId,
        afterSequence: highWater,
        requestCompletionMarker: true,
      }).pipe(Effect.flatMap(Stream.runCollect), Effect.provide(threadDeps));
      assert.deepEqual(
        idle.map((item) => item.kind),
        ["synchronized"],
      );
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect(
  "subscribeOrchestrationV2Shell forces a full snapshot when afterSequence is below the prune watermark",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const threadId = ThreadId.make("thread:shell-pruned-watermark");
      const nowIso = "2026-10-27T00:00:00.000Z";
      for (let version = 0; version < 3; version += 1) {
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${`shell-pruned:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
            ${nowIso}, 'server', ${JSON.stringify({
              createdBy: "agent",
              creationSource: "web",
              id: "message:shell-pruned",
              threadId,
              runId: null,
              nodeId: null,
              role: "assistant",
              text: `msg-${version}`,
              attachments: [],
              streaming: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            })}, '{}', 2
          )
        `;
      }
      const highWater = yield* store.latestApplicationSequence;
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name, schema_version, last_sequence, updated_at
        )
        VALUES (${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}, 1, ${highWater - 1}, ${nowIso})
        ON CONFLICT(projection_name) DO UPDATE SET last_sequence = excluded.last_sequence
      `;

      const shellDeps = Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: highWater,
              threads: [],
              archivedThreads: [],
            }),
          getThreadShell: () => Effect.succeed(null),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          listShells: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getShell: () => Effect.succeedNone,
        }),
        Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({
          subscribeChanges: PubSub.unbounded<never>().pipe(Effect.flatMap(PubSub.subscribe)),
          getAvailable: () =>
            Effect.succeed({
              repositoryIdentity: null,
              faviconPath: null,
              repositoryIdentityResolved: true,
            }),
        }),
      );

      // Cursor below watermark forces a full snapshot (synchronized omits throughSequence).
      const belowWatermark = yield* subscribeOrchestrationV2Shell({
        afterSequence: 1,
        requestCompletionMarker: true,
      }).pipe(
        Effect.flatMap((stream) =>
          stream.pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          ),
        ),
        Effect.provide(shellDeps),
      );
      const syncBelow = belowWatermark.find((item) => item.kind === "synchronized");
      assert.deepEqual(syncBelow, { kind: "synchronized" });

      // Cursor at watermark replays incrementally (synchronized carries throughSequence).
      const atWatermark = yield* subscribeOrchestrationV2Shell({
        afterSequence: highWater - 1,
        requestCompletionMarker: true,
      }).pipe(
        Effect.flatMap((stream) =>
          stream.pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          ),
        ),
        Effect.provide(shellDeps),
      );
      const syncAt = atWatermark.find((item) => item.kind === "synchronized");
      assert.deepEqual(syncAt, { kind: "synchronized", throughSequence: highWater });
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);
