import {
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  PositiveInt,
  PullRequestCheck,
  PullRequestComment,
  PullRequestInvolvement,
  PullRequestListState,
  PullRequestMergeMethod,
  PullRequestMergeability,
  PullRequestReviewDecision,
  PullRequestReviewThread,
  PullRequestReviewVerdict,
  PullRequestState,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as GitManager from "../../../git/GitManager.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import {
  PullRequestHostRequiredError,
  PullRequestTargetIncompleteError,
  PullRequestThreadNotFoundError,
  PullRequestThreadRequiredError,
  PullRequestUrlInvalidError,
} from "./tools.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Orchestrator.OrchestratorV2,
  ProjectService.ProjectService,
  PullRequestService.PullRequestService,
  Crypto.Crypto,
];
const createDependencies = [
  ...dependencies,
  GitManager.GitManager,
  TaskFolders.TaskFolders,
  FileSystem.FileSystem,
  Path.Path,
];

export const AgentPullRequestTargetInput = Schema.Struct({
  threadId: Schema.optional(ThreadId.annotate({ description: "Default: this thread." })),
  url: Schema.optional(TrimmedNonEmptyString),
  repository: Schema.optional(TrimmedNonEmptyString),
  number: Schema.optional(PositiveInt),
  host: Schema.optional(TrimmedNonEmptyString),
});

export class PullRequestAgentError extends Schema.TaggedError<PullRequestAgentError>()(
  "PullRequestAgentError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export const PullRequestAgentToolError = Schema.Union([
  OrchestratorMcpFailure,
  McpCapabilityUnavailableError,
  PullRequestAgentError,
  PullRequestUrlInvalidError,
  PullRequestTargetIncompleteError,
  PullRequestHostRequiredError,
  PullRequestThreadNotFoundError,
  PullRequestThreadRequiredError,
]);

const identity = {
  host: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  url: Schema.String,
};

const ReadPullRequestTool = Tool.make("pull_request_read", {
  description: "Read a PR summary. `include` adds its body, checks, conversation, or diff.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    include: Schema.optional(
      Schema.Array(Schema.Literals(["body", "checks", "threads", "comments", "diff"])),
    ),
    includeResolved: Schema.optional(Schema.Boolean),
    cursor: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    ...identity,
    title: Schema.String,
    state: PullRequestState,
    isDraft: Schema.Boolean,
    author: Schema.NullOr(Schema.String),
    headBranch: Schema.String,
    baseBranch: Schema.String,
    headSha: Schema.NullOr(Schema.String),
    mergeability: PullRequestMergeability,
    behindBy: Schema.NullOr(Schema.Int),
    autoMergeEnabled: Schema.NullOr(Schema.Boolean),
    checks: Schema.Struct({
      passed: Schema.Int,
      pending: Schema.Int,
      failed: Schema.Array(Schema.String),
    }),
    unresolvedThreads: Schema.Int,
    unresolvedThreadsTruncated: Schema.optional(Schema.Boolean),
    body: Schema.optional(Schema.String),
    checkRuns: Schema.optional(Schema.Array(PullRequestCheck)),
    conversation: Schema.optional(
      Schema.Struct({
        reviewThreads: Schema.optional(Schema.Array(PullRequestReviewThread)),
        comments: Schema.optional(Schema.Array(PullRequestComment)),
        truncated: Schema.Boolean,
        nextCursor: Schema.NullOr(Schema.String),
      }),
    ),
    diff: Schema.optional(
      Schema.Struct({
        patch: Schema.String,
        truncated: Schema.Boolean,
        nextCursor: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read pull request")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const ListPullRequestsTool = Tool.make("pull_request_list", {
  description: "List PRs in this thread's repository, recently updated first.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId.annotate({ description: "Default: this thread." })),
    state: Schema.optional(PullRequestListState),
    involvement: Schema.optional(PullRequestInvolvement),
    query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    pullRequests: Schema.Array(
      Schema.Struct({
        number: Schema.Int,
        title: Schema.String,
        url: Schema.String,
        author: Schema.NullOr(Schema.String),
        headBranch: Schema.String,
        baseBranch: Schema.String,
        state: PullRequestState,
        isDraft: Schema.Boolean,
        reviewDecision: Schema.NullOr(PullRequestReviewDecision),
        checksState: Schema.NullOr(Schema.String),
        updatedAt: Schema.String,
      }),
    ),
    truncated: Schema.Boolean,
  }),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "List pull requests")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const UpdateNames = Schema.Array(TrimmedNonEmptyString).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(25),
);

