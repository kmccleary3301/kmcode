import * as Schema from "effect/Schema";
import { AbsolutePath, ProviderThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ApprovalRequestId,
  EventId,
  IsoDateTime,
  ProjectId,
  ProviderItemId,
  ThreadId,
  TurnId,
} from "./baseSchemas.ts";
import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ChatAttachment,
} from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  ProviderApprovalDecision,
  ProviderApprovalPolicy,
  ProviderInteractionMode,
  ProviderRequestKind,
  ProviderSandboxMode,
  ProviderUserInputAnswers,
  UserInputAttachments,
  RuntimeMode,
} from "./providerPolicy.ts";
import { ProviderInstanceId, ProviderDriverKind } from "./providerInstance.ts";

import { SignInUrl } from "./providerSetup.ts";

const ProviderSessionStatus = Schema.Literals([
  "connecting",
  "ready",
  "running",
  "error",
  "closed",
]);

export const ProviderSession = Schema.Struct({
  provider: ProviderDriverKind,
  // Optional during the driver/instance migration. Once every producer
  // populates it (post-slice-4), routing flips to instance-id-only and the
  // legacy `provider` field is removed.
  providerInstanceId: Schema.optional(ProviderInstanceId),
  status: ProviderSessionStatus,
  runtimeMode: RuntimeMode,
  cwd: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
  threadId: ThreadId,
  resumeCursor: Schema.optional(Schema.Unknown),
  activeTurnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastError: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderSession = typeof ProviderSession.Type;

export const ProviderSessionStartInput = Schema.Struct({
  threadId: ThreadId,
  provider: Schema.optional(ProviderDriverKind),
  // See ProviderSession for the migration story.
  providerInstanceId: Schema.optional(ProviderInstanceId),
  cwd: Schema.optional(TrimmedNonEmptyString),
  title: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  resumeCursor: Schema.optional(Schema.Unknown),
  approvalPolicy: Schema.optional(ProviderApprovalPolicy),
  sandboxMode: Schema.optional(ProviderSandboxMode),
  runtimeMode: RuntimeMode,
});
export type ProviderSessionStartInput = typeof ProviderSessionStartInput.Type;

export const ProviderNativeSessionStatus = Schema.Literals([
  "complete",
  "interrupted",
  "aborted",
  "error",
  "pending",
  "unknown",
]);
export type ProviderNativeSessionStatus = typeof ProviderNativeSessionStatus.Type;
export const ProviderNativeSessionRuntime = Schema.Literals(["pi", "omp"]);
export type ProviderNativeSessionRuntime = typeof ProviderNativeSessionRuntime.Type;

export const ProviderNativeSessionSummary = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  runtime: ProviderNativeSessionRuntime,
  sessionId: TrimmedNonEmptyString,
  cwd: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  model: Schema.optional(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  status: ProviderNativeSessionStatus,
});
export type ProviderNativeSessionSummary = typeof ProviderNativeSessionSummary.Type;
export const ProviderNativeSessionListRequest = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
});
export type ProviderNativeSessionListRequest = typeof ProviderNativeSessionListRequest.Type;

export const ProviderNativeSessionListResult = Schema.Struct({
  sessions: Schema.Array(ProviderNativeSessionSummary),
});
export type ProviderNativeSessionListResult = typeof ProviderNativeSessionListResult.Type;

export const ProviderNativeSessionOpenInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  sessionId: TrimmedNonEmptyString,
});
export type ProviderNativeSessionOpenInput = typeof ProviderNativeSessionOpenInput.Type;

export const ProviderNativeSessionOpenResult = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});
export type ProviderNativeSessionOpenResult = typeof ProviderNativeSessionOpenResult.Type;

export const ProviderNativeSessionRenameInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  sessionId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type ProviderNativeSessionRenameInput = typeof ProviderNativeSessionRenameInput.Type;

export const ProviderNativeSessionRenameResult = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
});
export type ProviderNativeSessionRenameResult = typeof ProviderNativeSessionRenameResult.Type;

export const ProviderNativeSessionForkInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  sessionId: TrimmedNonEmptyString,
});
export type ProviderNativeSessionForkInput = typeof ProviderNativeSessionForkInput.Type;

