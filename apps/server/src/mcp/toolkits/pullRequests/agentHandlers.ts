import {
  CommandId,
  NonNegativeInt,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestRef,
  type PullRequestReviewCommentDraft,
  type PullRequestReviewThread,
  type ThreadId,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GitManager from "../../../git/GitManager.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  AgentPullRequestTargetInput,
  AgentPullRequestsToolkit,
  PullRequestAgentError,
  type ReviewLineComment,
} from "./agentTools.ts";
import { PullRequestThreadNotFoundError, PullRequestThreadRequiredError } from "./tools.ts";
import { resolvePullRequestTarget as resolveTarget } from "./target.ts";
import { reviewPositionInPatch } from "./reviewPosition.ts";

const MAX_CONVERSATION_CHARS = 32_000;
const THREAD_COMMENT_PAGES = 4;
const REVIEW_DIFF_PAGES = 10;

const ReadCursor = Schema.Union([
  Schema.Struct({ diff: Schema.String }),
  Schema.Struct({
    threads: Schema.NullOr(NonNegativeInt),
    comments: Schema.NullOr(NonNegativeInt),
    includeResolved: Schema.Boolean,
  }),
]);
type ReadCursor = typeof ReadCursor.Type;
const ReadCursorJson = Schema.fromJsonString(ReadCursor);
const encodeReadCursor = Schema.encodeSync(ReadCursorJson);
const decodeReadCursor = Schema.decodeUnknownEffect(ReadCursorJson);

type ReadPullRequestOptions = {
  readonly include?: ReadonlyArray<"body" | "checks" | "threads" | "comments" | "diff"> | undefined;
  readonly includeResolved?: boolean | undefined;
  readonly cursor?: string | undefined;
};

const agentFailure = (error: { readonly message: string }) =>
  new PullRequestAgentError({ detail: error.message });

function checksSummary(checks: ReadonlyArray<PullRequestCheck>) {
  let passed = 0;
  let pending = 0;
  const failed: Array<string> = [];
  for (const check of checks) {
    if (check.status === "failure" || check.status === "cancelled") failed.push(check.name);
    else if (check.status === "pending" || check.status === "action-required") pending += 1;
    else passed += 1;
  }
  return { passed, pending, failed };
}

