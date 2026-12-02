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
