import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
} from "../orchestration-v2/ProjectionStore.ts";
import {
  CommandId,
  type EnvironmentId,
  OrchestratorMcpFailure,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runtimeModeRank } from "./delegatedTaskModes.ts";
import { fencingLinkOrigin } from "./linkOrigin.ts";
import * as OrchestrationMcp from "./OrchestratorMcpService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

const delegatedTaskPrefix = "thread:delegated-task:";

const launchHash = /^[0-9a-f]{64}$/;

const attachedThreadContextPrefix = "thread_";

const threadLinkPattern = /t3-thread:\/\/v1\/[^\s)\]>]+/g;

const hasThreadLink = (value: string) => value.includes("t3-thread://v1/");

const encodedDelegatedTaskId = (threadId: ThreadId) => {
  if (!threadId.startsWith(delegatedTaskPrefix)) return null;
  const rest = threadId.slice(delegatedTaskPrefix.length);
  // encodeURIComponent throws on lone surrogates, which a JSON string can carry.
  if (!rest.isWellFormed()) return null;
  const encoded = encodeURIComponent(rest);
  return encoded === rest ? null : ThreadId.make(`${delegatedTaskPrefix}${encoded}`);
};

// Reads only: a copied id with raw colons names the stored encoded id; a partly encoded one stays ambiguous.
export const readableDelegatedTaskId = (threadId: ThreadId) => {
  if (!threadId.startsWith(delegatedTaskPrefix)) return null;
  const rest = threadId.slice(delegatedTaskPrefix.length);
  return rest.includes(":") && !rest.includes("%") ? encodedDelegatedTaskId(threadId) : null;
};

const suggestedThreadId = (threadId: ThreadId) => {
  if (launchHash.test(threadId)) return ThreadId.make(`mcp:launch:${threadId}`);
  if (!threadId.startsWith(delegatedTaskPrefix)) return ThreadId.make(`mcp:${threadId}`);
  return encodedDelegatedTaskId(threadId);
};

const linkCandidateThreadIds = (
  raw: string,
  environmentId: EnvironmentId,
): ReadonlyArray<ThreadId> => {
  const hrefs = raw.match(threadLinkPattern) ?? [raw];
  const ids: Array<ThreadId> = [];
  for (const href of hrefs) {
    const parsed = parseThreadLinkHref(href);
    if (parsed === null) continue;
    if (parsed.environmentId === undefined || parsed.environmentId === environmentId) {
      ids.push(parsed.threadId);
    }
  }
  return ids;
};

// A pasted link (bare or Markdown) names its thread; only this environment's can be read here.
const candidateThreadIds = (threadId: ThreadId, environmentId: EnvironmentId) => {
  if (!hasThreadLink(threadId)) {
    const ids = [threadId];
    if (
      threadId.startsWith(attachedThreadContextPrefix) &&
      threadId.length > attachedThreadContextPrefix.length
    ) {
      ids.push(ThreadId.make(threadId.slice(attachedThreadContextPrefix.length)));
    }
    return ids.flatMap((id) => {
      const suggested = suggestedThreadId(id);
      const candidates = suggested === null ? [] : [suggested];
      return id === threadId ? candidates : [id, ...candidates];
    });
  }
  return linkCandidateThreadIds(threadId, environmentId);
};

/**
 * Agents paste bare uuids for `mcp:<uuid>` threads, bare hashes for `mcp:launch:<hash>` threads,
 * unencoded delegated-task ids, `thread_` attached-thread context ids, and thread links.
 * The id is never rewritten, so permission checks keyed on it still hold; the miss only names a
 * live thread the caller could read by its full id. Ids from another machine miss here too.
 */