function conversationPage(
  activity: PullRequestActivity,
  start: { readonly threads: number | null; readonly comments: number | null },
  includeResolved: boolean,
) {
  const reviewThreads: Array<PullRequestReviewThread> = [];
  const comments: Array<PullRequestActivity["comments"][number]> = [];
  let size = 0;
  let thread =
    start.threads === null ? null : Math.min(start.threads, activity.reviewThreads.length);
  let comment = start.comments === null ? null : Math.min(start.comments, activity.comments.length);
  const fits = (item: unknown) => {
    const next = size + JSON.stringify(item).length;
    if (next > MAX_CONVERSATION_CHARS && reviewThreads.length + comments.length > 0) return false;
    size = next;
    return true;
  };
  while (thread !== null && thread < activity.reviewThreads.length) {
    const next = activity.reviewThreads[thread]!;
    if (includeResolved || !next.isResolved) {
      if (!fits(next)) break;
      reviewThreads.push(next);
    }
    thread += 1;
  }
  const threadsDone = thread === null || thread === activity.reviewThreads.length;
  if (threadsDone) {
    while (comment !== null && comment < activity.comments.length) {
      const next = activity.comments[comment]!;
      if (!fits(next)) break;
      comments.push(next);
      comment += 1;
    }
  }
  const done = threadsDone && (comment === null || comment === activity.comments.length);
  return {
    reviewThreads,
    comments,
    next: done ? null : { threads: thread, comments: comment, includeResolved },
  };
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const git = yield* GitManager.GitManager;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;

  // A multi-repository project's folder is usually not a repository itself, so the PR opens from
  // the one repository the thread works in there.
  const pullRequestCwd = Effect.fn("PullRequestsToolkit.pullRequestCwd")(function* (
    thread: OrchestrationV2ThreadShell,
    project: OrchestrationProjectShell,
  ) {
    const own = thread.worktreePath ?? project.workspaceRoot;
    if (project.repositoryIdentity != null) return own;
    // A repository with no remote also has no identity; its PR must not go to a nested one.
    const ownIsRepository = yield* fileSystem
      .exists(path.join(own, ".git"))
      .pipe(Effect.orElseSucceed(() => false));
    if (ownIsRepository) return own;
    const taskFolder =
      thread.worktreePath === null
        ? null
        : yield* taskFolders.find(thread.worktreePath).pipe(Effect.mapError(agentFailure));
    const repositories =
      taskFolder !== null
        ? taskFolder.repositories.map((repo) => ({ name: repo.name, path: repo.worktreePath }))
        : (project.trackedFolders ?? []).map((folder) => ({
            name: folder.name,
            path: folder.path,
          }));
    if (repositories.length <= 1) return repositories[0]?.path ?? own;
    return yield* new PullRequestAgentError({
      detail: `This project's folder is not a repository and holds several (${repositories
        .map((folder) => folder.name)
        .join(", ")}), so pull_request_create cannot tell which one to open a PR from.`,
    });
  });

  const commandId = (threadId: ThreadId) =>
    crypto.randomUUIDv4.pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:mcp-pr-create:${threadId}:${uuid}`)),
    );

  const requireProject = Effect.fn("AgentPullRequestsToolkit.requireProject")(function* (
    requested: ThreadId | undefined,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) return yield* new PullRequestThreadRequiredError();
    const thread = yield* engine.getThreadShell(threadId).pipe(Effect.mapError(agentFailure));
    if (thread === null || thread.deletedAt !== null) {
      return yield* new PullRequestThreadNotFoundError({ threadId });
    }
    const project = yield* projects
      .getShell(thread.projectId)
      .pipe(Effect.mapError(agentFailure), Effect.map(Option.getOrUndefined));
    if (project === undefined) {
      return yield* new PullRequestAgentError({
        detail: "The pull request's project was not found.",
      });
    }
    return { thread, project };
  });

  const locate = Effect.fn("AgentPullRequestsToolkit.locate")(function* (
    input: typeof AgentPullRequestTargetInput.Type,
  ) {
    const { thread, project } = yield* requireProject(input.threadId);
    const branchPullRequest =
      thread.branchPullRequest ??
      (thread.branch === null
        ? undefined
        : (thread.pullRequests ?? []).findLast(
            (link) =>
              link.source === "created" &&
              (link.snapshot === null || link.snapshot.headBranch === thread.branch),
          ));
    const projectRepository =
      project.repositoryIdentity?.owner && project.repositoryIdentity.name
        ? `${project.repositoryIdentity.owner}/${project.repositoryIdentity.name}`
        : undefined;
    const defaultBranchPullRequest =
      input.url === undefined && input.repository === undefined && input.number === undefined
        ? branchPullRequest
        : undefined;
    const repository =
      input.repository ??
      defaultBranchPullRequest?.repository ??
      (input.number === undefined ? undefined : projectRepository);
    const number = input.number ?? defaultBranchPullRequest?.number;
    const targetInput =
      input.url !== undefined
        ? input
        : {
            ...input,
            ...(repository === undefined ? {} : { repository }),
            ...(number === undefined ? {} : { number }),
          };
    const target = yield* resolveTarget(targetInput, project);
    const ref: PullRequestRef = {
      projectId: project.id,
      host: target.host,
      repository: target.repository,
      number: target.number,
    };
    return { thread, project, target, ref };
  });

  const identityOf = (target: {
    readonly host: string;
    readonly repository: string;
    readonly number: number;
    readonly url: string;
  }) => ({
    host: target.host,
    repository: target.repository,
    number: target.number,
    url: target.url,
  });

  const linkCreatedPullRequest = Effect.fn("AgentPullRequestsToolkit.linkCreatedPullRequest")(
    function* (
      thread: OrchestrationV2ThreadShell,
      target: {
        readonly host: string;
        readonly repository: string;
        readonly number: number;
        readonly url: string;
      },
    ) {
      if (
        (thread.pullRequests ?? []).some(
          (link) =>
            link.source !== "stack-dismissed" &&
            link.host.toLowerCase() === target.host.toLowerCase() &&
            link.repository.toLowerCase() === target.repository.toLowerCase() &&
            link.number === target.number,
        )
      ) {
        return false;
      }
      return yield* engine
        .dispatch({
          type: "thread.pull-request.link",
          commandId: yield* commandId(thread.id),
          threadId: thread.id,
          host: target.host,
          repository: target.repository,
          number: target.number,
          url: target.url,
          source: "created",
        })
        .pipe(
          Effect.as(false),
          Effect.catch((error) =>
            Effect.logWarning("could not link the created pull request", {
              errorTag: error._tag,
            }).pipe(Effect.as(true)),
          ),
        );
    },
  );

  const expandThreadComments = Effect.fn("AgentPullRequestsToolkit.expandThreadComments")(
    function* (ref: PullRequestRef, thread: PullRequestReviewThread) {
      const { nextCommentsCursor: initialCursor, ...threadFields } = thread;
      let cursor = initialCursor;
      let comments = thread.comments;
      for (let page = 0; cursor !== undefined && page < THREAD_COMMENT_PAGES; page += 1) {
        const next = yield* pullRequests
          .threadComments({ ...ref, threadId: thread.id, cursor })
          .pipe(Effect.mapError(agentFailure));
        comments = [...comments, ...next.comments];
        cursor = next.nextCursor ?? undefined;
      }
      return {
        ...threadFields,
        comments,
        ...(cursor === undefined ? {} : { nextCommentsCursor: cursor }),
      };
    },
  );

  const readSections = Effect.fn("AgentPullRequestsToolkit.readSections")(function* (
    input: ReadPullRequestOptions,
    thread: OrchestrationV2ThreadShell,
    project: OrchestrationProjectShell,
    ref: PullRequestRef,
  ) {
    const cursor =
      input.cursor === undefined
        ? undefined
        : yield* decodeReadCursor(input.cursor).pipe(
            Effect.mapError(
              () => new PullRequestAgentError({ detail: "Invalid pull request read cursor." }),
            ),
          );
    const include = input.include ?? [];
    const wants = (section: "body" | "checks" | "threads" | "comments" | "diff") =>
      cursor === undefined
        ? include.includes(section)
        : "diff" in cursor
          ? section === "diff"
          : section === "threads"
            ? cursor.threads !== null
            : section === "comments"
              ? cursor.comments !== null
              : false;
    const includeResolved =
      cursor !== undefined && !("diff" in cursor)
        ? cursor.includeResolved
        : input.includeResolved === true;
    const detail = yield* git
      .pullRequestDetail({ cwd: thread.worktreePath ?? project.workspaceRoot, reference: ref })
      .pipe(Effect.mapError(agentFailure));
    const [activity, diff] = yield* Effect.all(
      [
        pullRequests.activity(ref).pipe(Effect.mapError(agentFailure)),
        wants("diff")
          ? pullRequests
              .diff({
                ...ref,
                ...(cursor !== undefined && "diff" in cursor ? { cursor: cursor.diff } : {}),
              })
              .pipe(Effect.map(Option.some), Effect.mapError(agentFailure))
          : Effect.succeedNone,
      ],
      { concurrency: "unbounded" },
    );
    const wantsThreads = wants("threads");
    const wantsComments = wants("comments");
    const page =
      wantsThreads || wantsComments
        ? Option.some(
            conversationPage(
              activity,
              cursor !== undefined && !("diff" in cursor)
                ? cursor
                : { threads: wantsThreads ? 0 : null, comments: wantsComments ? 0 : null },
              includeResolved,
            ),
          )
        : Option.none();
    const reviewThreads = Option.isSome(page)
      ? yield* Effect.forEach(page.value.reviewThreads, (item) => expandThreadComments(ref, item), {
          concurrency: 4,
        })
      : [];
    return {
      title: detail.title,
      state: detail.state,
      isDraft: detail.isDraft,
      author: detail.author?.login ?? null,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      headSha: detail.headSha ?? null,
      mergeability: detail.mergeability,
      behindBy: detail.behindBy ?? null,
      autoMergeEnabled: detail.autoMergeEnabled ?? null,
      checks: checksSummary(detail.checks),
      unresolvedThreads: activity.reviewThreads.filter((item) => !item.isResolved).length,
      ...(activity.reviewThreadsTruncated === true ? { unresolvedThreadsTruncated: true } : {}),
      ...(wants("body") ? { body: detail.body } : {}),
      ...(wants("checks") ? { checkRuns: detail.checks } : {}),
      ...(Option.isSome(page)
        ? {
            conversation: {
              ...(wantsThreads ? { reviewThreads } : {}),
              ...(wantsComments ? { comments: page.value.comments } : {}),
              truncated:
                (wantsThreads && activity.reviewThreadsTruncated === true) ||
                (wantsComments && activity.commentsTruncated),
              nextCursor: page.value.next === null ? null : encodeReadCursor(page.value.next),
            },
          }
        : {}),
      ...(Option.isSome(diff)
        ? {
            diff: {
              patch: diff.value.patch,
              truncated: diff.value.truncated,
              nextCursor:
                diff.value.nextCursor === null
                  ? null
                  : encodeReadCursor({ diff: diff.value.nextCursor }),
            },
          }
        : {}),
    };
  });

  const reviewComments = Effect.fn("AgentPullRequestsToolkit.reviewComments")(function* (
    ref: PullRequestRef,
    comments: ReadonlyArray<ReviewLineComment>,
  ) {
    const placed = new Map<ReviewLineComment, PullRequestReviewCommentDraft>();
    const lineShown = new Set<ReviewLineComment>();
    const unplaced = () => comments.filter((comment) => !placed.has(comment));
    let cursor: string | undefined;
    for (let page = 0; page < REVIEW_DIFF_PAGES && unplaced().length > 0; page += 1) {
      const diff = yield* pullRequests
        .diff({ ...ref, ...(cursor === undefined ? {} : { cursor }) })
        .pipe(Effect.mapError(agentFailure));
      for (const comment of unplaced()) {
        const side = comment.side ?? "new";
        const end = reviewPositionInPatch(diff.patch, comment.path, comment.line, side);
        const start =
          comment.startLine === undefined
            ? undefined
            : reviewPositionInPatch(diff.patch, comment.path, comment.startLine, side);
        if (end !== null) lineShown.add(comment);
        if (end === null || start === null) continue;
        placed.set(comment, {
          path: comment.path,
          ...(end.oldPath === undefined ? {} : { oldPath: end.oldPath }),
          position: end.position,
          ...(start === undefined ? {} : { startPosition: start.position }),
          body: comment.body,
        });
      }
      if (diff.nextCursor === null) break;
      cursor = diff.nextCursor;
    }
    const missing = unplaced()[0];
    if (missing !== undefined) {
      const missingLine =
        missing.startLine !== undefined && lineShown.has(missing)
          ? missing.startLine
          : missing.line;
      return yield* new PullRequestAgentError({
        detail: `${missing.path} line ${missingLine} (${missing.side ?? "new"} side) is not in this PR's diff. Comment on a changed line or one shown around it.`,
      });
    }
    return comments.map((comment) => placed.get(comment)!);
  });

  const reviewerNamed = Effect.fn("AgentPullRequestsToolkit.reviewerNamed")(function* (
    ref: PullRequestRef,
    name: string,
  ) {
    const { candidates } = yield* pullRequests
      .reviewerCandidates(ref)
      .pipe(Effect.mapError(agentFailure));
    const wanted = name.toLowerCase();
    const match = candidates.find(
      (candidate) =>
        candidate.login.toLowerCase() === wanted || candidate.id.toLowerCase() === wanted,
    );
    if (match === undefined) {
      return yield* new PullRequestAgentError({
        detail: `No reviewer named ${name} can be requested on this PR.`,
      });
    }
    return { id: match.id, kind: match.kind };
  });

  const stackMergeScope = Effect.fn("AgentPullRequestsToolkit.stackMergeScope")(function* (
    ref: PullRequestRef,
    expectedHeadSha: string,
  ) {
    const stack = yield* pullRequests
      .stack(ref, { bypassCache: true })
      .pipe(Effect.mapError(agentFailure));
    const end = stack?.layers.findIndex((layer) => layer.number === ref.number) ?? -1;
    if (stack === null || end === -1) {
      return yield* new PullRequestAgentError({
        detail: `PR #${ref.number} is not in a stack this host can merge. Merge it without stack.`,
      });
    }
    const expectedStackHeads: Array<{ readonly number: number; readonly headSha: string }> = [];
    for (const layer of stack.layers.slice(0, end + 1)) {
      if (layer.state === "merged") continue;
      const headSha =
        layer.number !== ref.number
          ? layer.headSha
          : layer.headSha !== undefined &&
              (layer.headSha.toLowerCase().startsWith(expectedHeadSha.toLowerCase()) ||
                expectedHeadSha.toLowerCase().startsWith(layer.headSha.toLowerCase()))
            ? layer.headSha
            : expectedHeadSha;
      if (headSha === undefined) {
        return yield* new PullRequestAgentError({
          detail: `The host did not report PR #${layer.number}'s head, so the stack cannot be pinned. Try again.`,
        });
      }
      expectedStackHeads.push({ number: layer.number, headSha });
    }
    return { stackNumber: stack.number, expectedStackHeads };
  });

  const scoped =
    <P, A, E, R>(handle: (input: P) => Effect.Effect<A, E, R>) =>
    (input: P) =>
      McpInvocationContext.requireMcpCapability("pull-requests").pipe(
        Effect.flatMap(() => handle(input)),
      );
  const reads = <P, A, E, R>(handle: (input: P) => Effect.Effect<A, E, R>) =>
    McpToolAccess.reads(scoped(handle));
  const writes = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
    handle: (input: P) => Effect.Effect<A, E, R>,
  ) => McpToolAccess.writesThreads((input: P) => [input.threadId], scoped(handle));

  return {
    pull_request_read: reads((input) =>
      Effect.gen(function* () {
        const { thread, project, target, ref } = yield* locate(input);
        return {
          ...identityOf(target),
          ...(yield* readSections(input, thread, project, ref)),
        };
      }),
    ),
    pull_request_list: reads((input) =>
      Effect.gen(function* () {
        const { project } = yield* requireProject(input.threadId);
        const listed = yield* pullRequests
          .list({
            projectId: project.id,
            state: input.state ?? "open",
            involvement: input.involvement ?? "all",
            limit: input.limit ?? 30,
            ...(input.query === undefined ? {} : { query: input.query }),
          })
          .pipe(Effect.mapError(agentFailure));
        const failure = listed.errors[0];
        if (listed.entries.length === 0 && failure !== undefined) {
          return yield* new PullRequestAgentError({ detail: failure.message });
        }
        return {
          pullRequests: listed.entries.map((entry) => ({
            number: entry.number,
            title: entry.title,
            url: entry.url,
            author: entry.author?.login ?? null,
            headBranch: entry.headBranch,
            baseBranch: entry.baseBranch,
            state: entry.state,
            isDraft: entry.isDraft,
            reviewDecision: entry.reviewDecision ?? null,
            checksState: entry.checksState ?? null,
            updatedAt: entry.updatedAt,
          })),
          truncated: listed.truncated,
        };
      }),
    ),
    pull_request_create: writes((input) =>
      Effect.gen(function* () {
        const { thread, project } = yield* requireProject(input.threadId);
        const cwd = yield* pullRequestCwd(thread, project);
        const created = yield* git
          .createPullRequest({
            cwd,
            projectId: project.id,
            headBranch: input.head,
            title: input.title,
            body: input.body,
            baseBranch: input.base,
            draft: input.draft,
            labels: input.labels,
          })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "GitPullRequestNotOpenedError"
                ? new PullRequestAgentError({ detail: `${error.message} ${error.cause.message}` })
                : agentFailure(error),
            ),
          );
        if (created.url === undefined) {
          return yield* new PullRequestAgentError({
            detail: `The host accepted the PR but does not list it yet. Find it with pull_request_list.${created.notDrafted === undefined ? "" : " It was not made a draft."}`,
          });
        }
        const target = yield* resolveTarget({ url: created.url }, project);
        const linkFailed = yield* linkCreatedPullRequest(thread, target);
        const notes = [
          ...(linkFailed
            ? ["The PR opened, but this thread could not be linked automatically."]
            : []),
          ...(created.labelsAdded === false
            ? ["Its labels could not be added; add them with pull_request_update."]
            : []),
          ...(created.notDrafted === undefined
            ? []
            : [`It is open, and was not made a draft: ${created.notDrafted}`]),
        ];
        return {
          ...identityOf(target),
          headBranch: created.headBranch,
          created: created.status === "created",
          ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
        };
      }),
    ),
    pull_request_update: writes((input) =>
      Effect.gen(function* () {
        if (
          input.title === undefined &&
          input.body === undefined &&
          input.ready === undefined &&
          input.state === undefined &&
          input.addLabels === undefined &&
          input.removeLabels === undefined &&
          input.requestReviewers === undefined
        ) {
          return yield* new PullRequestAgentError({
            detail: "Pass title, body, ready, state, addLabels, removeLabels, or requestReviewers.",
          });
        }
        const { target, ref } = yield* locate(input);
        if (input.title !== undefined || input.body !== undefined) {
          yield* pullRequests
            .update({
              ...ref,
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.body === undefined ? {} : { body: input.body }),
            })
            .pipe(Effect.mapError(agentFailure));
        }
        if (input.addLabels !== undefined) {
          yield* pullRequests
            .setLabels({ ...ref, labels: input.addLabels, applied: true })
            .pipe(Effect.mapError(agentFailure));
        }
        if (input.removeLabels !== undefined) {
          yield* pullRequests
            .setLabels({ ...ref, labels: input.removeLabels, applied: false })
            .pipe(Effect.mapError(agentFailure));
        }
        if (input.requestReviewers !== undefined) {
          const reviewers = yield* Effect.forEach(input.requestReviewers, (name) =>
            reviewerNamed(ref, name),
          );
          yield* pullRequests
            .requestReviewers({ ...ref, reviewers, requested: true })
            .pipe(Effect.mapError(agentFailure));
        }
        if (input.ready !== undefined) {
          yield* pullRequests
            .runAction({ ...ref, action: input.ready ? "ready" : "draft" })
            .pipe(Effect.mapError(agentFailure));
        }
        if (input.state !== undefined) {
          yield* pullRequests
            .runAction({ ...ref, action: input.state === "closed" ? "close" : "reopen" })
            .pipe(Effect.mapError(agentFailure));
        }
        return identityOf(target);
      }),
    ),
    pull_request_respond: writes((input) =>
      Effect.gen(function* () {
        if (
          input.body === undefined &&
          (input.reviewThreadId === undefined || input.resolved === undefined)
        ) {
          return yield* new PullRequestAgentError({
            detail: "Pass body, or reviewThreadId with resolved.",
          });
        }
        if (input.reviewThreadId === undefined && input.resolved !== undefined) {
          return yield* new PullRequestAgentError({ detail: "resolved needs reviewThreadId." });
        }
        const { target, ref } = yield* locate(input);
        if (input.body !== undefined) {
          const reply =
            input.reviewThreadId === undefined
              ? pullRequests.comment({ ...ref, body: input.body })
              : pullRequests.replyToThread({
                  ...ref,
                  threadId: input.reviewThreadId,
                  body: input.body,
                });
          yield* reply.pipe(Effect.mapError(agentFailure));
        }
        if (input.reviewThreadId !== undefined && input.resolved !== undefined) {
          yield* pullRequests
            .setThreadResolution({
              ...ref,
              threadId: input.reviewThreadId,
              resolved: input.resolved,
            })
            .pipe(
              Effect.mapError((error) =>
                input.body === undefined
                  ? agentFailure(error)
                  : new PullRequestAgentError({
                      detail: `The reply was posted, but setting resolved failed: ${error.message} Retry without body.`,
                    }),
              ),
            );
        }
        return {
          ...identityOf(target),
          replied: input.body !== undefined,
          resolved: input.resolved ?? null,
        };
      }),
    ),
    pull_request_review: writes((input) =>
      Effect.gen(function* () {
        if (input.verdict === "approve" && input.expectedHeadSha === undefined) {
          return yield* new PullRequestAgentError({
            detail:
              "Approving needs expectedHeadSha: the headSha pull_request_read reported for the commits you reviewed.",
          });
        }
        const { target, ref } = yield* locate(input);
        const comments = yield* reviewComments(ref, input.comments ?? []);
        yield* pullRequests
          .submitReview({
            ...ref,
            verdict: input.verdict,
            body: input.body ?? "",
            comments,
            ...(input.expectedHeadSha === undefined
              ? {}
              : { expectedHeadSha: input.expectedHeadSha }),
          })
          .pipe(Effect.mapError(agentFailure));
        return identityOf(target);
      }),
    ),
    pull_request_merge: writes((input) =>
      Effect.gen(function* () {
        const { target, ref } = yield* locate(input);
        const stack =
          input.stack === true ? yield* stackMergeScope(ref, input.expectedHeadSha) : {};
        yield* pullRequests
          .runAction({
            ...ref,
            action: input.auto === true ? "enable-auto-merge" : "merge",
            expectedHeadSha: input.expectedHeadSha,
            ...(input.method === undefined ? {} : { mergeMethod: input.method }),
            ...stack,
          })
          .pipe(Effect.mapError(agentFailure));
        // The host has acted by now, so a failed read is not a failed merge: an error here
        // would invite a second merge.
        return yield* pullRequests.summary({ ...ref, allowStale: false }).pipe(
          Effect.match({
            onSuccess: (after) => ({ ...identityOf(target), state: after.state }),
            onFailure: (error) => ({
              ...identityOf(target),
              state: null,
              note: `${input.auto === true ? "Auto-merge is on" : "The host accepted the merge"}, but reading the PR afterwards failed: ${error.message} Do not ${input.auto === true ? "enable it" : "merge"} again. pull_request_read shows its state.`,
            }),
          }),
        );
      }),
    ),
    ci_logs: reads((input) =>
      Effect.gen(function* () {
        const { target, ref } = yield* locate(input);
        const checks = yield* pullRequests
          .checkLogs({
            ...ref,
            tailLines: input.tailLines ?? 200,
            ...(input.check === undefined ? {} : { check: input.check }),
          })
          .pipe(Effect.mapError(agentFailure));
        return { ...identityOf(target), checks };
      }),
    ),
    ci_rerun: writes((input) =>
      Effect.gen(function* () {
        const { target, ref } = yield* locate(input);
        const checks = yield* pullRequests
          .rerunChecks({ ...ref, ...(input.check === undefined ? {} : { check: input.check }) })
          .pipe(Effect.mapError(agentFailure));
        return { ...identityOf(target), checks };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof AgentPullRequestsToolkit.tools>;
});

export const agentLayer = McpToolAccess.toLayer(AgentPullRequestsToolkit, make);
