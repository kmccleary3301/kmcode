import * as Schema from "effect/Schema";
import { IsoDateTime, ProviderThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";
import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ChatAttachment,
} from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode } from "./providerPolicy.ts";
import { SignInUrl } from "./providerSetup.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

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
 * OMP model-role bindings. A role maps to a model selector that the harness
 * resolves for tasks such as planning, vision, or commits.
 */
export const ProviderModelRoleId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/),
);
export type ProviderModelRoleId = typeof ProviderModelRoleId.Type;

export const ProviderModelRoleBinding = Schema.Struct({
  role: ProviderModelRoleId,
  builtIn: Schema.Boolean,
  selector: Schema.NullOr(TrimmedNonEmptyString),
  model: Schema.NullOr(TrimmedNonEmptyString),
  thinkingLevel: Schema.NullOr(TrimmedNonEmptyString),
  aliasOf: Schema.NullOr(ProviderModelRoleId),
});
export type ProviderModelRoleBinding = typeof ProviderModelRoleBinding.Type;

export const ProviderModelUsage = Schema.Struct({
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
  configPath: TrimmedNonEmptyString,
  roles: Schema.Array(ProviderModelRoleBinding),
  recentModels: Schema.Array(ProviderModelUsage),
});
export type ProviderModelRolesResult = typeof ProviderModelRolesResult.Type;

export const ProviderSetModelRoleInput = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  role: ProviderModelRoleId,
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
  /** Internal recovery: permits empty turns only for adapters supporting promptless continuation. */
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

export const ProviderUploadFeedbackInput = Schema.Struct({
  threadId: ThreadId,
  reason: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderUploadFeedbackInput = typeof ProviderUploadFeedbackInput.Type;

export const ProviderUploadFeedbackResult = Schema.Struct({
  feedbackId: TrimmedNonEmptyString,
});
export type ProviderUploadFeedbackResult = typeof ProviderUploadFeedbackResult.Type;

const McpServerName = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

/** One of an agent's MCP servers, in the thread whose session asked for a sign-in. */
export const ProviderMcpSignInStartInput = Schema.Struct({
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
  server: McpServerName,
});
export type ProviderMcpSignInStartInput = typeof ProviderMcpSignInStartInput.Type;

export const ProviderMcpSignInStartResult = Schema.Struct({
  /** The page to approve the sign-in on; null when the server needs none any more. */
  authorizationUrl: Schema.NullOr(SignInUrl),
  /** The environment's time when it found the server already signed in. */
  signedInAt: Schema.NullOr(IsoDateTime),
});
export type ProviderMcpSignInStartResult = typeof ProviderMcpSignInStartResult.Type;

export const ProviderMcpSignInCompleteInput = Schema.Struct({
  ...ProviderMcpSignInStartInput.fields,
  /** The address the browser was sent to after approving, usually a localhost page. */
  callbackUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type ProviderMcpSignInCompleteInput = typeof ProviderMcpSignInCompleteInput.Type;

export const ProviderMcpSignInCompleteResult = Schema.Struct({
  /** The environment's time, so a later notice that needs a sign-in again offers one. */
  signedInAt: IsoDateTime,
});
export type ProviderMcpSignInCompleteResult = typeof ProviderMcpSignInCompleteResult.Type;

/** Safe to show: never carries the callback URL, codes or tokens. */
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

// ── Labs MCP gateway: sign-ins T3 holds for the environment's servers ──

/**
 * Why the gateway can't serve a server. `turned-off`: switched off in settings, which still
 * lists it so a sign-in it holds can be signed out; `labs-off`: the MCP gateway Labs setting is off;
 * `runs-locally`: a command server, which agents start themselves; `insecure-address`: plain
 * HTTP to another machine, where T3 won't send a credential.
 */
export const McpGatewayUnavailableReason = Schema.Literals([
  "turned-off",
  "labs-off",
  "runs-locally",
  "insecure-address",
]);
export type McpGatewayUnavailableReason = typeof McpGatewayUnavailableReason.Type;

/** One configured server as the gateway sees it. Never carries a secret, token or header. */
export const McpGatewayServer = Schema.Struct({
  name: McpServerName,
  /** Its URL or command line, never a secret. */
  summary: Schema.String,
  /** Absent when agents reach it through the gateway once T3 signs it in. */
  unavailable: Schema.optionalKey(McpGatewayUnavailableReason),
  /** Its icon as a small data URL: the one it advertises, else its site's favicon. */
  icon: Schema.optionalKey(Schema.String),
  /**
   * T3's own sign-in: `no-sign-in` when the server answers but offers no OAuth sign-in (or runs as
   * a command), `unreachable` when nothing answered to tell.
   */
  signIn: Schema.Literals(["signed-in", "signed-out", "no-sign-in", "unreachable"]),
});
export type McpGatewayServer = typeof McpGatewayServer.Type;

export const McpGatewayServers = Schema.Struct({
  /** The MCP gateway Labs setting. */
  enabled: Schema.Boolean,
  servers: Schema.Array(McpGatewayServer),
});
export type McpGatewayServers = typeof McpGatewayServers.Type;

/** Each configured server's icon by name, for its tools in a transcript. */
export const McpServerIcons = Schema.Struct({
  icons: Schema.Record(McpServerName, Schema.String),
});
export type McpServerIcons = typeof McpServerIcons.Type;

export const McpGatewayServerInput = Schema.Struct({ server: McpServerName });
export type McpGatewayServerInput = typeof McpGatewayServerInput.Type;

export const McpGatewaySignOutInput = Schema.Struct({
  server: McpServerName,
  /** When removing a config, keep grants shared with other configs. Null means the environment. */
  removingFrom: Schema.optionalKey(Schema.NullOr(ProjectId)),
});
export type McpGatewaySignOutInput = typeof McpGatewaySignOutInput.Type;

export const McpGatewaySignInStartResult = Schema.Struct({ authorizationUrl: SignInUrl });
export type McpGatewaySignInStartResult = typeof McpGatewaySignInStartResult.Type;

export const McpGatewaySignInCompleteInput = Schema.Struct({
  server: McpServerName,
  /** The address the browser was sent to after approving, usually a localhost page. */
  callbackUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type McpGatewaySignInCompleteInput = typeof McpGatewaySignInCompleteInput.Type;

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
