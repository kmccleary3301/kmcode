import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { vi } from "vite-plus/test";

import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const forkCases = (["codex", "claudeAgent"] as const).flatMap((driverName) => {
  const driver = ProviderDriverKind.make(driverName);
  const instanceId = ProviderInstanceId.make(driver);
  const modelSelection = { instanceId, model: "test-model" };
  const adapter: ProviderAdapterV2Shape = {
    instanceId,
    driver,
    getCapabilities: () =>
      Effect.succeed(
        driver === "codex" ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
      ),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Execution is paused after dispatch for handoff inspection"),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: `fork-boundary-${driver}` },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );

  return (["failed", "interrupted", "cancelled"] as const).map((status) => ({
    driver,
    status,
    instanceId,
    modelSelection,
    layer,
  }));
});

it.effect.each(forkCases)(
  "bounds $driver context when continuing a fork of a $status run",
  ({ driver, status, instanceId, modelSelection, layer }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("fork-boundary-source");
      const targetThreadId = ThreadId.make("fork-boundary-target");
      const providerThreadId = ProviderThreadId.make("fork-boundary-native-thread");
      const sourceRunId = RunId.make("fork-boundary-source-run");
      const attemptId = RunAttemptId.make("interrupted-source-attempt");
      const providerTurnId = ProviderTurnId.make("interrupted-source-turn");
      const rootNodeId = NodeId.make("interrupted-source-root");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-boundary-project"),
        title: "Fork boundary source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("source-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-source", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 2,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      // A cancelled queue entry has no provider turn; an early interruption
      // can have a turn but no native assistant cursor.
      if (status === "interrupted") {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("source-attempt"),
              type: "run-attempt.created",
              threadId: sourceThreadId,
              runId: sourceRunId,
              occurredAt: now,
              payload: {
                id: attemptId,
                runId: sourceRunId,
                attemptOrdinal: 1,
                rootNodeId,
                providerInstanceId: instanceId,
                providerThreadId,
                providerTurnId,
                reason: "initial",
                status,
                startedAt: now,
                completedAt: now,
              },
            },
            {
              id: EventId.make("source-provider-turn"),
              type: "provider-turn.updated",
              threadId: sourceThreadId,
              occurredAt: now,
              payload: {
                id: providerTurnId,
                providerThreadId,
                nodeId: rootNodeId,
                runAttemptId: attemptId,
                nativeTurnRef: { driver, nativeId: "turn:synthetic", strength: "weak" },
                ordinal: 1,
                status,
                startedAt: now,
                completedAt: now,
              },
            },
          ],
        });
      }
      for (const ordinal of [1, 2]) {
        const runId = ordinal === 1 ? sourceRunId : RunId.make("later-run");
        const messageId = MessageId.make(`source-message-${ordinal}`);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`run-${ordinal}`),
              type: "run.created",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: sourceThreadId,
                ordinal,
                providerInstanceId: instanceId,
                modelSelection,
                providerThreadId,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: ordinal === 1 && status === "interrupted" ? attemptId : null,
                status: ordinal === 1 ? status : "completed",
                queuePosition: null,
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
            {
              id: EventId.make(`item-${ordinal}`),
              type: "turn-item.updated",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`item-${ordinal}`),
                threadId: sourceThreadId,
                runId,
                nodeId: null,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                inputIntent: "turn_start",
                messageId,
                text: ordinal === 1 ? "INCLUDED_SOURCE_MARKER" : "EXCLUDED_LATER_MARKER",
                attachments: [],
              },
            },
          ],
        });
      }
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-source"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("continue-fork"),
        threadId: targetThreadId,
        messageId: MessageId.make("continue-fork"),
        text: "Continue from the selected source run",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const target = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.equal(target.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.lengthOf(target.contextHandoffs, 1);
      const handoff = target.contextHandoffs[0]!;
      const history = handoff.history?.messages.map((message) => message.text).join("\n") ?? "";
      assert.include(`${handoff.summaryText}\n${history}`, "INCLUDED_SOURCE_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "EXCLUDED_LATER_MARKER");
      assert.isNull(target.providerThreads[0]?.forkedFrom);
    }).pipe(Effect.provide(layer)),
);

