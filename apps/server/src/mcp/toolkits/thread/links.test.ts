import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MAX_THREAD_PINNED_LINKS,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as EventStore from "../../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../../../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import type { ProviderAdapterV2Shape } from "../../../orchestration-v2/ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import { CodexProviderCapabilitiesV2 } from "../../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ProviderReplayHarness from "../../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ThreadHandlers from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const MODEL_SELECTION = { instanceId: INSTANCE_ID, model: "gpt-5.4" };
const PROJECT_ID = ProjectId.make("project:pinned-links");
const THREAD_ID = ThreadId.make("thread:pinned-links");

const stubAdapter = {
  instanceId: INSTANCE_ID,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for pinned link tests"),
} as ProviderAdapterV2Shape;

let randomCounter = 1;
const testCrypto = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    randomBytes: (size) => {
      const counter = randomCounter++;
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = (counter + i * 31) & 0xff;
      return bytes;
    },
    digest: (_algorithm, data) => Effect.succeed(data),
  }),
);

function makeLayer() {
  const databaseLayer = SqlitePersistence.layerMemory;
  const replayLayer = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-pinned-links" },
    ProviderAdapterRegistry.layerFromAdapters([stubAdapter]),
    { databaseLayer, runEffectWorker: false },
  );
  const eventStoreLayer = EventStore.layer.pipe(Layer.provide(databaseLayer));
  const projectionStoreLayer = ProjectionStore.layer.pipe(Layer.provide(databaseLayer));
  const projectionMaintenanceLayer = ProjectionMaintenance.layer.pipe(
    Layer.provide(
      Layer.mergeAll(databaseLayer, replayLayer, eventStoreLayer, projectionStoreLayer),
    ),
  );
  const threadManagementLayer = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      return {
        dispatch: (command: Parameters<typeof orchestrator.dispatch>[0]) =>
          orchestrator.dispatch(command),
        getThreadProjection: (threadId: ThreadId) => orchestrator.getThreadProjection(threadId),
        getThreadProjectionForRead: (threadId: ThreadId) =>
          orchestrator.getThreadProjection(threadId),
        getProjectThreadRecords: (input: { threadId: ThreadId }) =>
          orchestrator.getThreadProjection(input.threadId),
        getThreadShell: (threadId: ThreadId) => orchestrator.getThreadShell(threadId),
      } as unknown as ThreadManagementService.ThreadManagementServiceShape;
    }),
  ).pipe(Layer.provide(Layer.mergeAll(replayLayer, projectionStoreLayer)));

  const deps = Layer.mergeAll(
    databaseLayer,
    replayLayer,
    eventStoreLayer,
    projectionStoreLayer,
    projectionMaintenanceLayer,
    threadManagementLayer,
    testCrypto,
    Layer.mock(ThreadSearch.ThreadSearch)({}),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
  );
  const toolkitHandlers = McpToolAccess.HandlersLayer.layer(ThreadHandlers.layer).pipe(
    Layer.provide(deps),
  );
  return Layer.mergeAll(deps, toolkitHandlers);
}

const agentInvocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["orchestration"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: INSTANCE_ID,
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const createThread = Effect.fn("createPinnedLinksThread")(function* (withActiveRun = true) {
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
  if (withActiveRun) {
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
  }
});

function callTool<
  Name extends "t3_thread_pin_link" | "t3_thread_unpin_link" | "t3_thread_list_links",
>(
  name: Name,
  params: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = agentInvocation(),
) {
  return Effect.gen(function* () {
    const toolkit = yield* ThreadToolkit;
    const chunks = yield* toolkit
      .handle(name, params as never)
      .pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      );
    return chunks.at(-1)!;
  });
}

