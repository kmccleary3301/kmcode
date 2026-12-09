import {
  type CommandId,
  type RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type RunId,
  OrchestratorMcpFailure,
  normalizePinnedThreadLinkTitle,
  normalizePinnedThreadUrl,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { modelSelectionCommandType } from "@t3tools/shared/model";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { queuedRunsInDeliveryOrder } from "../../../orchestration-v2/QueuedRunOrder.ts";
import { rejectionText } from "../../../orchestration-v2/runOutput.ts";
import { withThreadToolOverride } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Settings from "../../../serverSettings.ts";
import * as DelegatedTaskModes from "../../delegatedTaskModes.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import { ThreadToolkit } from "./tools.ts";

function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  const characters = Array.from(message.text);
  return {
    queuedRunId: run.id,
    text: characters.slice(0, limit).join(""),
    truncated: characters.length > limit,
  };
}
const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => OrchestrationV2Command,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"]);
  const request = context.projection.runtimeRequests.find(
    (request) =>
      request.id === input.requestId &&
      request.kind === "user_input" &&
      request.status === "pending",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  return { ...context, request, item };
});
/** A tool that changes `threadId`, or the caller's own thread when it is omitted. */
const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

// The tool is hidden while the setting is off. A call that still arrives is refused here too.
const threadGroupsOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.threadGroups === true
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Thread groups is off on this machine. The user can turn it on in its Settings → Labs.",
          }),
        ),
  ),
);

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  t3_thread_pin_link: writesThread((input) =>
    Effect.gen(function* () {
      const canonicalUrl = normalizePinnedThreadUrl(input.url);
      if (canonicalUrl === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Only http and https URLs without credentials can be pinned.",
        });
      }
      const normalizedTitle = normalizePinnedThreadLinkTitle(input.title);
      const { threads, projection } = yield* readThread(input.threadId);
      const existingLinks = projection.thread.pinnedLinks ?? [];
      const existing = existingLinks.find((entry) => entry.url === canonicalUrl);
      if (existing && (normalizedTitle === null || normalizedTitle === (existing.title ?? null))) {
        return {
          threadId: projection.thread.id,
          url: canonicalUrl,
          title: existing.title ?? null,
          alreadyPinned: true,
          pinnedLinks: existingLinks,
        };
      }
      yield* threads
        .dispatch({
          type: "thread.link.pin",
          commandId: yield* newCommandId(),
          threadId: projection.thread.id,
          url: canonicalUrl,
          ...(normalizedTitle === null ? {} : { title: normalizedTitle }),
          source: "agent",
        })
        .pipe(Effect.mapError(dispatchFailure));
      const { projection: updated } = yield* readThread(projection.thread.id);
      const updatedLinks = updated.thread.pinnedLinks ?? [];
      const entry = updatedLinks.find((item) => item.url === canonicalUrl);
      return {
        threadId: projection.thread.id,
        url: canonicalUrl,
        title: entry?.title ?? null,
        alreadyPinned: existing !== undefined,
        pinnedLinks: updatedLinks,
      };
    }),
  ),
  t3_thread_unpin_link: writesThread((input) =>
    Effect.gen(function* () {
      const canonicalUrl = normalizePinnedThreadUrl(input.url);
      if (canonicalUrl === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Only http and https URLs without credentials can be unpinned.",
        });
      }
      const { threads, projection } = yield* readThread(input.threadId);
      const existingLinks = projection.thread.pinnedLinks ?? [];
      if (!existingLinks.some((entry) => entry.url === canonicalUrl)) {
        return {
          threadId: projection.thread.id,
          url: canonicalUrl,
          wasPinned: false,
          pinnedLinks: existingLinks,
        };
      }
      yield* threads
        .dispatch({
          type: "thread.link.unpin",
          commandId: yield* newCommandId(),
          threadId: projection.thread.id,
          url: canonicalUrl,
        })
        .pipe(Effect.mapError(dispatchFailure));
      const { projection: updated } = yield* readThread(projection.thread.id);
      return {
        threadId: projection.thread.id,
        url: canonicalUrl,
        wasPinned: true,
        pinnedLinks: updated.thread.pinnedLinks ?? [],
      };
    }),
  ),
  t3_thread_list_links: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      return {
        threadId: projection.thread.id,
        pinnedLinks: projection.thread.pinnedLinks ?? [],
      };
    }),
  ),
  run_scheduled_task_now: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const scheduler = yield* ScheduledTasks.ScheduledTaskService;
      const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
      if (!tasks.some((task) => task.id === input.taskId))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The scheduled task was not found.",
        });
      const { task } = yield* scheduler
        .runNow({ id: input.taskId })
        .pipe(Effect.mapError(unavailable));
      return {
        taskId: task.id,
        threadId: task.threadId,
        ...(task.threadId === null
          ? {}
          : { link: McpInvocationContext.threadLinkFor(scope, task.threadId, task.title) }),
        lastRunStatus: task.lastRunStatus,
        runCount: task.runCount,
        nextRunAt: task.nextRunAt,
      };
    }),
  ),
  t3_thread_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { caller } = yield* readCaller();
      const { projectId: requested, ...query } = input;
      // Like the other project tools, an omitted project means the caller's own; a client
      // outside a thread searches every project.
      const projectId = requested ?? caller?.projectId;
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const result = yield* threadSearch.search(query).pipe(Effect.mapError(unavailable));
      return {
        matches: result.matches
          .filter((match) => projectId === undefined || match.projectId === projectId)
          .map((match) => ({
            ...match,
            link: McpInvocationContext.threadLinkFor(scope, match.threadId, "Open thread"),
          })),
      };
    }),
  ),
  t3_thread_fork: writesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection } = yield* readThread(input.threadId);
      const commandId = yield* newCommandId();
      const targetThreadId = ThreadId.make(`${commandId}:fork`);
      const result = yield* threads
        .dispatch({
          type: "thread.fork",
          commandId,
          sourceThreadId: projection.thread.id,
          targetThreadId,
          sourcePoint: input.sourcePoint,
          ...(input.title === undefined ? {} : { title: input.title }),
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence, targetThreadId };
    }),
  ),
  t3_thread_merge_back: McpToolAccess.writesThreads(
    (input) => [input.targetThreadId, input.sourceThreadId],
    (input) =>
      Effect.gen(function* () {
        const context = yield* readThread(input.targetThreadId);
        const source = yield* readThread(input.sourceThreadId);
        const result = yield* context.threads
          .dispatch({
            type: "thread.merge_back",
            commandId: yield* newCommandId(),
            sourceThreadId: source.projection.thread.id,
            targetThreadId: input.targetThreadId,
            sourcePoint: input.sourcePoint,
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence, targetThreadId: input.targetThreadId };
      }),
  ),
  t3_thread_transfers: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
      return {
        transfers: projection.contextTransfers.map(
          ({ id, sourceThreadId, targetThreadId, status }) => ({
            id,
            sourceThreadId,
            targetThreadId,
            status,
          }),
        ),
      };
    }),
  ),
  t3_thread_configuration: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const {
        projection: { thread },
      } = yield* readThread(input.threadId);
      return {
        threadId: thread.id,
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
      };
    }),
  ),
  t3_thread_configure: McpToolAccess.either(
    (input) => input.modelSelection === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const modelSelection = input.modelSelection;
        if (modelSelection === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Pass modelSelection to change a thread's provider, model, or options.",
          });
        const { threads, projection } = yield* readThread(input.threadId);
        const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
        const { limits } = yield* readCaller();
        yield* DelegatedTaskModes.refuseAgentModePick({
          callerRuntimeMode: limits.runtimeMode,
          picked: modelSelection.options,
          descriptors: DelegatedTaskModes.providerOptionDescriptors(
            providers.find((provider) => provider.instanceId === modelSelection.instanceId),
          ),
          held:
            projection.thread.modelSelection.instanceId === modelSelection.instanceId
              ? projection.thread.modelSelection.options
              : undefined,
        });
        const type = modelSelectionCommandType(
          projection.thread.providerInstanceId,
          modelSelection,
        );
        const result = yield* threads
          .dispatch({
            type,
            threadId: projection.thread.id,
            commandId: yield* newCommandId(),
            modelSelection,
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  t3_thread_tools_configure: writesThread((input) =>
    Effect.gen(function* () {
      const {
        projection: { thread },
      } = yield* readThread(input.threadId);
      const settings = yield* Settings.ServerSettingsService;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      const project = resolveProjectSettings(current, thread.projectId).settings;
      let overrides = thread.toolOverrides ?? {};
      for (const [name, enabled] of Object.entries(input.mcpServers ?? {})) {
        overrides = withThreadToolOverride(
          overrides,
          "mcpServers",
          name,
          enabled,
          project.mcpServers[name]?.enabled ?? false,
        );
      }
      for (const [name, enabled] of Object.entries(input.skills ?? {})) {
        const defaultEnabled = !project.disabledSkills.some(
          (disabled) => disabled.toLowerCase() === name.toLowerCase(),
        );
        overrides = withThreadToolOverride(overrides, "skills", name, enabled, defaultEnabled);
      }
      yield* dispatch(thread.id, ({ commandId, threadId }) => ({
        type: "thread.tool-overrides.set",
        commandId,
        threadId,
        toolOverrides: overrides,
      }));
      return { threadId: thread.id, overrides };
    }),
  ),
  t3_pending_request_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId, ["runtimeRequests"]);
      return {
        requestIds: projection.runtimeRequests
          .filter((request) => request.kind === "user_input" && request.status === "pending")
          .map((request) => request.id),
      };
    }),
  ),
  t3_pending_request_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { item } = yield* readQuestion(input);
      return { requestId: input.requestId, questions: item.questions };
    }),
  ),
  t3_pending_request_respond: writesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection } = yield* readQuestion(input);
      const result = yield* threads
        .dispatch({
          type: "runtime-request.respond",
          threadId: projection.thread.id,
          commandId: yield* newCommandId(),
          requestId: input.requestId,
          answers: input.answers,
        })
        .pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
  t3_queue_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId, ["runs", "messages"]);
      const runs = queuedRunsInDeliveryOrder(projection);
      const cursor = input.cursor ?? 0;
      const end = cursor + (input.limit ?? 20);
      return {
        items: runs.slice(cursor, end).flatMap((run) => {
          const entry = queueEntry(projection, run.id, 1000);
          return entry === undefined ? [] : [entry];
        }),
        nextCursor: end < runs.length ? end : null,
      };
    }),
  ),
  t3_queue_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId, ["runs", "messages"]);
      const entry = queueEntry(projection, input.queuedRunId, 16000);
      return (
        entry ??
        (yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The queued message was not found.",
        }))
      );
    }),
  ),
  t3_queue_edit: writesThread((input) =>
    dispatch(input.threadId, (common) => ({
      ...common,
      type: "queued-run.edit",
      runId: input.queuedRunId,
      text: input.text,
    })),
  ),
  t3_queue_cancel: writesThread((input) =>
    dispatch(input.threadId, (common) => ({
      ...common,
      type: "queued-run.cancel",
      runId: input.queuedRunId,
    })),
  ),
  t3_queue_reorder: writesThread((input) =>
    dispatch(input.threadId, (common) => ({
      ...common,
      type: "queued-run.reorder",
      runId: input.queuedRunId,
      beforeRunId: input.beforeRunId,
    })),
  ),
  t3_queue_promote_to_steer: writesThread((input) =>
    dispatch(input.threadId, (common) => ({
      ...common,
      type: "queued-message.promote-to-steer",
      queuedRunId: input.queuedRunId,
      targetRunId: input.targetRunId,
    })),
  ),
  t3_submit_output: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      if (scope.thread === undefined) return yield* unavailable();
      return yield* threads
        .submitRunOutput({
          threadId: scope.thread.threadId,
          commandId: yield* newCommandId(),
          json: input.json,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementRunOutputRejectedError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: rejectionText(error),
                })
              : unavailable(),
          ),
        );
    }),
  ),
  t3_thread_organize: writesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection, caller } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      if (input.action === "settle") {
        return yield* threads
          .settleThread({
            commandId: common.commandId,
            threadId: projection.thread.id,
            byOwnAgent: caller?.id === projection.thread.id,
          })
          .pipe(Effect.mapError(dispatchFailure));
      }
      let command: OrchestrationV2Command;
      switch (input.action) {
        case "snooze":
          if (input.snoozedUntil === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "snooze requires snoozedUntil.",
            });
          }
          command = { ...common, type: "thread.snooze", snoozedUntil: input.snoozedUntil };
          break;
        case "unsnooze":
        case "unsettle":
          command = { ...common, type: `thread.${input.action}`, reason: "user" };
          break;
        case "mark_unread":
          command = { ...common, type: "thread.mark-unread" };
          break;
        default:
          command = { ...common, type: `thread.${input.action}` };
      }
      const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
  t3_thread_group: writesThread((input) =>
    Effect.gen(function* () {
      yield* threadGroupsOn;
      const { threads, projection } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      const current = projection.thread.group ?? null;
      if (input.action === "group" && !input.group) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "group requires `group` with an id and name.",
        });
      }
      // Repeating a call, or renaming the thread's own group, is safe. Moving is the user's call.
      if (input.action === "group" && current !== null && current.id !== input.group?.id) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Thread is already in the group "${current.name}" (${current.id}). Use ungroup first to move it.`,
        });
      }
      const result = yield* threads
        .dispatch(
          input.action === "group" && input.group
            ? { ...common, type: "thread.group.set", group: input.group, expectedGroup: current }
            : { ...common, type: "thread.group.set", group: null },
        )
        .pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
});
