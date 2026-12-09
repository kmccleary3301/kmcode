import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  PullRequestOperationError,
  ThreadId,
  type OrchestrationV2ServerCommand as OrchestrationCommand,
  type OrchestrationProjectShell,
  type PullRequestActionInput,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestStack,
  type PullRequestSummary,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";

import * as GitManager from "../../../git/GitManager.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import {
  type PullRequestTestThread,
  v2PullRequestThread,
} from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as AgentPullRequestsHandlers from "./agentHandlers.ts";
import { AgentPullRequestsToolkit } from "./agentTools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const PR_URL = "https://github.com/acme/app/pull/42";

const testCrypto = Crypto.make({
  randomBytes: (size) => new Uint8Array(size).fill(7),
  digest: (_algorithm, data) => Effect.succeed(data),
});

const invocation = (): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["pull-requests"]),
  issuedAt: 1,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/acme/app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/app.git",
    },
    provider: "github",
    displayName: "acme/app",
    owner: "acme",
    name: "app",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const thread: PullRequestTestThread = {
  id: THREAD_ID,
  projectId: PROJECT_ID,
  title: "Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: "feature",
  worktreePath: "/workspace/project/.worktrees/feature",
  pullRequests: [],
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-20T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  latestUserMessageAt: "2026-08-20T00:00:00.000Z",
};

const branchPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "acme/app",
  number: 42,
  url: PR_URL,
  source: "created",
  linkedAt: "2026-08-10T00:00:00.000Z",
  snapshot: {
    state: "open",
    title: "Fix the bug",
    headBranch: "feature",
    baseBranch: "main",
    isDraft: false,
    updatedAt: null,
    syncedAt: "2026-08-20T00:00:00.000Z",
  },
  stack: null,
};
const linkedThread: PullRequestTestThread = {
  ...thread,
  pullRequests: [branchPullRequest],
};
const detail: PullRequestDetail = {
  provider: "github",
  capabilities: {
    diff: true,
    comment: true,
    actions: ["merge"],
    mergeMethods: ["merge", "squash", "rebase"],
    search: true,
    review: {
      inlineComment: true,
      reply: true,
      resolve: true,
      verdicts: ["comment", "approve", "request-changes"],
    },
    reviewers: { request: true, listCandidates: true },
  },
  viewerPermissions: {
    actions: ["merge"],
    comment: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
    requestReviewers: true,
  },
  projectId: PROJECT_ID,
  projectTitle: "Project",
  workspaceRoot: project.workspaceRoot,
  repository: "acme/app",
  number: 42,
  title: "Fix the bug",
  body: "Description",
  url: PR_URL,
  author: { login: "octocat", name: null, avatarUrl: null },
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  headBranch: "feature",
  headSha: "abcdef123456",
  baseBranch: "main",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-20T00:00:00.000Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [
    { name: "build", status: "failure", description: "Failed", url: null },
    { name: "lint", status: "success", description: "Passed", url: null },
  ],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewer: "octocat",
  behindBy: 2,
  autoMergeEnabled: false,
};

const activity: PullRequestActivity = {
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [
    {
      id: "review-thread-1",
      path: "src/app.ts",
      line: 3,
      side: "right",
      isResolved: false,
      isOutdated: false,
      comments: [],
    },
  ],
  commits: [],
};

interface HarnessOptions {
  readonly project?: OrchestrationProjectShell;
  readonly detail?: PullRequestDetail;
  readonly activity?: PullRequestActivity;
  readonly createdUrl?: string | undefined;
  readonly stack?: PullRequestStack | null;
  readonly thread?: PullRequestTestThread;
  readonly runAction?: (
    input: PullRequestActionInput,
  ) => Effect.Effect<void, PullRequestOperationError>;
  readonly summary?: () => Effect.Effect<PullRequestSummary, PullRequestOperationError>;
}

