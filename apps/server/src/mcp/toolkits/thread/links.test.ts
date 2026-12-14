import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapter.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as CommandReceiptStore from "../../../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ThreadHandlers from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const MODEL_SELECTION = { instanceId: INSTANCE_ID, model: "gpt-5.4" };
const PROJECT_ID = ProjectId.make("project:pinned-links");
const THREAD_ID = ThreadId.make("thread:pinned-links");

const stubAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: INSTANCE_ID,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("Pinned link tests do not open provider sessions"),
};

function makeLayer() {
  const databaseLayer = SqlitePersistence.layerMemory;
  const settingsLayer = ServerSettings.layerTest();
  const runtimeLayer = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-pinned-links" },
    ProviderAdapterRegistry.layerFromAdapters([stubAdapter]),
    { databaseLayer, runEffectWorker: false },
  );
  const receiptsLayer = CommandReceiptStore.layer.pipe(Layer.provide(databaseLayer));
  const threadManagementLayer = ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(Layer.mergeAll(runtimeLayer, receiptsLayer, settingsLayer)),
  );
  const dependencies = Layer.mergeAll(
    runtimeLayer,
    receiptsLayer,
    settingsLayer,
    threadManagementLayer,
    Layer.mock(ThreadSearch.ThreadSearch)({}),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
  ).pipe(Layer.provideMerge(NodeCrypto.layer));
  const handlers = McpToolAccess.HandlersLayer.layer(ThreadHandlers.layer).pipe(
    Layer.provide(dependencies),
  );
  return Layer.mergeAll(dependencies, handlers);
}

const agentInvocation = (): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: INSTANCE_ID,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const createThread = Effect.fn("createPinnedLinksThread")(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-pinned-links-thread"),
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Pinned Links Test",
    modelSelection: MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start-pinned-links-turn"),
    threadId: THREAD_ID,
    messageId: MessageId.make("msg:pinned-links"),
    text: "Pin the relevant metrics links for this thread.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

const callPinLink = (params: { readonly url: string; readonly title?: string }) =>
  Effect.gen(function* () {
    const toolkit = yield* ThreadToolkit;
    const result = yield* toolkit
      .handle("t3_thread_pin_link", params)
      .pipe(
        Stream.unwrap,
        Stream.runHead,
        Effect.provideService(McpInvocationContext.McpInvocationContext, agentInvocation()),
      );
    return Option.getOrThrow(result);
  });

const callUnpinLink = (params: { readonly url: string }) =>
  Effect.gen(function* () {
    const toolkit = yield* ThreadToolkit;
    const result = yield* toolkit
      .handle("t3_thread_unpin_link", params)
      .pipe(
        Stream.unwrap,
        Stream.runHead,
        Effect.provideService(McpInvocationContext.McpInvocationContext, agentInvocation()),
      );
    return Option.getOrThrow(result);
  });

const callListLinks = () =>
  Effect.gen(function* () {
    const toolkit = yield* ThreadToolkit;
    const result = yield* toolkit
      .handle("t3_thread_list_links", {})
      .pipe(
        Stream.unwrap,
        Stream.runHead,
        Effect.provideService(McpInvocationContext.McpInvocationContext, agentInvocation()),
      );
    return Option.getOrThrow(result);
  });

describe("thread pinned-link MCP tools", () => {
  it.effect("pins, lists, canonicalizes, updates titles, and unpins links", () =>
    Effect.gen(function* () {
      yield* createThread();

      const initial = yield* callListLinks();
      expect(initial.isFailure).toBe(false);
      expect(initial.result).toMatchObject({ threadId: THREAD_ID, pinnedLinks: [] });

      const pinned = yield* callPinLink({
        url: "HTTPS://WANDb.AI/team/qwen-metrics?run=1",
        title: "  Qwen Metric Dashboard  ",
      });
      expect(pinned.isFailure).toBe(false);
      expect(pinned.result).toMatchObject({
        threadId: THREAD_ID,
        url: "https://wandb.ai/team/qwen-metrics?run=1",
        title: "Qwen Metric Dashboard",
        alreadyPinned: false,
        pinnedLinks: [{ source: "agent" }],
      });

      const repinned = yield* callPinLink({
        url: "https://wandb.ai/team/qwen-metrics?run=1",
      });
      expect(repinned.isFailure).toBe(false);
      expect(repinned.result).toMatchObject({
        url: "https://wandb.ai/team/qwen-metrics?run=1",
        title: "Qwen Metric Dashboard",
        alreadyPinned: true,
      });

      const retitled = yield* callPinLink({
        url: "https://wandb.ai/team/qwen-metrics?run=1",
        title: "Qwen Eval Metrics v2",
      });
      expect(retitled.isFailure).toBe(false);
      expect(retitled.result).toMatchObject({ title: "Qwen Eval Metrics v2", alreadyPinned: true });

      const listed = yield* callListLinks();
      expect(listed.isFailure).toBe(false);
      expect(listed.result).toMatchObject({
        pinnedLinks: [
          {
            url: "https://wandb.ai/team/qwen-metrics?run=1",
            title: "Qwen Eval Metrics v2",
            source: "agent",
          },
        ],
      });

      const unpinned = yield* callUnpinLink({ url: "https://wandb.ai/team/qwen-metrics?run=1" });
      expect(unpinned.isFailure).toBe(false);
      expect(unpinned.result).toMatchObject({
        url: "https://wandb.ai/team/qwen-metrics?run=1",
        wasPinned: true,
        pinnedLinks: [],
      });
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("rejects non-web and credential-bearing URLs", () =>
    Effect.gen(function* () {
      yield* createThread();

      const badScheme = yield* callPinLink({ url: "javascript:alert(1)" });
      expect(badScheme.isFailure).toBe(true);

      const withCredentials = yield* callPinLink({
        url: "https://user:secret@example.test/path",
      });
      expect(withCredentials.isFailure).toBe(true);
    }).pipe(Effect.provide(makeLayer())),
  );
});