export const ProviderNativeSessionForkResult = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  projectId: ProjectId,
  threadId: ThreadId,
});
export type ProviderNativeSessionForkResult = typeof ProviderNativeSessionForkResult.Type;

export const ProviderNativeSessionStopInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  sessionId: TrimmedNonEmptyString,
});
export type ProviderNativeSessionStopInput = typeof ProviderNativeSessionStopInput.Type;

export const ProviderNativeSessionStopResult = Schema.Struct({
  threadId: Schema.optional(ThreadId),
});
export type ProviderNativeSessionStopResult = typeof ProviderNativeSessionStopResult.Type;

export const ProviderNativeSessionArchiveInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  sessionId: TrimmedNonEmptyString,
});
export type ProviderNativeSessionArchiveInput = typeof ProviderNativeSessionArchiveInput.Type;

export const ProviderNativeSessionArchiveResult = Schema.Struct({
  threadId: ThreadId,
});
export type ProviderNativeSessionArchiveResult = typeof ProviderNativeSessionArchiveResult.Type;

export class ProviderNativeSessionError extends Schema.TaggedError<ProviderNativeSessionError>()(
  "ProviderNativeSessionError",
  {
    code: Schema.Literals(["unsupported", "not_found", "invalid", "native"]),
    message: TrimmedNonEmptyString,
  },
) {}

/**
 * Harness-native model role bindings (OMP `modelRoles`). A role maps to a
 * model selector; the harness resolves the role when it needs a model for
 * that job (subagents, commits, plan mode, vision...).
 */
export const ProviderModelRoleId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/),
);
export type ProviderModelRoleId = typeof ProviderModelRoleId.Type;

export const ProviderModelRoleBinding = Schema.Struct({
  role: ProviderModelRoleId,
  /** Built-in harness role (always listed, even when unbound). */
  builtIn: Schema.Boolean,
  /** Raw selector from config, e.g. `openai-codex/gpt-5.4:high`, `@slow`, `a/b, c/d`. */
  selector: Schema.NullOr(TrimmedNonEmptyString),
  /** First concrete `provider/modelId` in the selector; null for aliases or unbound roles. */
  model: Schema.NullOr(TrimmedNonEmptyString),
  /** Thinking suffix of the first selector entry (`high`, `max`, ...). */
  thinkingLevel: Schema.NullOr(TrimmedNonEmptyString),
  /** Target role when the selector is an alias such as `@slow`. */
  aliasOf: Schema.NullOr(ProviderModelRoleId),
});
export type ProviderModelRoleBinding = typeof ProviderModelRoleBinding.Type;

export const ProviderModelUsage = Schema.Struct({
  /** `provider/modelId`, matching the harness model slug. */
  model: TrimmedNonEmptyString,
  usedAt: IsoDateTime,
});
export type ProviderModelUsage = typeof ProviderModelUsage.Type;

export const ProviderModelRolesInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
});
export type ProviderModelRolesInput = typeof ProviderModelRolesInput.Type;

export const ProviderModelRolesResult = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  /** Config file the bindings were read from and are written to. */
  configPath: TrimmedNonEmptyString,
  /** Built-in roles in harness order, then custom roles in config order. */
  roles: Schema.Array(ProviderModelRoleBinding),
  /** Harness-native model usage history, most recent first. */
  recentModels: Schema.Array(ProviderModelUsage),
});
export type ProviderModelRolesResult = typeof ProviderModelRolesResult.Type;

export const ProviderSetModelRoleInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  role: ProviderModelRoleId,
  /** `provider/modelId` to bind, or null to remove the binding. */
  model: Schema.NullOr(TrimmedNonEmptyString),
  thinkingLevel: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderSetModelRoleInput = typeof ProviderSetModelRoleInput.Type;

export class ProviderModelRoleError extends Schema.TaggedError<ProviderModelRoleError>()(
  "ProviderModelRoleError",
  {
    code: Schema.Literals(["unknown", "unsupported", "invalid", "io"]),
    message: TrimmedNonEmptyString,
  },
) {}

