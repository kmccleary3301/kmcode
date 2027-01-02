import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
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
      },
    ],
  });
});

describe("ProviderEventIngestor message acceptance", () => {
  it.effect("stamps the message the agent confirmed, once", () =>
    Effect.gen(function* () {
      yield* createThread;
      const now = yield* DateTime.now;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const messageId = MessageId.make("message:ingest-accepted");
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            runId: originRunId,
            occurredAt: now,
            payload: {
              id: idAllocator.derive.userTurnItem({ messageId }),
              type: "user_message",
              messageId,
              threadId,
              runId: originRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              // The server stores its own copy as completed before the agent has seen it.
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              text: "Hello",
              attachments: [],
            },
          },
        ],
      });
      const accept = ingestor.normalize({
        providerSessionId: ProviderSessionId.make("provider-session:ingest-accepted"),
        providerInstanceId: instanceId,
        threadId,
        runId: originRunId,
        event: {
          type: "prompt.accepted",
          driver: ProviderDriverKind.make("acp"),
          threadId,
          runId: originRunId,
          messageId,
        },
      });
      const events = yield* accept;
      const [event] = events;
      assert(event?.type === "turn-item.updated" && event.payload.type === "user_message");
      assert.isDefined(event.payload.agentAcceptedAt);
      yield* eventSink.write({ events });
      assert.deepEqual(yield* accept, []);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor viewed images", () => {
  const first =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const second =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const ompRead = (data: string) => ({
    content: [
      { type: "text", text: "Read image file [image/png]" },
      { type: "image", mimeType: "image/png", data },
    ],
  });
  const claudeRead = (base64: string) => ({
    type: "image",
    file: { base64, type: "image/png", originalSize: 70 },
  });

  const view = (
    id: string,
    output: unknown,
    change: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
  ) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const [event] = yield* ingestor.normalize({
        providerSessionId: ProviderSessionId.make("provider-session:ingest-view"),
        providerInstanceId: instanceId,
        threadId,
        runId: originRunId,
        event: {
          type: "turn_item.updated",
          driver: ProviderDriverKind.make("omp"),
          turnItem: {
            id: TurnItemId.make(`turn-item:${id}`),
            type: "dynamic_tool",
            toolName: "read",
            // No such file: the agent deleted it, or it never was on this machine.
            input: { path: "/tmp/ingest-view/shot.png" },
            viewedImagePath: "/tmp/ingest-view/shot.png",
            output,
            threadId,
            runId: originRunId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "read",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            ...change,
          },
        },
      });
      assert(event?.type === "turn-item.updated" && event.payload.type === "dynamic_tool");
      assert.notInclude(JSON.stringify(event.payload), first);
      return event.payload.viewedImageAttachmentId;
    });

  it.effect("keeps each picture the agent saw at one path, without its file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const ids = [
        yield* view("before", ompRead(first)),
        yield* view("after", ompRead(second)),
        yield* view("again", ompRead(first)),
        yield* view("claude", claudeRead(first)),
      ];
      assert.equal(new Set(ids).size, 2);
      assert.deepEqual([ids[2], ids[3]], [ids[0], ids[0]]);
      for (const [attachmentId, data] of [
        [ids[0], first],
        [ids[1], second],
      ] as const) {
        assert.isDefined(attachmentId);
        const file = resolveAttachmentPathById({ attachmentsDir, attachmentId });
        assert.isNotNull(file);
        assert.equal(Buffer.from(yield* fs.readFile(file)).toString("base64"), data);
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves a view without a picture as it was", () =>
    Effect.gen(function* () {
      const text = Buffer.alloc(90, "not an image").toString("base64");
      assert.isUndefined(yield* view("running", ompRead(second), { status: "running" }));
      assert.isUndefined(yield* view("failed", "Path not found", { status: "failed" }));
      assert.isUndefined(yield* view("text", ompRead(text)));
      const kept = "thread-ingest-plan-0b9f6c1e-3c1d-4f7a-9d2e-5a6b7c8d9e0e";
      assert.equal(yield* view("codex", ompRead(second), { viewedImageAttachmentId: kept }), kept);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});
