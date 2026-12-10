import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ShellSnapshotOptions,
} from "./ProjectionStore.ts";
import {
  type ChatAttachment,
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Actor,
  type OrchestrationV2Command,
  type OrchestrationV2GetTurnItemResult,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2CreationSource,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2Run,
  OrchestrationV2ForceStopThreadError,
  type OrchestrationV2ForceStopThreadInput,
  type OrchestrationV2ForceStopThreadResult,
  OrchestrationV2StopWorkflowError,
  type OrchestrationV2StopWorkflowInput,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  type ProviderSessionId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  RunId,
  isOrchestrationV2WorkActive,
  type ScheduledTaskId,
  ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as DispatchModeLimit from "./DispatchModeLimit.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { delegatedTaskProgress } from "./SubagentProjection.ts";
import * as ServerSettings from "../serverSettings.ts";
import { projectTurnItemForDetail } from "./WireProjection.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import { latestUnheldRun, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  cancelledBeforeStart,
  latestRestartContinuation,
  neverStarted,
} from "./RestartBackgroundNote.ts";
import * as RunOutput from "./runOutput.ts";

export type ThreadManagementSendMode = "auto" | "queue" | "steer" | "restart";

export interface ThreadManagementProvenance {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export function withCreationProvenance(
  command: OrchestrationV2Command,
  provenance: ThreadManagementProvenance,
): OrchestrationV2Command {
  switch (command.type) {
    case "thread.create":
    case "message.dispatch":
    case "thread.fork":
    case "thread.merge_back":
    case "delegated_task.request":
      return { ...command, ...provenance };
    default:
      return command;
  }
}

export function existingThreadIdsForCommand(
  command: OrchestrationV2ServerCommand,
): ReadonlyArray<ThreadId> {
  switch (command.type) {
    case "thread.create":
      return [];
    // Read-state commands only rewrite the thread payload's visited/unread
    // watermark; they never touch messages, so they do not need the imported
    // v1 transcript hydrated first. Visits fire on every thread-activity bump
    // while a thread is open, so keeping them off the import path matters.
    case "thread.visit":
    case "thread.mark-unread":
      return [];
    case "thread.fork":
      return [command.sourceThreadId];
    case "thread.merge_back":
      return command.sourceThreadId === command.targetThreadId
        ? [command.sourceThreadId]
        : [command.sourceThreadId, command.targetThreadId];
    case "delegated_task.request":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "delegated_task.remote.request":
    case "delegated_task.remote.complete":
    case "delegated_task.remote.start":
    case "delegated_task.remote.stop":
      return [command.parentThreadId];
    case "thread.created.record":
      return command.parentThreadId === command.targetThreadId
        ? [command.parentThreadId]
        : [command.parentThreadId, command.targetThreadId];
    default:
      return [command.threadId];
  }
}

export type ThreadManagementTerminalRunStatus = Extract<
  OrchestrationV2Run["status"],
  "completed" | "failed" | "cancelled" | "interrupted" | "rolled_back"
>;

export interface ThreadManagementSendInput {
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly scheduledTaskId?: ScheduledTaskId;
  readonly senderThreadId?: ThreadId;
  readonly linkedSender?: OrchestrationV2LinkedSender;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly outputSchema?: Readonly<Record<string, Schema.Json>>;
  readonly modelSelection?: ModelSelection;
  readonly mode: ThreadManagementSendMode;
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export interface ThreadManagementSendResult {
  readonly dispatch: Orchestrator.OrchestratorV2DispatchResult;
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "turnItems"
  >;
  readonly message: OrchestrationV2ConversationMessage;
  readonly run: OrchestrationV2Run;
  /** Null for queued sends: the user turn item materializes when the queued turn starts. */
  readonly turnItem: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> | null;
  readonly delivery: "started" | "queued" | "steered" | "restarted";
}

export interface ThreadManagementWaitInput {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly timeoutMs: number;
  readonly untilOutput?: boolean;
  readonly untilDelegatedWorkSettled?: boolean;
}

export interface ThreadManagementWaitResult {
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run | null;
  readonly timedOut: boolean;
  readonly resultRun?: OrchestrationV2Run;
}

export interface ThreadManagementInterruptInput {
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly reason?: string;
}

export type ThreadManagementInterruptResult =
  | {
      readonly type: "interrupt_requested";
      readonly run: OrchestrationV2Run;
      readonly dispatch: Orchestrator.OrchestratorV2DispatchResult;
    }
  | { readonly type: "no_active_run" }
  | {
      readonly type: "already_terminal";
      readonly run: OrchestrationV2Run & { readonly status: ThreadManagementTerminalRunStatus };
    };

export class ThreadManagementThreadNotFoundError extends Schema.TaggedError<ThreadManagementThreadNotFoundError>()(
  "ThreadManagementThreadNotFoundError",
  {
    projectId: ProjectId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found in project ${this.projectId}.`;
  }
}

export class ThreadManagementRunNotFoundError extends Schema.TaggedError<ThreadManagementRunNotFoundError>()(
  "ThreadManagementRunNotFoundError",
  {
    threadId: ThreadId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} does not belong to thread ${this.threadId}.`;
  }
}

export class ThreadManagementThreadArchivedError extends Schema.TaggedError<ThreadManagementThreadArchivedError>()(
  "ThreadManagementThreadArchivedError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} is archived and cannot receive messages.`;
  }
}

export class ThreadManagementNoSteerableRunError extends Schema.TaggedError<ThreadManagementNoSteerableRunError>()(
  "ThreadManagementNoSteerableRunError",
  {
    threadId: ThreadId,
    mode: Schema.Literals(["steer", "restart"]),
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} has no running turn that can be ${this.mode === "steer" ? "steered" : "restarted"}.`;
  }
}
export class ThreadManagementRunOutputRejectedError extends Schema.TaggedError<ThreadManagementRunOutputRejectedError>()(
  "ThreadManagementRunOutputRejectedError",
  {
    threadId: ThreadId,
    problem: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export class ThreadManagementThreadNotInterruptibleError extends Schema.TaggedError<ThreadManagementThreadNotInterruptibleError>()(
  "ThreadManagementThreadNotInterruptibleError",
  {
    threadId: ThreadId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} is not currently interruptible.`;
  }
}