const makeHarness = Effect.fn("makeAgentPullRequestsToolkitHarness")(function* (
  options: HarnessOptions = {},
) {
  const commands: Array<OrchestrationCommand> = [];
  const actions: Array<PullRequestActionInput> = [];
  let createInput: GitManager.GitCreatePullRequestInput | undefined;
  const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) =>
    Effect.sync(() => {
      commands.push(command);
      return { sequence: 1, storedEvents: [] };
    });
  const dependencies = Layer.mergeAll(
    Layer.mock(ProjectService.ProjectService)({
      getShell: () => Effect.succeed(Option.some(options.project ?? project)),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) =>
        Effect.succeed(id === THREAD_ID ? v2PullRequestThread(options.thread ?? thread) : null),
      dispatch,
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      activity: () => Effect.succeed(options.activity ?? activity),
      stack: () => Effect.succeed(options.stack ?? null),
      runAction: (input) =>
        options.runAction
          ? options.runAction(input)
          : Effect.sync(() => {
              actions.push(input);
            }),
      summary: () =>
        options.summary
          ? options.summary()
          : Effect.succeed({
              provider: "github",
              projectId: PROJECT_ID,
              repository: "acme/app",
              number: 42,
              title: "Fix the bug",
              url: PR_URL,
              state: "merged",
              isDraft: false,
              headBranch: "feature",
              baseBranch: "main",
              updatedAt: "2026-08-20T00:00:00.000Z",
            }),
    }),
    Layer.mock(GitManager.GitManager)({
      pullRequestDetail: () => Effect.succeed(options.detail ?? detail),
      createPullRequest: (input) =>
        Effect.sync(() => {
          createInput = input;
          return {
            status: "created" as const,
            url: options.createdUrl ?? PR_URL,
            baseBranch: input.baseBranch ?? "main",
            headBranch: input.headBranch ?? "feature",
            title: input.title,
            ...(input.labels === undefined ? {} : { labelsAdded: true }),
          };
        }),
    }),
    Layer.mock(TaskFolders.TaskFolders)({
      find: () => Effect.succeed(null),
    }),
    NodeServices.layer,
    Layer.succeed(Crypto.Crypto, testCrypto),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const toolkit = yield* AgentPullRequestsToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(AgentPullRequestsHandlers.agentLayer).pipe(
        Layer.provide(dependencies),
      ),
    ),
  );
  const call = <Name extends keyof typeof AgentPullRequestsToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) =>
          chunk.at(-1)!.result as Tool.Success<(typeof AgentPullRequestsToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation()),
      Effect.provide(dependencies),
    );
  return {
    actions,
    call,
    commands,
    getCreateInput: () => createInput,
  };
});

