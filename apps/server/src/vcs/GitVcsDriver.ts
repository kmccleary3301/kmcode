import * as NodeBuffer from "node:buffer";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import {
  GitCommandError,
  VcsProcessExitError,
  VcsProcessSpawnError,
  VcsRepositoryDetectionError,
  type VcsSwitchRefInput,
  type VcsSwitchRefResult,
  type VcsCreateRefInput,
  type VcsCreateRefResult,
  type VcsCreateWorktreeInput,
  type VcsCreateWorktreeResult,
  type ReviewDiffPreviewInput,
  type ReviewDiffPreviewResult,
  type ReviewDiffFileContentsInput,
  type ReviewDiffFileContentsResult,
  type VcsInitInput,
  type VcsListRefsInput,
  type VcsListRefsResult,
  type VcsPullResult,
  type VcsRemoveWorktreeInput,
  type VcsStatusInput,
  type VcsError,
  type VcsStatusResult,
  type WorktreeSubmodules,
} from "@t3tools/contracts";
import {
  makeGitVcsDriverCore,
  PATCH_RENDER_PREFIX_ARGS,
  splitNullSeparatedGitStdoutPaths,
} from "./GitVcsDriverCore.ts";
import * as CheckpointCaptureIndex from "./checkpointCaptureIndex.ts";
import * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

export interface ExecuteGitInput {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowNonZeroExit?: boolean;
  readonly timeoutMs?: number | null;
  readonly maxOutputBytes?: number;
  readonly appendTruncationMarker?: boolean;
  /**
   * With `appendTruncationMarker`, keep invoking the line callbacks after the
   * buffered copy is full. For long-running commands whose output is only
   * consumed through `progress`.
   */
  readonly keepLineCallbacksAfterTruncation?: boolean;
  readonly progress?: ExecuteGitProgress;
  /** Writes .git/config shared by every worktree; coordinate the command across this driver. */
  readonly writesSharedConfig?: boolean;
}