export class ThreadManagementProjectionLoadError extends Schema.TaggedError<ThreadManagementProjectionLoadError>()(
  "ThreadManagementProjectionLoadError",
  {
    projectId: ProjectId,
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Unable to load thread ${this.threadId} in project ${this.projectId}.`;
  }
}

export class ThreadManagementProjectThreadsListError extends Schema.TaggedError<ThreadManagementProjectThreadsListError>()(
  "ThreadManagementProjectThreadsListError",
  {
    projectId: Schema.optional(ProjectId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.projectId === undefined
      ? "Unable to list threads."
      : `Unable to list threads in project ${this.projectId}.`;
  }
}

export class ThreadManagementDurableRunProjectionError extends Schema.TaggedError<ThreadManagementDurableRunProjectionError>()(
  "ThreadManagementDurableRunProjectionError",
  {
    threadId: ThreadId,
    messageId: MessageId,
  },
) {
  override get message(): string {
    return `Message ${this.messageId} was accepted on thread ${this.threadId} without a durable run projection.`;
  }
}

export class ThreadManagementProviderInstanceDisabledError extends Schema.TaggedError<ThreadManagementProviderInstanceDisabledError>()(
  "ThreadManagementProviderInstanceDisabledError",
  {
    projectId: ProjectId,
    instanceId: ProviderInstanceId,
  },
) {
  override get message(): string {
    return `Provider instance "${this.instanceId}" is disabled for project ${this.projectId}.`;
  }
}
export class ThreadManagementBackgroundWaitError extends Schema.TaggedError<ThreadManagementBackgroundWaitError>()(
  "ThreadManagementBackgroundWaitError",
  {
    threadId: ThreadId,
    reason: Schema.Literals(["unsupported", "user_action_unsupported", "unavailable", "failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "unsupported":
        return "This provider cannot mark background work as awaited.";
      case "user_action_unsupported":
        return "This provider keeps the thread Working while it waits, so it cannot show that the wait needs the user. Nothing was marked. Tell the user in your message what they must do, then call again without `needsUserAction`.";
      case "unavailable":
        return "This thread has no live provider session.";
      case "failed":
        return "Failed to update the awaited background work.";
    }
  }
}

export const ThreadManagementError = Schema.Union([
  ThreadManagementThreadNotFoundError,
  ThreadManagementRunNotFoundError,
  ThreadManagementThreadArchivedError,
  ThreadManagementNoSteerableRunError,
  ThreadManagementThreadNotInterruptibleError,
  ThreadManagementProjectionLoadError,
  ThreadManagementProjectThreadsListError,
  ThreadManagementDurableRunProjectionError,
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementRunOutputRejectedError,
]);
export type ThreadManagementError = typeof ThreadManagementError.Type;

type ThreadManagementFailure = ThreadManagementError | Orchestrator.OrchestratorV2Error;

export interface ThreadManagementServiceShape {
  readonly ensureLegacyTranscript: (
    threadId: ThreadId,
  ) => Effect.Effect<void, LegacyV1ThreadImporter.LegacyV1ThreadImportError>;
  readonly dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<
    Orchestrator.OrchestratorV2DispatchResult,
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly assertProviderInstanceEnabled: (input: {
    readonly projectId: ProjectId;
    readonly commandId: CommandId;
    readonly instanceId: ProviderInstanceId;
  }) => Effect.Effect<void, ThreadManagementProviderInstanceDisabledError>;
  readonly isProviderInstanceEnabledForProject: (input: {
    readonly projectId: ProjectId;
    readonly instanceId: ProviderInstanceId;
  }) => Effect.Effect<boolean>;
  readonly hasReceipt: (commandId: CommandId) => Effect.Effect<boolean>;
  readonly getTimelinePage: Orchestrator.OrchestratorV2["Service"]["getTimelinePage"];
  readonly searchThread: Orchestrator.OrchestratorV2["Service"]["searchThread"];
  readonly searchThreadStream: Orchestrator.OrchestratorV2["Service"]["searchThreadStream"];
  readonly getMessageCount: Orchestrator.OrchestratorV2["Service"]["getMessageCount"];
  /**
   * One turn item with the input and output the thread stream withholds,
   * bounded for the wire. Clients fetch it when a tool row is expanded.
   */
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2GetTurnItemResult, Orchestrator.OrchestratorV2Error>;
  readonly getThreadRecords: Orchestrator.OrchestratorV2["Service"]["getThreadRecords"];
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, Orchestrator.OrchestratorV2Error>;
  readonly getCheckpointContext: Orchestrator.OrchestratorV2["Service"]["getCheckpointContext"];
  readonly getThreadSnapshot: Orchestrator.OrchestratorV2["Service"]["getThreadSnapshot"];
  readonly getThreadSnapshotWindow: Orchestrator.OrchestratorV2["Service"]["getThreadSnapshotWindow"];
  readonly getProjectThreadRecords: <K extends ProjectionRecordField>(
    input: { readonly projectId: ProjectId; readonly threadId: ThreadId },
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<
    ProjectionRecords<K>,
    ThreadManagementProjectionLoadError | ThreadManagementThreadNotFoundError
  >;
  readonly getProjectThread: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<OrchestrationV2ThreadProjection, ThreadManagementError>;
  readonly getShellSnapshot: (
    options?: Pick<
      ShellSnapshotOptions,
      | "location"
      | "projectId"
      | "unsettledOnly"
      | "worktreePath"
      | "threadIds"
      | "omitSnapshotSequence"
    >,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, Orchestrator.OrchestratorV2Error>;
  readonly countThreads: Orchestrator.OrchestratorV2["Service"]["countThreads"];
  readonly listActiveShellIndex: Orchestrator.OrchestratorV2["Service"]["listActiveShellIndex"];
  readonly getThreadShell: Orchestrator.OrchestratorV2["Service"]["getThreadShell"];
  readonly findAppOwnedTaskThreadId: Orchestrator.OrchestratorV2["Service"]["findAppOwnedTaskThreadId"];
  readonly awaitActiveSteerDelivery: Orchestrator.OrchestratorV2["Service"]["awaitActiveSteerDelivery"];
  readonly listProjectThreads: (input: {
    /** Omit `projectId` to list every project's threads. */
    readonly projectId?: ProjectId | undefined;
    readonly includeSubagents: boolean;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2ThreadShell>, ThreadManagementError>;
  readonly sendToThread: (
    input: ThreadManagementSendInput,
  ) => Effect.Effect<ThreadManagementSendResult, ThreadManagementFailure>;
  readonly submitRunOutput: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly json: string;
  }) => Effect.Effect<{ readonly runId: RunId }, ThreadManagementFailure>;
  readonly waitForThread: (
    input: ThreadManagementWaitInput,
  ) => Effect.Effect<ThreadManagementWaitResult, ThreadManagementError>;
  readonly settleAfterRun: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<void, ThreadManagementError | Orchestrator.OrchestratorV2Error>;
  readonly settleThread: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly byOwnAgent: boolean;
  }) => Effect.Effect<
    { readonly sequence: number } | { readonly settlesWhenTurnEnds: true },
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly interruptThread: (
    input: ThreadManagementInterruptInput,
  ) => Effect.Effect<ThreadManagementInterruptResult, ThreadManagementFailure>;
  readonly stopWorkflow: (
    input: OrchestrationV2StopWorkflowInput,
  ) => Effect.Effect<void, OrchestrationV2StopWorkflowError>;
  readonly awaitBackgroundTasks: (input: {
    readonly threadId: ThreadId;
    readonly taskIds: ReadonlyArray<string>;
    readonly awaited: boolean;
    /** Only a person can end the awaited work; ignored when unmarking. */
    readonly needsUserAction?: boolean;
  }) => Effect.Effect<
    { readonly matched: ReadonlyArray<string>; readonly unmatched: ReadonlyArray<string> },
    ThreadManagementBackgroundWaitError
  >;
  readonly forceStopThread: (
    input: OrchestrationV2ForceStopThreadInput,
  ) => Effect.Effect<OrchestrationV2ForceStopThreadResult, OrchestrationV2ForceStopThreadError>;
  /**
   * Sends `thread.stop` to every delegated task under a thread, depth first. Their command IDs
   * derive from `commandId`, so a retry repeats nothing that already stopped. A task that
   * cannot be stopped does not keep the others running: all are tried, then it fails.
   */
  readonly stopDelegatedTasks: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly reason?: string | undefined;
  }) => Effect.Effect<
    void,
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly getThreadEventSequence: Orchestrator.OrchestratorV2["Service"]["getThreadEventSequence"];
  readonly recoverDelegatedTask: Orchestrator.OrchestratorV2["Service"]["recoverDelegatedTask"];
  readonly delegatedTaskResultPending: Orchestrator.OrchestratorV2["Service"]["delegatedTaskResultPending"];
  readonly streamStoredEvents: Orchestrator.OrchestratorV2["Service"]["streamStoredEvents"];
  readonly streamStoredEventsFrom: Orchestrator.OrchestratorV2["Service"]["streamStoredEventsFrom"];
  readonly streamDomainEvents: Orchestrator.OrchestratorV2["Service"]["streamDomainEvents"];
  readonly streamDomainEventsFrom: Orchestrator.OrchestratorV2["Service"]["streamDomainEventsFrom"];
}

export class ThreadManagementService extends Context.Service<
  ThreadManagementService,
  ThreadManagementServiceShape
>()("t3/orchestration-v2/ThreadManagementService") {}

export function isActiveRun(run: OrchestrationV2Run): boolean {
  return (
    run.status === "preparing" ||
    run.status === "starting" ||
    run.status === "running" ||
    run.status === "waiting"
  );
}

export function isTerminalRunStatus(
  status: OrchestrationV2Run["status"],
): status is ThreadManagementTerminalRunStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

export function latestRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestActiveRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

function latestSteerableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(
      (run) =>
        run.status === "running" &&
        run.activeAttemptId !== null &&
        projection.providerTurns.some(
          (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
        ),
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

const SETTLE_AFTER_RUN_WAIT_MS = 24 * 60 * 60 * 1_000;
const FORCE_STOP_REASON = "Force stopped by user";
const FORCE_STOP_RELEASE_WAIT = "10 seconds";
const isForceStopThreadError = Schema.is(OrchestrationV2ForceStopThreadError);

const make = Effect.gen(function* () {
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const layerScope = yield* Effect.scope;
  const legacyImporter = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;

  const assertProviderInstanceEnabled: ThreadManagementServiceShape["assertProviderInstanceEnabled"] =
    (input) =>
      receipts.getByCommandId(input.commandId).pipe(
        Effect.orElseSucceed(() => Option.none()),
        Effect.flatMap((receipt) =>
          Option.isSome(receipt)
            ? Effect.void
            : serverSettings.getSettings.pipe(
                Effect.orDie,
                Effect.flatMap((current) =>
                  resolveProjectProviderInstanceEnabled(current, input.projectId, input.instanceId)
                    ? Effect.void
                    : new ThreadManagementProviderInstanceDisabledError({
                        projectId: input.projectId,
                        instanceId: input.instanceId,
                      }),
                ),
              ),
        ),
      );

  const isProviderInstanceEnabledForProject: ThreadManagementServiceShape["isProviderInstanceEnabledForProject"] =
    (input) =>
      serverSettings.getSettings.pipe(
        Effect.orDie,
        Effect.map((current) =>
          resolveProjectProviderInstanceEnabled(current, input.projectId, input.instanceId),
        ),
      );

  const hasReceipt: ThreadManagementServiceShape["hasReceipt"] = (commandId) =>
    receipts.getByCommandId(commandId).pipe(
      Effect.orElseSucceed(() => Option.none()),
      Effect.map(Option.isSome),
    );

  const ensureLegacyTranscript = Effect.fn(
    "orchestrationV2.threadManagement.ensureLegacyTranscript",
  )(function* (threadId: ThreadId) {
    yield* legacyImporter.ensureTranscript(threadId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Unable to hydrate migrated v1 thread transcript", {
          threadId,
          cause,
        }),
      ),
    );
  });

  const ensureProjectionTranscript = (threadId: ThreadId) =>
    ensureLegacyTranscript(threadId).pipe(
      Effect.mapError(
        (cause) =>
          new Orchestrator.OrchestratorProjectionError({
            threadId,
            cause,
          }),
      ),
    );

  const ensureCommandTranscripts = Effect.fn(
    "orchestrationV2.threadManagement.ensureCommandTranscripts",
  )(function* (command: OrchestrationV2ServerCommand) {
    yield* Effect.forEach(
      existingThreadIdsForCommand(command),
      (threadId) => ensureLegacyTranscript(threadId),
      { discard: true },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new Orchestrator.OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );
  });

  const getThreadProjection: ThreadManagementServiceShape["getThreadProjection"] = (threadId) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getThreadProjection(threadId)),
    );

  const getCheckpointContext: ThreadManagementServiceShape["getCheckpointContext"] = (threadId) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getCheckpointContext(threadId)),
    );

  const getThreadSnapshot: ThreadManagementServiceShape["getThreadSnapshot"] = (threadId) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getThreadSnapshot(threadId)),
    );
  const getThreadSnapshotWindow: ThreadManagementServiceShape["getThreadSnapshotWindow"] = (
    threadId,
    options,
  ) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getThreadSnapshotWindow(threadId, options)),
    );

  const assertDispatchTargetEnabled = (command: OrchestrationV2ServerCommand) => {
    switch (command.type) {
      case "message.dispatch":
        return orchestrator.getThreadRecords(command.threadId, []).pipe(
          Effect.flatMap((projection) =>
            assertProviderInstanceEnabled({
              projectId: projection.thread.projectId,
              commandId: command.commandId,
              instanceId: (command.modelSelection ?? projection.thread.modelSelection).instanceId,
            }),
          ),
        );
      case "delegated_task.request":
        return orchestrator.getThreadRecords(command.parentThreadId, []).pipe(
          Effect.flatMap((parent) =>
            assertProviderInstanceEnabled({
              projectId: parent.thread.projectId,
              commandId: command.commandId,
              instanceId: command.modelSelection.instanceId,
            }),
          ),
        );
      case "prepared-run.release":
      case "prepared-run.retry":
        return orchestrator
          .getThreadRecords(command.threadId, ["runs"], { runIds: [command.runId] })
          .pipe(
            Effect.flatMap((projection) => {
              const run = projection.runs.find((candidate) => candidate.id === command.runId);
              return run === undefined
                ? Effect.void
                : assertProviderInstanceEnabled({
                    projectId: projection.thread.projectId,
                    commandId: command.commandId,
                    instanceId: run.providerInstanceId,
                  });
            }),
          );
      default:
        return Effect.void;
    }
  };

  const dispatch: ThreadManagementServiceShape["dispatch"] = (command) =>
    hasReceipt(command.commandId).pipe(
      Effect.flatMap((alreadyReceived) =>
        alreadyReceived
          ? Effect.void
          : ensureCommandTranscripts(command).pipe(
              Effect.andThen(assertDispatchTargetEnabled(command)),
            ),
      ),
      Effect.andThen(orchestrator.dispatch(command)),
    );

  const getProjectThread: ThreadManagementServiceShape["getProjectThread"] = (input) =>
    getThreadProjection(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectionLoadError({
            projectId: input.projectId,
            threadId: input.threadId,
            cause,
          }),
      ),
      Effect.flatMap((projection) =>
        projection.thread.projectId === input.projectId && projection.thread.deletedAt === null
          ? Effect.succeed(projection)
          : Effect.fail(
              new ThreadManagementThreadNotFoundError({
                projectId: input.projectId,
                threadId: input.threadId,
              }),
            ),
      ),
    );

  const getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"] = (
    input,
    fields,
    filter,
  ) =>
    ensureProjectionTranscript(input.threadId)
      .pipe(Effect.andThen(orchestrator.getThreadRecords(input.threadId, fields, filter)))
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadManagementProjectionLoadError({
              projectId: input.projectId,
              threadId: input.threadId,
              cause,
            }),
        ),
        Effect.flatMap((projection) =>
          projection.thread.projectId === input.projectId && projection.thread.deletedAt === null
            ? Effect.succeed(projection)
            : Effect.fail(
                new ThreadManagementThreadNotFoundError({
                  projectId: input.projectId,
                  threadId: input.threadId,
                }),
              ),
        ),
      );

  const listProjectThreads: ThreadManagementServiceShape["listProjectThreads"] = (input) =>
    orchestrator
      .getShellSnapshot(input.projectId === undefined ? undefined : { projectId: input.projectId })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadManagementProjectThreadsListError({
              projectId: input.projectId,
              cause,
            }),
        ),
        Effect.map((snapshot) =>
          snapshot.threads
            .filter(
              (thread) => input.projectId === undefined || thread.projectId === input.projectId,
            )
            .filter(
              (thread) =>
                input.includeSubagents || thread.lineage.relationshipToParent !== "subagent",
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt) ||
                right.id.localeCompare(left.id),
            ),
        ),
      );

  const sendToThread: ThreadManagementServiceShape["sendToThread"] = (input) =>
    Effect.gen(function* () {
      const outputProblem =
        input.outputSchema === undefined
          ? null
          : RunOutput.outputRequestProblem(input.outputSchema, {
              text: input.text,
              attachments: input.attachments,
            });
      if (outputProblem !== null) {
        return yield* new ThreadManagementRunOutputRejectedError({
          threadId: input.threadId,
          problem: outputProblem,
        });
      }
      const mode = input.outputSchema === undefined ? input.mode : "queue";
      const target =
        mode === "queue"
          ? {
              ...(yield* getProjectThreadRecords(input, ["runs"], {
                runStatuses: ["preparing", "starting", "running", "waiting"],
              })),
              providerTurns: [],
              providerThreads: [],
            }
          : yield* getProjectThreadRecords(input, ["runs", "providerTurns", "providerThreads"]);
      if (target.thread.archivedAt !== null) {
        return yield* new ThreadManagementThreadArchivedError({
          threadId: input.threadId,
        });
      }

      const steerableRun = mode === "queue" ? undefined : latestSteerableRun(target);
      let dispatchMode: Extract<
        OrchestrationV2Command,
        { readonly type: "message.dispatch" }
      >["dispatchMode"];
      let deliveryIntent: "auto" | "restart" | undefined;
      if (mode === "restart") {
        if (steerableRun === undefined) {
          return yield* new ThreadManagementNoSteerableRunError({
            threadId: input.threadId,
            mode,
          });
        }
        dispatchMode = { type: "restart_active", targetRunId: steerableRun.id };
        deliveryIntent = "restart";
      } else if (mode === "queue") {
        // Only the explicit Queue selection stays after the active run.
        dispatchMode =
          latestActiveRun(target) === undefined
            ? { type: "start_immediately" }
            : { type: "queue_after_active" };
      } else {
        // Auto, Steer, and every server default use the same serialized admission path.
        dispatchMode = { type: "start_immediately" };
        deliveryIntent = "auto";
      }

      const dispatch = yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: input.commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
        ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
        ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
        text: input.text,
        attachments: input.attachments,
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        dispatchMode,
        ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
        createdBy: input.createdBy,
        creationSource: input.creationSource,
      });
      const projection = yield* getProjectThreadRecords(input, ["runs", "messages", "turnItems"], {
        messageIds: [input.messageId],
        runForMessageId: input.messageId,
        firstUserMessageItemForMessageId: input.messageId,
      });
      const message = projection.messages.find((candidate) => candidate.id === input.messageId);
      const run =
        message?.runId === null || message?.runId === undefined
          ? undefined
          : projection.runs.find((candidate) => candidate.id === message.runId);
      const turnItem =
        projection.turnItems.find(
          (
            candidate,
          ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
            candidate.type === "user_message" && candidate.messageId === input.messageId,
        ) ?? null;
      // A queued message's user turn item is deliberately not emitted at
      // dispatch time — it materializes when the queued turn actually starts,
      // so it can map onto the provider turn. Every other dispatch mode still
      // produces its turn item transactionally with the run.
      if (
        message === undefined ||
        run === undefined ||
        (turnItem === null && run.status !== "queued")
      ) {
        return yield* new ThreadManagementDurableRunProjectionError({
          threadId: input.threadId,
          messageId: input.messageId,
        });
      }
      const delivery: ThreadManagementSendResult["delivery"] =
        turnItem === null || turnItem.inputIntent === "queued_turn"
          ? "queued"
          : turnItem.inputIntent === "turn_start"
            ? "started"
            : input.mode === "restart"
              ? "restarted"
              : "steered";
      return { dispatch, projection, message, run, turnItem, delivery };
    });

  const submitRunOutput: ThreadManagementServiceShape["submitRunOutput"] = (input) =>
    Effect.gen(function* () {
      const { runs } = yield* orchestrator.getThreadRecords(input.threadId, ["runs"]);
      // A retry can land after a later run has started, so replay the original accepted event first.
      const receipt = yield* receipts
        .getByCommandId(input.commandId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const anyRun = runs[0];
      if (Option.isSome(receipt) && receipt.value.status === "accepted" && anyRun !== undefined) {
        const replayed = yield* dispatch({
          type: "run.output.submit",
          commandId: input.commandId,
          threadId: input.threadId,
          runId: anyRun.id,
          value: null,
        });
        const runId = replayed.storedEvents.find(
          ({ event }) => event.type === "run.output-submitted",
        )?.event.runId;
        if (runId !== undefined) return { runId };
      }
      const activeRun = latestActiveRun({ runs });
      // Only the newest started request can still owe a result. A later queued request has not
      // started yet, so a wake run may still submit the result the previous turn owes.
      const askedRun = runs
        .filter(
          (candidate) =>
            candidate.outputSchema !== undefined &&
            candidate.status !== "queued" &&
            !cancelledBeforeStart(candidate),
        )
        .toSorted((left, right) => right.ordinal - left.ordinal)[0];
      const owedRun =
        askedRun?.status === "completed" && askedRun.output === undefined ? askedRun : undefined;
      const run = activeRun?.outputSchema !== undefined ? activeRun : owedRun;
      if (activeRun === undefined || run?.outputSchema === undefined) {
        return yield* new ThreadManagementRunOutputRejectedError({
          threadId: input.threadId,
          problem: "This turn was not asked for a result. Reply in your message instead.",
        });
      }
      const checked = yield* RunOutput.checkOutput(run.outputSchema, input.json);
      if (Result.isFailure(checked)) {
        return yield* new ThreadManagementRunOutputRejectedError({
          threadId: input.threadId,
          problem: checked.failure.problem,
          ...(checked.failure.cause === undefined ? {} : { cause: checked.failure.cause }),
        });
      }
      yield* dispatch({
        type: "run.output.submit",
        commandId: input.commandId,
        threadId: input.threadId,
        runId: run.id,
        value: checked.success,
      });
      return { runId: run.id };
    });

  const waitForThread: ThreadManagementServiceShape["waitForThread"] = (input) =>
    Effect.gen(function* () {
      const loadError = (cause: unknown) =>
        new ThreadManagementProjectionLoadError({
          projectId: input.projectId,
          threadId: input.threadId,
          cause,
        });
      // Taken before the first read, so a run update between that read and
      // the subscription below still replays.
      const afterSequence = yield* orchestrator
        .getThreadEventSequence(input.threadId)
        .pipe(Effect.mapError(loadError));
      // Send now cancels a queued run and moves its message into the running turn, which then
      // answers for it.
      let steeredIntoRunId: RunId | undefined;
      const readRuns = Effect.gen(function* () {
        const requestedRunId = steeredIntoRunId ?? input.runId;
        const { runs } = yield* getProjectThreadRecords(
          input,
          ["runs"],
          requestedRunId === undefined
            ? undefined
            : { runIds: [requestedRunId], includeRestartContinuations: true },
        );
        if (steeredIntoRunId !== undefined || input.runId === undefined) return runs;
        const requested = runs.find((candidate) => candidate.id === input.runId);
        if (requested === undefined || requested.status !== "cancelled") return runs;
        const { messages } = yield* getProjectThreadRecords(input, ["messages"], {
          messageIds: [requested.userMessageId],
        });
        const movedTo = messages[0]?.runId;
        if (movedTo == null || movedTo === requested.id) return runs;
        steeredIntoRunId = movedTo;
        const { runs: movedRuns } = yield* getProjectThreadRecords(input, ["runs"], {
          runIds: [movedTo],
          includeRestartContinuations: true,
        });
        const runIds = new Set(runs.map((run) => run.id));
        return [...runs, ...movedRuns.filter((run) => !runIds.has(run.id))];
      });
      const runs = yield* readRuns;
      const selectedRun =
        input.runId === undefined
          ? (latestUnheldRun(runs) ?? undefined)
          : runs.find((candidate) => candidate.id === input.runId);
      if (input.runId !== undefined && selectedRun === undefined) {
        return yield* new ThreadManagementRunNotFoundError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      if (selectedRun === undefined) {
        return { threadId: input.threadId, run: null, timedOut: false };
      }
      // A restart cuts a run and continues it as a new run. Follow that chain,
      // so a cut run is not the answer while its continuation is pending.
      let targetRunId = selectedRun.id;
      // Work counts from the run that answers, so sends queued after it are left out.
      let anchorRun = selectedRun;
      const outcome = Effect.fnUntraced(function* (runs: ReadonlyArray<OrchestrationV2Run>) {
        const found = runs.find((candidate) => candidate.id === targetRunId);
        if (found === undefined) {
          return yield* new ThreadManagementRunNotFoundError({
            threadId: input.threadId,
            runId: targetRunId,
          });
        }
        const current =
          found.id === input.runId && steeredIntoRunId !== undefined
            ? (runs.find((candidate) => candidate.id === steeredIntoRunId) ?? found)
            : input.runId === undefined && found.status === "cancelled"
              ? (latestUnheldRun(runs.filter((candidate) => candidate.ordinal <= found.ordinal)) ??
                found)
              : found;
        if (current.id === steeredIntoRunId) anchorRun = current;
        targetRunId = current.id;
        const run = latestRestartContinuation(runs, current);
        const pending =
          isTerminalRunStatus(run.status) && (yield* orchestrator.restartContinuationPending(run));
        const owesOutput =
          input.untilOutput === true &&
          run.status === "completed" &&
          run.outputSchema !== undefined &&
          run.output === undefined;
        return {
          run,
          pending,
          settled: isTerminalRunStatus(run.status) && !pending && !owesOutput,
        };
      });
      const untilDelegatedWorkSettled = input.untilDelegatedWorkSettled === true;
      const delegatedWorkResult = Effect.gen(function* () {
        const all = yield* getProjectThreadRecords(
          input,
          ["runs", "messages", "subagents", "providerThreads"],
          { messageRoles: ["user"] },
        );
        // A run's work is its own tasks and the wakes they lead to, not what a message sent to the
        // thread after it started: that would hold it until the whole queue drains. A later run
        // counts when it continues a counted run or wakes for one. Notification wakes name no run
        // and count.
        const laterRuns = all.runs
          .filter((run) => input.runId !== undefined && run.ordinal > anchorRun.ordinal)
          .toSorted((a, b) => a.ordinal - b.ordinal);
        const laterMessages =
          laterRuns.length === 0
            ? []
            : (yield* getProjectThreadRecords(input, ["messages"], {
                messageRoles: ["user"],
                messageRunIds: laterRuns.map((run) => run.id),
              })).messages;
        const messagesByRun = Map.groupBy(laterMessages, (message) => message.runId);
        const dropped = new Set<RunId>();
        // Work an earlier run left open is that run's, unless the answering run continues it.
        if (input.runId !== undefined) {
          const runsById = new Map(all.runs.map((run) => [run.id, run]));
          const continued = new Set<RunId>();
          for (
            let ancestor = anchorRun.restartContinuationOfRunId;
            ancestor !== undefined && !continued.has(ancestor);
            ancestor = runsById.get(ancestor)?.restartContinuationOfRunId
          ) {
            continued.add(ancestor);
          }
          for (const run of all.runs) {
            if (run.ordinal < anchorRun.ordinal && !continued.has(run.id)) dropped.add(run.id);
          }
        }
        for (const run of laterRuns) {
          if (run.restartContinuationOfRunId !== undefined) {
            if (dropped.has(run.restartContinuationOfRunId)) dropped.add(run.id);
            continue;
          }
          const own = messagesByRun.get(run.id) ?? [];
          const wakes = own.flatMap((message) =>
            message.delegatedCompletion === undefined
              ? []
              : [message.delegatedCompletion.parentRunId],
          );
          if (wakes.some((parentRunId) => !dropped.has(parentRunId))) continue;
          if (wakes.length > 0 || own.some((message) => message.notification === undefined)) {
            dropped.add(run.id);
          }
        }
        const kept = (runId: RunId | null | undefined) => runId == null || !dropped.has(runId);
        const records = {
          ...all,
          runs: all.runs.filter((run) => kept(run.id)),
          messages: all.messages.filter((message) => kept(message.runId)),
          subagents: all.subagents.filter((task) => kept(task.runId)),
        };
        const progress = delegatedTaskProgress(records);
        // A thread rolled back past all its work, with nothing left running, has no answer to wait for.
        if (
          progress.resultRun === undefined &&
          records.runs.every((run) => isTerminalRunStatus(run.status))
        ) {
          return latestRun(records);
        }
        if (progress.state !== "result_available" || progress.resultRun === undefined) {
          return undefined;
        }
        // The thread-wide check would count the runs left out above, so check the kept runs from
        // the result on, as that check does.
        const resultRun = progress.resultRun;
        const pending =
          dropped.size === 0
            ? yield* orchestrator
                .delegatedTaskResultPending(input.threadId)
                .pipe(Effect.mapError(loadError))
            : (yield* Effect.forEach(
                records.runs.filter(
                  (run) => run.id === resultRun.id || runRanAfter(run, resultRun),
                ),
                orchestrator.restartContinuationPending,
              )).includes(true);
        return pending ? undefined : resultRun;
      });
      const evaluate = Effect.fn("orchestrationV2.threadManagement.evaluate")(function* (
        runs: ReadonlyArray<OrchestrationV2Run>,
      ) {
        const current = yield* outcome(runs);
        if (!current.settled || !untilDelegatedWorkSettled) {
          return { ...current, resultRun: undefined };
        }
        // A named run removed before it started has no work; another run's reply is not its answer.
        if (input.runId !== undefined && neverStarted(current.run)) {
          return { ...current, resultRun: current.run };
        }
        const resultRun = yield* delegatedWorkResult;
        return { ...current, settled: resultRun !== undefined, resultRun };
      });
      const settledResult = (current: Effect.Success<ReturnType<typeof evaluate>>) => ({
        threadId: input.threadId,
        run: current.run,
        timedOut: !current.settled,
        ...(current.resultRun === undefined ? {} : { resultRun: current.resultRun }),
      });
      const initial = yield* evaluate(runs);
      if (initial.settled) return settledResult(initial);

      // A declined continuation records no event, so its effect settling wakes
      // the wait too.
      const wait = Stream.merge(
        Stream.mergeAll(
          (
            [
              "run.updated",
              "thread.deleted",
              ...(input.untilOutput === true ? (["run.output-submitted"] as const) : []),
              // What delegated work reads besides runs: tasks and their
              // deliveries, and a provider thread's background tasks.
              ...(untilDelegatedWorkSettled
                ? (["subagent.updated", "provider-thread.updated"] as const)
                : []),
            ] as const
          ).map((eventType) =>
            orchestrator.streamStoredEventsFrom({
              threadId: input.threadId,
              afterSequence,
              eventType,
            }),
          ),
          { concurrency: "unbounded" },
        ).pipe(
          Stream.mapError(loadError),
          Stream.filter(
            (stored) =>
              untilDelegatedWorkSettled ||
              stored.event.type !== "run.updated" ||
              stored.event.payload.id === targetRunId ||
              (input.runId === undefined && stored.event.payload.ordinal < selectedRun.ordinal) ||
              stored.event.payload.restartContinuationOfRunId !== undefined,
          ),
        ),
        initial.pending
          ? Stream.fromEffect(orchestrator.awaitRestartContinuation(initial.run))
          : Stream.empty,
      ).pipe(
        Stream.mapEffect(() => readRuns.pipe(Effect.flatMap(evaluate))),
        Stream.filter((current) => current.settled),
        Stream.runHead,
        Effect.timeoutOption(Duration.millis(Math.max(1, input.timeoutMs))),
      );
      const waited = Option.flatten(yield* wait);
      if (Option.isSome(waited)) return settledResult(waited.value);
      // The run may have reached a terminal status while the timeout was
      // winning the race; the final projection read decides what actually
      // happened, so only a still-active run counts as timed out.
      return settledResult(yield* readRuns.pipe(Effect.flatMap(evaluate)));
    });

  const settleAfterRun: ThreadManagementServiceShape["settleAfterRun"] = Effect.fn(
    "orchestrationV2.threadManagement.settleAfterRun",
  )(function* (input) {
    const requestedSequence = yield* orchestrator.getThreadEventSequence(input.threadId);
    const { run } = yield* waitForThread({ ...input, timeoutMs: SETTLE_AFTER_RUN_WAIT_MS });
    if (run?.status !== "completed") return;
    const sequence = yield* orchestrator.getThreadEventSequence(input.threadId);
    // An explicit unsettle after the request cancels it, even on an active thread. A new run's
    // dispatch also emits thread.unsettled, but clears the override instead of pinning it active.
    const unsettled = yield* orchestrator
      .streamStoredEventsFrom({
        threadId: input.threadId,
        afterSequence: requestedSequence,
        throughSequence: sequence,
        eventType: "thread.unsettled",
      })
      .pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "thread.unsettled" &&
            stored.event.payload.settledOverride === "active",
        ),
        Stream.runHead,
      );
    if (Option.isSome(unsettled)) return;
    yield* dispatch({
      type: "thread.settle",
      commandId: CommandId.make(`server:settle-after-run:${input.runId}`),
      threadId: input.threadId,
    });
  });

  const settleThread: ThreadManagementServiceShape["settleThread"] = Effect.fn(
    "orchestrationV2.threadManagement.settleThread",
  )(function* (input) {
    const shell = input.byOwnAgent ? yield* orchestrator.getThreadShell(input.threadId) : null;
    if (shell != null && shell.activeRunId !== null) {
      yield* settleAfterRun({
        projectId: shell.projectId,
        threadId: shell.id,
        runId: shell.activeRunId,
      }).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(layerScope));
      return { settlesWhenTurnEnds: true } as const;
    }
    const result = yield* dispatch({
      type: "thread.settle",
      commandId: input.commandId,
      threadId: input.threadId,
    });
    return { sequence: result.sequence };
  });

  const interruptThread: ThreadManagementServiceShape["interruptThread"] = (input) =>
    Effect.gen(function* () {
      const target = yield* getProjectThreadRecords(input, ["runs", "providerTurns"]);
      const explicitRun =
        input.runId === undefined
          ? undefined
          : target.runs.find((candidate) => candidate.id === input.runId);
      if (input.runId !== undefined && explicitRun === undefined) {
        return yield* new ThreadManagementRunNotFoundError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      if (explicitRun !== undefined && isTerminalRunStatus(explicitRun.status)) {
        return {
          type: "already_terminal",
          run: explicitRun as OrchestrationV2Run & {
            readonly status: ThreadManagementTerminalRunStatus;
          },
        } as const;
      }
      if (explicitRun?.status === "queued") {
        const dispatch = yield* orchestrator.dispatch({
          type: "queued-run.cancel",
          commandId: input.commandId,
          threadId: input.threadId,
          runId: explicitRun.id,
        });
        return { type: "interrupt_requested", run: explicitRun, dispatch };
      }
      const interruptibleRun = latestActiveRun(target);
      if (interruptibleRun === undefined) {
        if (input.runId === undefined) {
          return { type: "no_active_run" } as const;
        }
        return yield* new ThreadManagementThreadNotInterruptibleError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      if (input.runId !== undefined && interruptibleRun.id !== input.runId) {
        return yield* new ThreadManagementThreadNotInterruptibleError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      const dispatch = yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: input.commandId,
        threadId: input.threadId,
        runId: interruptibleRun.id,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      });
      return { type: "interrupt_requested", run: interruptibleRun, dispatch } as const;
    });

  const forceStopThread: ThreadManagementServiceShape["forceStopThread"] = Effect.fn(
    "ThreadManagementService.forceStopThread",
  )(
    function* (input) {
      const { providerThreads, providerTurn, target } = yield* threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const records = yield* orchestrator.getThreadRecords(
            input.threadId,
            ["runs", "providerThreads"],
            { stopRunIds: [] },
          );
          const limit = yield* DispatchModeLimit.DispatchModeLimit;
          const exceeded =
            limit === undefined
              ? undefined
              : DispatchModeLimit.exceededDispatchModeLimit(limit, records.thread);
          if (limit !== undefined && exceeded !== undefined) {
            if (limit.refused !== undefined) {
              yield* Ref.set(limit.refused, {
                threadId: input.threadId,
                runtimeMode: records.thread.runtimeMode,
                interactionMode: records.thread.interactionMode,
                mode: exceeded,
              });
            }
            return yield* new OrchestrationV2ForceStopThreadError({ threadId: input.threadId });
          }
          const target =
            latestActiveRun(records) ??
            records.runs
              .filter((run) => run.status !== "queued")
              .reduce<OrchestrationV2Run | undefined>(
                (current, run) =>
                  current === undefined || run.ordinal > current.ordinal ? run : current,
                undefined,
              );
          if (input.runId !== undefined && input.runId !== target?.id) {
            return yield* new OrchestrationV2ForceStopThreadError({
              threadId: input.threadId,
              reason: "superseded",
            });
          }
          const providerTurn =
            target === undefined
              ? undefined
              : (yield* orchestrator.getThreadRecords(input.threadId, ["providerTurns"], {
                  providerTurnAttemptId: target.activeAttemptId,
                })).providerTurns.findLast(
                  (turn) => !isActiveRun(target) || turn.status === "running",
                );
          return { providerThreads: records.providerThreads, providerTurn, target };
        }),
      );
      const sessionIds = new Set(
        providerThreads.flatMap((providerThread) =>
          providerThread.appThreadId === input.threadId && providerThread.providerSessionId !== null
            ? [providerThread.providerSessionId]
            : [],
        ),
      );
      if (target !== undefined) {
        const active = isActiveRun(target);
        const commandId = CommandId.make(
          `server:force-stop:${target.id}:${yield* Clock.currentTimeMillis}`,
        );
        if (providerTurn === undefined && active) {
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId,
            threadId: input.threadId,
            runId: target.id,
            reason: FORCE_STOP_REASON,
            allowAlreadySettled: true,
          });
        } else if (providerTurn !== undefined) {
          yield* orchestrator.dispatch({
            type: "thread.background-work.settle",
            commandId,
            threadId: input.threadId,
            providerThreadId: providerTurn.providerThreadId,
            providerTurnId: providerTurn.id,
            reason: FORCE_STOP_REASON,
          });
        }
      }
      const ownProviderThreadIds = providerThreads.flatMap((providerThread) =>
        providerThread.appThreadId === input.threadId ? [providerThread.id] : [],
      );
      const detach = (providerSessionId: ProviderSessionId) =>
        sessions
          .detach({ providerSessionId, threadId: input.threadId, detail: FORCE_STOP_REASON })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.force-stop-detach-failed", {
                threadId: input.threadId,
                cause,
              }),
            ),
            Effect.forkIn(layerScope),
          );
      let shared = false;
      const sharedWith = new Set<ThreadId>();
      const releases: Array<{
        readonly providerSessionId: ProviderSessionId;
        readonly fiber: Fiber.Fiber<boolean, ProviderSessionManager.ProviderSessionManagerV2Error>;
      }> = [];
      for (const providerSessionId of sessionIds) {
        const live = yield* sessions.get(providerSessionId);
        if (Option.isNone(live)) continue;
        const others = yield* sessions.otherWorkingThreads({
          providerSessionId,
          threadId: input.threadId,
        });
        for (const threadId of others) sharedWith.add(threadId);
        if (others.length > 0) {
          shared = true;
          yield* detach(providerSessionId);
          continue;
        }
        const fiber = yield* sessions
          .releaseUnlessBusy({
            providerSessionId,
            ownProviderThreadIds,
            reason: "manual_shutdown",
            detail: FORCE_STOP_REASON,
          })
          .pipe(Effect.forkIn(layerScope));
        releases.push({ providerSessionId, fiber });
      }
      let releasing = false;
      for (const release of releases) {
        const released = yield* Fiber.join(release.fiber).pipe(
          Effect.timeoutOption(FORCE_STOP_RELEASE_WAIT),
        );
        if (Option.isNone(released)) {
          releasing = true;
        } else if (!released.value) {
          shared = true;
          yield* detach(release.providerSessionId);
        }
      }
      const outcome: "shared" | "releasing" | "released" = shared
        ? "shared"
        : releasing
          ? "releasing"
          : "released";
      return {
        outcome,
        sharedWithThreadIds: [...sharedWith],
      };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isForceStopThreadError(cause)
            ? cause
            : new OrchestrationV2ForceStopThreadError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  const stopWorkflow: ThreadManagementServiceShape["stopWorkflow"] = (input) =>
    Effect.gen(function* () {
      const records = yield* orchestrator
        .getThreadRecords(input.threadId, ["subagents", "runs", "providerThreads"])
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2StopWorkflowError({ ...input, reason: "unavailable", cause }),
          ),
        );
      if (records.thread.deletedAt !== null) {
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "unavailable" });
      }
      const limit = yield* DispatchModeLimit.DispatchModeLimit;
      const exceeded =
        limit === undefined
          ? undefined
          : DispatchModeLimit.exceededDispatchModeLimit(limit, records.thread);
      if (limit !== undefined && exceeded !== undefined) {
        if (limit.refused !== undefined) {
          yield* Ref.set(limit.refused, {
            threadId: input.threadId,
            runtimeMode: records.thread.runtimeMode,
            interactionMode: records.thread.interactionMode,
            mode: exceeded,
          });
        }
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "unavailable" });
      }
      const task = records.subagents.find((candidate) => candidate.id === input.subagentId);
      if (
        task === undefined ||
        task.threadId !== input.threadId ||
        task.workflow === undefined ||
        task.status !== "running"
      ) {
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "not-running" });
      }
      if (task.origin !== "provider_native" || task.driver !== "claudeAgent") {
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "unsupported" });
      }
      const providerThreadId =
        task.providerThreadId ??
        records.runs.find((run) => run.id === task.runId)?.providerThreadId;
      const providerThread = records.providerThreads.find(
        (candidate) =>
          candidate.id === providerThreadId &&
          candidate.appThreadId === input.threadId &&
          candidate.providerInstanceId === task.providerInstanceId &&
          candidate.driver === task.driver,
      );
      const taskId = task.nativeTaskRef?.nativeId;
      if (providerThread?.providerSessionId == null || taskId == null || taskId.length === 0) {
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "unavailable" });
      }
      const runtime = yield* sessions
        .get(providerThread.providerSessionId)
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2StopWorkflowError({ ...input, reason: "unavailable", cause }),
          ),
        );
      if (Option.isNone(runtime)) {
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "unavailable" });
      }
      if (runtime.value.stopTask === undefined) {
        return yield* new OrchestrationV2StopWorkflowError({ ...input, reason: "unsupported" });
      }
      yield* runtime.value.stopTask({ providerThread, taskId }).pipe(
        Effect.timeout("15 seconds"),
        Effect.mapError(
          (cause) =>
            new OrchestrationV2StopWorkflowError({
              ...input,
              reason: "stop-failed",
              cause,
            }),
        ),
      );
    }).pipe((effect) => threadDispatch.withLock(input.threadId, effect));

  const awaitBackgroundTasks: ThreadManagementServiceShape["awaitBackgroundTasks"] = (input) =>
    Effect.gen(function* () {
      const unavailable = (cause?: unknown) =>
        new ThreadManagementBackgroundWaitError({
          threadId: input.threadId,
          reason: "unavailable",
          ...(cause === undefined ? {} : { cause }),
        });
      const records = yield* orchestrator
        .getThreadRecords(input.threadId, ["providerThreads"])
        .pipe(Effect.mapError(unavailable));
      const providerThread = records.providerThreads.find(
        (candidate) =>
          candidate.id === records.thread.activeProviderThreadId &&
          candidate.appThreadId === input.threadId,
      );
      if (records.thread.deletedAt !== null || providerThread?.providerSessionId == null) {
        return yield* unavailable();
      }
      const runtime = yield* sessions
        .get(providerThread.providerSessionId)
        .pipe(Effect.mapError(unavailable));
      if (Option.isNone(runtime)) {
        return yield* unavailable();
      }
      if (runtime.value.awaitBackgroundTasks === undefined) {
        return yield* new ThreadManagementBackgroundWaitError({
          threadId: input.threadId,
          reason: "unsupported",
        });
      }
      const needsUserAction = input.awaited && input.needsUserAction === true;
      if (needsUserAction && runtime.value.holdsTurnForBackgroundWait === true) {
        return yield* new ThreadManagementBackgroundWaitError({
          threadId: input.threadId,
          reason: "user_action_unsupported",
        });
      }
      const { matched } = yield* runtime.value
        .awaitBackgroundTasks({
          providerThread,
          taskIds: input.taskIds,
          awaited: input.awaited,
          needsUserAction,
        })
        .pipe(
          Effect.timeout("15 seconds"),
          Effect.mapError(
            (cause) =>
              new ThreadManagementBackgroundWaitError({
                threadId: input.threadId,
                reason: "failed",
                cause,
              }),
          ),
        );
      const matchedIds = new Set(matched);
      return { matched, unmatched: input.taskIds.filter((taskId) => !matchedIds.has(taskId)) };
    }).pipe((effect) => threadDispatch.withLock(input.threadId, effect));

  const stopDelegatedTasks: ThreadManagementServiceShape["stopDelegatedTasks"] = (input) =>
    Effect.gen(function* () {
      const visitedThreads = new Set<ThreadId>([input.threadId]);
      const visitedTasks = new Set<string>();
      const unavailableThreads = new Set<ThreadId>();
      const cancelledRuns = new Set<RunId>();
      const failures: Array<
        Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
      > = [];
      const recordFailure = (
        error: Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError,
      ) =>
        Effect.logWarning("Unable to stop a delegated task", { error }).pipe(
          Effect.andThen(Effect.sync(() => failures.push(error))),
        );
      const visitThread: (
        threadId: ThreadId,
      ) => Effect.Effect<
        void,
        Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
      > = (threadId) =>
        Effect.gen(function* () {
          const { subagents } = yield* orchestrator.getThreadRecords(threadId, ["subagents"]);
          const tasksByChildThread = new Map<ThreadId, Array<(typeof subagents)[number]>>();
          for (const task of subagents) {
            if (
              task.origin !== "app_owned" ||
              task.childThreadId !== null ||
              task.remoteChild === undefined ||
              visitedTasks.has(task.id)
            ) {
              continue;
            }
            visitedTasks.add(task.id);
            const commandId = CommandId.make(`${input.commandId}:stop:${task.id}`);
            yield* dispatch(
              task.result === null
                ? {
                    type: "delegated_task.remote.complete",
                    commandId,
                    parentThreadId: input.threadId,
                    taskId: task.id,
                    status: "interrupted",
                    result:
                      input.reason === undefined
                        ? "Stopped with its parent."
                        : `Stopped with its parent: ${input.reason}`,
                  }
                : {
                    type: "delegated_task.remote.stop",
                    commandId,
                    parentThreadId: input.threadId,
                    taskId: task.id,
                  },
            ).pipe(Effect.catch(recordFailure));
          }
          for (const task of subagents) {
            if (
              task.origin !== "app_owned" ||
              task.childThreadId === null ||
              visitedTasks.has(task.id)
            ) {
              continue;
            }
            visitedTasks.add(task.id);
            const tasks = tasksByChildThread.get(task.childThreadId) ?? [];
            tasks.push(task);
            tasksByChildThread.set(task.childThreadId, tasks);
          }
          for (const [childThreadId, tasks] of tasksByChildThread) {
            if (unavailableThreads.has(childThreadId)) continue;
            const failuresBeforeChild = failures.length;
            const shouldVisitChild = !visitedThreads.has(childThreadId);
            visitedThreads.add(childThreadId);
            if (shouldVisitChild) {
              yield* dispatch({
                type: "thread.stop",
                commandId: CommandId.make(`${input.commandId}:stop:${childThreadId}`),
                threadId: childThreadId,
                ...(input.reason === undefined ? {} : { reason: input.reason }),
              }).pipe(Effect.catch(recordFailure));
            }

            const childRecords = yield* orchestrator
              .getThreadRecords(childThreadId, ["runs", "contextTransfers"])
              .pipe(
                Effect.map(Option.some),
                Effect.catch((error) =>
                  (failures.length === failuresBeforeChild
                    ? recordFailure(error)
                    : Effect.void
                  ).pipe(
                    Effect.tap(() => Effect.sync(() => unavailableThreads.add(childThreadId))),
                    Effect.as(Option.none()),
                  ),
                ),
              );
            if (Option.isNone(childRecords)) continue;
            const { runs, contextTransfers } = childRecords.value;
            for (const task of tasks) {
              const boundRun = runs.findLast((run) => run.delegatedTaskId === task.id);
              const spawnTransfer = contextTransfers.find(
                (transfer) =>
                  transfer.type === "subagent_spawn" &&
                  transfer.sourceThreadId === task.threadId &&
                  transfer.targetThreadId === childThreadId,
              );
              const currentChildRunId =
                boundRun?.id ??
                (spawnTransfer === undefined
                  ? runs[0]?.id
                  : (spawnTransfer.targetRunId ?? undefined));
              for (const run of runs) {
                if (
                  run.status !== "queued" ||
                  (run.delegatedTaskId !== task.id && run.id !== currentChildRunId) ||
                  cancelledRuns.has(run.id)
                ) {
                  continue;
                }
                cancelledRuns.add(run.id);
                yield* dispatch({
                  type: "queued-run.cancel",
                  commandId: CommandId.make(`${input.commandId}:cancel:${run.id}`),
                  threadId: childThreadId,
                  runId: run.id,
                }).pipe(Effect.catch(recordFailure));
              }
            }
            if (shouldVisitChild) yield* visitThread(childThreadId);
          }
        });
      yield* visitThread(input.threadId);
      if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
    });

  return ThreadManagementService.of({
    ensureLegacyTranscript,
    dispatch,
    assertProviderInstanceEnabled,
    isProviderInstanceEnabledForProject,
    hasReceipt,
    getTimelinePage: (threadId, options) =>
      ensureProjectionTranscript(threadId).pipe(
        Effect.andThen(orchestrator.getTimelinePage(threadId, options)),
      ),
    searchThread: (input) =>
      ensureProjectionTranscript(input.threadId).pipe(
        Effect.andThen(orchestrator.searchThread(input)),
      ),
    searchThreadStream: (input) =>
      Stream.unwrap(
        ensureProjectionTranscript(input.threadId).pipe(
          Effect.map(() => orchestrator.searchThreadStream(input)),
        ),
      ),
    getMessageCount: (threadId) =>
      ensureProjectionTranscript(threadId).pipe(
        Effect.andThen(orchestrator.getMessageCount(threadId)),
      ),
    getTurnItem: (input) =>
      ensureProjectionTranscript(input.threadId).pipe(
        Effect.andThen(orchestrator.getTurnItem(input)),
        Effect.map((item) => ({ item: item === null ? null : projectTurnItemForDetail(item) })),
      ),
    getThreadRecords: (threadId, fields, filter) =>
      ensureProjectionTranscript(threadId).pipe(
        Effect.andThen(orchestrator.getThreadRecords(threadId, fields, filter)),
      ),
    getThreadProjection,
    getCheckpointContext,
    getThreadSnapshot,
    getThreadSnapshotWindow,
    getProjectThreadRecords,
    getProjectThread,
    getShellSnapshot: orchestrator.getShellSnapshot,
    countThreads: orchestrator.countThreads,
    listActiveShellIndex: orchestrator.listActiveShellIndex,
    getThreadShell: orchestrator.getThreadShell,
    findAppOwnedTaskThreadId: orchestrator.findAppOwnedTaskThreadId,
    awaitActiveSteerDelivery: orchestrator.awaitActiveSteerDelivery,
    listProjectThreads,
    sendToThread,
    submitRunOutput,
    waitForThread,
    settleAfterRun,
    settleThread,
    interruptThread,
    stopWorkflow,
    awaitBackgroundTasks,
    forceStopThread,
    stopDelegatedTasks,
    getThreadEventSequence: orchestrator.getThreadEventSequence,
    recoverDelegatedTask: orchestrator.recoverDelegatedTask,
    delegatedTaskResultPending: orchestrator.delegatedTaskResultPending,
    streamStoredEvents: orchestrator.streamStoredEvents,
    streamStoredEventsFrom: orchestrator.streamStoredEventsFrom,
    streamDomainEvents: orchestrator.streamDomainEvents,
    streamDomainEventsFrom: orchestrator.streamDomainEventsFrom,
  });
});

const layerLegacyV1ThreadImporterNoop = Layer.succeed(
  LegacyV1ThreadImporter.LegacyV1ThreadImporter,
  LegacyV1ThreadImporter.LegacyV1ThreadImporter.of({
    pendingThreadCount: Effect.succeed(0),
    reconcileShells: Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
    ensureTranscript: () => Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
    importPendingTranscripts: Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
  }),
);

type ThreadManagementServiceRequirements =
  | Orchestrator.OrchestratorV2
  | ThreadCommandExecutor.ThreadCommandExecutor
  | ProviderSessionManager.ProviderSessionManagerV2
  | ServerSettings.ServerSettingsService
  | CommandReceiptStore.CommandReceiptStoreV2;

export const layer: Layer.Layer<
  ThreadManagementService,
  never,
  ThreadManagementServiceRequirements
> = Layer.effect(ThreadManagementService, make).pipe(
  Layer.provide(layerLegacyV1ThreadImporterNoop),
);

export const layerWithLegacyImporter: Layer.Layer<
  ThreadManagementService,
  never,
  ThreadManagementServiceRequirements | LegacyV1ThreadImporter.LegacyV1ThreadImporter
> = Layer.effect(ThreadManagementService, make);