describe("pull request agent handlers", () => {
  it.effect("returns a compact PR summary unless optional sections are requested", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ thread: linkedThread });
      const result = yield* harness.call("pull_request_read", {});
      expect(result).toMatchObject({
        host: "github.com",
        repository: "acme/app",
        number: 42,
        title: "Fix the bug",
        headSha: "abcdef123456",
        checks: { passed: 1, pending: 0, failed: ["build"] },
        unresolvedThreads: 1,
      });
      expect(result.body).toBeUndefined();
      expect(result.checkRuns).toBeUndefined();
      expect(result.conversation).toBeUndefined();

      const expanded = yield* harness.call("pull_request_read", {
        include: ["body", "checks", "threads"],
      });
      expect(expanded.body).toBe("Description");
      expect(expanded.checkRuns).toHaveLength(2);
      expect(expanded.conversation?.reviewThreads).toHaveLength(1);
    }),
  );

  it.effect("opens a PR from the selected worktree, applies labels, and links it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("pull_request_create", {
        head: "feature",
        title: "Fix the bug",
        body: "Description",
        labels: ["bug"],
      });
      expect(result).toMatchObject({
        host: "github.com",
        repository: "acme/app",
        number: 42,
        created: true,
      });
      expect(harness.getCreateInput()).toMatchObject({
        cwd: thread.worktreePath,
        projectId: PROJECT_ID,
        headBranch: "feature",
        labels: ["bug"],
      });
      expect(harness.commands).toMatchObject([
        { type: "thread.pull-request.link", source: "created", number: 42 },
      ]);
    }),
  );

  it.effect("pins every open stack layer when merging a stack", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        stack: {
          id: "stack-7",
          number: 7,
          url: "https://github.com/acme/app/stack/7",
          base: "main",
          layers: [
            { number: 40, headSha: "111111", headBranch: "base", state: "open" },
            { number: 41, headSha: "222222", headBranch: "middle", state: "open" },
            { number: 42, headSha: "abcdef123456", headBranch: "feature", state: "open" },
          ],
        },
        thread: linkedThread,
      });
      const result = yield* harness.call("pull_request_merge", {
        expectedHeadSha: "abcdef1",
        stack: true,
      });
      expect(result.state).toBe("merged");
      expect(harness.actions).toMatchObject([
        {
          action: "merge",
          expectedHeadSha: "abcdef1",
          stackNumber: 7,
          expectedStackHeads: [
            { number: 40, headSha: "111111" },
            { number: 41, headSha: "222222" },
            { number: 42, headSha: "abcdef123456" },
          ],
        },
      ]);
    }),
  );

  it.effect("a merge whose state cannot be read back is reported as done", () =>
    Effect.gen(function* () {
      const unreadable = new PullRequestOperationError({
        operation: "summary",
        detail: "GitHub returned an unreadable getPullRequestSummary response.",
      });
      const harness = yield* makeHarness({
        thread: linkedThread,
        summary: () => Effect.fail(unreadable),
      });
      const merged = yield* harness.call("pull_request_merge", { expectedHeadSha: "abcdef1" });
      expect(merged).toMatchObject({ number: 42, state: null });
      expect(merged.note).toContain("The host accepted the merge");
      expect(merged.note).toContain(unreadable.message);
      expect(merged.note).toContain("Do not merge again");

      const auto = yield* harness.call("pull_request_merge", {
        expectedHeadSha: "abcdef1",
        auto: true,
      });
      expect(auto.note).toContain("Auto-merge is on");

      const refused = yield* makeHarness({
        thread: linkedThread,
        runAction: () => Effect.fail(unreadable),
        summary: () => Effect.die("a refused merge has nothing to read back"),
      });
      const error = yield* refused
        .call("pull_request_merge", { expectedHeadSha: "abcdef1" })
        .pipe(Effect.flip);
      expect(error._tag).toBe("PullRequestAgentError");
    }),
  );

  it.effect("opens a PR from the one repository inside a non-git project folder", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: {
          ...project,
          repositoryIdentity: null,
          trackedFolders: [{ path: "/workspace/project/site", name: "site", discovered: true }],
        },
      });
      yield* harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." });
      expect(harness.getCreateInput()?.cwd).toBe("/workspace/project/site");
    }),
  );

  it.effect("opens a PR from a project folder that is a repository without a remote", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-root-" });
      yield* fs.makeDirectory(`${root}/.git`);
      const harness = yield* makeHarness({
        thread: { ...thread, worktreePath: null },
        project: {
          ...project,
          workspaceRoot: root,
          repositoryIdentity: null,
          trackedFolders: [{ path: `${root}/site`, name: "site", discovered: true }],
        },
      });
      yield* harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." });
      expect(harness.getCreateInput()?.cwd).toBe(root);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("names the repositories when a non-git project folder holds several", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        project: {
          ...project,
          repositoryIdentity: null,
          trackedFolders: [
            { path: "/workspace/project/site", name: "site", discovered: true },
            { path: "/workspace/project/api", name: "api", discovered: true },
          ],
        },
      });
      const error = yield* Effect.flip(
        harness.call("pull_request_create", { title: "Add tools", body: "Adds tools." }),
      );
      expect(error.message).toContain("(site, api)");
    }),
  );
});