const CreatePullRequestTool = Tool.make("pull_request_create", {
  description:
    "Push this thread's branch, or `head` when it is checked out in another worktree, then open and link its PR.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId.annotate({ description: "Default: this thread." })),
    head: Schema.optional(TrimmedNonEmptyString),
    title: TrimmedNonEmptyString,
    body: Schema.String,
    base: Schema.optional(TrimmedNonEmptyString),
    draft: Schema.optional(Schema.Boolean),
    labels: Schema.optional(UpdateNames),
  }),
  success: Schema.Struct({
    ...identity,
    headBranch: Schema.String,
    created: Schema.Boolean,
    note: Schema.optional(Schema.String),
  }),
  failure: PullRequestAgentToolError,
  dependencies: createDependencies,
})
  .annotate(Tool.Title, "Create pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const UpdatePullRequestTool = Tool.make("pull_request_update", {
  description: "Edit a PR's title, body, labels, reviewers, state, or draft status.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    title: Schema.optional(TrimmedNonEmptyString),
    body: Schema.optional(Schema.String),
    ready: Schema.optional(Schema.Boolean),
    state: Schema.optional(Schema.Literals(["open", "closed"])),
    addLabels: Schema.optional(UpdateNames),
    removeLabels: Schema.optional(UpdateNames),
    requestReviewers: Schema.optional(UpdateNames),
  }),
  success: Schema.Struct(identity),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const RespondToPullRequestTool = Tool.make("pull_request_respond", {
  description: "Reply to or resolve a review thread. Without a thread ID, comment on the PR.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    reviewThreadId: Schema.optional(TrimmedNonEmptyString),
    body: Schema.optional(TrimmedNonEmptyString),
    resolved: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    ...identity,
    replied: Schema.Boolean,
    resolved: Schema.NullOr(Schema.Boolean),
  }),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Respond on pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const ReviewLineComment = Schema.Struct({
  path: TrimmedNonEmptyString,
  line: PositiveInt,
  startLine: Schema.optional(PositiveInt),
  side: Schema.optional(Schema.Literals(["new", "old"])),
  body: TrimmedNonEmptyString,
});
export type ReviewLineComment = typeof ReviewLineComment.Type;

const ReviewPullRequestTool = Tool.make("pull_request_review", {
  description:
    "Submit an approval, request changes, or comment. Approval requires the headSha from pull_request_read.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    verdict: PullRequestReviewVerdict,
    expectedHeadSha: Schema.optional(TrimmedNonEmptyString),
    body: Schema.optional(Schema.String),
    comments: Schema.optional(Schema.Array(ReviewLineComment).check(Schema.isMaxLength(50))),
  }),
  success: Schema.Struct(identity),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Review pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

const MergePullRequestTool = Tool.make("pull_request_merge", {
  description: "Merge a PR. Refuses if its head moved from expectedHeadSha.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    expectedHeadSha: TrimmedNonEmptyString,
    method: Schema.optional(PullRequestMergeMethod),
    auto: Schema.optional(Schema.Boolean),
    stack: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    ...identity,
    state: Schema.NullOr(PullRequestState).annotate({
      description:
        "open while auto-merge or a merge queue waits for checks. null: done, but not read back.",
    }),
    note: Schema.optional(Schema.String),
  }),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Merge pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const CheckLogsTool = Tool.make("ci_logs", {
  description: "Read the tail of a PR's failing check logs, or one named check's log.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    check: Schema.optional(TrimmedNonEmptyString),
    tailLines: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2000 }))),
  }),
  success: Schema.Struct({
    ...identity,
    checks: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        url: Schema.NullOr(Schema.String),
        log: Schema.NullOr(Schema.String),
        truncated: Schema.Boolean,
        detail: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read CI logs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const RerunChecksTool = Tool.make("ci_rerun", {
  description: "Re-run a PR's failing checks, or one named check.",
  parameters: Schema.Struct({
    ...AgentPullRequestTargetInput.fields,
    check: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    ...identity,
    checks: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        rerun: Schema.Boolean,
        detail: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  failure: PullRequestAgentToolError,
  dependencies,
})
  .annotate(Tool.Title, "Re-run CI")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const AgentPullRequestsToolkit = Toolkit.make(
  ReadPullRequestTool,
  ListPullRequestsTool,
  CreatePullRequestTool,
  UpdatePullRequestTool,
  RespondToPullRequestTool,
  ReviewPullRequestTool,
  MergePullRequestTool,
  CheckLogsTool,
  RerunChecksTool,
);