export const ProviderSendTurnInput = Schema.Struct({
  threadId: ThreadId,
  /** Internal recovery signal. Allows an empty turn only for adapters that
      explicitly support promptless continuation. */
  continuation: Schema.optional(Schema.Boolean),
  input: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  ),
  attachments: Schema.optional(
    Schema.Array(ChatAttachment).check(
      Schema.makeFilter((attachments) => getProviderAttachmentLimitError(attachments) ?? true),
    ),
  ),
  modelSelection: Schema.optional(ModelSelection),
  interactionMode: Schema.optional(ProviderInteractionMode),
});
export type ProviderSendTurnInput = typeof ProviderSendTurnInput.Type;

export const ProviderTurnStartResult = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  resumeCursor: Schema.optional(Schema.Unknown),
});
export type ProviderTurnStartResult = typeof ProviderTurnStartResult.Type;

export const ProviderInterruptTurnInput = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
});
export type ProviderInterruptTurnInput = typeof ProviderInterruptTurnInput.Type;

export const ProviderStopSessionInput = Schema.Struct({
  threadId: ThreadId,
});
export type ProviderStopSessionInput = typeof ProviderStopSessionInput.Type;

export const ProviderRespondToRequestInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
});
export type ProviderRespondToRequestInput = typeof ProviderRespondToRequestInput.Type;

export const ProviderRespondToUserInputInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  attachmentsByQuestionId: Schema.optional(UserInputAttachments),
});
export type ProviderRespondToUserInputInput = typeof ProviderRespondToUserInputInput.Type;

export const ProviderUploadFeedbackInput = Schema.Struct({
  threadId: ThreadId,
  reason: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderUploadFeedbackInput = typeof ProviderUploadFeedbackInput.Type;

export const ProviderUploadFeedbackResult = Schema.Struct({
  feedbackId: TrimmedNonEmptyString,
});
export type ProviderUploadFeedbackResult = typeof ProviderUploadFeedbackResult.Type;

const ProviderMcpServerName = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

/** Sign in to one MCP server through the live provider thread that reported it. */
export const ProviderMcpSignInStartInput = Schema.Struct({
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
  server: ProviderMcpServerName,
});
export type ProviderMcpSignInStartInput = typeof ProviderMcpSignInStartInput.Type;

export const ProviderMcpSignInStartResult = Schema.Struct({
  /** The page to approve on, or null when the server is already signed in. */
  authorizationUrl: Schema.NullOr(SignInUrl),
  /** The environment's time when it found the server already signed in. */
  signedInAt: Schema.NullOr(IsoDateTime),
});
export type ProviderMcpSignInStartResult = typeof ProviderMcpSignInStartResult.Type;

export const ProviderMcpSignInCompleteInput = Schema.Struct({
  ...ProviderMcpSignInStartInput.fields,
  /** The address the browser was sent to after approval, often a localhost page. */
  callbackUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type ProviderMcpSignInCompleteInput = typeof ProviderMcpSignInCompleteInput.Type;

export const ProviderMcpSignInCompleteResult = Schema.Struct({
  /** The environment's time, so a later notice can offer sign-in again. */
  signedInAt: IsoDateTime,
});
export type ProviderMcpSignInCompleteResult = typeof ProviderMcpSignInCompleteResult.Type;

/** Safe to show in the thread; never carries callback URLs, codes, or tokens. */
export class ProviderMcpSignInError extends Schema.TaggedError<ProviderMcpSignInError>()(
  "ProviderMcpSignInError",
  {
    server: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ProviderUploadFeedbackError extends Schema.TaggedError<ProviderUploadFeedbackError>()(
  "ProviderUploadFeedbackError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to upload feedback for thread ${this.threadId}.`;
  }
}

const ProviderEventKind = Schema.Literals(["session", "notification", "request", "error"]);

export const ProviderEvent = Schema.Struct({
  id: EventId,
  kind: ProviderEventKind,
  provider: ProviderDriverKind,
  // See ProviderSession for the migration story.
  providerInstanceId: Schema.optional(ProviderInstanceId),
  threadId: ThreadId,
  createdAt: IsoDateTime,
  method: TrimmedNonEmptyString,
  message: Schema.optional(TrimmedNonEmptyString),
  turnId: Schema.optional(TurnId),
  itemId: Schema.optional(ProviderItemId),
  requestId: Schema.optional(ApprovalRequestId),
  requestKind: Schema.optional(ProviderRequestKind),
  textDelta: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.Unknown),
});
export type ProviderEvent = typeof ProviderEvent.Type;