it.effect("waits for the latest checkpoint after cancelling a queued follow-up", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const parentId = ThreadId.make("fork-capture-parent");
    const forkId = ThreadId.make("fork-capture-child");
    const olderRunId = RunId.make("fork-capture-older-run");
    const modelSelection = forkCases[0]!.modelSelection;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("fork-capture-create-parent"),
      threadId: parentId,
      projectId: ProjectId.make("fork-capture-project"),
      title: "Fork capture parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("fork-capture-older-run"),
          type: "run.created",
          threadId: parentId,
          runId: olderRunId,
          occurredAt: now,
          payload: {
            id: olderRunId,
            threadId: parentId,
            ordinal: 1,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make("fork-capture-older-message"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: CheckpointId.make("fork-capture-older-checkpoint"),
            contextHandoffId: null,
          },
        },
      ],
    });
    const send = (id: string, type: "start_immediately" | "queue_after_active") =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId: parentId,
        messageId: MessageId.make(id),
        text: id,
        attachments: [],
        dispatchMode: { type },
        createdBy: "user",
        creationSource: "web",
      });
    yield* send("fork-capture-latest", "start_immediately");
    yield* send("fork-capture-follow-up", "queue_after_active");
    const { runs, nodes } = yield* orchestrator.getThreadProjection(parentId);
    const latest = runs.find((run) => run.userMessageId === "fork-capture-latest")!;
    const queued = runs.find((run) => run.userMessageId === "fork-capture-follow-up")!;
    const captureEffectId = `effect:checkpoint.capture:${latest.id}:${latest.rootNodeId!}`;
    yield* orchestrator.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make("fork-capture-cancel"),
      threadId: parentId,
      runId: queued.id,
    });
    const completed = { ...latest, status: "completed" as const, startedAt: now, completedAt: now };
    yield* eventSink.writeWithEffects({
      events: [
        {
          id: EventId.make("fork-capture-completed"),
          type: "run.updated",
          threadId: parentId,
          runId: latest.id,
          occurredAt: now,
          payload: completed,
        },
      ],
      effects: [
        {
          id: captureEffectId,
          commandId: CommandId.make("fork-capture-checkpoint"),
          threadId: parentId,
          request: {
            type: "checkpoint.capture",
            runId: latest.id,
            scopeId: nodes.find((node) => node.id === latest.rootNodeId)!.checkpointScopeId!,
          },
        },
      ],
    });

    const waiting = yield* Deferred.make<string>();
    const awaitSettled = outbox.awaitSettled;
    const waitSpy = vi
      .spyOn(outbox, "awaitSettled")
      .mockImplementation((effectId) =>
        Deferred.succeed(waiting, effectId).pipe(Effect.andThen(awaitSettled(effectId))),
      );
    yield* Effect.addFinalizer(() => Effect.sync(() => waitSpy.mockRestore()));
    const readForkSource = orchestrator
      .getThreadProjection(forkId)
      .pipe(Effect.map((fork) => fork.contextTransfers[0]?.sourcePoint.runId));
    const fork = yield* orchestrator
      .dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-capture-fork"),
        sourceThreadId: parentId,
        targetThreadId: forkId,
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.forkChild({ startImmediately: true }));
    assert.equal(
      yield* Effect.raceFirst(
        Deferred.await(waiting),
        Fiber.join(fork).pipe(Effect.andThen(readForkSource)),
      ),
      captureEffectId,
      "Fork chose a source run before the latest checkpoint settled",
    );
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("fork-capture-settled"),
          type: "run.updated",
          threadId: parentId,
          runId: latest.id,
          occurredAt: now,
          payload: { ...completed, checkpointId: CheckpointId.make("fork-capture-checkpoint") },
        },
      ],
    });
    const settled = yield* outbox.cancelUnsettled({
      threadId: parentId,
      effectTypes: ["checkpoint.capture"],
      reason: "Checkpoint committed by fixture",
    });
    yield* outbox.signalCancellations(settled);
    yield* Fiber.join(fork);
    assert.equal(yield* readForkSource, latest.id);
  }).pipe(Effect.scoped, Effect.provide(forkCases[0]!.layer)),
);