export interface ExecuteGitResult {
  readonly exitCode: ChildProcessSpawner.ExitCode;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export class GitNothingToCommitError extends Schema.TaggedError<GitNothingToCommitError>()(
  "GitNothingToCommitError",
  {
    operation: Schema.String,
    cwd: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Nothing to commit in ${this.operation} (${this.cwd}): ${this.detail}`;
  }
}

export interface GitStatusDetails {
  isRepo: boolean;
  sourceControlProvider?: VcsStatusResult["sourceControlProvider"];
  hasOriginRemote: boolean;
  isDefaultBranch: boolean;
  branch: string | null;
  upstreamRef: string | null;
  hasWorkingTreeChanges: boolean;
  workingTree: VcsStatusResult["workingTree"];
  branchChanges?: VcsStatusResult["branchChanges"];
  hasUpstream: boolean;
  aheadCount: number;
  behindCount: number;
  aheadOfDefaultCount: number;
}

export interface GitLocalStatusOptions {
  /** Skip revision walks and return zero divergence counts for local-only consumers. */
  readonly includeDivergence?: boolean;
  /** Also read the diff panel's Changes totals. Failures leave them out. */
  readonly includeBranchChanges?: boolean;
}

export interface GitRemoteStatusDetails {
  isRepo: boolean;
  defaultBranch: string | null;
  isDefaultBranch: boolean;
  branch: string | null;
  upstreamRef: string | null;
  hasUpstream: boolean;
  aheadCount: number;
  behindCount: number;
  aheadOfDefaultCount: number;
}

export interface GitPreparedCommitContext {
  stagedSummary: string;
  stagedPatch: string;
}

export interface ExecuteGitProgress {
  readonly onStdoutLine?: (line: string) => Effect.Effect<void, never>;
  readonly onStderrLine?: (line: string) => Effect.Effect<void, never>;
  readonly onHookStarted?: (hookName: string) => Effect.Effect<void, never>;
  readonly onHookFinished?: (input: {
    hookName: string;
    exitCode: number | null;
    durationMs: number | null;
  }) => Effect.Effect<void, never>;
}

/**
 * Progress callbacks for `createWorktree`. Git prints `Updating files: 78% (2104/2700)`
 * to stderr during checkout, and `Submodule path 'x': checked out` during
 * submodule init. The tracker uses these to drive the worktree setup card.
 */
export interface CreateWorktreeProgress {
  /**
   * Fires once `git worktree add` has created and registered the directory,
   * before the (possibly long) submodule step. Git refuses an existing path,
   * so a path reported here belongs to this call and is safe to remove on
   * cancel.
   */
  readonly onWorktreeClaimed?: (path: string) => Effect.Effect<void, never>;
  readonly onCheckoutProgress?: (input: {
    percent: number;
    completed: number;
    total: number;
  }) => Effect.Effect<void, never>;
  readonly onSubmodulesStarted?: () => Effect.Effect<void, never>;
  /** Fires when `.gitmodules` exists but the resolved submodule mode is `"none"`. */
  readonly onSubmodulesDisabled?: (input: {
    source: "settings" | "t3.json";
  }) => Effect.Effect<void, never>;
  readonly onSubmoduleLine?: (line: string) => Effect.Effect<void, never>;
  readonly onSubmodulesFinished?: (input: {
    ok: boolean;
    detail: string | null;
  }) => Effect.Effect<void, never>;
}

export interface CreateWorktreeOptions {
  readonly progress?: CreateWorktreeProgress;
  /**
   * The project-over-environment `worktreeSubmodules` setting. Null (or
   * omitted, for callers without settings access) defers to the checkout's
   * own t3.json.
   */
  readonly submodules?: WorktreeSubmodules | null;
  /** The `worktreesDirectory` setting, used when the input has no explicit path. */
  readonly worktreesDirectory?: string;
}

export interface GitCommitProgress {
  readonly onOutputLine?: (input: {
    stream: "stdout" | "stderr";
    text: string;
  }) => Effect.Effect<void, never>;
  readonly onHookStarted?: (hookName: string) => Effect.Effect<void, never>;
  readonly onHookFinished?: (input: {
    hookName: string;
    exitCode: number | null;
    durationMs: number | null;
  }) => Effect.Effect<void, never>;
}

export interface GitCommitOptions {
  readonly timeoutMs?: number;
  readonly progress?: GitCommitProgress;
  /** Stage the current working tree immediately before committing. */
  readonly stage?: {
    readonly filePaths?: readonly string[];
    /** Check whether staging would commit anything before touching the real index. */
    readonly unverified?: boolean;
  };
  /** Fails before committing when the checkout is no longer on this branch. */
  readonly expectedBranch?: string;
}

export interface GitDeleteLocalBranchInput {
  readonly cwd: string;
  readonly refName: string;
  readonly force?: boolean;
}

export interface GitPushResult {
  status: "pushed" | "skipped_up_to_date";
  branch: string;
  upstreamBranch?: string | undefined;
  setUpstream?: boolean | undefined;
}

export interface GitRangeContext {
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
}

export interface GitRenameBranchInput {
  /** Fail on a name collision instead of appending a numeric suffix. */
  exactName?: boolean;
  cwd: string;
  oldBranch: string;
  newBranch: string;
}

export interface GitRenameBranchResult {
  branch: string;
}

export interface GitFetchPullRequestBranchInput {
  cwd: string;
  prNumber: number;
  branch: string;
}

export interface GitFetchPullRequestHeadCommitInput {
  cwd: string;
  prNumber: number;
}

export interface GitResolveCommitInput {
  cwd: string;
  revision: string;
}

export interface GitResolveCommitResult {
  commitSha: string;
}

export interface GitRefreshCheckedOutBranchInput {
  cwd: string;
  targetCommit: string;
  /** Branch the caller expects checked out; another branch switched in meanwhile is left alone. */
  branch?: string | undefined;
  /**
   * Commit the checkout is allowed to be hard-reset away from: the upstream commit read before
   * the fetch. HEAD sitting there means the checkout holds no work of its own.
   */
  resetWhenHeadCommit?: string | null | undefined;
}

export interface GitRefreshCheckedOutBranchResult {
  headCommit: string;
  moved: boolean;
  onTarget: boolean;
}

export interface GitEnsureRemoteInput {
  cwd: string;
  preferredName: string;
  url: string;
}

export interface GitFetchRemoteBranchInput {
  cwd: string;
  remoteName: string;
  remoteBranch: string;
  localBranch: string;
}

export interface GitFetchRemoteTrackingBranchInput {
  cwd: string;
  remoteName: string;
  remoteBranch: string;
}

export interface GitFetchRemoteInput {
  cwd: string;
  remoteName: string;
  refName?: string;
}

export interface GitRemoteExistsInput {
  cwd: string;
  remoteName: string;
}

export interface GitRemoteBranchExistsInput extends GitRemoteExistsInput {
  refName: string;
}

export interface GitResolveRemoteTrackingCommitInput {
  cwd: string;
  refName: string;
  fallbackRemoteName: string;
}

export interface GitResolveRemoteTrackingCommitResult {
  commitSha: string;
  remoteRefName: string;
}

export interface GitSetBranchUpstreamInput {
  cwd: string;
  branch: string;
  remoteName: string;
  remoteBranch: string;
}

export interface GitRemoteStatusOptions {
  readonly refreshUpstream?: boolean;
}

export class GitVcsDriver extends Context.Service<
  GitVcsDriver,
  {
    readonly execute: (input: ExecuteGitInput) => Effect.Effect<ExecuteGitResult, GitCommandError>;
    readonly status: (input: VcsStatusInput) => Effect.Effect<VcsStatusResult, GitCommandError>;
    readonly statusDetails: (cwd: string) => Effect.Effect<GitStatusDetails, GitCommandError>;
    readonly statusDetailsLocal: (
      cwd: string,
      options?: GitLocalStatusOptions,
    ) => Effect.Effect<GitStatusDetails, GitCommandError>;
    readonly statusDetailsRemote: (
      cwd: string,
      options?: GitRemoteStatusOptions,
    ) => Effect.Effect<GitRemoteStatusDetails, GitCommandError>;
    readonly prepareCommitContext: (
      cwd: string,
      filePaths?: readonly string[],
      options?: { readonly includePatch?: boolean },
    ) => Effect.Effect<GitPreparedCommitContext | null, GitCommandError>;
    readonly commit: (
      cwd: string,
      subject: string,
      body: string,
      options?: GitCommitOptions,
    ) => Effect.Effect<
      {
        commitSha: string;
        /** Git recorded the commit, but the real index still holds the pre-commit selection. */
        indexSyncFailed?: boolean;
      },
      GitCommandError | GitNothingToCommitError
    >;
    readonly pushCurrentBranch: (
      cwd: string,
      fallbackBranch: string | null,
      options?: {
        readonly remoteName?: string | null;
        /** Fails before pushing when the checkout is no longer on this branch. */
        readonly expectedBranch?: string;
      },
    ) => Effect.Effect<GitPushResult, GitCommandError>;
    readonly readRangeContext: (
      cwd: string,
      baseRef: string,
    ) => Effect.Effect<GitRangeContext, GitCommandError>;
    readonly getReviewDiffPreview: (
      input: ReviewDiffPreviewInput,
    ) => Effect.Effect<ReviewDiffPreviewResult, GitCommandError>;
    readonly getReviewDiffFileContents: (
      input: ReviewDiffFileContentsInput,
    ) => Effect.Effect<ReviewDiffFileContentsResult, GitCommandError>;
    readonly readConfigValue: (
      cwd: string,
      key: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly listRefs: (
      input: VcsListRefsInput,
    ) => Effect.Effect<VcsListRefsResult, GitCommandError>;
    readonly readRefSnapshot: (cwd: string) => Effect.Effect<string | null, never>;
    readonly pullCurrentBranch: (cwd: string) => Effect.Effect<VcsPullResult, GitCommandError>;
    readonly createWorktree: (
      input: VcsCreateWorktreeInput,
      options?: CreateWorktreeOptions,
    ) => Effect.Effect<VcsCreateWorktreeResult, GitCommandError>;
    /**
     * Checks out a worktree's submodules as worktree creation does, honoring the same setting.
     * Best effort: a failure is logged and leaves them incomplete.
     */
    readonly updateWorktreeSubmodules: (
      worktreePath: string,
      options?: Pick<CreateWorktreeOptions, "progress" | "submodules">,
    ) => Effect.Effect<void>;
    readonly fetchPullRequestBranch: (
      input: GitFetchPullRequestBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    /** Fetches `refs/pull/<n>/head` without writing a branch, for heads that exist nowhere else. */
    readonly fetchPullRequestHeadCommit: (
      input: GitFetchPullRequestHeadCommitInput,
    ) => Effect.Effect<GitResolveCommitResult, GitCommandError>;
    readonly resolveCommit: (
      input: GitResolveCommitInput,
    ) => Effect.Effect<GitResolveCommitResult, GitCommandError>;
    /** Moves the branch checked out in `cwd` onto `targetCommit`, from inside that worktree. */
    readonly refreshCheckedOutBranch: (
      input: GitRefreshCheckedOutBranchInput,
    ) => Effect.Effect<GitRefreshCheckedOutBranchResult, GitCommandError>;
    readonly ensureRemote: (input: GitEnsureRemoteInput) => Effect.Effect<string, GitCommandError>;
    readonly resolvePrimaryRemoteName: (cwd: string) => Effect.Effect<string, GitCommandError>;
    readonly resolveDefaultBranchName: (
      cwd: string,
      remoteName: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly fetchRemote: (input: GitFetchRemoteInput) => Effect.Effect<void, GitCommandError>;
    readonly remoteExists: (input: GitRemoteExistsInput) => Effect.Effect<boolean, GitCommandError>;
    readonly remoteBranchExists: (
      input: GitRemoteBranchExistsInput,
    ) => Effect.Effect<boolean, GitCommandError>;
    readonly resolveRemoteTrackingCommit: (
      input: GitResolveRemoteTrackingCommitInput,
    ) => Effect.Effect<GitResolveRemoteTrackingCommitResult, GitCommandError>;
    readonly fetchRemoteBranch: (
      input: GitFetchRemoteBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly fetchRemoteTrackingBranch: (
      input: GitFetchRemoteTrackingBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly setBranchUpstream: (
      input: GitSetBranchUpstreamInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly removeWorktree: (
      input: VcsRemoveWorktreeInput,
    ) => Effect.Effect<void, GitCommandError>;
    /** Drops worktree admin entries whose directory is already gone (`git worktree prune`). */
    readonly pruneWorktrees: (input: {
      readonly cwd: string;
    }) => Effect.Effect<void, GitCommandError>;
    /**
     * Absolute paths of every live worktree of the repository at `cwd`, the
     * main checkout included. Worktrees whose directory is gone are left out.
     */
    readonly listWorktreePaths: (cwd: string) => Effect.Effect<string[], GitCommandError>;
    readonly deleteLocalBranch: (
      input: GitDeleteLocalBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly renameBranch: (
      input: GitRenameBranchInput,
    ) => Effect.Effect<GitRenameBranchResult, GitCommandError>;
    readonly createBranch: (input: {
      readonly cwd: string;
      readonly branch: string;
      readonly startPoint: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly readCurrentBranch: (cwd: string) => Effect.Effect<string | null, GitCommandError>;
    readonly createRef: (
      input: VcsCreateRefInput & { readonly startPoint?: string },
    ) => Effect.Effect<VcsCreateRefResult, GitCommandError>;
    readonly switchRef: (
      input: VcsSwitchRefInput,
    ) => Effect.Effect<VcsSwitchRefResult, GitCommandError>;
    readonly initRepo: (input: VcsInitInput) => Effect.Effect<void, GitCommandError>;
    readonly listLocalBranchNames: (cwd: string) => Effect.Effect<string[], GitCommandError>;
  }
>()("t3/vcs/GitVcsDriver") {}

const WORKSPACE_FILES_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 64;
const CHECKPOINT_RECOVERY_TIMEOUT = "5 seconds";
// A checkpoint stages every untracked path; beyond these bounds `git add -A` cannot finish
// within its process timeout, so capture pauses for the workspace instead.
const CHECKPOINT_MAX_UNTRACKED_PATHS = 20_000;
const CHECKPOINT_UNTRACKED_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const CHECKPOINT_OVERSIZED_PAUSE_MS = 15 * 60 * 1_000;
const GIT_CHECK_IGNORE_MAX_STDIN_BYTES = 256 * 1024;
const HEAD_MOVES_SCAN_LIMIT = 512;
const HEAD_MARK_TRAILER = "T3-Head-Moved-At";
const HEAD_MARK_TRAILER_PATTERN = new RegExp(`^${HEAD_MARK_TRAILER}: (\\d+) (\\d+)$`, "m");
const WORKSPACE_GIT_HARDENED_CONFIG_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
] as const;

const nowFreshness = Effect.fn("GitVcsDriver.nowFreshness")(function* () {
  const now = yield* DateTime.now;
  return {
    source: "live-local" as const,
    observedAt: now,
    expiresAt: Option.none(),
  };
});

function chunkPathsForGitCheckIgnore(relativePaths: ReadonlyArray<string>): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let chunkBytes = 0;

  for (const relativePath of relativePaths) {
    const relativePathBytes = Buffer.byteLength(relativePath) + 1;
    if (chunk.length > 0 && chunkBytes + relativePathBytes > GIT_CHECK_IGNORE_MAX_STDIN_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }

    chunk.push(relativePath);
    chunkBytes += relativePathBytes;

    if (chunkBytes >= GIT_CHECK_IGNORE_MAX_STDIN_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }
  }

  if (chunk.length > 0) {
    chunks.push(chunk);
  }

  return chunks;
}

function parseGitRemoteVerboseOutput(
  output: string,
): Map<string, { url?: string; pushUrl?: string }> {
  const remotes = new Map<string, { url?: string; pushUrl?: string }>();
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(trimmed);
    if (!match) {
      continue;
    }

    const name = match[1];
    const url = match[2];
    const direction = match[3];
    if (!name || !url || !direction) {
      continue;
    }
    const remote = remotes.get(name) ?? {};
    if (direction === "fetch") {
      remote.url = url;
    } else {
      remote.pushUrl = url;
    }
    remotes.set(name, remote);
  }
  return remotes;
}

const gitCommand = (
  process: VcsProcess.VcsProcess["Service"],
  operation: string,
  cwd: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly stdin?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly allowNonZeroExit?: boolean;
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly outputMode?: VcsProcess.VcsProcessInput["outputMode"];
    readonly appendTruncationMarker?: boolean;
  },
) =>
  process.run({
    operation,
    command: "git",
    args: ["-C", cwd, ...args],
    cwd,
    spawnCwd: globalThis.process.cwd(),
    ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}),
    ...(options?.env !== undefined ? { env: options.env } : {}),
    ...(options?.allowNonZeroExit !== undefined
      ? { allowNonZeroExit: options.allowNonZeroExit }
      : {}),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    ...(options?.outputMode !== undefined ? { outputMode: options.outputMode } : {}),
    ...(options?.appendTruncationMarker !== undefined
      ? { appendTruncationMarker: options.appendTruncationMarker }
      : {}),
  });

const isMissingExecutable = (error: unknown): boolean => {
  if (!Schema.is(VcsProcessSpawnError)(error)) return false;
  const cause = error.cause;
  return (
    PlatformError.isPlatformError(cause) &&
    cause.reason._tag === "NotFound" &&
    cause.reason.module === "ChildProcess"
  );
};

export const makeVcsDriverShape = Effect.fn("makeGitVcsDriverShape")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const crypto = yield* Crypto.Crypto;
  const capabilities = {
    kind: "git" as const,
    supportsWorktrees: true,
    supportsBookmarks: false,
    supportsAtomicSnapshot: false,
    supportsPushDefaultRemote: true,
    ignoreClassifier: "native" as const,
  };

  const isInsideWorkTree: VcsDriver.VcsDriver["Service"]["isInsideWorkTree"] = (cwd) =>
    gitCommand(
      vcsProcess,
      "GitVcsDriver.isInsideWorkTree",
      cwd,
      ["rev-parse", "--is-inside-work-tree"],
      {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
        maxOutputBytes: 4_096,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0 && result.stdout.trim() === "true"));

  const execute: VcsDriver.VcsDriver["Service"]["execute"] = (input) =>
    gitCommand(vcsProcess, input.operation, input.cwd, input.args, {
      ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.allowNonZeroExit !== undefined ? { allowNonZeroExit: input.allowNonZeroExit } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
      ...(input.outputMode !== undefined ? { outputMode: input.outputMode } : {}),
      ...(input.appendTruncationMarker !== undefined
        ? { appendTruncationMarker: input.appendTruncationMarker }
        : {}),
    });

  const detectRepository: VcsDriver.VcsDriver["Service"]["detectRepository"] = Effect.fn(
    "detectRepository",
  )(function* (cwd) {
    const result = yield* gitCommand(
      vcsProcess,
      "GitVcsDriver.detectRepository",
      cwd,
      ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-common-dir"],
      {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
        maxOutputBytes: 16_384,
      },
    ).pipe(Effect.catchIf(isMissingExecutable, () => Effect.succeed(null)));
    if (result === null || result.exitCode !== 0) return null;
    const lines = result.stdout.replace(/\r?\n$/u, "").split(/\r?\n/u);
    if (lines[0]?.trim() !== "true") {
      const gitDir = yield* gitCommand(vcsProcess, "GitVcsDriver.detectRepository", cwd, [
        "rev-parse",
        "--absolute-git-dir",
      ]);
      const metadata = gitDir.stdout.replace(/\r?\n$/u, "");
      const metadataReal = yield* fileSystem
        .realPath(metadata)
        .pipe(Effect.orElseSucceed(() => metadata));
      const cwdReal = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
      const relative = path.relative(metadataReal, cwdReal);
      if (
        relative === "" ||
        (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      ) {
        return null;
      }
      return yield* new VcsRepositoryDetectionError({
        operation: "GitVcsDriver.detectRepository",
        cwd,
        detail:
          "Git reports that this directory is outside its work tree. Check core.worktree and the GIT_WORK_TREE environment variable.",
      });
    }
    // A newline inside a path breaks the line framing; ask for each path on its own.
    if (lines.length !== 3) {
      const root = yield* gitCommand(vcsProcess, "GitVcsDriver.detectRepository", cwd, [
        "rev-parse",
        "--show-toplevel",
      ]);
      const gitCommonDir = yield* gitCommand(vcsProcess, "GitVcsDriver.detectRepository", cwd, [
        "rev-parse",
        "--git-common-dir",
      ]).pipe(Effect.orElseSucceed(() => null));
      return {
        kind: "git" as const,
        rootPath: root.stdout.trim(),
        metadataPath: gitCommonDir?.stdout.trim() || null,
        freshness: yield* nowFreshness(),
      };
    }

    return {
      kind: "git" as const,
      rootPath: lines[1]!.trim(),
      metadataPath: lines[2]!.trim() || null,
      freshness: yield* nowFreshness(),
    };
  });

  const listWorkspaceFiles: VcsDriver.VcsDriver["Service"]["listWorkspaceFiles"] = (cwd) =>
    gitCommand(
      vcsProcess,
      "GitVcsDriver.listWorkspaceFiles",
      cwd,
      [
        ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ],
      {
        allowNonZeroExit: true,
        timeoutMs: 20_000,
        maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
        appendTruncationMarker: true,
      },
    ).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0
          ? Effect.gen(function* () {
              const freshness = yield* nowFreshness();
              return {
                paths: splitNullSeparatedGitStdoutPaths(result),
                truncated: result.stdoutTruncated,
                freshness,
              };
            })
          : Effect.fail(
              new VcsProcessExitError({
                operation: "GitVcsDriver.listWorkspaceFiles",
                command: "git ls-files",
                cwd,
                exitCode: result.exitCode,
                detail: result.stderr.trim() || "git ls-files failed",
              }),
            ),
      ),
    );

  const listRemotes: VcsDriver.VcsDriver["Service"]["listRemotes"] = Effect.fn("listRemotes")(
    function* (cwd) {
      const result = yield* gitCommand(
        vcsProcess,
        "GitVcsDriver.listRemotes",
        cwd,
        ["remote", "-v"],
        {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
          maxOutputBytes: 64 * 1024,
        },
      );

      if (result.exitCode !== 0) {
        return yield* new VcsProcessExitError({
          operation: "GitVcsDriver.listRemotes",
          command: "git remote -v",
          cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "git remote -v failed",
        });
      }

      const parsed = parseGitRemoteVerboseOutput(result.stdout);
      const remotes = Array.from(parsed.entries()).flatMap(([name, remote]) => {
        if (!remote.url) {
          return [];
        }
        return [
          {
            name,
            url: remote.url,
            pushUrl: remote.pushUrl ? Option.some(remote.pushUrl) : Option.none(),
            isPrimary: name === "origin",
          },
        ];
      });

      return {
        remotes,
        freshness: yield* nowFreshness(),
      };
    },
  );

  const filterIgnoredPaths: VcsDriver.VcsDriver["Service"]["filterIgnoredPaths"] = Effect.fn(
    "filterIgnoredPaths",
  )(function* (cwd, relativePaths) {
    if (relativePaths.length === 0) {
      return relativePaths;
    }

    const ignoredPaths = new Set<string>();
    const chunks = chunkPathsForGitCheckIgnore(
      relativePaths.map((relativePath) => `./${relativePath}`),
    );

    for (const chunk of chunks) {
      const result = yield* gitCommand(
        vcsProcess,
        "GitVcsDriver.filterIgnoredPaths",
        cwd,
        [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "check-ignore", "--no-index", "-z", "--stdin"],
        {
          stdin: `${chunk.join("\0")}\0`,
          allowNonZeroExit: true,
          timeoutMs: 20_000,
          maxOutputBytes: WORKSPACE_FILES_MAX_OUTPUT_BYTES,
          appendTruncationMarker: true,
        },
      );

      if (result.exitCode !== 0 && result.exitCode !== 1) {
        return yield* new VcsProcessExitError({
          operation: "GitVcsDriver.filterIgnoredPaths",
          command: "git check-ignore",
          cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "git check-ignore failed",
        });
      }

      for (const ignoredPath of splitNullSeparatedGitStdoutPaths(result)) {
        ignoredPaths.add(ignoredPath.slice(2));
      }
    }

    if (ignoredPaths.size === 0) {
      return relativePaths;
    }

    return relativePaths.filter((relativePath) => !ignoredPaths.has(relativePath));
  });

  const initRepository: VcsDriver.VcsDriver["Service"]["initRepository"] = (input) =>
    gitCommand(vcsProcess, "GitVcsDriver.initRepository", input.cwd, ["init"], {
      timeoutMs: 10_000,
      maxOutputBytes: 64 * 1024,
    }).pipe(Effect.asVoid);

  const resolveHeadCommit = (cwd: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveHeadCommit",
      cwd,
      args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        const commit = result.stdout.trim();
        return commit.length > 0 ? commit : null;
      }),
    );

  const hasHeadCommit = (cwd: string, env?: NodeJS.ProcessEnv) =>
    execute({
      operation: "GitVcsDriver.checkpoints.hasHeadCommit",
      cwd,
      args: ["rev-parse", "--verify", "HEAD"],
      allowNonZeroExit: true,
      ...(env !== undefined ? { env } : {}),
    }).pipe(Effect.map((result) => result.exitCode === 0));

  const resolveCheckpointCommit = (cwd: string, checkpointRef: string) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveCheckpointCommit",
      cwd,
      args: ["rev-parse", "--verify", "--quiet", `${checkpointRef}^{commit}`],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        const commit = result.stdout.trim();
        return commit.length > 0 ? commit : null;
      }),
    );

  const resolveGitCommonDir = (cwd: string) =>
    Effect.gen(function* () {
      const result = yield* execute({
        operation: "GitVcsDriver.checkpoints.resolveGitCommonDir",
        cwd,
        args: ["rev-parse", "--git-common-dir"],
      });
      const gitCommonDir = result.stdout.trim();
      return path.isAbsolute(gitCommonDir) ? gitCommonDir : path.resolve(cwd, gitCommonDir);
    });
  const resolveCaptureRepository = Effect.fn("GitVcsDriver.resolveCaptureRepository")(function* (
    cwd: string,
  ) {
    const result = yield* execute({
      operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
      cwd,
      args: [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
        "--git-path",
        "index",
        "--show-toplevel",
        "--show-prefix",
        "--verify",
        "--quiet",
        "HEAD",
      ],
      allowNonZeroExit: true,
    });
    const headExists = result.exitCode === 0;
    const headChecked = headExists || result.exitCode === 1;
    const lines = result.stdout.split("\n");
    const [gitCommonDir = "", indexPath = "", topLevel = "", prefix = "", head = ""] = lines;
    if (headChecked && lines.length === (headExists ? 6 : 5) && lines.at(-1) === "") {
      return {
        gitCommonDir: gitCommonDir.trim(),
        indexPath: indexPath.trim(),
        topLevel: topLevel.trim(),
        prefix,
        headExists,
        ...(headExists && head.trim().length > 0 ? { head: head.trim() } : {}),
      };
    }
    // Git before 2.31 echoes --path-format, and a path containing a newline spans lines.
    // Separate commands read the paths as before and report a failure the same way.
    const fallbackHead = yield* resolveHeadCommit(cwd);
    return {
      gitCommonDir: yield* resolveGitCommonDir(cwd),
      indexPath: undefined,
      topLevel: undefined,
      prefix: "",
      headExists: headChecked ? headExists : fallbackHead !== null,
      ...(fallbackHead === null ? {} : { head: fallbackHead }),
    };
  });

  const captureIndexes = CheckpointCaptureIndex.make(execute, fileSystem, path);
  // Scratch split-index writes can expire sharedindex files still used by the real index.
  const captureIndexConfig = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "sparse.expectFilesOutsideOfPatterns=false",
    "-c",
    "core.splitIndex=false",
    "-c",
    "splitIndex.sharedIndexExpire=never",
    // ignorestat marks entries update-index or add writes assume-unchanged, so a kept index
    // would hide later edits of them from add -A.
    "-c",
    "core.ignorestat=false",
  ] as const;

  const readCaptureConfig = (cwd: string) =>
    execute({
      operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
      cwd,
      args: [
        "config",
        "--null",
        "--get-regexp",
        "^(core\\.(sparsecheckout|autocrlf|eol|filemode|symlinks|ignorecase|precomposeunicode|checkstat|trustctime|ignorestat|attributesfile|checkroundtripencoding)|filter\\..*)$",
      ],
      allowNonZeroExit: true,
    });

  // The working-tree root is never ignored. Probe a subdirectory without the trailing slash
  // Git adds to ".", which a blank or whitespace-only ignore line matches as an empty pattern.
  const isWorkspaceIgnored = Effect.fnUntraced(function* (cwd: string, prefix: string) {
    return (
      prefix !== "" &&
      (yield* filterIgnoredPaths(cwd, [`../${prefix.slice(0, -1).split("/").at(-1)}`])).length === 0
    );
  });

  // Git renames loose objects and refs into place without fsync by default, so
  // an unclean restart can leave 0-byte files under refs/t3/** that break every
  // later fetch and push. Checkpoint writes flush before they are published;
  // macOS defaults to writeout-only, which does not reach the disk either.
  const durableWrite = [
    "-c",
    "core.fsync=objects,reference",
    "-c",
    "core.fsyncMethod=fsync",
  ] as const;
  // Nested checkouts have their own checkpoints; exclude them from their parent's snapshot.
  const excludedPathspecs = (excludePaths: ReadonlyArray<string> | undefined) =>
    (excludePaths ?? []).map((relativePath) => `:(exclude,literal)${relativePath}`);

  // Newest first: the commit each HEAD move landed on, when, and Git's reason for it.
  const readHeadMoves = (cwd: string) =>
    execute({
      operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
      cwd,
      args: [
        "-c",
        "log.showSignature=false",
        "log",
        "--walk-reflogs",
        "-n",
        String(HEAD_MOVES_SCAN_LIMIT),
        "--date=unix",
        "--format=%H %gd %gs",
        "HEAD",
        "--",
      ],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) =>
        result.exitCode !== 0
          ? []
          : result.stdout.split("\n").flatMap((line) => {
              const [, to, at, reason] = /^([0-9a-f]+) HEAD@\{(\d+)\} (.*)$/.exec(line) ?? [];
              return to === undefined || at === undefined || reason === undefined
                ? []
                : [{ to, at, reason }];
            }),
      ),
      Effect.orElseSucceed(() => []),
    );

  // A checkpoint after a branch switch has a second parent at the turn's start.
  const resolveTurnStart = (
    input: Pick<VcsDriver.VcsDiffCheckpointsInput, "cwd" | "fromCheckpointRef" | "toCheckpointRef">,
  ) =>
    execute({
      operation: "GitVcsDriver.checkpoints.resolveTurnStart",
      cwd: input.cwd,
      args: [
        "-c",
        "log.showSignature=false",
        "log",
        "--no-walk=unsorted",
        "--format=%H %P",
        `${input.fromCheckpointRef}^{commit}`,
        `${input.toCheckpointRef}^2`,
      ],
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result): string => {
        const [fromLine = "", startLine = ""] = result.stdout.trimEnd().split("\n");
        const [start = "", , startedFrom] = startLine.split(" ");
        return result.exitCode === 0 && startedFrom === fromLine.split(" ")[0]
          ? start
          : input.fromCheckpointRef;
      }),
    );

  // $displaypath is relative to cwd, so "../" marks submodules outside a nested workspace.
  const listSubmodules = Effect.fn("GitVcsDriver.listSubmodules")(function* (cwd: string) {
    const result = yield* execute({
      operation: "GitVcsDriver.checkpoints.listSubmodules",
      cwd,
      args: ["submodule", "foreach", "--quiet", 'printf "%s\\0" "$displaypath"'],
    });
    return result.stdout
      .split("\0")
      .filter((entry) => entry !== "" && !entry.startsWith("../"))
      .map((entry) => path.join(cwd, entry));
  });
  const unflaggedIndexes = new Map<string, string>();
  const hasFlaggedIndexEntries = Effect.fn("GitVcsDriver.hasFlaggedIndexEntries")(function* (
    cwd: string,
  ) {
    const indexStat = yield* fileSystem.stat(path.join(cwd, ".git", "index")).pipe(
      Effect.map((info) =>
        Option.isSome(info.mtime) ? `${info.mtime.value.getTime()}:${info.size}` : null,
      ),
      Effect.orElseSucceed(() => null),
    );
    if (indexStat !== null && unflaggedIndexes.get(cwd) === indexStat) return false;
    let flagged = false;
    let recordStart = true;
    yield* vcsProcess.run({
      operation: "GitVcsDriver.checkpoints.resolveCleanHead",
      command: "git",
      cwd,
      args: ["ls-files", "-v", "-z"],
      maxOutputBytes: 1,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => {
        let start = 0;
        while (start < chunk.length && !flagged) {
          if (recordStart) {
            const tag = chunk[start]!;
            flagged = (tag >= 97 && tag <= 122) || tag === 83;
          }
          const end = chunk.indexOf(0, start);
          recordStart = end !== -1;
          if (!recordStart) break;
          start = end + 1;
        }
      },
    });
    if (flagged) unflaggedIndexes.delete(cwd);
    else if (indexStat !== null) unflaggedIndexes.set(cwd, indexStat);
    return flagged;
  });

  // Workspaces whose checkpoint would stage too much, mapped to when capture may resume.
  const pausedCheckpointWorkspaces = new Map<string, number>();
  const pauseCheckpointCapture = (cwd: string, reason: string) =>
    Effect.gen(function* () {
      pausedCheckpointWorkspaces.set(
        cwd,
        (yield* Clock.currentTimeMillis) + CHECKPOINT_OVERSIZED_PAUSE_MS,
      );
      yield* Effect.logWarning("checkpoint capture paused for an oversized workspace", {
        cwd,
        reason,
        pauseMs: CHECKPOINT_OVERSIZED_PAUSE_MS,
      });
    });

  const checkpoints: VcsDriver.VcsCheckpointOps = {
    captureCheckpoint: Effect.fn("GitVcsDriver.checkpoints.captureCheckpoint")(function* (input) {
      const runCapture = (
        rebuildIndex: boolean,
      ): Effect.Effect<
        "captured" | "skipped",
        VcsError | CheckpointCaptureIndex.StaleCaptureIndex
      > =>
        Effect.gen(function* () {
          const pausedUntil = pausedCheckpointWorkspaces.get(input.cwd);
          if (pausedUntil !== undefined) {
            if ((yield* Clock.currentTimeMillis) < pausedUntil) return "skipped";
            pausedCheckpointWorkspaces.delete(input.cwd);
          }
          const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;
          const indexConfig = [...captureIndexConfig];
          const { gitCommonDir, indexPath, topLevel, prefix, headExists, head } =
            yield* resolveCaptureRepository(input.cwd);
          const headMoves = head === undefined ? [] : yield* readHeadMoves(input.cwd);
          const lastMove = headMoves.at(0);
          const headMark =
            lastMove !== undefined && lastMove.to === head
              ? `${lastMove.at} ${headMoves.filter((move) => move.at === lastMove.at).length}`
              : undefined;
          const indexId = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
          const tempIndexPath = path.join(gitCommonDir, `t3-checkpoint-index-${indexId}`);
          const keptIndexPath = path.join(gitCommonDir, `t3-checkpoint-kept-index-${indexId}`);
          const commitEnv: NodeJS.ProcessEnv = {
            ...process.env,
            GIT_INDEX_FILE: tempIndexPath,
            GIT_AUTHOR_NAME: "KM Code",
            GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
            GIT_COMMITTER_NAME: "KM Code",
            GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
          };

          // Forced process termination can leave Git's private index lock behind.
          const cleanupTempIndex = Effect.forEach(
            [tempIndexPath, `${tempIndexPath}.lock`, keptIndexPath],
            (indexFile) => fileSystem.remove(indexFile, { force: true }).pipe(Effect.ignore),
            { discard: true },
          );

          return yield* Effect.gen(function* () {
            const config = yield* readCaptureConfig(input.cwd);
            const sparseValue = CheckpointCaptureIndex.lastConfigValue(
              config.stdout,
              "core.sparsecheckout",
            );
            let sparseCheckout =
              sparseValue !== undefined && CheckpointCaptureIndex.gitBool(sparseValue);
            if (sparseCheckout) {
              const help = yield* execute({
                operation,
                cwd: input.cwd,
                args: ["add", "-h"],
                allowNonZeroExit: true,
              });
              sparseCheckout = /--(?:\[no-\])?sparse\b/.test(`${help.stdout}${help.stderr}`);
            }
            const workspaceIgnored = yield* isWorkspaceIgnored(input.cwd, prefix);
            const captureIndex =
              head === undefined || topLevel === undefined || sparseCheckout || workspaceIgnored
                ? undefined
                : {
                    location: captureIndexes.locate({
                      gitCommonDir,
                      checkpointRef: input.checkpointRef,
                      cwd: input.cwd,
                    }),
                    fingerprint: yield* captureIndexes.fingerprint({
                      cwd: input.cwd,
                      config: `${config.exitCode}\0${config.stdout}`,
                      gitCommonDir,
                      topLevel,
                      prefix,
                      hostEnv: process.env,
                    }),
                  };
            const previousTree =
              captureIndex === undefined || rebuildIndex
                ? undefined
                : yield* captureIndexes.claim({
                    ...captureIndex,
                    topLevel: topLevel!,
                    prefix,
                    excludePaths: input.excludePaths ?? [],
                    head: head!,
                    indexFile: tempIndexPath,
                    env: commitEnv,
                    indexConfig,
                  });
            if (headExists && previousTree === undefined) {
              const reusedIndex = yield* Effect.gen(function* () {
                const userIndexPath =
                  indexPath ??
                  (yield* execute({
                    operation,
                    cwd: input.cwd,
                    args: ["rev-parse", "--path-format=absolute", "--git-path", "index"],
                  })).stdout.trim();
                const { mtime } = yield* fileSystem.stat(userIndexPath);
                if (Option.isNone(mtime)) return false;
                // Stay below the source timestamp even if Date rounded up, preserving Git's racy check.
                const indexTime = Math.floor((mtime.value.getTime() - 1) / 1000);
                if (indexTime <= 0) return false;
                yield* fileSystem.copyFile(userIndexPath, tempIndexPath);
                // Retain stat data only where the copied index already matches HEAD.
                yield* execute({
                  operation,
                  cwd: input.cwd,
                  args: [...indexConfig, "read-tree", "--reset", "HEAD"],
                  env: commitEnv,
                });
                // read-tree can rewrite the index, so restore its racy timestamp afterward.
                yield* fileSystem.utimes(tempIndexPath, indexTime, indexTime);
                let specialFlags = false;
                let recordStart = true;
                let skipped = false;
                let skippedRecord: Uint8Array[] = [];
                const skippedPaths: string[] = [];
                yield* vcsProcess.run({
                  operation,
                  command: "git",
                  cwd: input.cwd,
                  args: [...indexConfig, "ls-files", "--full-name", "--sparse", "-v", "-z"],
                  env: commitEnv,
                  maxOutputBytes: 4_096,
                  outputMode: "truncate",
                  // Only tags and sparse skip-worktree paths matter; scan NUL-delimited records.
                  onStdoutChunk: (chunk) => {
                    let start = 0;
                    while (start < chunk.length) {
                      const end = chunk.indexOf(0, start);
                      if (recordStart) {
                        const tag = chunk[start]!;
                        skipped = tag === 83;
                        if ((tag >= 97 && tag <= 122) || (!sparseCheckout && tag === 83)) {
                          specialFlags = true;
                        }
                      }
                      if (skipped && sparseCheckout) {
                        skippedRecord.push(
                          Buffer.from(chunk.subarray(start, end === -1 ? undefined : end)),
                        );
                        if (end !== -1) {
                          const record = Buffer.concat(skippedRecord);
                          if (record.at(-1) !== 47) {
                            const name = record.subarray(2);
                            if (!NodeBuffer.isUtf8(name)) specialFlags = true;
                            else skippedPaths.push(name.toString("utf8"));
                          }
                          skippedRecord = [];
                        }
                      }
                      recordStart = end !== -1;
                      if (!recordStart) break;
                      start = end + 1;
                    }
                  },
                });
                if (skippedPaths.length > 0 && !specialFlags) {
                  const selected = yield* execute({
                    operation,
                    cwd: input.cwd,
                    args: [...indexConfig, "sparse-checkout", "check-rules", "-z"],
                    stdin: skippedPaths.join("\0") + "\0",
                    env: commitEnv,
                    maxOutputBytes: 1,
                    outputMode: "truncate",
                  });
                  // Any selected skipped file has a manual flag, not a sparse exclusion.
                  specialFlags = selected.stdout.length > 0 || selected.stdoutTruncated;
                }
                // Sparse Git clears skip-worktree for present files. Manual flags still need a reset.
                return !specialFlags;
              }).pipe(Effect.orElseSucceed(() => false));
              if (!reusedIndex) {
                if (sparseCheckout) {
                  const cone = yield* execute({
                    operation,
                    cwd: input.cwd,
                    args: ["config", "--bool", "core.sparseCheckoutCone"],
                    allowNonZeroExit: true,
                  });
                  // Rebuilding a non-cone index loses exclusions; do not publish false deletions.
                  if (cone.stdout.trim() !== "true") {
                    return yield* new VcsProcessExitError({
                      operation,
                      command: "git read-tree",
                      cwd: input.cwd,
                      exitCode: 1,
                      detail: "Cannot rebuild a checkpoint index for non-cone sparse checkout.",
                    });
                  }
                }
                yield* cleanupTempIndex;
                yield* execute({
                  operation,
                  cwd: input.cwd,
                  // A fresh sparse index represents excluded directories without marking them deleted.
                  args: sparseCheckout
                    ? [...indexConfig, "-c", "index.sparse=true", "read-tree", "--reset", "HEAD"]
                    : ["read-tree", "HEAD"],
                  env: commitEnv,
                });
              }
            }

            // `git add -A` over a huge untracked tree outlives its timeout and strands partially
            // written objects in .git. List what it would stage first; the listing stops at its cap.
            const untracked = yield* execute({
              operation,
              cwd: input.cwd,
              args: ["ls-files", "--others", "--exclude-standard", "-z", "--", "."],
              env: commitEnv,
              maxOutputBytes: CHECKPOINT_UNTRACKED_MAX_OUTPUT_BYTES,
              outputMode: "error",
            }).pipe(
              Effect.map((result) => splitNullSeparatedGitStdoutPaths(result)),
              Effect.catchTags({ VcsProcessOutputLimitError: () => Effect.succeed(null) }),
            );
            if (untracked === null || untracked.length > CHECKPOINT_MAX_UNTRACKED_PATHS) {
              yield* pauseCheckpointCapture(
                input.cwd,
                untracked === null
                  ? `untracked listing exceeded ${CHECKPOINT_UNTRACKED_MAX_OUTPUT_BYTES} bytes`
                  : `${untracked.length} untracked paths`,
              );
              return "skipped";
            }

            const exclusionPathspecs =
              input.excludePaths === undefined || input.excludePaths.length === 0
                ? []
                : excludedPathspecs(yield* filterIgnoredPaths(input.cwd, input.excludePaths));
            const stageFiles = (exclusions: ReadonlyArray<string>) =>
              execute({
                operation,
                cwd: input.cwd,
                // Preserve absent skipped entries, but capture present nonignored files outside the cone.
                args: [
                  ...indexConfig,
                  ...durableWrite,
                  "add",
                  ...(sparseCheckout ? ["--sparse"] : []),
                  "-A",
                  "--",
                  ".",
                  ...exclusionPathspecs,
                  ...exclusions,
                ],
                env: commitEnv,
              });
            yield* stageFiles([]).pipe(
              Effect.catchTags({
                VcsProcessExitError: (error) =>
                  Effect.gen(function* () {
                    // Git cannot stage an embedded repository until it has a commit; the preflight
                    // listing names each as a directory entry.
                    const candidates = untracked.filter((entry) => entry.endsWith("/"));
                    // Refuse excessive recovery work before probing any nested repositories.
                    if (candidates.length > CHECKPOINT_RECOVERY_MAX_CANDIDATES) return yield* error;
                    // Discover each child's repository instead of inheriting the server's Git bindings.
                    const nestedRepoEnv: NodeJS.ProcessEnv = {
                      ...process.env,
                      GIT_DIR: undefined,
                      GIT_WORK_TREE: undefined,
                      GIT_COMMON_DIR: undefined,
                      GIT_INDEX_FILE: undefined,
                      GIT_OBJECT_DIRECTORY: undefined,
                      GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
                    };
                    const exclusions: Array<string> = [];
                    for (const entry of candidates) {
                      const nestedCwd = path.join(input.cwd, entry);
                      if (
                        (yield* fileSystem
                          .exists(path.join(nestedCwd, ".git"))
                          .pipe(Effect.mapError(() => error))) &&
                        !(yield* hasHeadCommit(nestedCwd, nestedRepoEnv))
                      ) {
                        exclusions.push(`:(exclude,literal)${entry}`);
                      }
                    }
                    if (exclusions.length === 0) return yield* error;
                    return yield* stageFiles(exclusions);
                  }).pipe(
                    // One budget covers discovery, queued Git admission, probes, and the staging retry.
                    Effect.timeoutOrElse({
                      duration: CHECKPOINT_RECOVERY_TIMEOUT,
                      orElse: () => Effect.fail(error),
                    }),
                  ),
              }),
            );

            const writeTreeResult = yield* execute({
              operation,
              cwd: input.cwd,
              args: [...indexConfig, ...durableWrite, "write-tree"],
              env: commitEnv,
            });
            const treeOid = writeTreeResult.stdout.trim();
            if (treeOid.length === 0) {
              return yield* new VcsProcessExitError({
                operation,
                command: "git write-tree",
                cwd: input.cwd,
                exitCode: 0,
                detail: "git write-tree returned an empty tree oid.",
              });
            }
            // Git converts a file whose stat is unchanged by the rules it was first hashed under.
            if (
              previousTree !== undefined &&
              (yield* captureIndexes.attributesChanged({
                cwd: input.cwd,
                previousTree,
                tree: treeOid,
                env: commitEnv,
              }))
            ) {
              return yield* new CheckpointCaptureIndex.StaleCaptureIndex();
            }
            // Hard-linked now: the branch-switch start below rewrites the scratch index.
            const keptIndex =
              captureIndex === undefined
                ? false
                : yield* fileSystem.link(tempIndexPath, keptIndexPath).pipe(
                    Effect.as(true),
                    Effect.orElseSucceed(() => false),
                  );

            const turnStart =
              headMark === undefined || input.previousCheckpointRef === undefined
                ? null
                : yield* Effect.gen(function* () {
                    const previous = yield* execute({
                      operation,
                      cwd: input.cwd,
                      args: [
                        "-c",
                        "log.showSignature=false",
                        "log",
                        "--no-walk",
                        "--format=%H %T %ct %P%n%B",
                        `${input.previousCheckpointRef}^{commit}`,
                      ],
                      allowNonZeroExit: true,
                    });
                    if (previous.exitCode !== 0) return null;
                    const [commit = "", tree = "", capturedAt = "", previousHead = ""] =
                      previous.stdout.slice(0, previous.stdout.indexOf("\n")).split(" ");
                    const [, markedAt, markedCount] =
                      HEAD_MARK_TRAILER_PATTERN.exec(previous.stdout) ?? [];
                    if (markedAt === undefined || markedCount === undefined) return null;
                    const oldestMarked = headMoves.findLastIndex((move) => move.at === markedAt);
                    const since =
                      oldestMarked === HEAD_MOVES_SCAN_LIMIT - 1
                        ? -1
                        : oldestMarked - Number(markedCount) + 1;
                    if (headMoves[since]?.to !== previousHead) return null;
                    const switches = headMoves
                      .slice(0, since)
                      .flatMap((move, index) => {
                        const previousMove = headMoves[index + 1];
                        return previousMove === undefined
                          ? []
                          : [{ ...move, from: previousMove.to }];
                      })
                      .filter(
                        (move) =>
                          move.reason.startsWith("checkout: moving from ") && move.from !== move.to,
                      )
                      .toReversed();
                    const landedOn = switches.at(-1)?.to;
                    if (landedOn === undefined) return null;

                    yield* execute({
                      operation,
                      cwd: input.cwd,
                      args: [...indexConfig, "-c", "index.sparse=false", "read-tree", tree],
                      env: commitEnv,
                    });
                    for (const { from, to } of switches) {
                      const changes = yield* execute({
                        operation,
                        cwd: input.cwd,
                        args: [
                          "-c",
                          "core.quotePath=true",
                          "diff-tree",
                          "-r",
                          "--no-renames",
                          from,
                          to,
                        ],
                        maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
                        outputMode: "error",
                      });
                      const entries = changes.stdout
                        .split("\n")
                        .filter(
                          (line) => line !== "" && !/^:(?:160000 |[0-7]{6} 160000 )/.test(line),
                        )
                        .map((line) =>
                          line.replace(
                            /^:[0-7]{6} ([0-7]{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]\t/,
                            "$1 $2\t",
                          ),
                        );
                      if (entries.length === 0) continue;
                      yield* execute({
                        operation,
                        cwd: input.cwd,
                        args: [
                          ...indexConfig,
                          "-c",
                          "index.sparse=false",
                          "update-index",
                          "--index-info",
                        ],
                        stdin: `${entries.join("\n")}\n`,
                        env: commitEnv,
                      });
                    }
                    const startTree = (yield* execute({
                      operation,
                      cwd: input.cwd,
                      args: [...indexConfig, ...durableWrite, "write-tree"],
                      env: commitEnv,
                    })).stdout.trim();
                    if (startTree === "" || startTree === tree) return null;
                    const startCommit = yield* execute({
                      operation,
                      cwd: input.cwd,
                      args: [
                        ...durableWrite,
                        "commit-tree",
                        startTree,
                        "-p",
                        landedOn,
                        "-p",
                        commit,
                        "-m",
                        `t3 checkpoint turn start ref=${input.checkpointRef}`,
                      ],
                      env: { ...commitEnv, GIT_COMMITTER_DATE: `${capturedAt} +0000` },
                    });
                    return startCommit.stdout.trim() || null;
                  }).pipe(
                    Effect.catch((cause) =>
                      Effect.logWarning("checkpoint branch switch turn start failed", {
                        cwd: input.cwd,
                        checkpointRef: input.checkpointRef,
                        cause: String(cause),
                      }).pipe(Effect.as(null)),
                    ),
                  );

            const message = `t3 checkpoint ref=${input.checkpointRef}${
              headMark === undefined ? "" : `\n\n${HEAD_MARK_TRAILER}: ${headMark}`
            }`;
            const commitTreeResult = yield* execute({
              operation,
              cwd: input.cwd,
              args: [
                ...durableWrite,
                "commit-tree",
                treeOid,
                ...(headExists ? ["-p", head ?? "HEAD"] : []),
                ...(turnStart === null ? [] : ["-p", turnStart]),
                "-m",
                message,
              ],
              env: commitEnv,
            });
            const commitOid = commitTreeResult.stdout.trim();
            if (commitOid.length === 0) {
              return yield* new VcsProcessExitError({
                operation,
                command: "git commit-tree",
                cwd: input.cwd,
                exitCode: 0,
                detail: "git commit-tree returned an empty commit oid.",
              });
            }

            yield* execute({
              operation,
              cwd: input.cwd,
              args: [...durableWrite, "update-ref", input.checkpointRef, commitOid],
            });
            if (captureIndex !== undefined && keptIndex) {
              yield* captureIndexes.save({
                ...captureIndex,
                indexFile: keptIndexPath,
                tree: treeOid,
              });
            }
            return "captured" as const;
          }).pipe(
            Effect.tapError((error) =>
              error._tag === "VcsProcessTimeoutError"
                ? pauseCheckpointCapture(input.cwd, "a checkpoint Git command timed out")
                : Effect.void,
            ),
            Effect.ensuring(cleanupTempIndex),
          );
        });
      return yield* runCapture(false).pipe(
        Effect.catchTag("StaleCaptureIndex", () =>
          runCapture(true).pipe(
            Effect.catchTag("StaleCaptureIndex", () =>
              Effect.die("Unexpected StaleCaptureIndex on rebuild"),
            ),
          ),
        ),
      );
    }),

    resolveCleanHead: Effect.fn("GitVcsDriver.checkpoints.resolveCleanHead")(function* (cwd) {
      const status = yield* execute({
        operation: "GitVcsDriver.checkpoints.resolveCleanHead",
        cwd,
        args: [
          "-c",
          "core.fsmonitor=false",
          "status",
          "--porcelain=v2",
          "--branch",
          "--untracked-files=normal",
          "--ignore-submodules=none",
        ],
        env: { GIT_OPTIONAL_LOCKS: "0" },
        maxOutputBytes: 4_096,
        outputMode: "truncate",
      });
      if (status.stdoutTruncated) return null;
      const lines = status.stdout.split("\n").filter((line) => line.length > 0);
      if (lines.some((line) => !line.startsWith("# "))) return null;
      const head = lines.find((line) => line.startsWith("# branch.oid "))?.slice(13);
      if (head === undefined || !/^[0-9a-f]{40,64}$/.test(head)) return null;
      return (yield* hasFlaggedIndexEntries(cwd)) ? null : head;
    }),

    captureHeadCheckpoint: Effect.fn("GitVcsDriver.checkpoints.captureHeadCheckpoint")(
      function* (input) {
        const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;
        const headMoves = yield* readHeadMoves(input.cwd);
        const lastMove = headMoves.at(0);
        const headMark =
          lastMove !== undefined && lastMove.to === input.head
            ? `${lastMove.at} ${headMoves.filter((move) => move.at === lastMove.at).length}`
            : undefined;
        const commit = yield* execute({
          operation,
          cwd: input.cwd,
          args: [
            ...durableWrite,
            "commit-tree",
            `${input.head}^{tree}`,
            "-p",
            input.head,
            "-m",
            `t3 checkpoint ref=${input.checkpointRef}${
              headMark === undefined ? "" : `\n\n${HEAD_MARK_TRAILER}: ${headMark}`
            }`,
          ],
          env: {
            GIT_AUTHOR_NAME: "KM Code",
            GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
            GIT_COMMITTER_NAME: "KM Code",
            GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
            ...(input.seenAt === undefined ? {} : { GIT_COMMITTER_DATE: `@${input.seenAt} +0000` }),
          },
        });
        yield* execute({
          operation,
          cwd: input.cwd,
          args: [...durableWrite, "update-ref", input.checkpointRef, commit.stdout.trim()],
        });
      },
    ),

    hasCheckpointRef: (input) =>
      resolveCheckpointCommit(input.cwd, input.checkpointRef).pipe(
        Effect.map((commit) => commit !== null),
      ),

    copyCheckpointRef: Effect.fn("GitVcsDriver.checkpoints.copyCheckpointRef")(function* (input) {
      const commit = yield* resolveCheckpointCommit(input.cwd, input.fromCheckpointRef);
      if (commit === null || (yield* listSubmodules(input.cwd)).length > 0) return false;
      return yield* execute({
        operation: VcsProcess.CHECKPOINT_CAPTURE_OPERATION,
        cwd: input.cwd,
        // An empty old value creates the ref only if it is absent.
        args: [...durableWrite, "update-ref", input.toCheckpointRef, commit, ""],
      }).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.flatMap(resolveCheckpointCommit(input.cwd, input.toCheckpointRef), (existing) =>
            existing === null ? Effect.fail(error) : Effect.succeed(true),
          ),
        ),
      );
    }),

    copyCheckpointRefIfUnchanged: Effect.fn(
      "GitVcsDriver.checkpoints.copyCheckpointRefIfUnchanged",
    )(function* (input) {
      const operation = VcsProcess.CHECKPOINT_CAPTURE_OPERATION;
      const from = input.fromCheckpointRef;
      // A checkpoint's first parent is the HEAD it was captured on; one without has no kept index.
      const resolved = yield* execute({
        operation,
        cwd: input.cwd,
        args: [
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
          "--show-toplevel",
          "--show-prefix",
          `${from}^{commit}`,
          `${from}^{tree}`,
          `${from}^1`,
        ],
        allowNonZeroExit: true,
      });
      // Git before 2.31 echoes --path-format, and a path containing a newline spans lines.
      const lines = resolved.stdout.split("\n");
      if (resolved.exitCode !== 0 || lines.length !== 7) return false;
      const [gitCommonDir = "", topLevel = "", prefix = "", commit = "", tree = "", head = ""] =
        lines;
      // A capture keeps no index for an ignored folder; one left from before must not be read.
      if (yield* isWorkspaceIgnored(input.cwd, prefix)) return false;
      const unchanged = yield* captureIndexes.unchanged({
        location: captureIndexes.locate({
          gitCommonDir,
          checkpointRef: input.toCheckpointRef,
          cwd: input.cwd,
        }),
        fingerprint: Effect.gen(function* () {
          const config = yield* readCaptureConfig(input.cwd);
          return yield* captureIndexes.fingerprint({
            cwd: input.cwd,
            config: `${config.exitCode}\0${config.stdout}`,
            gitCommonDir,
            topLevel,
            prefix,
            hostEnv: process.env,
          });
        }),
        topLevel,
        prefix,
        excludePaths: input.excludePaths ?? [],
        head,
        tree,
        indexConfig: captureIndexConfig,
      });
      if (!unchanged) return false;
      // Submodules keep the checkpoint under the same ref, so each has to be unchanged as well.
      const hasSubmodules = yield* fileSystem
        .exists(path.join(topLevel, ".gitmodules"))
        .pipe(Effect.orElseSucceed(() => true));
      if (hasSubmodules) {
        for (const cwd of yield* listSubmodules(input.cwd)) {
          const copied = yield* checkpoints.copyCheckpointRefIfUnchanged({
            cwd,
            fromCheckpointRef: from,
            toCheckpointRef: input.toCheckpointRef,
          });
          if (!copied) return false;
        }
      }
      yield* execute({
        operation,
        cwd: input.cwd,
        args: [...durableWrite, "update-ref", input.toCheckpointRef, commit],
      });
      return true;
    }),

    restoreCheckpoint: Effect.fn("GitVcsDriver.checkpoints.restoreCheckpoint")(function* (input) {
      const operation = "GitVcsDriver.checkpoints.restoreCheckpoint";

      let commitOid = yield* resolveCheckpointCommit(input.cwd, input.checkpointRef);

      if (!commitOid && input.fallbackToHead === true) {
        commitOid = yield* resolveHeadCommit(input.cwd);
      }

      if (!commitOid) {
        return false;
      }
      const scope = [".", ...excludedPathspecs(input.excludePaths)];

      const tracked = yield* execute({
        operation,
        cwd: input.cwd,
        args: ["ls-files", "--cached", `--with-tree=${commitOid}`, "-z", "--", ...scope],
      });
      const ignoreCaseConfig =
        tracked.stdout.length > 0
          ? yield* execute({
              operation,
              cwd: input.cwd,
              args: ["config", "--bool", "core.ignorecase"],
              allowNonZeroExit: true,
            })
          : null;
      const ignoreCase = ignoreCaseConfig?.stdout.trim() === "true";
      // An empty index and checkpoint have nothing for git restore's pathspec to match.
      if (tracked.stdout.length > 0) {
        const restoreAll = execute({
          operation,
          cwd: input.cwd,
          args: ["restore", "--source", commitOid, "--worktree", "--staged", "--", ...scope],
        });
        yield* restoreAll;
        // restore writes and removes in one pass in index order, so on a case-insensitive volume
        // removing `components/a` deletes the `Components/a` it just wrote. The index now matches
        // the checkpoint, so a second pass only writes back what is missing.
        if (ignoreCase) {
          const missing = yield* execute({
            operation,
            cwd: input.cwd,
            args: ["ls-files", "--deleted", "-z", "--", ...scope],
            maxOutputBytes: 1,
            outputMode: "truncate",
          });
          if (missing.stdout.length > 0) {
            yield* restoreAll;
          }
        }
      }
      // Restoring away the last tracked file can remove a nested workspace directory.
      yield* fileSystem.makeDirectory(input.cwd, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new VcsProcessExitError({
              operation,
              command: "git restore",
              cwd: input.cwd,
              exitCode: 0,
              detail: `Could not recreate the checkpoint workspace: ${cause.message}`,
            }),
        ),
      );
      const cleaned = yield* execute({
        operation,
        cwd: input.cwd,
        args: ["clean", "-fd", "--", ...scope],
        allowNonZeroExit: true,
      });
      if (cleaned.exitCode !== 0) {
        // Git can remove every child, then fail trying to remove './' itself.
        const emptiedWorkspace =
          cleaned.exitCode === 1 &&
          /^warning: failed to remove \.\/: [^\n]+$/.test(cleaned.stderr.trim()) &&
          (yield* fileSystem.readDirectory(input.cwd).pipe(
            Effect.map((entries) => entries.length === 0),
            Effect.orElseSucceed(() => false),
          ));
        if (!emptiedWorkspace)
          return yield* new VcsProcessExitError({
            operation,
            command: "git clean",
            cwd: input.cwd,
            exitCode: cleaned.exitCode,
            detail: cleaned.stderr.trim() || "Could not clean the checkpoint workspace.",
          });
      }

      const headExists = yield* hasHeadCommit(input.cwd);
      if (headExists) {
        yield* execute({
          operation,
          cwd: input.cwd,
          args: ["reset", "--quiet", "--", ...scope],
        });
      }

      return true;
    }),

    diffCheckpoints: Effect.fn("GitVcsDriver.checkpoints.diffCheckpoints")(function* (input) {
      const operation = "GitVcsDriver.checkpoints.diffCheckpoints";
      yield* Effect.annotateCurrentSpan({
        "checkpoint.cwd": input.cwd,
        "checkpoint.from_ref": input.fromCheckpointRef,
        "checkpoint.to_ref": input.toCheckpointRef,
        "checkpoint.ignore_whitespace": input.ignoreWhitespace,
        "checkpoint.format": input.format ?? "patch",
        "checkpoint.fallback_from_to_head": input.fallbackFromToHead,
      });
      const diffExclusions = excludedPathspecs(input.excludePaths);
      if (input.filePaths !== undefined && input.filePaths.length === 0) return "";

      let fromRevision = yield* resolveTurnStart(input);
      if (input.fallbackFromToHead === true) {
        const resolvedFromCommit = yield* resolveCheckpointCommit(
          input.cwd,
          input.fromCheckpointRef,
        );
        if (!resolvedFromCommit) {
          const headCommit = yield* resolveHeadCommit(input.cwd);
          if (!headCommit) {
            return yield* new VcsProcessExitError({
              operation,
              command: "git diff",
              cwd: input.cwd,
              exitCode: 1,
              detail: "Checkpoint ref is unavailable for diff operation.",
            });
          }
          fromRevision = headCommit;
        }
      }

      const result = yield* execute({
        operation,
        cwd: input.cwd,
        args: [
          "diff",
          ...(input.format === "numstat" ? ["--numstat", "-z"] : ["--patch"]),
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          ...PATCH_RENDER_PREFIX_ARGS,
          ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
          `${fromRevision}^{commit}`,
          `${input.toCheckpointRef}^{commit}`,
          ...(input.filePaths
            ? ["--", ...input.filePaths.map((file) => `:(top,literal)${file}`), ...diffExclusions]
            : diffExclusions.length > 0
              ? ["--", ":(top)", ...diffExclusions]
              : []),
        ],
        allowNonZeroExit: true,
        maxOutputBytes: input.maxOutputBytes ?? VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
        outputMode: input.format === "numstat" ? "error" : "truncate",
      });

      if (result.exitCode !== 0) {
        return yield* new VcsProcessExitError({
          operation,
          command: "git diff",
          cwd: input.cwd,
          exitCode: result.exitCode,
          detail: result.stderr.trim() || "Checkpoint ref is unavailable for diff operation.",
        });
      }

      return result.stdout;
    }),

    deleteCheckpointRefs: Effect.fn("GitVcsDriver.checkpoints.deleteCheckpointRefs")(
      function* (input) {
        yield* Effect.forEach(
          input.checkpointRefs,
          (checkpointRef) =>
            execute({
              operation: "GitVcsDriver.checkpoints.deleteCheckpointRefs",
              cwd: input.cwd,
              args: ["update-ref", "-d", checkpointRef],
              allowNonZeroExit: true,
            }),
          { discard: true },
        );
      },
    ),
  };

  return {
    capabilities,
    execute,
    checkpoints,
    detectRepository,
    isInsideWorkTree,
    listWorkspaceFiles,
    listRemotes,
    filterIgnoredPaths,
    initRepository,
  };
});

export const makeVcsDriver = Effect.gen(function* () {
  const driver = yield* makeVcsDriverShape();
  return VcsDriver.VcsDriver.of(driver);
});

export const make = Effect.gen(function* () {
  const git = yield* makeGitVcsDriverCore();
  return GitVcsDriver.of(git);
});

export const layerVcs = Layer.effect(VcsDriver.VcsDriver, makeVcsDriver);
export const layer = Layer.effect(GitVcsDriver, make);
