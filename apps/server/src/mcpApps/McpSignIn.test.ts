import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderMcpSignInError,
  ProviderThreadId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import {
  type ProviderAdapterV2Error,
  type ProviderAdapterV2SessionRuntime,
  ProviderAdapterProtocolError,
} from "../orchestration-v2/ProviderAdapter.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as McpSignIn from "./McpSignIn.ts";

const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const threadId = ThreadId.make("thread-mcp-sign-in-service");
const providerThreadId = ProviderThreadId.make("provider-thread-mcp-sign-in-service");
const providerSessionId = ProviderSessionId.make("provider-session-mcp-sign-in-service");
const projectId = ProjectId.make("project-mcp-sign-in-service");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

type McpSignInCapability = {
  readonly start: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<
    { readonly authorizationUrl: string | null },
    ProviderMcpSignInError | ProviderAdapterV2Error
  >;
  readonly complete: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly callbackUrl: string;
  }) => Effect.Effect<void, ProviderMcpSignInError | ProviderAdapterV2Error>;
};

function makeProviderThread(now: DateTime.Utc): OrchestrationV2ProviderThread {
  return {
    id: providerThreadId,
    driver,
    providerInstanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeThread(now: DateTime.Utc): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "MCP sign-in service",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: providerThreadId,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function makeRuntime(now: DateTime.Utc, mcpSignIn: McpSignInCapability) {
  const providerSession: OrchestrationV2ProviderSession = {
    id: providerSessionId,
    driver,
    providerInstanceId,
    status: "ready",
    cwd: "/workspace",
    model: "gpt-5.4",
    capabilities: CodexProviderCapabilitiesV2,
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  const unused = () =>
    Effect.fail(
      new ProviderAdapterProtocolError({ driver, detail: "Unused in MCP sign-in service test." }),
    );
  return {
    instanceId: providerInstanceId,
    driver,
    providerSessionId,
    providerSession,
    events: Stream.empty,
    ensureThread: unused,
    resumeThread: unused,
    startTurn: unused,
    steerTurn: unused,
    interruptTurn: unused,
    respondToRuntimeRequest: unused,
    readThreadSnapshot: unused,
    rollbackThread: unused,
    forkThread: unused,
    mcpSignIn,
  } satisfies ProviderAdapterV2SessionRuntime;
}

it.effect(
  "starts and completes sign-in through the live provider thread that raised the notice",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const providerThread = makeProviderThread(now);
      const projection = {
        thread: makeThread(now),
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        providerThreads: [providerThread],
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
      } satisfies OrchestrationV2ThreadProjection;
      let startedWith: {
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly server: string;
      } | null = null;
      let completedWith: {
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly server: string;
        readonly callbackUrl: string;
      } | null = null;
      const mcpSignIn: McpSignInCapability = {
        start: (input) =>
          Effect.sync(() => {
            startedWith = input;
            return { authorizationUrl: "https://auth.example/sign-in" };
          }),
        complete: (input) =>
          Effect.sync(() => {
            completedWith = input;
          }),
      };
      const runtime = makeRuntime(now, mcpSignIn);
      const dependencies = Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          get: (id) => {
            assert.equal(id, providerSessionId);
            return Effect.succeedSome(runtime);
          },
        }),
      );
      yield* Effect.gen(function* () {
        const signIn = yield* McpSignIn.McpSignIn;
        const input = { threadId, providerThreadId, server: "docs" };
        const started = yield* signIn.start(input);
        assert.deepEqual(started, {
          authorizationUrl: "https://auth.example/sign-in",
          signedInAt: null,
        });
        assert.deepEqual(startedWith, { providerThread, server: "docs" });

        const callbackUrl = "http://localhost:54321/callback?code=approval-code";
        const completed = yield* signIn.complete({ ...input, callbackUrl });
        assert.equal(Number.isNaN(Date.parse(completed.signedInAt)), false);
        assert.deepEqual(completedWith, { providerThread, server: "docs", callbackUrl });
      }).pipe(Effect.provide(McpSignIn.layer.pipe(Layer.provide(dependencies))));
    }),
);