describe("thread pinned links", () => {
  it.effect(
    "pins, updates title, lists, unpins via MCP tools and survives SQLite projection rebuild",
    () =>
      Effect.gen(function* () {
        yield* createThread(true);

        const initial = yield* callTool("t3_thread_list_links", {});
        expect(initial.isFailure).toBe(false);
        expect(initial.result).toEqual({ threadId: THREAD_ID, pinnedLinks: [] });

        // Agent pins a link with a title (newest goes first, URL canonicalized).
        const pinned = yield* callTool("t3_thread_pin_link", {
          url: "HTTPS://WANDb.AI/team/qwen-metrics?run=1",
          title: "  Qwen Metric Dashboard  ",
        });
        expect(pinned.isFailure).toBe(false);
        expect(pinned.result).toMatchObject({
          threadId: THREAD_ID,
          url: "https://wandb.ai/team/qwen-metrics?run=1",
          title: "Qwen Metric Dashboard",
          alreadyPinned: false,
        });
        expect(
          (pinned.result as { pinnedLinks: ReadonlyArray<{ source: string }> }).pinnedLinks,
        ).toHaveLength(1);
        expect(
          (pinned.result as { pinnedLinks: ReadonlyArray<{ source: string }> }).pinnedLinks[0]
            ?.source,
        ).toBe("agent");

        // Re-pinning the same URL with no new title is idempotent.
        const repinned = yield* callTool("t3_thread_pin_link", {
          url: "https://wandb.ai/team/qwen-metrics?run=1",
        });
        expect(repinned.isFailure).toBe(false);
        expect(repinned.result).toMatchObject({
          url: "https://wandb.ai/team/qwen-metrics?run=1",
          title: "Qwen Metric Dashboard",
          alreadyPinned: true,
        });

        // Re-pinning with an updated title updates the stored label in place.
        const retitled = yield* callTool("t3_thread_pin_link", {
          url: "https://wandb.ai/team/qwen-metrics?run=1",
          title: "Qwen Eval Metrics v2",
        });
        expect(retitled.isFailure).toBe(false);
        expect(retitled.result).toMatchObject({
          url: "https://wandb.ai/team/qwen-metrics?run=1",
          title: "Qwen Eval Metrics v2",
          alreadyPinned: true,
        });

        // Pin a second URL; newest appears first.
        const second = yield* callTool("t3_thread_pin_link", {
          url: "https://docs.example.test/metrics",
          title: "Metrics Spec",
        });
        expect(second.isFailure).toBe(false);
        expect(
          (second.result as { pinnedLinks: ReadonlyArray<{ url: string }> }).pinnedLinks.map(
            (entry) => entry.url,
          ),
        ).toEqual([
          "https://docs.example.test/metrics",
          "https://wandb.ai/team/qwen-metrics?run=1",
        ]);

        // Rebuild SQLite projection from event log and verify pinnedLinks survive intact.
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        yield* maintenance.rebuild;

        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const rebuilt = yield* projections.getThreadProjection(THREAD_ID);
        expect(rebuilt).not.toBeNull();
        if (rebuilt !== null) {
          expect(
            rebuilt.thread.pinnedLinks?.map((entry) => ({
              url: entry.url,
              title: entry.title,
              source: entry.source,
            })),
          ).toEqual([
            {
              url: "https://docs.example.test/metrics",
              title: "Metrics Spec",
              source: "agent",
            },
            {
              url: "https://wandb.ai/team/qwen-metrics?run=1",
              title: "Qwen Eval Metrics v2",
              source: "agent",
            },
          ]);
        }

        // Unpin existing link, then unpinning again returns wasPinned: false.
        const unpinned = yield* callTool("t3_thread_unpin_link", {
          url: "https://docs.example.test/metrics",
        });
        expect(unpinned.isFailure).toBe(false);
        expect(unpinned.result).toMatchObject({
          url: "https://docs.example.test/metrics",
          wasPinned: true,
        });
        expect(
          (unpinned.result as { pinnedLinks: ReadonlyArray<{ url: string }> }).pinnedLinks.map(
            (entry) => entry.url,
          ),
        ).toEqual(["https://wandb.ai/team/qwen-metrics?run=1"]);

        const unpinnedAgain = yield* callTool("t3_thread_unpin_link", {
          url: "https://docs.example.test/metrics",
        });
        expect(unpinnedAgain.isFailure).toBe(false);
        expect(unpinnedAgain.result).toMatchObject({
          url: "https://docs.example.test/metrics",
          wasPinned: false,
        });

        const listed = yield* callTool("t3_thread_list_links", {});
        expect(listed.isFailure).toBe(false);
        expect(
          (listed.result as { pinnedLinks: ReadonlyArray<{ url: string }> }).pinnedLinks.map(
            (entry) => entry.url,
          ),
        ).toEqual(["https://wandb.ai/team/qwen-metrics?run=1"]);
      }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("rejects invalid/credential URLs and enforces the 32-link limit", () =>
    Effect.gen(function* () {
      yield* createThread(true);

      const badScheme = yield* callTool("t3_thread_pin_link", { url: "javascript:alert(1)" });
      expect(badScheme.isFailure).toBe(true);

      const withCreds = yield* callTool("t3_thread_pin_link", {
        url: "https://user:secret@example.test/path",
      });
      expect(withCreds.isFailure).toBe(true);

      for (let i = 0; i < MAX_THREAD_PINNED_LINKS; i++) {
        const res = yield* callTool("t3_thread_pin_link", {
          url: `https://example.test/link-${i}`,
        });
        expect(res.isFailure).toBe(false);
      }

      const overflow = yield* callTool("t3_thread_pin_link", {
        url: "https://example.test/link-overflow",
      });
      expect(overflow.isFailure).toBe(true);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("refuses mutations from an idle thread caller while still allowing list", () =>
    Effect.gen(function* () {
      yield* createThread(false);

      const listed = yield* callTool("t3_thread_list_links", {});
      expect(listed.isFailure).toBe(false);

      const denied = yield* callTool("t3_thread_pin_link", {
        url: "https://example.test/blocked",
      });
      expect(denied.isFailure).toBe(true);
    }).pipe(Effect.provide(makeLayer())),
  );
});