export const threadNotFound = Effect.fn("OrchestratorMcpService.threadNotFound")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
  scope: McpInvocationContext.McpInvocationScope,
  threadId: ThreadId,
  message: string,
) {
  let suggested: ThreadId | null = null;
  for (const candidate of candidateThreadIds(threadId, scope.environmentId)) {
    const shell = yield* threads.getThreadShell(candidate).pipe(Effect.orElseSucceed(() => null));
    if (shell !== null && shell.deletedAt === null) {
      suggested = candidate;
      break;
    }
  }
  if (suggested !== null && hasThreadLink(threadId)) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: `\`${threadId}\` is a thread link, not a thread id. Pass \`${suggested}\` instead.`,
    });
  }
  const mcpHint = suggested === null ? "" : ` Did you mean \`${suggested}\`?`;
  const caller =
    scope.thread === undefined
      ? null
      : yield* threads.getThreadShell(scope.thread.threadId).pipe(Effect.orElseSucceed(() => null));
  // A peer link's caller would be pointed at this machine's links, and a fenced one may not use them.
  const linksHint =
    scope.linkedEnvironments === false ||
    scope.client?.linked === true ||
    fencingLinkOrigin({ scope, caller: caller ?? undefined }) !== undefined
      ? ""
      : " Thread ids belong to one environment: for a thread on a linked one, find it with `t3_environment_links` and pass its `environmentId` to a tool that takes one.";
  return yield* new OrchestratorMcpFailure({
    code: "thread_not_found",
    message: `${message}${mcpHint}${linksHint}`,
  });
});

export const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The operation could not be completed.",
  });

/** Decider string rejections are public; wrapped storage and hydration causes are not. */
type ThreadDispatchError =
  | OrchestratorV2Error
  | ThreadManagement.ThreadManagementProviderInstanceDisabledError;

export const dispatchFailure = (error: ThreadDispatchError) =>
  error._tag === "ThreadManagementProviderInstanceDisabledError"
    ? new OrchestratorMcpFailure({
        code: "invalid_request",
        message: error.message,
      })
    : (error._tag === "OrchestratorDispatchError" ||
          error._tag === "OrchestratorCommandRejectedError") &&
        typeof error.cause === "string" &&
        error.cause.length > 0
      ? new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: Array.from(error.cause).slice(0, 1000).join(""),
        })
      : unavailable();

/**
 * The most a caller may hand to the threads it targets. A thread caller is
 * capped by its own thread's modes; an OAuth client by the ceiling chosen
 * when it was approved.
 */
export interface CallerLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export interface Caller {
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  /** The calling thread, absent for a client signed in from outside T3. */
  readonly caller: OrchestrationV2ThreadShell | undefined;
  readonly limits: CallerLimits;
}

export const readCaller = Effect.fn("mcp.readCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration")) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot control threads.",
    });
  }
  return yield* loadCaller();
});

/**
 * The caller and its limits, whichever tools its credential grants. Tools
 * check their own capability; `McpToolAccess` uses this for every tool.
 */
export const loadCaller = Effect.fn("mcp.loadCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threads = yield* ThreadManagement.ThreadManagementService;
  if (scope.thread === undefined) {
    return {
      scope,
      threads,
      caller: undefined,
      limits: McpInvocationContext.clientModeCeiling(scope.client),
    } satisfies Caller;
  }
  const caller = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.mapError(unavailable));
  if (caller === null || caller.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The calling thread was not found.",
    });
  }
  return {
    scope,
    threads,
    caller,
    limits: { runtimeMode: caller.runtimeMode, interactionMode: caller.interactionMode },
  } satisfies Caller;
});

/**
 * A caller may change another thread only if that thread runs within the
 * caller's own modes. Its own thread is always within them.
 */
const isRuntimeModeAbove = (mode: RuntimeMode, ceiling: RuntimeMode) =>
  runtimeModeRank(mode) > runtimeModeRank(ceiling);

// A peer link's approved access, not the caller's own modes, refused a target running above it.
const refusedByLinkAccess = (
  client: McpInvocationContext.McpClientCaller | undefined,
  target: Pick<OrchestrationV2ThreadShell, "runtimeMode">,
) =>
  client?.linked === true &&
  client.access !== "read-only" &&
  isRuntimeModeAbove(target.runtimeMode, client.access) &&
  (client.narrowedTo === undefined ||
    isRuntimeModeAbove(client.narrowedTo.runtimeMode, client.access));