it.effect(
  "a fork from the source's latest completed run forks natively without turn-level forks",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const driver = ProviderDriverKind.make("antigravity");
      const instanceId = ProviderInstanceId.make("antigravity");
      const modelSelection = { instanceId, model: "test-model" };
      const sourceThreadId = ThreadId.make("fork-head-source");
      const targetThreadId = ThreadId.make("fork-head-target");
      const providerThreadId = ProviderThreadId.make("fork-head-native-thread");
      const sourceRunId = RunId.make("fork-head-source-run");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("fork-head-create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-head-project"),
        title: "Fork head source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("fork-head-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-head-source", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("fork-head-source-run"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              id: sourceRunId,
              threadId: sourceThreadId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("fork-head-source-message"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-head-fork"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("fork-head-continue"),
        threadId: targetThreadId,
        messageId: MessageId.make("fork-head-continue"),
        text: "Continue the fork",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });

      const target = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.lengthOf(target.contextHandoffs, 0);
      assert.equal(target.providerThreads[0]?.forkedFrom?.providerThreadId, providerThreadId);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "fork-head-native" },
          ProviderAdapterRegistry.layerFromAdapters([
            {
              instanceId: ProviderInstanceId.make("antigravity"),
              driver: ProviderDriverKind.make("antigravity"),
              getCapabilities: () =>
                Effect.succeed({
                  ...ClaudeProviderCapabilitiesV2,
                  threads: {
                    ...ClaudeProviderCapabilitiesV2.threads,
                    canForkThread: true,
                    canForkFromTurn: false,
                  },
                }),
              planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
              openSession: () => Effect.die("Execution is paused after dispatch for inspection"),
            },
          ]),
          { runEffectWorker: false },
        ),
      ),
    ),
);

it.effect(
  "a fork uses the fork support the source session negotiated, not the adapter's static capabilities",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const driver = ProviderDriverKind.make("antigravity");
      const instanceId = ProviderInstanceId.make("antigravity");
      const modelSelection = { instanceId, model: "test-model" };
      const sourceThreadId = ThreadId.make("fork-negotiated-source");
      const targetThreadId = ThreadId.make("fork-negotiated-target");
      const providerThreadId = ProviderThreadId.make("fork-negotiated-native-thread");
      const sourceRunId = RunId.make("fork-negotiated-source-run");
      const sessionId = ProviderSessionId.make("fork-negotiated-session");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("fork-negotiated-create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-negotiated-project"),
        title: "Fork negotiated source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("fork-negotiated-session"),
            type: "provider-session.attached",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: sessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd: "/tmp/fork-test",
              model: null,
              capabilities: {
                ...ClaudeProviderCapabilitiesV2,
                threads: {
                  ...ClaudeProviderCapabilitiesV2.threads,
                  canForkThread: true,
                  canForkFromTurn: false,
                },
              },
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
          },
          {
            id: EventId.make("fork-negotiated-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: sessionId,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-negotiated-source", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("fork-negotiated-source-run"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              id: sourceRunId,
              threadId: sourceThreadId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("fork-negotiated-source-message"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-negotiated-fork"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("fork-negotiated-continue"),
        threadId: targetThreadId,
        messageId: MessageId.make("fork-negotiated-continue"),
        text: "Continue the negotiated fork",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });

      const target = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.lengthOf(target.contextHandoffs, 0);
      assert.equal(target.providerThreads[0]?.forkedFrom?.providerThreadId, providerThreadId);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "fork-negotiated-native" },
          ProviderAdapterRegistry.layerFromAdapters([
            {
              instanceId: ProviderInstanceId.make("antigravity"),
              driver: ProviderDriverKind.make("antigravity"),
              getCapabilities: () =>
                Effect.succeed({
                  ...ClaudeProviderCapabilitiesV2,
                  threads: {
                    ...ClaudeProviderCapabilitiesV2.threads,
                    canForkThread: false,
                    canForkFromTurn: false,
                  },
                }),
              planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
              openSession: () => Effect.die("Execution is paused after dispatch for inspection"),
            },
          ]),
          { runEffectWorker: false },
        ),
      ),
    ),
);

