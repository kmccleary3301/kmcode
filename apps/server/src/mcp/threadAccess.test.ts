import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as ThreadAccess from "./threadAccess.ts";

const threadId = ThreadId.make("thread:background-agent");
const providerInstanceId = ProviderInstanceId.make("codex");

const callerScope = (
  instanceId: ProviderInstanceId = providerInstanceId,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "provider:background-agent",
  thread: {
    threadId,
    providerSessionId: "provider:background-agent",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const shellWithPendingWork = (kind: "subagent" | "command"): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(threadId, { activeRunId: null }),
  pendingBackgroundTasks: [{ taskId: "native-agent", kind }],
});

const authorize = (
  shell: OrchestrationV2ThreadShell,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  ThreadAccess.loadCaller().pipe(
    Effect.flatMap(ThreadAccess.assertLiveCaller),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(shell),
      }),
    ),
    Effect.exit,
  );

it.effect("allows a provider that still owns a background subagent", () =>
  authorize(shellWithPendingWork("subagent"), callerScope()).pipe(
    Effect.map((exit) => expect(Exit.isSuccess(exit)).toBe(true)),
  ),
);

it.effect("does not treat other background work as provider ownership", () =>
  authorize(shellWithPendingWork("command"), callerScope()).pipe(
    Effect.map((exit) => expect(Exit.isFailure(exit)).toBe(true)),
  ),
);

it.effect("does not let a different provider use the background subagent", () =>
  authorize(shellWithPendingWork("subagent"), callerScope(ProviderInstanceId.make("other"))).pipe(
    Effect.map((exit) => expect(Exit.isFailure(exit)).toBe(true)),
  ),
);

it.effect("points an attached thread's thread_ context id at the thread it names", () =>
  Effect.gen(function* () {
    const bareId = ThreadId.make("33333333-3333-4333-8333-333333333333");
    const clientScope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "client:test",
      thread: undefined,
      client: { sessionId: "session", label: "Test", access: "full-access" },
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
    };
    const error = yield* ThreadAccess.readThread(ThreadId.make(`thread_${bareId}`)).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope),
      Effect.provide(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed(id === bareId ? liveThreadShell(bareId) : null),
        }),
      ),
      Effect.flip,
    );
    expect(error.code).toBe("thread_not_found");
    expect(error.message).toContain(`Did you mean \`${bareId}\`?`);
  }),
);

it.effect("encodes unencoded delegated task ids for reads only when unambiguous", () =>
  Effect.sync(() => {
    const raw = ThreadId.make("thread:delegated-task:command:mcp:abc:delegate-task:1");
    expect(ThreadAccess.readableDelegatedTaskId(raw)).toBe(
      ThreadId.make(
        `thread:delegated-task:${encodeURIComponent("command:mcp:abc:delegate-task:1")}`,
      ),
    );
    const partial = ThreadId.make("thread:delegated-task:command%3Amcp:abc:delegate-task:1");
    expect(ThreadAccess.readableDelegatedTaskId(partial)).toBeNull();
  }),
);