export const assertTargetWithinLimits = (
  limits: CallerLimits,
  target: {
    readonly id?: ThreadId;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  },
  client?: McpInvocationContext.McpClientCaller,
) =>
  OrchestrationMcp.resolveRuntimeMode(limits.runtimeMode, target.runtimeMode).pipe(
    Effect.andThen(
      OrchestrationMcp.resolveInteractionMode(limits.interactionMode, target.interactionMode),
    ),
    Effect.asVoid,
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({
          code: error.code,
          message:
            target.id !== undefined && refusedByLinkAccess(client, target)
              ? `Thread "${target.id}" runs in ${target.runtimeMode}/${target.interactionMode}, above the environment link's approved ${limits.runtimeMode} access, not the caller's own mode. Link the environments again with broader access to allow this. This call does not create an approval request. Have the user act directly in the target thread through an authorized client.`
              : target.id !== undefined
                ? `Thread "${target.id}" runs in ${target.runtimeMode}/${target.interactionMode}, above this caller's ${limits.runtimeMode}/${limits.interactionMode} limit. For linked calls, this limit is also capped by the link's approved access. This call does not create an approval request. Have the user act directly in the target thread through an authorized client.`
                : error.message,
        }),
    ),
  );

/** Background subagents retain credentials after their root run settles. */
const isLiveCallerShell = (
  shell: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "activeRunId" | "providerInstanceId" | "pendingBackgroundTasks"
  > | null,
  providerInstanceId: OrchestrationV2ThreadShell["providerInstanceId"] | undefined,
) =>
  shell !== null &&
  shell.archivedAt === null &&
  shell.providerInstanceId === providerInstanceId &&
  (shell.activeRunId !== null ||
    shell.pendingBackgroundTasks?.some((task) => task.kind === "subagent") === true);

/** A thread caller acts only while its thread is live and its provider owns a run or background subagent. */
export function assertLiveCaller({ caller, scope }: Caller) {
  if (caller === undefined) return Effect.void;
  return isLiveCallerShell(caller, scope.thread?.providerInstanceId)
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "The calling provider no longer owns an active thread run.",
        }),
      );
}

/**
 * Actions that change the environment itself (projects, preferences) need full
 * access: a thread caller in full-access/default mode, or a client approved
 * with a full-access ceiling.
 */
export const assertFullAccess = (context: Caller, message: string) =>
  context.limits.runtimeMode === "full-access" && context.limits.interactionMode === "default"
    ? Effect.void
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message }));

/** A target project: the one passed, else the calling thread's. */
export const resolveProjectId = (context: Caller, projectId: ProjectId | undefined) =>
  projectId !== undefined
    ? Effect.succeed(projectId)
    : context.caller !== undefined
      ? Effect.succeed(context.caller.projectId)
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "target_required",
            message: "Pass projectId: this MCP client is not running inside a T3 thread.",
          }),
        );

/** A target thread: the one passed, else the calling thread. */
const resolveThreadId = (context: Caller, threadId: ThreadId | undefined) =>
  threadId !== undefined
    ? Effect.succeed(threadId)
    : context.caller !== undefined
      ? Effect.succeed(context.caller.id)
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "target_required",
            message: "Pass threadId: this MCP client is not running inside a T3 thread.",
          }),
        );

/** Load a target thread anywhere in the environment; an omitted id means the calling thread. */
export const readThread = Effect.fn("mcp.readThread")(function* <
  K extends ProjectionRecordField = never,
>(threadId?: ThreadId, fields: ReadonlyArray<K> = [], filter?: ProjectionRecordFilter) {
  const context = yield* readCaller();
  const targetId = yield* resolveThreadId(context, threadId);
  const shell = yield* context.threads.getThreadShell(targetId).pipe(Effect.mapError(unavailable));
  if (shell === null || shell.deletedAt !== null) {
    return yield* threadNotFound(
      context.threads,
      context.scope,
      targetId,
      "The thread was not found.",
    );
  }
  const projection = yield* context.threads
    .getProjectThreadRecords({ projectId: shell.projectId, threadId: targetId }, fields, {
      turnItemTypes: ["user_input_request"],
      ...filter,
    })
    .pipe(
      Effect.mapError((error) =>
        error._tag === "ThreadManagementThreadNotFoundError"
          ? new OrchestratorMcpFailure({
              code: "thread_not_found",
              message: "The thread was not found.",
            })
          : unavailable(),
      ),
    );
  return { ...context, projection };
});

export const newCommandId = Effect.fn("mcp.newCommandId")(function* () {
  const crypto = yield* Crypto.Crypto;
  return CommandId.make(`mcp:${yield* crypto.randomUUIDv4.pipe(Effect.orDie)}`);
});