it.effect(
  "a fork after a later rolled-back run hands off context when the source session cannot truncate",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const driver = ProviderDriverKind.make("antigravity");
      const instanceId = ProviderInstanceId.make("antigravity");
      const modelSelection = { instanceId, model: "test-model" };
      const sourceThreadId = ThreadId.make("fork-rolled-back-source");
      const targetThreadId = ThreadId.make("fork-rolled-back-target");
      const providerThreadId = ProviderThreadId.make("fork-rolled-back-native-thread");
      const sourceRunId = RunId.make("fork-rolled-back-source-run");
      const sessionId = ProviderSessionId.make("fork-rolled-back-session");
      const rolledBackRunId = RunId.make("fork-rolled-back-later-run");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("fork-rolled-back-create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-rolled-back-project"),
        title: "Fork rolled back source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("fork-rolled-back-session"),
            type: "provider-session.attached",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: sessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd: "/tmp/fork-test",
              model: null,
              capabilities: {
                ...ClaudeProviderCapabilitiesV2,
                threads: {
                  ...ClaudeProviderCapabilitiesV2.threads,
                  canForkThread: true,
                  canForkFromTurn: false,
                },
                checkpointing: {
                  ...ClaudeProviderCapabilitiesV2.checkpointing,
                  providerCanRollbackConversation: false,
                },
              },
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
          },
          {
            id: EventId.make("fork-rolled-back-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: sessionId,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver,
                nativeId: "native-rolled-back-source",
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 2,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("fork-rolled-back-source-run"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              id: sourceRunId,
              threadId: sourceThreadId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("fork-rolled-back-source-message"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("fork-rolled-back-later-run"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: rolledBackRunId,
            occurredAt: now,
            payload: {
              id: rolledBackRunId,
              threadId: sourceThreadId,
              ordinal: 2,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("fork-rolled-back-later-message"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "rolled_back",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-rolled-back-fork"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("fork-rolled-back-continue"),
        threadId: targetThreadId,
        messageId: MessageId.make("fork-rolled-back-continue"),
        text: "Continue after rollback",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });

      const target = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.equal(target.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.lengthOf(target.contextHandoffs, 1);
      assert.isNull(target.providerThreads[0]?.forkedFrom);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "fork-rolled-back-portable" },
          ProviderAdapterRegistry.layerFromAdapters([
            {
              instanceId: ProviderInstanceId.make("antigravity"),
              driver: ProviderDriverKind.make("antigravity"),
              getCapabilities: () =>
                Effect.succeed({
                  ...ClaudeProviderCapabilitiesV2,
                  threads: {
                    ...ClaudeProviderCapabilitiesV2.threads,
                    canForkThread: true,
                    canForkFromTurn: false,
                  },
                  checkpointing: {
                    ...ClaudeProviderCapabilitiesV2.checkpointing,
                    providerCanRollbackConversation: false,
                  },
                }),
              planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
              openSession: () => Effect.die("Execution is paused after dispatch for inspection"),
            },
          ]),
          { runEffectWorker: false },
        ),
      ),
    ),
);
