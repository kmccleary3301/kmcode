import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  MilestoneId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "./MilestoneHub.ts";
import * as OrchestrationMilestones from "./OrchestrationMilestones.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

const threadId = ThreadId.make("thread:milestone-test");
const projectId = ProjectId.make("project:milestone-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;
const fixedAt = DateTime.makeUnsafe("2026-11-20T00:00:00.000Z");
const thread: OrchestrationV2AppThread = {
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId,
  title: "Milestone test",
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
  createdAt: fixedAt,
  updatedAt: fixedAt,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};
const layerTest = OrchestrationMilestones.layer.pipe(
  Layer.provideMerge(MilestoneHub.layer),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThread: () => Effect.succeed(thread),
      }),
    ),
  ),
);

it.effect("turns run, input, and pull request wake events into milestones", () =>
  Effect.gen(function* () {
    const service = yield* OrchestrationMilestones.OrchestrationMilestones;
    const hub = yield* MilestoneHub.MilestoneHub;
    const occurredAt = yield* DateTime.now;
    const run: OrchestrationV2Run = {
      id: RunId.make("run:milestone-test"),
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message:prompt"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed",
      requestedAt: occurredAt,
      startedAt: occurredAt,
      completedAt: occurredAt,
      checkpointId: null,
      contextHandoffId: null,
    };
    const runUpdated: OrchestrationV2DomainEvent = {
      id: EventId.make("event:run-updated"),
      threadId,
      runId: run.id,
      occurredAt,
      type: "run.updated",
      payload: run,
    };
    const request: OrchestrationV2RuntimeRequest = {
      id: RuntimeRequestId.make("request:question"),
      nodeId: NodeId.make("node:question"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: occurredAt,
      resolvedAt: null,
    };
    const requestPending: OrchestrationV2DomainEvent = {
      id: EventId.make("event:request-pending"),
      threadId,
      occurredAt,
      type: "runtime-request.updated",
      payload: request,
    };
    const requestResolved: OrchestrationV2DomainEvent = {
      id: EventId.make("event:request-resolved"),
      threadId,
      occurredAt,
      type: "runtime-request.updated",
      payload: { ...request, status: "resolved", resolvedAt: occurredAt },
    };
    const wake: OrchestrationV2ConversationMessage = {
      createdBy: "system",
      creationSource: "server",
      notification: {
        source: {
          kind: "monitor",
          pullRequest: {
            host: "github.com",
            repository: "acme/widget",
            number: 42,
            watchEnded: true,
          },
        },
        outcome: "updated",
        summary: "#42: new comments",
      },
      id: MessageId.make("message:pr-watch"),
      threadId,
      runId: null,
      nodeId: null,
      role: "system",
      text: "Pull request update",
      attachments: [],
      streaming: false,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    };
    const wakeUpdated: OrchestrationV2DomainEvent = {
      id: EventId.make("event:message-updated"),
      threadId,
      occurredAt,
      type: "message.updated",
      payload: wake,
    };

    yield* service.handle(runUpdated);
    yield* service.handle(requestPending);
    yield* service.handle(requestResolved);
    yield* service.handle(wakeUpdated);

    const { events } = yield* hub.recent({ limit: 10 });
    assert.deepStrictEqual(
      events.map((event) => event.type),
      ["thread.run_settled", "thread.needs_input", "thread.input_resolved", "pr.watch_wake"],
    );
    assert.deepStrictEqual(
      events.map((event) => event.projectId),
      [projectId, projectId, projectId, projectId],
    );
    assert.deepStrictEqual(events[0], {
      id: MilestoneId.make("thread.run_settled:run:milestone-test"),
      type: "thread.run_settled",
      occurredAt: DateTime.formatIso(occurredAt),
      projectId,
      threadId,
      parentThreadId: null,
      actor: { type: "agent", id: providerInstanceId },
      isSubagentChild: false,
      runId: run.id,
      outcome: "completed",
    });
    assert.deepStrictEqual(events[3], {
      id: MilestoneId.make("pr.watch_wake:message:pr-watch"),
      type: "pr.watch_wake",
      occurredAt: DateTime.formatIso(occurredAt),
      projectId,
      threadId,
      parentThreadId: null,
      actor: { type: "system", label: "pull request watch" },
      isSubagentChild: false,
      pullRequests: [{ host: "github.com", repository: "acme/widget", number: 42 }],
      outcome: "updated",
      summary: "#42: new comments",
      watchEnded: true,
    });
  }).pipe(Effect.provide(layerTest)),
);
