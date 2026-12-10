import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  GitCommandError,
  type GitCommandFailureReason,
  T3_PROJECT_FILE_NAME,
  type ReviewDiffFileContentsInput,
  type ReviewDiffPreviewInput,
  type ReviewDiffFileStat,
  type ReviewDiffPreviewSource,
  type VcsRef,
} from "@t3tools/contracts";
import { createLegacyTextEncodingDetector } from "@t3tools/shared/filePreview";
import {
  dedupeRemoteBranchesWithLocalMatches,
  normalizeGitRemoteUrl,
  refSearchMatches,
} from "@t3tools/shared/git";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { compactTraceAttributes } from "@t3tools/shared/observability";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { resolveProjectFileBackedSetting } from "@t3tools/shared/projectSettings";
import { gitCommandDuration, gitCommandsTotal, withMetrics } from "../observability/Metrics.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "./VcsProcess.ts";
import { resolveWorktreesDirectory } from "../worktreesDirectory.ts";
import {
  parseRemoteNames,
  parseRemoteNamesInGitOrder,
  parseRemoteRefWithRemoteNames,
} from "../git/remoteRefs.ts";
import * as ServerConfig from "../config.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const gitProcesses = Semaphore.makeUnsafe(8);
const WORKTREE_REMOVE_TIMEOUT_MS = Duration.toMillis(Duration.minutes(5));
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;
const OUTPUT_TRUNCATED_MARKER = "\n\n[truncated]";
const PREPARED_COMMIT_PATCH_MAX_OUTPUT_BYTES = 49_000;
const RANGE_COMMIT_SUMMARY_MAX_OUTPUT_BYTES = 19_000;
const RANGE_DIFF_SUMMARY_MAX_OUTPUT_BYTES = 19_000;
const RANGE_DIFF_PATCH_MAX_OUTPUT_BYTES = 59_000;
const REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES = 120_000;
const REVIEW_METADATA_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
// Every status refresh adds the untracked files to a temporary index, and git add's cost grows
// much faster than the file count (50k files took about 30 seconds). Past this many, the
// totals are reported incomplete instead.
const REVIEW_UNTRACKED_MAX_FILES = 5_000;
const REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES = 1024 * 1024;
// Patches the clients render are parsed against git's default a/ and b/ path
// prefixes. A repository or global diff.noprefix or diff.mnemonicPrefix would
// otherwise leak into the patch and leave every parsed file unnamed.
export const PATCH_RENDER_PREFIX_ARGS = ["--src-prefix=a/", "--dst-prefix=b/"] as const;
// Review previews use plumbing to avoid refreshing the real index; -M keeps rename detection
// aligned with Changes totals.
const REVIEW_DIFF_ARGS = [
  "diff-index",
  "-M",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--minimal",
  ...PATCH_RENDER_PREFIX_ARGS,
];
const STATUS_UPSTREAM_REFRESH_INTERVAL = Duration.seconds(15);
// Asking the remote for its HEAD is one more round trip, so the background poll does it less often.
const REMOTE_HEAD_REFRESH_INTERVAL = Duration.minutes(5);
const REF_SNAPSHOT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const STATUS_UPSTREAM_REFRESH_TIMEOUT = Duration.seconds(5);
const FETCHED_OBJECTS_REPACK_INTERVAL = Duration.hours(1);
// As long as Git itself waits after a failed `gc --auto` (`gc.logExpiry`).
const FETCHED_OBJECTS_REPACK_FAILURE_COOLDOWN = Duration.days(1);
const FETCHED_OBJECTS_REPACK_TIMEOUT = Duration.minutes(5);
// Git's defaults for `gc.autoPackLimit` and `gc.auto`.
const FETCHED_OBJECTS_PACK_LIMIT = 50;
const FETCHED_OBJECTS_LOOSE_LIMIT = 6_700;

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const STATUS_UPSTREAM_REFRESH_FAILURE_BASE_COOLDOWN = Duration.seconds(30);
const STATUS_UPSTREAM_REFRESH_FAILURE_MAX_COOLDOWN = Duration.minutes(15);
const STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY = 2_048;
const REPOSITORY_PATHS_CACHE_CAPACITY = 2_048;
const REPOSITORY_PATHS_CACHE_TTL = Duration.minutes(10);
const REPOSITORY_PATHS_REFRESH_COALESCE_TTL = Duration.seconds(5);
const NON_REPOSITORY_PATHS_CACHE_TTL = Duration.seconds(1);
const LIST_REFS_SNAPSHOT_CACHE_CAPACITY = 64;
const LIST_REFS_SNAPSHOT_CACHE_TTL = Duration.minutes(2);
const LIST_REFS_REFRESH_COALESCE_TTL = Duration.seconds(5);
const LIST_REFS_REFRESH_FAILURE_COOLDOWN = Duration.seconds(30);
const STATUS_DEFAULT_BRANCH_CACHE_TTL = Duration.minutes(5);
const STATUS_ORIGIN_EXISTS_CACHE_TTL = Duration.minutes(5);
const STATUS_UPSTREAM_REFRESH_ENV = Object.freeze({
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv);
const DEFAULT_BASE_BRANCH_CANDIDATES = ["main", "master"] as const;
const GIT_LIST_BRANCHES_DEFAULT_LIMIT = 100;
const NON_REPOSITORY_STATUS_DETAILS = Object.freeze<GitVcsDriver.GitStatusDetails>({
  isRepo: false,
  hasOriginRemote: false,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});
const NON_REPOSITORY_REMOTE_STATUS_DETAILS = Object.freeze<GitVcsDriver.GitRemoteStatusDetails>({
  isRepo: false,
  defaultBranch: null,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});

type TraceTailState = {
  processedChars: number;
  remainder: string;
};

class StatusRemoteRefreshCacheKey extends Data.Class<{
  gitCommonDir: string;
  remoteName: string;
}> {}

function statusUpstreamRefreshFailureCooldown(consecutiveFailures: number): Duration.Duration {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const cooldownMs =
    Duration.toMillis(STATUS_UPSTREAM_REFRESH_FAILURE_BASE_COOLDOWN) * Math.pow(2, exponent);
  return Duration.min(Duration.millis(cooldownMs), STATUS_UPSTREAM_REFRESH_FAILURE_MAX_COOLDOWN);
}

class GitRefsSnapshotCacheKey extends Data.Class<{
  gitCommonDir: string;
  epoch: number;
}> {}

class GitRefsRefreshCacheKey extends Data.Class<{
  gitCommonDir: string;
  generation: number;
}> {}

interface GitRepositoryPaths {
  readonly gitCommonDir: string;
  readonly worktreeRoot: string | null;
  readonly currentBranch: string | null;
}

interface GitRefsSnapshot {
  readonly localBranches: ReadonlyArray<VcsRef>;
  readonly remoteBranches: ReadonlyArray<VcsRef>;
  readonly hasPrimaryRemote: boolean;
}

interface ExecuteGitOptions {
  stdin?: string | undefined;
  timeoutMs?: number | null | undefined;
  allowNonZeroExit?: boolean | undefined;
  fallbackErrorDetail?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  maxOutputBytes?: number | undefined;
  appendTruncationMarker?: boolean | undefined;
  progress?: GitVcsDriver.ExecuteGitProgress | undefined;
  writesSharedConfig?: boolean | undefined;
}

function parseBranchAb(value: string): { ahead: number; behind: number } {
  const match = value.match(/^\+(\d+)\s+-(\d+)$/);
  if (!match) return { ahead: 0, behind: 0 };
  return {
    ahead: Number(match[1] ?? "0"),
    behind: Number(match[2] ?? "0"),
  };
}

function parseNumstatEntries(
  stdout: string,
): Array<{ path: string; insertions: number; deletions: number }> {
  const entries: Array<{ path: string; insertions: number; deletions: number }> = [];
  for (const line of stdout.split(/\r?\n/g)) {
    if (line.trim().length === 0) continue;
    const [addedRaw, deletedRaw, ...pathParts] = line.split("\t");
    const rawPath =
      pathParts.length > 1 ? (pathParts.at(-1) ?? "").trim() : pathParts.join("\t").trim();
    if (rawPath.length === 0) continue;
    const added = Number.parseInt(addedRaw ?? "0", 10);
    const deleted = Number.parseInt(deletedRaw ?? "0", 10);
    const renameArrowIndex = rawPath.indexOf(" => ");
    const normalizedPath =
      renameArrowIndex >= 0 ? rawPath.slice(renameArrowIndex + " => ".length).trim() : rawPath;
    entries.push({
      path: normalizedPath.length > 0 ? normalizedPath : rawPath,
      insertions: Number.isFinite(added) ? added : 0,
      deletions: Number.isFinite(deleted) ? deleted : 0,
    });
  }
  return entries;
}

// -z preserves tabs/newlines in paths and gives renames two separate path fields.
function parseReviewNumstat(stdout: string): ReviewDiffFileStat[] {
  const fields = stdout.split("\0");
  const files: ReviewDiffFileStat[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field);
    if (!match) continue;
    const previousPath = match[3] === "" ? fields[++index]! : null;
    const path = previousPath !== null ? fields[++index]! : match[3]!;
    files.push({
      path,
      previousPath,
      additions: match[1] === "-" ? 0 : Number(match[1]),
      deletions: match[2] === "-" ? 0 : Number(match[2]),
    });
  }
  return files;
}

function parsePorcelainPath(line: string): string | null {
  if (line.startsWith("? ") || line.startsWith("! ")) {
    const simple = line.slice(2).trim();
    return simple.length > 0 ? simple : null;
  }

  if (!(line.startsWith("1 ") || line.startsWith("2 ") || line.startsWith("u "))) {
    return null;
  }

  const tabIndex = line.indexOf("\t");
  if (tabIndex >= 0) {
    const fromTab = line.slice(tabIndex + 1);
    const [filePath] = fromTab.split("\t");
    return filePath?.trim().length ? filePath.trim() : null;
  }

  const parts = line.trim().split(/\s+/g);
  const filePath = parts.at(-1) ?? "";
  return filePath.length > 0 ? filePath : null;
}

function filterBranchesForListQuery(
  refs: ReadonlyArray<VcsRef>,
  query?: string,
): ReadonlyArray<VcsRef> {
  if (!query) {
    return refs;
  }

  return refs.filter((refName) => refSearchMatches(refName.name, query));
}

function paginateBranches(input: {
  refs: ReadonlyArray<VcsRef>;
  cursor?: number | undefined;
  limit?: number | undefined;
}): {
  refs: ReadonlyArray<VcsRef>;
  nextCursor: number | null;
  totalCount: number;
} {
  const cursor = input.cursor ?? 0;
  const limit = input.limit ?? GIT_LIST_BRANCHES_DEFAULT_LIMIT;
  const totalCount = input.refs.length;
  const refs = input.refs.slice(cursor, cursor + limit);
  const nextCursor = cursor + refs.length < totalCount ? cursor + refs.length : null;

  return {
    refs,
    nextCursor,
    totalCount,
  };
}

function parseWorktreeBranchPaths(stdout: string): ReadonlyMap<string, string> {
  const worktreePaths = new Map<string, string>();
  let currentPath: string | null = null;
  let currentBranch: string | null = null;
  let currentPrunable = false;

  const flush = () => {
    if (currentPath !== null && currentBranch !== null && !currentPrunable) {
      worktreePaths.set(currentBranch, currentPath);
    }
    currentPath = null;
    currentBranch = null;
    currentPrunable = false;
  };

  for (const field of stdout.split("\0")) {
    if (field === "") {
      flush();
    } else if (field.startsWith("worktree ")) {
      currentPath = field.slice("worktree ".length);
    } else if (field.startsWith("branch refs/heads/")) {
      currentBranch = field.slice("branch refs/heads/".length);
    } else if (field === "prunable" || field.startsWith("prunable ")) {
      currentPrunable = true;
    }
  }
  flush();

  return worktreePaths;
}

function splitNullSeparatedPaths(input: string, truncated: boolean): string[] {
  const parts = input.split("\0");
  if (parts.length === 0) return [];

  if (truncated && parts[parts.length - 1]?.length) {
    parts.pop();
  }

  return parts.filter((value) => value.length > 0);
}

function indexEntriesByPath(stdout: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const record of stdout.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab === -1) continue;
    const file = record.slice(tab + 1);
    entries.set(file, `${entries.get(file) ?? ""}${record}\0`);
  }
  return entries;
}

// Parses "git version 2.24.3 (Apple Git-128)" or "git version 2.45.1.windows.1".
const gitVersionAtLeast = (versionOutput: string, minor: number): boolean => {
  const match = /^git version (\d+)\.(\d+)/.exec(versionOutput);
  if (match === null) return false;
  const major = Number(match[1]);
  return major > 2 || (major === 2 && Number(match[2]) >= minor);
};

function commitPathspecs(filePaths: readonly string[], fromStdin: boolean) {
  // Status paths are repository-relative, while cwd can be a subdirectory.
  const pathspecs = filePaths.map((file) => `:(top,literal)${file}`);
  return fromStdin
    ? {
        args: ["--pathspec-from-file=-", "--pathspec-file-nul"],
        stdin: `${pathspecs.join("\0")}\0`,
      }
    : { args: ["--", ...pathspecs], stdin: undefined };
}

function* gitPathParents(file: string) {
  for (let slash = file.lastIndexOf("/"); slash > 0; slash = file.lastIndexOf("/", slash - 1)) {
    yield file.slice(0, slash);
  }
}

export function splitNullSeparatedGitStdoutPaths(
  result: Pick<GitVcsDriver.ExecuteGitResult, "stdout" | "stdoutTruncated">,
): string[] {
  return splitNullSeparatedPaths(result.stdout, result.stdoutTruncated);
}

function sanitizeRemoteName(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "fork";
}

function parseRemoteFetchUrls(stdout: string): Map<string, string> {
  const remotes = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(trimmed);
    if (!match) continue;
    const [, remoteName = "", remoteUrl = "", direction = ""] = match;
    if (direction !== "fetch" || remoteName.length === 0 || remoteUrl.length === 0) {
      continue;
    }
    remotes.set(remoteName, remoteUrl);
  }
  return remotes;
}

function parseUpstreamRefWithRemoteNames(
  upstreamRef: string,
  remoteNames: ReadonlyArray<string>,
): { upstreamRef: string; remoteName: string; branchName: string } | null {
  const parsed = parseRemoteRefWithRemoteNames(upstreamRef, remoteNames);
  if (!parsed) {
    return null;
  }

  return {
    upstreamRef,
    remoteName: parsed.remoteName,
    branchName: parsed.branchName,
  };
}

function parseUpstreamRefByFirstSeparator(
  upstreamRef: string,
): { upstreamRef: string; remoteName: string; branchName: string } | null {
  const separatorIndex = upstreamRef.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === upstreamRef.length - 1) {
    return null;
  }

  const remoteName = upstreamRef.slice(0, separatorIndex).trim();
  const branchName = upstreamRef.slice(separatorIndex + 1).trim();
  if (remoteName.length === 0 || branchName.length === 0) {
    return null;
  }

  return {
    upstreamRef,
    remoteName,
    branchName,
  };
}

function parseTrackingBranchByUpstreamRef(stdout: string, upstreamRef: string): string | null {
  for (const line of stdout.split("\n")) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      continue;
    }
    const [branchNameRaw, upstreamBranchRaw = ""] = trimmedLine.split("\t");
    const branchName = branchNameRaw?.trim() ?? "";
    const candidateUpstreamRef = upstreamBranchRaw.trim();
    if (branchName.length === 0 || candidateUpstreamRef.length === 0) {
      continue;
    }
    if (candidateUpstreamRef === upstreamRef) {
      return branchName;
    }
  }

  return null;
}

function gitCommandContext(
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
) {
  return {
    operation: input.operation,
    command: "git",
    cwd: input.cwd,
    argumentCount: input.args.length,
  } as const;
}

// Git states the actual cause on stderr, but stderr never leaves this module:
// it echoes argv and remote URLs, which can carry credentials. Matching it
// against fixed patterns yields a tag the caller can act on and a message that
// quotes none of the matched text. Patterns run in order, specific first.
const GIT_FAILURE_REASON_PATTERNS: ReadonlyArray<readonly [RegExp, GitCommandFailureReason]> = [
  [/would clobber existing tag/i, "tag_would_be_clobbered"],
  [/is already (?:used by worktree at|checked out at)/i, "branch_checked_out_in_worktree"],
  [/could not lock config file .+: File exists/i, "config_locked"],
  // ssh names the methods it tried, so the parenthesized list varies:
  // `(publickey)`, `(publickey,password)`, `(keyboard-interactive)`.
  [
    /(?:authentication failed|could not read Username|could not read Password|permission denied \([a-z-]+(?:,[a-z-]+)*\)|permission denied, please try again)/i,
    "authentication_failed",
  ],
  // Distinct from a credential failure: the remote answered and the key it
  // presented is untrusted, so pointing the user at credentials would misdirect.
  [/host key verification failed/i, "host_key_unverified"],
  [
    /(?:could not read from remote repository|does not appear to be a git repository|repository .+ not found)/i,
    "remote_unreachable",
  ],
  // Quoted-path forms only: an unquoted `fatal: <thing> already exists` also
  // covers tag and ref collisions, which are not path collisions.
  [/fatal: '[^']+' already exists|destination path .+ already exists/i, "path_already_exists"],
];

// Hooks write to the same stream git does, and nothing distinguishes their
// text from git's: a pre-push hook echoing "authentication failed" would
// otherwise be read as a credential failure. Git prefixes its own diagnostics
// and states a push rejection on a `! [rejected]` line, so only those are
// classified. `remote:` is deliberately excluded — git prefixes every byte the
// server sends that way, remote hook output included, so trusting it would
// reintroduce the same false positive from the other end of the connection.
const GIT_DIAGNOSTIC_LINE_PATTERN = /^(?:fatal|error):|^!\s|^\s+!\s/;
// ssh reports the refusal itself, unprefixed, and git only adds a generic
// "Could not read from remote repository" after it. Dropping ssh's line would
// leave that generic one to be read as an unreachable remote when the real
// cause is credentials, so these specific refusals are classified too.
const SSH_TRANSPORT_REFUSAL_PATTERN =
  /Permission denied \((?:publickey|password|keyboard-interactive)|Permission denied, please try again|Host key verification failed/i;

function classifyGitFailure(stderr: string): GitCommandFailureReason | null {
  const diagnostics = stderr
    .split(/\r?\n/)
    .filter(
      (line) =>
        GIT_DIAGNOSTIC_LINE_PATTERN.test(line) ||
        // A remote hook can echo ssh's wording; only the local ssh's line counts.
        (!/^remote:/.test(line) && SSH_TRANSPORT_REFUSAL_PATTERN.test(line)),
    )
    .join("\n");
  if (diagnostics.length === 0) return null;
  if (isNonRepositoryGitStderr(diagnostics)) return "not_a_repository";
  for (const [pattern, reason] of GIT_FAILURE_REASON_PATTERNS) {
    if (pattern.test(diagnostics)) return reason;
  }
  return null;
}

function parseDefaultBranchFromRemoteHeadRef(value: string, remoteName: string): string | null {
  const trimmed = value.trim();
  const prefix = `refs/remotes/${remoteName}/`;
  if (!trimmed.startsWith(prefix)) {
    return null;
  }
  const refName = trimmed.slice(prefix.length).trim();
  return refName.length > 0 ? refName : null;
}
// `--short` and `--abbrev-ref` print `heads/<name>` when a tag shares a branch's name.
function branchNameFromHeadRef(value: string): string | null {
  const ref = value.trim();
  return ref.startsWith("refs/heads/") && ref.length > "refs/heads/".length
    ? ref.slice("refs/heads/".length)
    : null;
}

function isMissingGitCwdError(error: GitCommandError): boolean {
  if (!(error.cause instanceof PlatformError.PlatformError)) {
    return false;
  }

  const reason = error.cause.reason;
  if (reason._tag === "NotFound") {
    return reason.pathOrDescriptor === error.cwd;
  }

  return (
    reason._tag === "BadResource" &&
    reason.pathOrDescriptor === error.cwd &&
    typeof reason.cause === "object" &&
    reason.cause !== null &&
    "code" in reason.cause &&
    reason.cause.code === "ENOTDIR"
  );
}

function isNonRepositoryGitStderr(stderr: string): boolean {
  return stderr.toLowerCase().includes("not a git repository");
}
function isUnbornHeadStderr(stderr: string): boolean {
  const normalized = stderr.toLowerCase();
  return (
    normalized.includes("bad revision 'head'") ||
    (normalized.includes("unknown revision") && normalized.includes("path not in the working tree"))
  );
}

// Matches `git worktree remove` on a path git no longer tracks: "is not a
// working tree" when the registration is gone, "cannot remove working tree"
// when older gits fail validation on a registered-but-deleted directory.
function isMissingWorktreeStderr(stderr: string): boolean {
  const normalized = stderr.toLowerCase();
  return (
    normalized.includes("is not a working tree") ||
    normalized.includes("cannot remove working tree")
  );
}

// Fetch stderr can contain remote credentials. Only fixed diagnoses may enter
// persisted errors; unrecognized output keeps the generic failure message.
function fetchFailureDetail(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim());
  if (
    lines.some((line) =>
      /^(?:fatal: (?:Authentication failed|could not read (?:Username|Password))\b|\S+: Permission denied \(publickey)/i.test(
        line,
      ),
    )
  ) {
    return "Git could not authenticate with the remote. Check Git credentials or SSH access on the server, then retry.";
  }
  if (
    lines.some((line) =>
      /^(?:(?:fatal: |ssh: )?Could not resolve host(?:name)?\b|fatal: unable to access .+: (?:Could not resolve host|Failed to connect)\b|ssh: connect to host \S+ port \d+: (?:Connection timed out|Connection refused|Network is unreachable)\b)/i.test(
        line,
      ),
    )
  ) {
    return "Git could not reach the remote. Check the server's network connection and remote host, then retry.";
  }
  if (
    lines.some((line) =>
      /^(?:remote: Repository not found\.?$|fatal: repository .+ not found$|fatal: .+ does not appear to be a git repository$)/i.test(
        line,
      ),
    )
  ) {
    return "Git could not access the remote repository. Check the remote URL and repository permissions on the server.";
  }
  if (
    lines.some((line) =>
      /^(?:(?:error|fatal): cannot lock ref\b|fatal: Unable to create ['"].+\.lock['"]:)/i.test(
        line,
      ),
    )
  ) {
    return "Git could not update a local reference. Another Git operation or a stale lock may be blocking the fetch; check the repository on the server, then retry.";
  }
  if (lines.some((line) => /^fatal: bad object refs\//i.test(line))) {
    return "Git found a broken local ref. Check the local repository on the server for a damaged or stray ref, then retry.";
  }
  return undefined;
}

interface Trace2Monitor {
  readonly env: NodeJS.ProcessEnv;
  readonly flush: Effect.Effect<void, never>;
}

const nowUnixNano = DateTime.now.pipe(
  Effect.map((now) => BigInt(DateTime.toEpochMillis(now)) * 1_000_000n),
);

const addCurrentSpanEvent = (name: string, attributes: Record<string, unknown>) =>
  Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    const timestamp = yield* nowUnixNano;
    yield* Effect.sync(() => {
      span.event(name, timestamp, compactTraceAttributes(attributes));
    });
  }).pipe(
    Effect.catchTags({
      NoSuchElementError: () => Effect.void,
    }),
  );

// Nested Git processes share the trace file but reuse child IDs in their own sessions.
function trace2ChildKey(record: Record<string, unknown>): string | null {
  const childId = record.child_id;
  if (typeof childId === "number" || typeof childId === "string") {
    return typeof record.sid === "string" ? `${record.sid}\n${childId}` : String(childId);
  }
  const hookName = record.hook_name;
  return typeof hookName === "string" && hookName.trim().length > 0 ? hookName.trim() : null;
}

const Trace2Record = Schema.Record(Schema.String, Schema.Unknown);
const decodeTrace2Record = decodeJsonResult(Trace2Record);

// Untraced because it runs on every git spawn and returns at once without hook
// callbacks. Its errors fail the runGitCommand span.
const createTrace2Monitor = Effect.fnUntraced(function* (
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
  progress: GitVcsDriver.ExecuteGitProgress | undefined,
): Effect.fn.Return<
  Trace2Monitor,
  PlatformError.PlatformError,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> {
  if (!progress?.onHookStarted && !progress?.onHookFinished) {
    return {
      env: {},
      flush: Effect.void,
    };
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const traceFilePath = yield* fs.makeTempFileScoped({
    prefix: `t3code-git-trace2-${process.pid}-`,
    suffix: ".json",
  });
  const hookStartByChildKey = new Map<string, { hookName: string; startedAtMs: number }>();
  const traceTailState = yield* Ref.make<TraceTailState>({
    processedChars: 0,
    remainder: "",
  });

  const handleTraceLine = Effect.fn("handleTraceLine")(function* (line: string) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      return;
    }

    const traceRecord = decodeTrace2Record(trimmedLine);
    if (Result.isFailure(traceRecord)) {
      yield* Effect.logDebug(
        `GitVcsDriver.trace2: failed to parse trace line for ${input.operation} in ${input.cwd} (${input.args.length} arguments)`,
        traceRecord.failure,
      );
      return;
    }

    const event = traceRecord.success.event;
    const childKey = trace2ChildKey(traceRecord.success);
    if (childKey === null) {
      return;
    }
    const started = hookStartByChildKey.get(childKey);
    const hookNameFromEvent =
      typeof traceRecord.success.hook_name === "string" ? traceRecord.success.hook_name.trim() : "";
    const hookName = hookNameFromEvent.length > 0 ? hookNameFromEvent : (started?.hookName ?? "");
    if (hookName.length === 0) {
      return;
    }

    if (event === "child_start") {
      if (traceRecord.success.child_class !== "hook") {
        return;
      }
      const now = yield* DateTime.now;
      hookStartByChildKey.set(childKey, { hookName, startedAtMs: DateTime.toEpochMillis(now) });
      yield* addCurrentSpanEvent("git.hook.started", {
        hookName,
      });
      if (progress.onHookStarted) {
        yield* progress.onHookStarted(hookName);
      }
      return;
    }

    if (event === "child_exit" && started) {
      hookStartByChildKey.delete(childKey);
      const code = traceRecord.success.code;
      const exitCode = typeof code === "number" && Number.isInteger(code) ? code : null;
      const now = yield* DateTime.now;
      const durationMs = Math.max(0, DateTime.toEpochMillis(now) - started.startedAtMs);
      yield* addCurrentSpanEvent("git.hook.finished", {
        hookName: started.hookName,
        exitCode,
        durationMs,
      });
      if (progress.onHookFinished) {
        yield* progress.onHookFinished({
          hookName: started.hookName,
          exitCode,
          durationMs,
        });
      }
    }
  });

  const deltaMutex = yield* Semaphore.make(1);
  const readTraceDelta = deltaMutex.withPermit(
    fs.readFileString(traceFilePath).pipe(
      Effect.flatMap((contents) =>
        Effect.uninterruptible(
          Ref.modify(traceTailState, ({ processedChars, remainder }) => {
            if (contents.length <= processedChars) {
              return [[], { processedChars, remainder }];
            }

            const appended = contents.slice(processedChars);
            const combined = remainder + appended;
            const lines = combined.split("\n");
            const nextRemainder = lines.pop() ?? "";

            return [
              lines.map((line) => line.replace(/\r$/, "")),
              {
                processedChars: contents.length,
                remainder: nextRemainder,
              },
            ];
          }).pipe(
            Effect.flatMap((lines) => Effect.forEach(lines, handleTraceLine, { discard: true })),
          ),
        ),
      ),
      Effect.ignore({ log: true }),
    ),
  );
  const traceFileName = path.basename(traceFilePath);
  yield* Stream.runForEach(fs.watch(traceFilePath), (event) => {
    const eventPath = event.path;
    const isTargetTraceEvent =
      eventPath === traceFilePath ||
      eventPath === traceFileName ||
      path.basename(eventPath) === traceFileName;
    if (!isTargetTraceEvent) return Effect.void;
    return readTraceDelta;
  }).pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

  const finalizeTrace2Monitor = Effect.fn("finalizeTrace2Monitor")(function* () {
    yield* readTraceDelta;
    const finalLine = yield* Ref.modify(traceTailState, ({ processedChars, remainder }) => [
      remainder.trim(),
      {
        processedChars,
        remainder: "",
      },
    ]);
    if (finalLine.length > 0) {
      yield* handleTraceLine(finalLine);
    }
  });

  yield* Effect.addFinalizer(finalizeTrace2Monitor);

  return {
    env: {
      GIT_TRACE2_EVENT: traceFilePath,
    },
    flush: readTraceDelta,
  };
});

const GIT_CHECKOUT_PROGRESS_LINE = /Updating files:\s+(\d+)%\s+\((\d+)\/(\d+)\)/;

/** Parses `Updating files:  78% (2104/2700)` from git's stderr progress output. */
export function parseGitCheckoutProgressLine(
  line: string,
): { percent: number; completed: number; total: number } | null {
  const match = GIT_CHECKOUT_PROGRESS_LINE.exec(line);
  if (!match) return null;
  const percent = Number(match[1]);
  const completed = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isFinite(percent) || !Number.isFinite(completed) || !Number.isFinite(total)) {
    return null;
  }
  return { percent: Math.max(0, Math.min(100, percent)), completed, total };
}

const OUTPUT_LINE_SEPARATOR = /\r\n|\r|\n/;

const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const lenientUtf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const gb18030Decoder = new TextDecoder("gb18030", { ignoreBOM: true });

// A byte cap can cut the last UTF-8 character; that tail is not evidence of another encoding.
const decodeStrictUtf8 = (bytes: Uint8Array, truncated: boolean): string => {
  if (!truncated) return strictUtf8Decoder.decode(bytes);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const text = decoder.decode(bytes, { stream: true });
  try {
    return text + decoder.decode();
  } catch {
    return `${text}\uFFFD`;
  }
};

const decodeUtf8OrLegacy = (
  bytes: Uint8Array,
  truncated: boolean,
  legacy: "gb18030" | "euc-kr",
): string => {
  try {
    return decodeStrictUtf8(bytes, truncated);
  } catch {
    const fallback =
      legacy === "euc-kr"
        ? new TextDecoder("euc-kr", { ignoreBOM: true }).decode(bytes)
        : gb18030Decoder.decode(bytes);
    return fallback.includes("\uFFFD") ? lenientUtf8Decoder.decode(bytes) : fallback;
  }
};

const DIFF_FILE_HEADER = new TextEncoder().encode("diff --git ");
const startsWithDiffFileHeader = (line: Uint8Array): boolean => {
  if (line.length < DIFF_FILE_HEADER.length) return false;
  for (let index = 0; index < DIFF_FILE_HEADER.length; index += 1) {
    if (line[index] !== DIFF_FILE_HEADER[index]) return false;
  }
  return true;
};

const concatUint8Arrays = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0] ?? new Uint8Array(0);
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
};

// Git emits file bytes as stored; without a working-tree-encoding attribute, GBK/GB18030
// sources are not UTF-8. Decode per LF line or NUL record (`-z` output) so one such file or
// path does not garble UTF-8 neighbours.
const decodeGitText = (bytes: Uint8Array, truncated = false): string => {
  try {
    return decodeStrictUtf8(bytes, truncated);
  } catch {
    // Nearly every CP949 byte pair is valid GB18030 too, and one short line rarely tells them
    // apart, so the lines of one file (or diff file section) share one guess. A NUL record is
    // one path and keeps its own guess.
    const groups: Array<Array<Uint8Array>> = [];
    let group: Array<Uint8Array> = [];
    let start = 0;
    while (start < bytes.length) {
      let end = start;
      while (end < bytes.length && bytes[end] !== 0x0a && bytes[end] !== 0x00) end += 1;
      end = Math.min(end + 1, bytes.length);
      const line = bytes.subarray(start, end);
      if (group.length > 0 && startsWithDiffFileHeader(line)) {
        groups.push(group);
        group = [];
      }
      group.push(line);
      if (bytes[end - 1] === 0x00) {
        groups.push(group);
        group = [];
      }
      start = end;
    }
    if (group.length > 0) groups.push(group);
    let text = "";
    for (const [groupIndex, lines] of groups.entries()) {
      const firstLine = lines[0];
      if (firstLine === undefined) continue;
      const isTruncated = (index: number) =>
        truncated && groupIndex === groups.length - 1 && index === lines.length - 1;
      // The old and new file versions in a diff section may use different encodings.
      const isDiff = startsWithDiffFileHeader(firstLine);
      const sideOf = (line: Uint8Array) =>
        !isDiff ? "any" : line[0] === 0x2d ? "old" : line[0] === 0x2b ? "new" : "any";
      const detectors = {
        any: createLegacyTextEncodingDetector(),
        old: createLegacyTextEncodingDetector(),
        new: createLegacyTextEncodingDetector(),
      };
      for (const [index, line] of lines.entries()) {
        try {
          decodeStrictUtf8(line, isTruncated(index));
        } catch {
          const side = sideOf(line);
          if (side !== "new") detectors.old.push(line);
          if (side !== "old") detectors.new.push(line);
          detectors.any.push(line);
        }
      }
      const legacy = {
        any: detectors.any.encoding(),
        old: detectors.old.encoding(),
        new: detectors.new.encoding(),
      };
      for (const [index, line] of lines.entries())
        text += decodeUtf8OrLegacy(line, isTruncated(index), legacy[sideOf(line)]);
    }
    return text;
  }
};

const collectOutput = Effect.fnUntraced(function* (
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  maxOutputBytes: number,
  appendTruncationMarker: boolean,
  onLine: ((line: string) => Effect.Effect<void, never>) | undefined,
  keepLineCallbacksAfterTruncation = false,
): Effect.fn.Return<{ readonly text: string; readonly truncated: boolean }, GitCommandError> {
  // With callbacks continuing past the cap, lines are decoded by their own
  // decoder from the first byte so no character is ever split at the cap.
  const lineDecoder = keepLineCallbacksAfterTruncation && onLine ? new TextDecoder() : null;
  const lineStreamDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const chunks: Array<Uint8Array> = [];
  let bytes = 0;
  let lineBuffer = "";
  let truncated = false;
  // A separator-free stream past the cap must not grow the line buffer
  // without bound; a line longer than this is not one the callbacks want.
  const maxPendingLineBytes = 64 * 1024;

  // Git redraws progress with a bare `\r` between updates and only ends the
  // line once the step is done, so `\r` has to count as a line break here.
  const emitCompleteLines = Effect.fnUntraced(function* (flush: boolean) {
    let separator = OUTPUT_LINE_SEPARATOR.exec(lineBuffer);
    while (separator) {
      const line = lineBuffer.slice(0, separator.index);
      lineBuffer = lineBuffer.slice(separator.index + separator[0].length);
      if (line.length > 0 && onLine) {
        yield* onLine(line);
      }
      separator = OUTPUT_LINE_SEPARATOR.exec(lineBuffer);
    }

    if (flush) {
      const trailing = lineBuffer;
      lineBuffer = "";
      if (trailing.length > 0 && onLine) {
        yield* onLine(trailing);
      }
    }
  });

  const processChunk = Effect.fnUntraced(function* (chunk: Uint8Array) {
    if (appendTruncationMarker && truncated) {
      if (lineDecoder) {
        lineBuffer += lineDecoder.decode(chunk, { stream: true });
        yield* emitCompleteLines(false);
        if (lineBuffer.length > maxPendingLineBytes) lineBuffer = "";
      }
      return;
    }
    const nextBytes = bytes + chunk.byteLength;
    if (!appendTruncationMarker && nextBytes > maxOutputBytes) {
      return yield* new GitCommandError({
        ...gitCommandContext(input),
        detail: `Git output exceeded ${maxOutputBytes} bytes and was truncated.`,
        outputLength: nextBytes,
      });
    }

    const chunkToDecode =
      appendTruncationMarker && nextBytes > maxOutputBytes
        ? chunk.subarray(0, Math.max(0, maxOutputBytes - bytes))
        : chunk;
    bytes += chunkToDecode.byteLength;
    truncated = appendTruncationMarker && nextBytes > maxOutputBytes;

    chunks.push(chunkToDecode);
    if (onLine) {
      lineBuffer += lineDecoder
        ? lineDecoder.decode(chunk, { stream: true })
        : lineStreamDecoder.decode(chunkToDecode, { stream: !truncated });
      yield* emitCompleteLines(false);
    }
  });

  yield* Stream.runForEach(stream, processChunk).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        new GitCommandError({
          ...gitCommandContext(input),
          detail: "Failed to read Git process output.",
          cause,
        }),
    }),
  );

  if (onLine) {
    if (!truncated && !lineDecoder) lineBuffer += lineStreamDecoder.decode();
    if (lineDecoder) lineBuffer += lineDecoder.decode();
    yield* emitCompleteLines(true);
  }
  return {
    text: decodeGitText(concatUint8Arrays(chunks), truncated),
    truncated,
  };
});

/**
 * Git on Windows cannot create or delete a path longer than MAX_PATH (260)
 * unless `core.longpaths` is set. The OS-level LongPathsEnabled setting does not
 * cover it, and git leaves it off by default, so deep worktrees fail to check
 * out and fail midway through removal.
 *
 * Passed through `GIT_CONFIG_*` rather than `-c` so argv stays the same on every
 * platform and nothing is written to the user's config. The entry is appended
 * after any inherited ones. Windows env names are case-insensitive, so the
 * inherited count is found regardless of casing and updated under its own name.
 * A count git would reject is left alone so git still reports it.
 */
export const windowsLongPathConfigEnv = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  if (platform !== "win32") {
    return {};
  }
  const countKey =
    Object.keys(env).find((key) => key.toUpperCase() === "GIT_CONFIG_COUNT") ?? "GIT_CONFIG_COUNT";
  const inherited = env[countKey];
  if (
    inherited !== undefined &&
    inherited !== "" &&
    // Git parses the count with strtoul: leading whitespace, an optional sign
    // (only -0 is non-negative), digits, and nothing after them.
    /^[ \t\r\n\v\f]*(?:\+?\d+|-0+)/.exec(inherited)?.[0] !== inherited
  ) {
    return {};
  }
  const count = inherited === undefined || inherited === "" ? 0 : Number.parseInt(inherited, 10);
  return {
    [countKey]: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "core.longpaths",
    [`GIT_CONFIG_VALUE_${count}`]: "true",
  };
};

export const makeGitVcsDriverCore = Effect.fn("makeGitVcsDriverCore")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const crypto = yield* Crypto.Crypto;
  const hostPlatform = yield* HostProcessPlatform;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const serviceScopeOption = yield* Effect.serviceOption(Scope.Scope);

  const executeRaw: GitVcsDriver.GitVcsDriver["Service"]["execute"] = Effect.fnUntraced(
    function* (input) {
      const commandInput = {
        ...input,
        args: [...input.args],
      } as const;
      const timeoutMs = input.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : input.timeoutMs;
      const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      const appendTruncationMarker = input.appendTruncationMarker ?? false;

      const runGitCommand = Effect.fn("runGitCommand")(function* () {
        const trace2Monitor = yield* createTrace2Monitor(commandInput, input.progress).pipe(
          Effect.provideService(Path.Path, path),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...gitCommandContext(commandInput),
                detail: "Failed to create Git trace monitor.",
                cause,
              }),
          ),
        );
        const env = {
          ...process.env,
          // Avoid optional index refreshes during background Git reads.
          GIT_OPTIONAL_LOCKS: "0",
          ...input.env,
          ...trace2Monitor.env,
        };
        const spawnError = (cause: unknown) =>
          new GitCommandError({
            ...gitCommandContext(commandInput),
            detail: "Failed to spawn Git process.",
            cause,
          });
        const child = yield* commandSpawner
          .spawn(
            ChildProcess.make("git", commandInput.args, {
              cwd: commandInput.cwd,
              env: { ...env, ...windowsLongPathConfigEnv(hostPlatform, env) },
              // SIGTERM first lets git remove lock files; SIGKILL ends one that ignores it.
              forceKillAfter: "1 second",
            }),
          )
          .pipe(
            Effect.mapError(spawnError),
            // Synchronous spawn throws arrive as defects rather than typed errors.
            Effect.catchDefect((cause) => Effect.fail(spawnError(cause))),
          );

        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            collectOutput(
              commandInput,
              child.stdout,
              maxOutputBytes,
              appendTruncationMarker,
              input.progress?.onStdoutLine,
              input.keepLineCallbacksAfterTruncation,
            ),
            collectOutput(
              commandInput,
              child.stderr,
              maxOutputBytes,
              appendTruncationMarker,
              input.progress?.onStderrLine,
              input.keepLineCallbacksAfterTruncation,
            ),
            child.exitCode.pipe(
              Effect.mapError(
                (cause) =>
                  new GitCommandError({
                    ...gitCommandContext(commandInput),
                    detail: "Failed to read Git process exit code.",
                    cause,
                  }),
              ),
            ),
            input.stdin === undefined
              ? Effect.void
              : Stream.run(Stream.encodeText(Stream.make(input.stdin)), child.stdin).pipe(
                  Effect.mapError(
                    (cause) =>
                      new GitCommandError({
                        ...gitCommandContext(commandInput),
                        detail: "Failed to write Git process input.",
                        cause,
                      }),
                  ),
                ),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.map(([stdout, stderr, exitCode]) => [stdout, stderr, exitCode] as const));
        yield* trace2Monitor.flush;

        if (!input.allowNonZeroExit && exitCode !== 0) {
          const reason = classifyGitFailure(stderr.text);
          return yield* new GitCommandError({
            ...gitCommandContext(commandInput),
            ...(reason === null ? {} : { reason }),
            detail: "Git command exited with a non-zero status.",
            exitCode,
            stdoutLength: stdout.text.length,
            stderrLength: stderr.text.length,
          });
        }

        return {
          exitCode,
          stdout: stdout.text,
          stderr: stderr.text,
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
        } satisfies GitVcsDriver.ExecuteGitResult;
      });

      const execution = runGitCommand().pipe(Effect.scoped);
      if (timeoutMs === null) {
        return yield* execution;
      }

      return yield* execution.pipe(
        Effect.timeoutOption(timeoutMs),
        Effect.flatMap((result) =>
          Effect.fromOption(
            result,
            () =>
              new GitCommandError({
                ...gitCommandContext(commandInput),
                detail: "Git command timed out.",
              }),
          ),
        ),
      );
    },
  );
  const sharedConfigLocks = new Map<string, Semaphore.Semaphore>();
  const withSharedConfigLock = <A, E, R>(cwd: string, effect: Effect.Effect<A, E, R>) =>
    resolveRepositoryPaths(cwd).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((repositoryPaths) => {
        if (repositoryPaths === null) return effect;
        let lock = sharedConfigLocks.get(repositoryPaths.gitCommonDir);
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1);
          sharedConfigLocks.set(repositoryPaths.gitCommonDir, lock);
        }
        return lock.withPermit(effect);
      }),
    );

  const execute: GitVcsDriver.GitVcsDriver["Service"]["execute"] = (input) =>
    executeRaw(input).pipe(
      withMetrics({
        counter: gitCommandsTotal,
        timer: gitCommandDuration,
        attributes: {
          operation: input.operation,
        },
      }),
      (execution) =>
        input.timeoutMs === null || (input.timeoutMs ?? DEFAULT_TIMEOUT_MS) > DEFAULT_TIMEOUT_MS
          ? execution
          : gitProcesses.withPermits(1)(execution),
      Effect.withSpan(input.operation, {
        kind: "client",
        attributes: {
          "git.operation": input.operation,
          "git.cwd": input.cwd,
          "git.args_count": input.args.length,
        },
      }),
      // Resolve the shared config lock before taking a process slot; path resolution may itself run Git.
      (execution) =>
        input.writesSharedConfig ? withSharedConfigLock(input.cwd, execution) : execution,
    );

  const executeGit = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError> =>
    execute({
      operation,
      cwd,
      args,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      allowNonZeroExit: true,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.appendTruncationMarker !== undefined
        ? { appendTruncationMarker: options.appendTruncationMarker }
        : {}),
      ...(options.progress ? { progress: options.progress } : {}),
      ...(options.writesSharedConfig ? { writesSharedConfig: true } : {}),
    }).pipe(
      Effect.flatMap((result) => {
        if (options.allowNonZeroExit || result.exitCode === 0) {
          return Effect.succeed(result);
        }
        const reason = classifyGitFailure(result.stderr);
        return Effect.fail(
          new GitCommandError({
            ...gitCommandContext({ operation, cwd, args }),
            ...(reason === null ? {} : { reason }),
            detail: options.fallbackErrorDetail ?? "Git command exited with a non-zero status.",
            ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
            stdoutLength: result.stdout.length,
            stderrLength: result.stderr.length,
          }),
        );
      }),
    );

  const executeGitWithStableDiagnostics = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError> =>
    executeGit(operation, cwd, args, {
      ...options,
      env: {
        ...options.env,
        LC_ALL: "C",
      },
    });
  const retryWhileConfigLocked = <A>(effect: Effect.Effect<A, GitCommandError>) =>
    effect.pipe(
      Effect.retry({
        while: (error) => error.reason === "config_locked",
        times: 10,
        schedule: Schedule.spaced("50 millis"),
      }),
    );

  const writeConfigValue = (cwd: string, key: string, value: string) =>
    executeGitWithStableDiagnostics("GitVcsDriver.writeConfigValue", cwd, ["config", key, value], {
      writesSharedConfig: true,
    }).pipe(retryWhileConfigLocked, Effect.asVoid);

  const createBranchAt = Effect.fn("createBranchAt")(function* (
    operation: string,
    input: { readonly cwd: string; readonly branch: string; readonly startPoint: string },
    fallbackErrorDetail: string,
  ) {
    const startPoint = input.startPoint === "-" ? "@{-1}" : input.startPoint;
    yield* executeGitWithStableDiagnostics(
      operation,
      input.cwd,
      ["branch", "--no-track", "--", input.branch, startPoint],
      { fallbackErrorDetail },
    );
    const startRef = yield* executeGit(
      `${operation}.resolveStartPoint`,
      input.cwd,
      ["rev-parse", "--symbolic-full-name", startPoint],
      { allowNonZeroExit: true },
    ).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")));
    if (!startRef.startsWith("refs/remotes/")) return;
    yield* executeGitWithStableDiagnostics(
      `${operation}.track`,
      input.cwd,
      ["branch", `--set-upstream-to=${startRef}`, "--", input.branch],
      { writesSharedConfig: true },
    ).pipe(
      retryWhileConfigLocked,
      Effect.catch((cause) =>
        Effect.logWarning("created the branch without tracking its start point", { cause }),
      ),
    );
  });

  const runGit = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<void, GitCommandError> =>
    executeGit(operation, cwd, args, options).pipe(Effect.asVoid);

  const runGitStdout = (
    operation: string,
    cwd: string,
    args: readonly string[],
    allowNonZeroExit = false,
  ): Effect.Effect<string, GitCommandError> =>
    executeGit(operation, cwd, args, { allowNonZeroExit }).pipe(
      Effect.map((result) => result.stdout),
    );

  const runGitStdoutWithOptions = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<string, GitCommandError> =>
    executeGit(operation, cwd, args, options).pipe(
      Effect.map((result) =>
        result.stdoutTruncated ? `${result.stdout}${OUTPUT_TRUNCATED_MARKER}` : result.stdout,
      ),
    );

  const branchExists = (cwd: string, refName: string): Effect.Effect<boolean, GitCommandError> =>
    executeGit(
      "GitVcsDriver.branchExists",
      cwd,
      ["show-ref", "--verify", "--quiet", `refs/heads/${refName}`],
      {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const resolveAvailableBranchName = Effect.fn("resolveAvailableBranchName")(function* (
    cwd: string,
    desiredBranch: string,
  ) {
    const isDesiredTaken = yield* branchExists(cwd, desiredBranch);
    if (!isDesiredTaken) {
      return desiredBranch;
    }

    for (let suffix = 1; suffix <= 100; suffix += 1) {
      const candidate = `${desiredBranch}-${suffix}`;
      const isCandidateTaken = yield* branchExists(cwd, candidate);
      if (!isCandidateTaken) {
        return candidate;
      }
    }

    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.renameBranch",
        cwd,
        args: ["branch", "-m", "--", desiredBranch],
      }),
      detail: `Could not find an available branch name for '${desiredBranch}'.`,
    });
  });

  const resolveCurrentUpstream = Effect.fn("resolveCurrentUpstream")(function* (
    cwd: string,
    branch?: string,
  ) {
    const spec = `${branch ?? ""}@{upstream}`;
    const upstreamRef = yield* runGitStdout(
      "GitVcsDriver.resolveCurrentUpstream",
      cwd,
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", spec],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    if (upstreamRef.length === 0 || upstreamRef === spec) {
      return null;
    }

    const remoteNames = yield* runGitStdout("GitVcsDriver.listRemoteNames", cwd, ["remote"]).pipe(
      Effect.map(parseRemoteNames),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    return (
      parseUpstreamRefWithRemoteNames(upstreamRef, remoteNames) ??
      parseUpstreamRefByFirstSeparator(upstreamRef)
    );
  });

  const statusFetchSshEnv = Effect.fn("GitVcsDriver.statusFetchSshEnv")(function* (
    cwd: string,
    gitCommonDir: string,
  ) {
    const hostEnv = yield* HostProcessEnvironment;
    const envKeys = (name: string) =>
      hostPlatform === "win32"
        ? Object.keys(hostEnv)
            .filter((key) => key.toUpperCase() === name)
            .sort()
        : [name];
    const inherited = (name: string) => hostEnv[envKeys(name)[0] ?? name];
    const override = (name: string, value: string | undefined) =>
      Object.fromEntries([...envKeys(name), name].map((key) => [key, value]));

    const operation = "GitVcsDriver.statusFetchSshEnv";
    const args = [
      "--git-dir",
      gitCommonDir,
      "config",
      "--includes",
      "--null",
      "--show-scope",
      "--get-regexp",
      "^(core\\.sshcommand|ssh\\.variant)$",
    ];
    const listed = yield* executeGit(operation, cwd, args, {
      allowNonZeroExit: true,
      // Only `git config` honors this selector. Fetch reads the normal config stack.
      env: override("GIT_CONFIG", undefined),
    });
    const unreadable = new GitCommandError({
      ...gitCommandContext({ operation, cwd, args }),
      detail: "Could not read SSH settings for background Git fetch.",
      exitCode: listed.exitCode,
    });
    const settings = new Map<string, string | null>();
    // Git exits 1 when neither key matches, even if tracing wrote to stderr.
    if (listed.exitCode !== 1 || listed.stdout !== "") {
      if (listed.exitCode !== 0 || listed.stdoutTruncated || !listed.stdout.endsWith("\0")) {
        return yield* unreadable;
      }
      const records = listed.stdout.slice(0, -1).split("\0");
      if (records.length % 2 !== 0) return yield* unreadable;
      for (let index = 0; index < records.length; index += 2) {
        const scope = records[index];
        if (scope !== "system" && scope !== "global" && scope !== "command") continue;
        const record = records[index + 1];
        if (record === undefined) return yield* unreadable;
        const separator = record.indexOf("\n");
        if (separator < 0) {
          settings.set(record, null);
        } else {
          settings.set(record.slice(0, separator), record.slice(separator + 1));
        }
      }
    }

    // Pin both values in the environment so later config reads cannot pick up repository settings.
    // Legacy GIT_SSH is an executable path, while GIT_SSH_COMMAND accepts shell syntax.
    const command = inherited("GIT_SSH_COMMAND") ?? settings.get("core.sshcommand");
    const variant = inherited("GIT_SSH_VARIANT") ?? settings.get("ssh.variant");
    if (command === null || variant === null) return yield* unreadable;
    const legacy = inherited("GIT_SSH");
    const executable = (hostPlatform === "win32" ? legacy?.replaceAll("\\", "/") : legacy) ?? "ssh";
    const fallback = /^[\w./:+-]+$/.test(executable)
      ? executable
      : `'${executable.replaceAll("'", "'\\''")}'`;
    return {
      ...override("GIT_SSH_COMMAND", command ?? fallback),
      ...override("GIT_SSH_VARIANT", variant ?? "auto"),
    };
  });

  const fetchRemoteForStatus = Effect.fn("GitVcsDriver.fetchRemoteForStatus")(function* (
    gitCommonDir: string,
    remoteName: string,
  ) {
    const fetchCwd =
      path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
    const sshEnv = yield* statusFetchSshEnv(fetchCwd, gitCommonDir);
    // `--no-auto-gc` (a synonym of `--no-auto-maintenance` that older Git also knows) keeps
    // this poll from starting `git gc --auto`. When that gc fails, for example on a repository
    // with missing objects, Git retries it on every fetch and leaves a full-size `tmp_pack_*`
    // behind each time, so a background poll could fill the disk.
    yield* executeGit(
      "GitVcsDriver.fetchRemoteForStatus",
      fetchCwd,
      ["--git-dir", gitCommonDir, "fetch", "--quiet", "--no-tags", "--no-auto-gc", remoteName],
      {
        env: { ...STATUS_UPSTREAM_REFRESH_ENV, ...sshEnv },
        fallbackErrorDetail: "Background Git fetch exited with a non-zero status.",
        timeoutMs: Duration.toMillis(STATUS_UPSTREAM_REFRESH_TIMEOUT),
      },
    );
    return sshEnv;
  });

  const readGitCommonDir = Effect.fn("readGitCommonDir")(function* (cwd: string) {
    const commonDirResult = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.resolveRepositoryPaths.commonDir",
      cwd,
      ["rev-parse", "--git-common-dir"],
      {
        timeoutMs: 5_000,
        allowNonZeroExit: true,
      },
    );
    if (commonDirResult.exitCode !== 0) {
      const stderr = commonDirResult.stderr.trim();
      if (isNonRepositoryGitStderr(stderr)) {
        return null;
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.resolveRepositoryPaths.commonDir",
          cwd,
          args: ["rev-parse", "--git-common-dir"],
        }),
        detail: "Failed to resolve the Git common directory.",
        exitCode: commonDirResult.exitCode,
        stdoutLength: commonDirResult.stdout.length,
        stderrLength: commonDirResult.stderr.length,
      });
    }

    const commonDirOutput = commonDirResult.stdout.trim();
    const physicalCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    const resolvedGitCommonDir = path.isAbsolute(commonDirOutput)
      ? path.normalize(commonDirOutput)
      : path.resolve(physicalCwd, commonDirOutput);
    return yield* fileSystem
      .realPath(resolvedGitCommonDir)
      .pipe(Effect.orElseSucceed(() => resolvedGitCommonDir));
  });

  const resolveRepositoryPathsUncached = Effect.fn("resolveRepositoryPathsUncached")(function* (
    cwd: string,
  ) {
    const gitCommonDir = yield* readGitCommonDir(cwd);
    if (gitCommonDir === null) return null;
    const [worktreeRootResult, currentBranchResult] = yield* Effect.all(
      [
        executeGit(
          "GitVcsDriver.resolveRepositoryPaths.worktreeRoot",
          cwd,
          ["rev-parse", "--show-toplevel"],
          {
            timeoutMs: 5_000,
            allowNonZeroExit: true,
          },
        ),
        executeGit(
          "GitVcsDriver.resolveRepositoryPaths.currentBranch",
          cwd,
          ["symbolic-ref", "--quiet", "HEAD"],
          {
            timeoutMs: 5_000,
            allowNonZeroExit: true,
          },
        ),
      ],
      { concurrency: 2 },
    );
    const worktreeRootOutput = worktreeRootResult.stdout.trim();
    const worktreeRoot =
      worktreeRootResult.exitCode === 0 && worktreeRootOutput.length > 0
        ? path.normalize(
            path.isAbsolute(worktreeRootOutput)
              ? worktreeRootOutput
              : path.resolve(cwd, worktreeRootOutput),
          )
        : null;
    const currentBranch =
      currentBranchResult.exitCode === 0 ? branchNameFromHeadRef(currentBranchResult.stdout) : null;

    return {
      gitCommonDir,
      worktreeRoot,
      currentBranch,
    } satisfies GitRepositoryPaths;
  });

  const repositoryPathsCache = yield* Cache.makeWith(
    (cwd: string) => resolveRepositoryPathsUncached(cwd),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (repositoryPaths) =>
          repositoryPaths === null ? NON_REPOSITORY_PATHS_CACHE_TTL : REPOSITORY_PATHS_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const repositoryPathsRefreshCache = yield* Cache.makeWith(
    (cwd: string) =>
      Cache.invalidate(repositoryPathsCache, cwd).pipe(
        Effect.andThen(Cache.get(repositoryPathsCache, cwd)),
      ),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (repositoryPaths) =>
          repositoryPaths === null
            ? NON_REPOSITORY_PATHS_CACHE_TTL
            : REPOSITORY_PATHS_REFRESH_COALESCE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const normalizeRepositoryPathsCacheKey = (cwd: string) => path.normalize(path.resolve(cwd));
  const resolveRepositoryPaths = (cwd: string, refresh = false) => {
    const cacheKey = normalizeRepositoryPathsCacheKey(cwd);
    return Cache.get(refresh ? repositoryPathsRefreshCache : repositoryPathsCache, cacheKey);
  };

  const defaultBranchCache = yield* Cache.makeWith(
    (gitCommonDir: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fetchCwd =
          path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
        return yield* executeGit(
          "GitVcsDriver.statusDetails.defaultBranch",
          fetchCwd,
          ["--git-dir", gitCommonDir, "symbolic-ref", "refs/remotes/origin/HEAD"],
          { allowNonZeroExit: true },
        ).pipe(
          Effect.map((result) => {
            if (result.exitCode !== 0) return null;
            return parseDefaultBranchFromRemoteHeadRef(result.stdout, "origin");
          }),
        );
      }),
    {
      capacity: 2_048,
      timeToLive: Exit.match({
        onSuccess: () => STATUS_DEFAULT_BRANCH_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const originExistsCache = yield* Cache.makeWith(
    (gitCommonDir: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fetchCwd =
          path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
        return yield* executeGit(
          "GitVcsDriver.statusDetails.originExists",
          fetchCwd,
          ["--git-dir", gitCommonDir, "remote", "get-url", "origin"],
          { allowNonZeroExit: true },
        ).pipe(Effect.map((result) => result.exitCode === 0));
      }),
    {
      capacity: 2_048,
      timeToLive: Exit.match({
        onSuccess: () => STATUS_ORIGIN_EXISTS_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const indexPathCache = yield* Cache.makeWith(
    (normalizedCwd: string) =>
      executeGitWithStableDiagnostics(
        "GitVcsDriver.statusDetails.indexPath",
        normalizedCwd,
        ["rev-parse", "--git-path", "index"],
        { allowNonZeroExit: true },
      ).pipe(
        Effect.map((result) =>
          result.exitCode === 0 && result.stdout.trim().length > 0
            ? path.resolve(normalizedCwd, result.stdout.trim())
            : null,
        ),
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(undefined) : Effect.fail(error),
        }),
      ),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (resolved) =>
          resolved === undefined ? Duration.zero : Duration.seconds(60),
        onFailure: () => Duration.zero,
      }),
    },
  );
  const baseBranchCache = new Map<
    string,
    { readonly stamp: string; readonly baseRef: string | null }
  >();
  const BASE_BRANCH_CACHE_CAPACITY = 1_024;
  const statKey = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.map((info) => {
        const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0;
        const ino = Option.isSome(info.ino) ? info.ino.value : -1;
        return `${info.dev}:${ino}:${info.size}:${mtimeMs}`;
      }),
      Effect.orElseSucceed(() => "missing"),
    );
  const baseBranchStateStamp = (gitCommonDir: string) =>
    Effect.all(
      [
        statKey(path.join(gitCommonDir, "config")),
        statKey(path.join(gitCommonDir, "packed-refs")),
        statKey(path.join(gitCommonDir, "refs", "heads")),
        statKey(path.join(gitCommonDir, "refs", "remotes")),
        statKey(path.join(gitCommonDir, "refs", "remotes", "origin")),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.map((parts) => parts.join("|")));

  const invalidateStatusStaticCaches = (cwd: string, gitCommonDir?: string | null) =>
    Effect.gen(function* () {
      const normalizedCwd = normalizeRepositoryPathsCacheKey(cwd);
      const commonDir =
        gitCommonDir === undefined
          ? (yield* resolveRepositoryPaths(cwd).pipe(
              Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
            ))?.gitCommonDir
          : gitCommonDir;
      const cacheKey = commonDir ?? normalizedCwd;
      yield* Cache.invalidate(defaultBranchCache, cacheKey);
      yield* Cache.invalidate(originExistsCache, cacheKey);
      yield* Cache.invalidate(indexPathCache, normalizedCwd);
      if (commonDir !== undefined && commonDir !== null) {
        const prefix = `${commonDir}\0`;
        for (const key of baseBranchCache.keys()) {
          if (key.startsWith(prefix)) baseBranchCache.delete(key);
        }
      }
    });

  const resolveGitCommonDir = Effect.fn("resolveGitCommonDir")(function* (cwd: string) {
    const repositoryPaths = yield* resolveRepositoryPaths(cwd);
    if (repositoryPaths !== null) {
      return repositoryPaths.gitCommonDir;
    }
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.resolveGitCommonDir",
        cwd,
        args: ["rev-parse", "--git-common-dir"],
      }),
      detail: "Cannot resolve a Git common directory outside a repository.",
    });
  });

  const remoteHeadRefreshedAt = new Map<string, number>();
  // Fetch never moves an existing `<remote>/HEAD` (before Git 2.48 nothing can make it), so a
  // remote that changed its default branch kept the old one here. Only the background poll is
  // throttled; an explicit fetch always asks.
  const refreshRemoteHead = Effect.fn("GitVcsDriver.refreshRemoteHead")(
    function* (gitCommonDir: string, remoteName: string, backgroundSshEnv?: NodeJS.ProcessEnv) {
      const key = `${gitCommonDir}\0${remoteName}`;
      const now = yield* Clock.currentTimeMillis;
      const last = remoteHeadRefreshedAt.get(key);
      if (
        backgroundSshEnv !== undefined &&
        last !== undefined &&
        now - last < Duration.toMillis(REMOTE_HEAD_REFRESH_INTERVAL)
      ) {
        return;
      }
      remoteHeadRefreshedAt.delete(key);
      remoteHeadRefreshedAt.set(key, now);
      if (remoteHeadRefreshedAt.size > STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY) {
        const oldestKey = remoteHeadRefreshedAt.keys().next().value;
        if (oldestKey !== undefined) remoteHeadRefreshedAt.delete(oldestKey);
      }
      const fetchCwd =
        path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
      const gitDirArgs = ["--git-dir", gitCommonDir];
      const before = yield* resolveDefaultBranchName(fetchCwd, remoteName, gitDirArgs);
      // `set-head --auto` rewrites `<remote>/HEAD` and appends to its reflog even when the
      // default is unchanged, so every poll would dirty the repository. Ask first.
      const remoteHead = yield* executeGit(
        "GitVcsDriver.refreshRemoteHead",
        fetchCwd,
        [...gitDirArgs, "ls-remote", "--symref", "--", remoteName, "HEAD"],
        {
          allowNonZeroExit: true,
          env: { ...STATUS_UPSTREAM_REFRESH_ENV, ...backgroundSshEnv },
          timeoutMs: Duration.toMillis(STATUS_UPSTREAM_REFRESH_TIMEOUT),
        },
      );
      if (remoteHead.exitCode !== 0) return;
      const remoteDefault = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(remoteHead.stdout)?.[1];
      if (remoteDefault === before) return;
      if (remoteDefault !== undefined) {
        // Fails without writing when the remote's new default has not been fetched yet.
        yield* executeGit(
          "GitVcsDriver.refreshRemoteHead",
          fetchCwd,
          [...gitDirArgs, "remote", "set-head", "--", remoteName, remoteDefault],
          { allowNonZeroExit: true },
        );
      } else {
        // Without a symref, `set-head --auto` guesses the default from object IDs. Skip it
        // while the current default still points where the remote's HEAD does.
        const remoteHeadId = /^([0-9a-f]+)\tHEAD$/m.exec(remoteHead.stdout)?.[1];
        if (remoteHeadId === undefined) return;
        if (before !== null) {
          const local = yield* executeGit(
            "GitVcsDriver.refreshRemoteHead",
            fetchCwd,
            [...gitDirArgs, "rev-parse", "--verify", "--quiet", `refs/remotes/${remoteName}/HEAD`],
            { allowNonZeroExit: true },
          );
          if (local.exitCode === 0 && local.stdout.trim() === remoteHeadId) return;
        }
        yield* executeGit(
          "GitVcsDriver.refreshRemoteHead",
          fetchCwd,
          [...gitDirArgs, "remote", "set-head", "--auto", "--", remoteName],
          {
            allowNonZeroExit: true,
            env: { ...STATUS_UPSTREAM_REFRESH_ENV, ...backgroundSshEnv },
            timeoutMs: Duration.toMillis(STATUS_UPSTREAM_REFRESH_TIMEOUT),
          },
        );
      }
      if ((yield* resolveDefaultBranchName(fetchCwd, remoteName, gitDirArgs)) === before) return;
      yield* invalidateListRefsSnapshot(fetchCwd, gitCommonDir);
      yield* Cache.invalidate(defaultBranchCache, gitCommonDir);
    },
    (effect) => Effect.ignore(effect),
  );

  const fetchedObjectsRepackNotBefore = new Map<string, number>();
  const fetchedObjectsRepacks = yield* Semaphore.make(1);

  const deferFetchedObjectsRepack = Effect.fnUntraced(function* (
    gitCommonDir: string,
    delay: Duration.Duration,
  ) {
    const now = yield* Clock.currentTimeMillis;
    fetchedObjectsRepackNotBefore.delete(gitCommonDir);
    fetchedObjectsRepackNotBefore.set(gitCommonDir, now + Duration.toMillis(delay));
    if (fetchedObjectsRepackNotBefore.size > STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY) {
      const oldestKey = fetchedObjectsRepackNotBefore.keys().next().value;
      if (oldestKey !== undefined) fetchedObjectsRepackNotBefore.delete(oldestKey);
    }
  });

  // Background fetches pass `--no-auto-gc`, so nothing else packs what they add. A geometric
  // repack merges loose objects and small packs and leaves a large pack alone. It corrupted
  // repositories before Git 2.37 and broke on alternates before 2.41; before 2.53 it fails in
  // a partial clone.
  const repackFetchedObjects = Effect.fn("GitVcsDriver.repackFetchedObjects")(function* (
    gitCommonDir: string,
  ) {
    const cwd = path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
    const counts = yield* runGitStdout("GitVcsDriver.repackFetchedObjects.count", cwd, [
      "--git-dir",
      gitCommonDir,
      "count-objects",
      "-v",
    ]);
    const packs = Number(/^packs: (\d+)$/m.exec(counts)?.[1] ?? 0);
    const loose = Number(/^count: (\d+)$/m.exec(counts)?.[1] ?? 0);
    if (packs <= FETCHED_OBJECTS_PACK_LIMIT && loose <= FETCHED_OBJECTS_LOOSE_LIMIT) return;
    if (!(yield* gitAtLeast(cwd, 41))) return;
    yield* runGit(
      "GitVcsDriver.repackFetchedObjects",
      cwd,
      ["--git-dir", gitCommonDir, "repack", "-d", "-l", "-q", "--geometric=2"],
      { timeoutMs: Duration.toMillis(FETCHED_OBJECTS_REPACK_TIMEOUT) },
    );
  });

  // Runs apart from the status that schedules it, which only needs the fetched refs. A repack
  // that fails would fail again on every poll and can leave its unfinished pack behind each
  // time, so it waits a day.
  const scheduleFetchedObjectsRepack = Effect.fn("GitVcsDriver.scheduleFetchedObjectsRepack")(
    function* (gitCommonDir: string) {
      const notBefore = fetchedObjectsRepackNotBefore.get(gitCommonDir) ?? 0;
      if ((yield* Clock.currentTimeMillis) < notBefore) return;
      yield* deferFetchedObjectsRepack(gitCommonDir, FETCHED_OBJECTS_REPACK_INTERVAL);
      const task = repackFetchedObjects(gitCommonDir).pipe(
        fetchedObjectsRepacks.withPermits(1),
        Effect.catch((error) =>
          deferFetchedObjectsRepack(gitCommonDir, FETCHED_OBJECTS_REPACK_FAILURE_COOLDOWN).pipe(
            Effect.andThen(
              Effect.logWarning("Could not repack a background Git fetch's objects", error),
            ),
          ),
        ),
      );
      if (Option.isSome(serviceScopeOption)) {
        yield* Effect.forkIn(task, serviceScopeOption.value, {
          startImmediately: false,
          uninterruptible: false,
        });
      } else {
        yield* Effect.forkDetach(task, {
          startImmediately: false,
          uninterruptible: false,
        });
      }
    },
  );

  const statusRemoteRefreshFailureCounts = new Map<string, number>();
  const statusRemoteRefreshFailureKey = (cacheKey: StatusRemoteRefreshCacheKey) =>
    `${cacheKey.gitCommonDir}\0${cacheKey.remoteName}`;
  const recordStatusRemoteRefreshFailure = (cacheKey: StatusRemoteRefreshCacheKey) => {
    const key = statusRemoteRefreshFailureKey(cacheKey);
    const nextCount = (statusRemoteRefreshFailureCounts.get(key) ?? 0) + 1;
    statusRemoteRefreshFailureCounts.delete(key);
    statusRemoteRefreshFailureCounts.set(key, nextCount);
    if (statusRemoteRefreshFailureCounts.size > STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY) {
      const oldestKey = statusRemoteRefreshFailureCounts.keys().next().value;
      if (oldestKey !== undefined) {
        statusRemoteRefreshFailureCounts.delete(oldestKey);
      }
    }
  };
  const clearStatusRemoteRefreshFailures = (cacheKey: StatusRemoteRefreshCacheKey) => {
    statusRemoteRefreshFailureCounts.delete(statusRemoteRefreshFailureKey(cacheKey));
  };
  const refreshStatusRemoteCacheEntry = Effect.fn("refreshStatusRemoteCacheEntry")(function* (
    cacheKey: StatusRemoteRefreshCacheKey,
  ) {
    return yield* fetchRemoteForStatus(cacheKey.gitCommonDir, cacheKey.remoteName).pipe(
      Effect.tap(() => Effect.sync(() => clearStatusRemoteRefreshFailures(cacheKey))),
      Effect.tap((sshEnv) => refreshRemoteHead(cacheKey.gitCommonDir, cacheKey.remoteName, sshEnv)),
      Effect.tap(() => scheduleFetchedObjectsRepack(cacheKey.gitCommonDir)),
      Effect.tapError(() => Effect.sync(() => recordStatusRemoteRefreshFailure(cacheKey))),
      Effect.tapCause((cause) => Effect.logWarning("Background Git fetch failed", cause)),
      Effect.as(true as const),
    );
  });

  const statusRemoteRefreshCache = yield* Cache.makeWith(refreshStatusRemoteCacheEntry, {
    capacity: STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY,
    // A failed background fetch is intentionally cached and exponentially
    // backed off. Status reads swallow this failure and use the last fetched
    // refs, so repeated thread mounts cannot turn a slow or unavailable remote
    // into a repository-wide Git subprocess storm.
    timeToLive: (exit, cacheKey) =>
      Exit.isSuccess(exit)
        ? STATUS_UPSTREAM_REFRESH_INTERVAL
        : statusUpstreamRefreshFailureCooldown(
            statusRemoteRefreshFailureCounts.get(statusRemoteRefreshFailureKey(cacheKey)) ?? 1,
          ),
  });

  const refreshStatusUpstreamIfStale = Effect.fn("refreshStatusUpstreamIfStale")(function* (
    cwd: string,
  ) {
    const upstream = yield* resolveCurrentUpstream(cwd);
    if (!upstream) return;
    const gitCommonDir = yield* resolveGitCommonDir(cwd);
    // The cache loader logs failed attempts; cache hits keep using the last fetched refs.
    yield* Cache.get(
      statusRemoteRefreshCache,
      new StatusRemoteRefreshCacheKey({
        gitCommonDir,
        remoteName: upstream.remoteName,
      }),
    ).pipe(Effect.ignore);
  });

  const resolveDefaultBranchName = (
    cwd: string,
    remoteName: string,
    gitDirArgs: readonly string[] = [],
  ): Effect.Effect<string | null, GitCommandError> =>
    executeGit(
      "GitVcsDriver.resolveDefaultBranchName",
      cwd,
      [...gitDirArgs, "symbolic-ref", `refs/remotes/${remoteName}/HEAD`],
      { allowNonZeroExit: true },
    ).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        return parseDefaultBranchFromRemoteHeadRef(result.stdout, remoteName);
      }),
    );

  const remoteBranchExists: GitVcsDriver.GitVcsDriver["Service"]["remoteBranchExists"] = (input) =>
    executeGit(
      "GitVcsDriver.remoteBranchExists",
      input.cwd,
      ["show-ref", "--verify", "--quiet", `refs/remotes/${input.remoteName}/${input.refName}`],
      {
        allowNonZeroExit: true,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const remoteExists: GitVcsDriver.GitVcsDriver["Service"]["remoteExists"] = (input) =>
    executeGit("GitVcsDriver.remoteExists", input.cwd, ["remote", "get-url", input.remoteName], {
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => result.exitCode === 0));

  const originRemoteExists = (cwd: string): Effect.Effect<boolean, GitCommandError> =>
    remoteExists({ cwd, remoteName: "origin" });

  const listRemoteNames = (cwd: string): Effect.Effect<ReadonlyArray<string>, GitCommandError> =>
    runGitStdout("GitVcsDriver.listRemoteNames", cwd, ["remote"]).pipe(
      Effect.map(parseRemoteNamesInGitOrder),
    );

  const resolvePublishBranchName = Effect.fn("resolvePublishBranchName")(function* (
    cwd: string,
    branchName: string,
  ) {
    const remoteNames = yield* listRemoteNames(cwd).pipe(Effect.orElseSucceed(() => []));
    const parsedRemoteRef = parseRemoteRefWithRemoteNames(branchName, remoteNames);
    return parsedRemoteRef?.branchName ?? branchName;
  });

  const resolvePrimaryRemoteName = Effect.fn("resolvePrimaryRemoteName")(function* (cwd: string) {
    const repositoryPaths = yield* resolveRepositoryPaths(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    const hasOrigin =
      repositoryPaths?.gitCommonDir !== undefined
        ? yield* Cache.get(originExistsCache, repositoryPaths.gitCommonDir).pipe(
            Effect.orElseSucceed(() => false),
          )
        : yield* originRemoteExists(cwd);
    if (hasOrigin) {
      return "origin";
    }
    const remotes = yield* listRemoteNames(cwd);
    const [firstRemote] = remotes;
    if (firstRemote) {
      return firstRemote;
    }
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.resolvePrimaryRemoteName",
        cwd,
        args: ["remote"],
      }),
      detail: "No git remote is configured for this repository.",
    });
  });

  const resolvePushRemoteName = Effect.fn("resolvePushRemoteName")(function* (
    cwd: string,
    refName: string,
  ) {
    const branchPushRemote = yield* runGitStdout(
      "GitVcsDriver.resolvePushRemoteName.branchPushRemote",
      cwd,
      ["config", "--get", `branch.${refName}.pushRemote`],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    if (branchPushRemote.length > 0) {
      return branchPushRemote;
    }

    const pushDefaultRemote = yield* runGitStdout(
      "GitVcsDriver.resolvePushRemoteName.remotePushDefault",
      cwd,
      ["config", "--get", "remote.pushDefault"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    if (pushDefaultRemote.length > 0) {
      return pushDefaultRemote;
    }

    return yield* resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
  });

  const ensureRemote: GitVcsDriver.GitVcsDriver["Service"]["ensureRemote"] = Effect.fn(
    "ensureRemote",
  )(function* (input) {
    const preferredName = sanitizeRemoteName(input.preferredName);
    const normalizedTargetUrl = normalizeGitRemoteUrl(input.url);
    const listRemoteFetchUrls = runGitStdout(
      "GitVcsDriver.ensureRemote.listRemoteUrls",
      input.cwd,
      ["remote", "-v"],
    ).pipe(Effect.map((stdout) => parseRemoteFetchUrls(stdout)));
    const findMatchingRemote = (remoteFetchUrls: Map<string, string>) =>
      Array.from(remoteFetchUrls.entries()).find(
        ([, remoteUrl]) => normalizeGitRemoteUrl(remoteUrl) === normalizedTargetUrl,
      )?.[0];
    const remoteFetchUrls = yield* listRemoteFetchUrls;
    const existingRemote = findMatchingRemote(remoteFetchUrls);
    if (existingRemote !== undefined) return existingRemote;

    let remoteName = preferredName;
    let suffix = 1;
    while (remoteFetchUrls.has(remoteName)) {
      remoteName = `${preferredName}-${suffix}`;
      suffix += 1;
    }

    return yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.ensureRemote.add",
      input.cwd,
      ["remote", "add", "--", remoteName, input.url],
      { writesSharedConfig: true },
    ).pipe(
      retryWhileConfigLocked,
      Effect.as(remoteName),
      Effect.catch((error) =>
        listRemoteFetchUrls.pipe(
          Effect.flatMap((current) => {
            const addedRemote = findMatchingRemote(current);
            return addedRemote === undefined ? Effect.fail(error) : Effect.succeed(addedRemote);
          }),
        ),
      ),
    );
  });

  // `allowRemoteOfCurrent` lets the review diff compare the default branch with its remote copy.
  const resolveBaseBranchForNoUpstream = Effect.fn("resolveBaseBranchForNoUpstream")(function* (
    cwd: string,
    refName: string,
    options?: {
      readonly allowRemoteOfCurrent?: boolean;
      readonly knownOriginDefaultBranch?: string | null;
    },
  ) {
    const repositoryPaths = yield* resolveRepositoryPaths(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    const cacheKey =
      repositoryPaths?.gitCommonDir !== undefined
        ? `${repositoryPaths.gitCommonDir}\0${refName}\0${options?.allowRemoteOfCurrent ? "1" : "0"}`
        : null;
    const stamp =
      cacheKey !== null && repositoryPaths?.gitCommonDir !== undefined
        ? yield* baseBranchStateStamp(repositoryPaths.gitCommonDir)
        : null;
    if (cacheKey !== null && stamp !== null) {
      const cached = baseBranchCache.get(cacheKey);
      if (cached !== undefined && cached.stamp === stamp) {
        return cached.baseRef;
      }
    }
    const cacheBaseRef = (baseRef: string | null) => {
      if (cacheKey !== null && stamp !== null) {
        baseBranchCache.delete(cacheKey);
        if (baseBranchCache.size >= BASE_BRANCH_CACHE_CAPACITY) {
          const oldest = baseBranchCache.keys().next().value;
          if (oldest !== undefined) baseBranchCache.delete(oldest);
        }
        baseBranchCache.set(cacheKey, { stamp, baseRef });
      }
      return baseRef;
    };

    const configuredBaseBranch = yield* runGitStdout(
      "GitVcsDriver.resolveBaseBranchForNoUpstream.config",
      cwd,
      ["config", "--get", `branch.${refName}.gh-merge-base`],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    const primaryRemoteName = yield* resolvePrimaryRemoteName(cwd).pipe(
      Effect.orElseSucceed(() => null),
    );
    const defaultBranch =
      primaryRemoteName === null
        ? null
        : primaryRemoteName === "origin" && options?.knownOriginDefaultBranch !== undefined
          ? options.knownOriginDefaultBranch
          : yield* resolveDefaultBranchName(cwd, primaryRemoteName);
    const candidates = [
      configuredBaseBranch.length > 0 ? configuredBaseBranch : null,
      defaultBranch,
      ...DEFAULT_BASE_BRANCH_CANDIDATES,
    ];

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }

      const remotePrefix =
        primaryRemoteName && primaryRemoteName !== "origin" ? `${primaryRemoteName}/` : null;
      const normalizedCandidate = candidate.startsWith("origin/")
        ? candidate.slice("origin/".length)
        : remotePrefix && candidate.startsWith(remotePrefix)
          ? candidate.slice(remotePrefix.length)
          : candidate;
      if (normalizedCandidate.length === 0) {
        continue;
      }
      if (normalizedCandidate === refName) {
        if (
          options?.allowRemoteOfCurrent &&
          primaryRemoteName &&
          (yield* remoteBranchExists({
            cwd,
            remoteName: primaryRemoteName,
            refName: normalizedCandidate,
          }))
        ) {
          return cacheBaseRef(`${primaryRemoteName}/${normalizedCandidate}`);
        }
        continue;
      }

      if (
        primaryRemoteName &&
        (yield* remoteBranchExists({
          cwd,
          remoteName: primaryRemoteName,
          refName: normalizedCandidate,
        }))
      ) {
        return cacheBaseRef(`${primaryRemoteName}/${normalizedCandidate}`);
      }

      if (yield* branchExists(cwd, normalizedCandidate)) {
        return cacheBaseRef(normalizedCandidate);
      }
    }

    return cacheBaseRef(null);
  });

  const computeAheadCountAgainstBase = Effect.fn("computeAheadCountAgainstBase")(function* (
    cwd: string,
    refName: string,
    options?: { readonly knownOriginDefaultBranch?: string | null; readonly head?: string },
  ) {
    const baseRef = yield* resolveBaseBranchForNoUpstream(cwd, refName, {
      ...(options?.knownOriginDefaultBranch === undefined
        ? {}
        : { knownOriginDefaultBranch: options.knownOriginDefaultBranch }),
    });
    if (!baseRef) {
      return 0;
    }

    const head = options?.head ?? "HEAD";
    const result = yield* executeGit(
      "GitVcsDriver.computeAheadCountAgainstBase",
      cwd,
      ["rev-list", "--count", `${baseRef}..${head}`],
      { allowNonZeroExit: true },
    );
    if (result.exitCode !== 0) {
      return 0;
    }

    const parsed = Number.parseInt(result.stdout.trim(), 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  });

  const readStatusDetailsRemote = Effect.fn("readStatusDetailsRemote")(function* (
    cwd: string,
    requireDivergence = false,
  ) {
    const branchResult = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.statusDetailsRemote.branch",
      cwd,
      ["rev-parse", "--symbolic-full-name", "HEAD"],
      { allowNonZeroExit: true },
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );

    if (branchResult === null) {
      return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
    }
    let branch: string | null;
    let headRef: string;
    if (branchResult.exitCode !== 0) {
      if (isNonRepositoryGitStderr(branchResult.stderr)) {
        return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
      }
      if (!isUnbornHeadStderr(branchResult.stderr)) {
        return yield* new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.statusDetailsRemote.branch",
            cwd,
            args: ["rev-parse", "--symbolic-full-name", "HEAD"],
          }),
          detail: "Git branch lookup failed.",
          exitCode: branchResult.exitCode,
          stdoutLength: branchResult.stdout.length,
          stderrLength: branchResult.stderr.length,
        });
      }

      const branchValue = yield* runGitStdout(
        "GitVcsDriver.statusDetailsRemote.unbornBranch",
        cwd,
        ["symbolic-ref", "--quiet", "HEAD"],
      );
      headRef = branchValue.trim();
      branch = branchNameFromHeadRef(branchValue);
    } else {
      headRef = branchResult.stdout.trim();
      branch = branchNameFromHeadRef(branchResult.stdout);
    }
    // Name the branch read above, so a checkout that moves meanwhile cannot swap in another
    // branch's upstream or divergence. `<branch>@{upstream}` rejects a full ref.
    const statusBranch = headRef.startsWith("refs/heads/") && branch ? branch : undefined;
    const upstream = yield* resolveCurrentUpstream(cwd, statusBranch);
    const upstreamRef = upstream?.upstreamRef ?? null;
    let aheadCount = 0;
    let behindCount = 0;

    if (upstreamRef) {
      const divergence = yield* executeGit(
        "GitVcsDriver.statusDetailsRemote.divergence",
        cwd,
        [
          "rev-list",
          "--left-right",
          "--count",
          statusBranch ? `${headRef}...${statusBranch}@{upstream}` : `HEAD...${upstreamRef}`,
        ],
        { allowNonZeroExit: true },
      );
      if (divergence.exitCode === 0) {
        const [aheadRaw, behindRaw] = divergence.stdout.trim().split(/\s+/);
        const parsedAhead = Number.parseInt(aheadRaw ?? "0", 10);
        const parsedBehind = Number.parseInt(behindRaw ?? "0", 10);
        aheadCount = Number.isFinite(parsedAhead) ? Math.max(0, parsedAhead) : 0;
        behindCount = Number.isFinite(parsedBehind) ? Math.max(0, parsedBehind) : 0;
      } else if (requireDivergence) {
        return yield* new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.statusDetailsRemote.divergence",
            cwd,
            args: ["rev-list", "--left-right", "--count"],
          }),
          detail: `Could not compare ${branch ?? "HEAD"} with ${upstreamRef}.`,
          exitCode: divergence.exitCode,
          stdoutLength: divergence.stdout.length,
          stderrLength: divergence.stderr.length,
        });
      }
    }

    const repositoryPaths = yield* resolveRepositoryPaths(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    const statusCacheKey = repositoryPaths?.gitCommonDir;
    const defaultBranch = statusCacheKey
      ? yield* Cache.get(defaultBranchCache, statusCacheKey).pipe(Effect.orElseSucceed(() => null))
      : yield* resolveDefaultBranchName(cwd, "origin");

    if (upstreamRef === null && branch) {
      aheadCount = yield* computeAheadCountAgainstBase(cwd, branch, {
        knownOriginDefaultBranch: defaultBranch,
        head: statusBranch ? headRef : "HEAD",
      }).pipe(Effect.orElseSucceed(() => 0));
    }

    const isDefaultBranch =
      branch !== null &&
      (branch === defaultBranch ||
        (defaultBranch === null && (branch === "main" || branch === "master")));
    const aheadOfDefaultCount =
      branch && !isDefaultBranch
        ? upstreamRef === null
          ? aheadCount
          : yield* computeAheadCountAgainstBase(cwd, branch, {
              knownOriginDefaultBranch: defaultBranch,
              head: statusBranch ? headRef : "HEAD",
            }).pipe(Effect.orElseSucceed(() => 0))
        : 0;

    return {
      isRepo: true,
      defaultBranch,
      isDefaultBranch,
      branch,
      upstreamRef,
      hasUpstream: upstreamRef !== null,
      aheadCount,
      behindCount,
      aheadOfDefaultCount,
    };
  });

  // Refresh a private copy so status reads can save stale stat data without holding index.lock
  // while Git re-hashes files. Hard links and byte-identical swaps can both wake the index watcher.
  let indexRefreshCopies = 0;
  const INDEX_REFRESH_COOLDOWN_MS = 15_000;
  const INDEX_REFRESH_CACHE_CAPACITY = 512;
  const lastIndexRefreshByPath = new Map<
    string,
    { readonly stampKey: string; readonly refreshedAtMs: number }
  >();
  const recordIndexRefresh = (indexPath: string, stampKey: string, refreshedAtMs: number) => {
    lastIndexRefreshByPath.delete(indexPath);
    if (lastIndexRefreshByPath.size >= INDEX_REFRESH_CACHE_CAPACITY) {
      const oldest = lastIndexRefreshByPath.keys().next().value;
      if (oldest !== undefined) lastIndexRefreshByPath.delete(oldest);
    }
    lastIndexRefreshByPath.set(indexPath, { stampKey, refreshedAtMs });
  };
  const saveIndexRefresh = (cwd: string, indexPath: string) => {
    const stamp = (file: string) =>
      fileSystem.stat(file).pipe(
        Effect.map((info) => {
          const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0;
          const ino = Option.isSome(info.ino) ? info.ino.value : -1;
          return {
            size: info.size,
            mtimeMs,
            hasIno: Option.isSome(info.ino),
            key: `${info.dev}:${ino}:${info.size}:${mtimeMs}`,
          };
        }),
      );
    return Effect.gen(function* () {
      const original = yield* stamp(indexPath);
      const nowMs = yield* Clock.currentTimeMillis;
      const previous = lastIndexRefreshByPath.get(indexPath);
      if (
        previous !== undefined &&
        previous.stampKey === original.key &&
        nowMs - previous.refreshedAtMs < INDEX_REFRESH_COOLDOWN_MS
      ) {
        return;
      }
      yield* Effect.acquireUseRelease(
        Effect.gen(function* () {
          const copyPath = `${indexPath}.t3-refresh-${process.pid}-${++indexRefreshCopies}`;
          yield* fileSystem.copyFile(indexPath, copyPath);
          return { copyPath, original };
        }),
      ({ copyPath, original }) =>
        Effect.gen(function* () {
          // A newer timestamp can make Git trust racily clean entries. Floor to whole seconds
          // so the copy timestamp is never newer than the real index.
          const mtimeSeconds = Math.max(0, Math.floor(original.mtimeMs / 1000));
          yield* fileSystem.utimes(copyPath, mtimeSeconds, mtimeSeconds);
          const copied = yield* stamp(copyPath);
          if (copied.mtimeMs > original.mtimeMs) return;
          yield* executeGit(
            "GitVcsDriver.statusDetails.refreshIndex",
            cwd,
            [
              // fsmonitor stays off as in every workspace read; keep leaves the untracked cache alone.
              "-c",
              "core.fsmonitor=false",
              "-c",
              "core.untrackedCache=keep",
              // The real index keeps its shared index until the swap, which may not happen.
              "-c",
              "splitIndex.sharedIndexExpire=never",
              "update-index",
              "-q",
              "--ignore-submodules",
              "--refresh",
            ],
            { allowNonZeroExit: true, env: { GIT_INDEX_FILE: copyPath } },
          );
          const refreshed = yield* stamp(copyPath);
          // A size change can mean Git dropped an extension.
          if (refreshed.size !== original.size) return;
          if (copied.hasIno && refreshed.hasIno && refreshed.key === copied.key) return;
          const [refreshedBytes, currentBytes] = yield* Effect.all(
            [fileSystem.readFile(copyPath), fileSystem.readFile(indexPath)],
            { concurrency: 2 },
          );
          if (bytesEqual(refreshedBytes, currentBytes)) return;
          const lockPath = `${indexPath}.lock`;
          // Exclusive lock creation fails when another Git command holds index.lock; once it is
          // ours, always release it on exit.
          yield* Effect.acquireUseRelease(
            Effect.scoped(fileSystem.open(lockPath, { flag: "wx" })),
            () =>
              Effect.gen(function* () {
                const current = yield* stamp(indexPath);
                if (current.key === original.key) {
                  yield* fileSystem.rename(copyPath, indexPath);
                }
              }),
            () => fileSystem.remove(lockPath, { force: true }).pipe(Effect.ignore),
          );
        }),
        ({ copyPath }) => fileSystem.remove(copyPath, { force: true }).pipe(Effect.ignore),
      );
      const after = yield* stamp(indexPath);
      recordIndexRefresh(indexPath, after.key, yield* Clock.currentTimeMillis);
    }).pipe(Effect.ignore({ log: "Debug" }));
  };

  const readStatusDetailsLocal = Effect.fn("readStatusDetailsLocal")(function* (
    cwd: string,
    options?: GitVcsDriver.GitLocalStatusOptions,
  ) {
    const includeDivergence = options?.includeDivergence !== false;
    const statusArgs = [
      ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
      "status",
      "--porcelain=2",
      "--branch",
      ...(includeDivergence ? [] : ["--no-ahead-behind"]),
    ];
    const cachedIndexPath = yield* Cache.get(indexPathCache, normalizeRepositoryPathsCacheKey(cwd));
    if (cachedIndexPath === undefined) return NON_REPOSITORY_STATUS_DETAILS;
    const resolvedIndexPath = cachedIndexPath;
    if (resolvedIndexPath !== null) {
      const lockPath = `${resolvedIndexPath}.lock`;
      const lockError = new GitCommandError({
        operation: "GitVcsDriver.statusDetails.indexPath",
        command: "git",
        cwd,
        detail: "Git index is locked. Status will resume when the index lock is removed.",
      });
      // Status can succeed while locked, repeatedly running LFS clean filters without caching.
      if (
        yield* fileSystem.exists(lockPath).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...lockError,
                detail: "Failed to check the Git index lock.",
                cause,
              }),
          ),
        )
      ) {
        return yield* lockError;
      }
    }
    const repositoryPaths = yield* resolveRepositoryPaths(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    const statusCacheKey = repositoryPaths?.gitCommonDir;
    const readStatus = executeGitWithStableDiagnostics(
      "GitVcsDriver.statusDetails.status",
      cwd,
      statusArgs,
      {
        allowNonZeroExit: true,
        maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
      },
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    // diff-index does not read status output, so both spawn together; a non-repository discards it.
    const [statusResult, numstatResult, defaultBranch, hasPrimaryRemote] = yield* Effect.all(
      [
        readStatus,
        // Plumbing, because porcelain `git diff` rewrites the index even with
        // GIT_OPTIONAL_LOCKS=0. -M keeps porcelain's rename detection.
        executeGitWithStableDiagnostics(
          "GitVcsDriver.statusDetails.numstat",
          cwd,
          [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "diff-index", "-M", "--numstat", "HEAD", "--"],
          { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
        ).pipe(
          Effect.flatMap((result) => {
            if (result.exitCode === 0) return Effect.succeed(result.stdout);
            if (isUnbornHeadStderr(result.stderr)) {
              return Effect.map(
                Effect.all([
                  runGitStdoutWithOptions(
                    "GitVcsDriver.statusDetails.numstat.unborn",
                    cwd,
                    [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "diff-files", "--numstat"],
                    { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
                  ),
                  runGitStdoutWithOptions(
                    "GitVcsDriver.statusDetails.numstat.unborn.staged",
                    cwd,
                    [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "diff", "--cached", "--numstat"],
                    { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
                  ),
                ]),
                ([unstagedStdout, stagedStdout]) => {
                  const staged = parseNumstatEntries(stagedStdout);
                  const unstaged = parseNumstatEntries(unstagedStdout);
                  const map = new Map<string, { insertions: number; deletions: number }>();
                  for (const entry of [...staged, ...unstaged]) {
                    const existing = map.get(entry.path) ?? {
                      insertions: 0,
                      deletions: 0,
                    };
                    existing.insertions += entry.insertions;
                    existing.deletions += entry.deletions;
                    map.set(entry.path, existing);
                  }
                  return Array.from(map.entries())
                    .map(([p, s]) => `${s.insertions}\t${s.deletions}\t${p}`)
                    .join("\n");
                },
              );
            }
            return Effect.fail(
              new GitCommandError({
                ...gitCommandContext({
                  operation: "GitVcsDriver.statusDetails.numstat",
                  cwd,
                  args: ["diff-index", "-M", "--numstat", "HEAD", "--"],
                }),
                detail: "git diff-index HEAD --numstat failed.",
                exitCode: result.exitCode,
                stdoutLength: result.stdout.length,
                stderrLength: result.stderr.length,
              }),
            );
          }),
          Effect.result,
        ),
        statusCacheKey
          ? Cache.get(defaultBranchCache, statusCacheKey).pipe(Effect.orElseSucceed(() => null))
          : resolveDefaultBranchName(cwd, "origin").pipe(Effect.orElseSucceed(() => null)),
        statusCacheKey
          ? Cache.get(originExistsCache, statusCacheKey).pipe(Effect.orElseSucceed(() => false))
          : originRemoteExists(cwd).pipe(Effect.orElseSucceed(() => false)),
        resolvedIndexPath ? saveIndexRefresh(cwd, resolvedIndexPath) : Effect.void,
      ],
      { concurrency: "unbounded" },
    );
    if (statusResult === null) {
      return NON_REPOSITORY_STATUS_DETAILS;
    }

    if (statusResult.exitCode !== 0) {
      if (isNonRepositoryGitStderr(statusResult.stderr)) {
        return NON_REPOSITORY_STATUS_DETAILS;
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.statusDetails.status",
          cwd,
          args: statusArgs,
        }),
        detail: "Git status failed.",
        exitCode: statusResult.exitCode,
        stdoutLength: statusResult.stdout.length,
        stderrLength: statusResult.stderr.length,
      });
    }

    const numstatStdout = yield* Effect.fromResult(numstatResult);
    const statusStdout = statusResult.stdout;

    let refName: string | null = null;
    let upstreamRef: string | null = null;
    let aheadCount = 0;
    let behindCount = 0;
    let aheadOfDefaultCount = 0;
    let hasWorkingTreeChanges = false;
    let hasUntrackedFiles = false;
    const changedFilesWithoutNumstat = new Set<string>();

    for (const line of statusStdout.split(/\r?\n/g)) {
      if (line.startsWith("# branch.head ")) {
        const value = line.slice("# branch.head ".length).trim();
        refName = value.startsWith("(") ? null : value;
        continue;
      }
      if (line.startsWith("# branch.upstream ")) {
        const value = line.slice("# branch.upstream ".length).trim();
        upstreamRef = value.length > 0 ? value : null;
        continue;
      }
      if (includeDivergence && line.startsWith("# branch.ab ")) {
        const value = line.slice("# branch.ab ".length).trim();
        const parsed = parseBranchAb(value);
        aheadCount = parsed.ahead;
        behindCount = parsed.behind;
        continue;
      }
      if (line.trim().length > 0 && !line.startsWith("#")) {
        hasWorkingTreeChanges = true;
        if (line.startsWith("? ")) {
          hasUntrackedFiles = true;
        }
        const pathValue = parsePorcelainPath(line);
        if (pathValue) changedFilesWithoutNumstat.add(pathValue);
      }
    }

    const numstatEntries = parseNumstatEntries(numstatStdout);

    const isDefaultBranch =
      refName !== null &&
      (refName === defaultBranch ||
        (defaultBranch === null && (refName === "main" || refName === "master")));
    const needsFallbackAhead = includeDivergence && !upstreamRef && refName !== null;
    const needsAheadOfDefault = includeDivergence && refName !== null && !isDefaultBranch;
    const [baseAheadCount, branchChanges] = yield* Effect.all(
      [
        refName !== null && (needsFallbackAhead || needsAheadOfDefault)
          ? computeAheadCountAgainstBase(cwd, refName, {
              knownOriginDefaultBranch: defaultBranch,
            }).pipe(Effect.orElseSucceed(() => 0))
          : Effect.succeed(0),
        options?.includeBranchChanges
          ? readBranchChangeTotals(repositoryPaths?.worktreeRoot ?? cwd, refName, {
              knownOriginDefaultBranch: defaultBranch,
              hasUntrackedFiles,
              hasWorkingTreeChanges,
              headNumstatEntries: numstatEntries,
            }).pipe(Effect.orElseSucceed(() => undefined))
          : Effect.undefined,
      ],
      { concurrency: "unbounded" },
    );

    if (needsFallbackAhead) {
      aheadCount = baseAheadCount;
      behindCount = 0;
    }
    if (needsAheadOfDefault) {
      aheadOfDefaultCount = baseAheadCount;
    }
    const fileStatMap = new Map<string, { insertions: number; deletions: number }>();
    for (const entry of numstatEntries) {
      fileStatMap.set(entry.path, { insertions: entry.insertions, deletions: entry.deletions });
    }

    let insertions = 0;
    let deletions = 0;
    const files = Array.from(fileStatMap.entries()).map(([filePath, stat]) => {
      insertions += stat.insertions;
      deletions += stat.deletions;
      return { path: filePath, insertions: stat.insertions, deletions: stat.deletions };
    });

    for (const filePath of changedFilesWithoutNumstat) {
      if (fileStatMap.has(filePath)) continue;
      files.push({ path: filePath, insertions: 0, deletions: 0 });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));

    return {
      isRepo: true,
      hasOriginRemote: hasPrimaryRemote,
      isDefaultBranch,
      branch: refName,
      upstreamRef,
      hasWorkingTreeChanges,
      workingTree: {
        files,
        insertions,
        deletions,
      },
      ...(branchChanges ? { branchChanges } : {}),
      hasUpstream: upstreamRef !== null,
      aheadCount,
      behindCount,
      aheadOfDefaultCount,
    };
  });

  const statusDetailsLocal: GitVcsDriver.GitVcsDriver["Service"]["statusDetailsLocal"] = Effect.fn(
    "statusDetailsLocal",
  )(function* (cwd, options) {
    return yield* readStatusDetailsLocal(cwd, options);
  });

  const statusDetails: GitVcsDriver.GitVcsDriver["Service"]["statusDetails"] = Effect.fn(
    "statusDetails",
  )(function* (cwd) {
    yield* refreshStatusUpstreamIfStale(cwd).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.void : Effect.fail(error),
      }),
      Effect.ignoreCause({ log: true }),
    );
    return yield* readStatusDetailsLocal(cwd);
  });

  const statusDetailsRemote: GitVcsDriver.GitVcsDriver["Service"]["statusDetailsRemote"] =
    Effect.fn("statusDetailsRemote")(function* (cwd, options) {
      if (options?.refreshUpstream !== false) {
        yield* refreshStatusUpstreamIfStale(cwd).pipe(
          Effect.catchTags({
            GitCommandError: (error) =>
              isMissingGitCwdError(error) ? Effect.void : Effect.fail(error),
          }),
          Effect.ignoreCause({ log: true }),
        );
      }
      return yield* readStatusDetailsRemote(cwd);
    });

  const status: GitVcsDriver.GitVcsDriver["Service"]["status"] = (input) =>
    statusDetails(input.cwd).pipe(
      Effect.map((details) => ({
        isRepo: details.isRepo,
        hasPrimaryRemote: details.hasOriginRemote,
        isDefaultRef: details.isDefaultBranch,
        refName: details.branch,
        hasWorkingTreeChanges: details.hasWorkingTreeChanges,
        workingTree: details.workingTree,
        hasUpstream: details.hasUpstream,
        aheadCount: details.aheadCount,
        behindCount: details.behindCount,
        aheadOfDefaultCount: details.aheadOfDefaultCount,
        pr: null,
      })),
    );

  let gitVersionOutput: string | undefined;
  const gitAtLeast = Effect.fn("GitVcsDriver.gitAtLeast")(function* (cwd: string, minor: number) {
    if (gitVersionOutput === undefined) {
      const version = yield* executeGit("GitVcsDriver.version", cwd, ["version"]).pipe(
        Effect.option,
      );
      if (Option.isNone(version)) return false;
      gitVersionOutput = version.value.stdout;
    }
    return gitVersionAtLeast(gitVersionOutput, minor);
  });
  // git add takes --pathspec-from-file from Git 2.25; older Git keeps the argument form.
  const supportsPathspecFromFile = (cwd: string) => gitAtLeast(cwd, 25);

  const readCurrentBranch = (operation: string, cwd: string) =>
    executeGit(operation, cwd, ["symbolic-ref", "--quiet", "HEAD"], {
      timeoutMs: 5_000,
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => (result.exitCode === 0 ? branchNameFromHeadRef(result.stdout) : null)),
    );

  // Keep the index mtime so Git's racy-clean check still distrusts entries from that second.
  const copyIndexFile = Effect.fnUntraced(function* (from: string, to: string) {
    const { mtime } = yield* fileSystem.stat(from);
    yield* fileSystem.copyFile(from, to);
    const indexTime = Option.match(mtime, {
      onNone: () => 0,
      onSome: (date) => Math.max(0, Math.floor(date.getTime() / 1000)),
    });
    yield* fileSystem.utimes(to, indexTime, indexTime);
  });

  const stageCommitChanges = Effect.fnUntraced(function* (
    cwd: string,
    filePaths?: readonly string[],
    env?: NodeJS.ProcessEnv,
  ) {
    const config = env
      ? ["-c", "core.splitIndex=false", "-c", "splitIndex.sharedIndexExpire=never"]
      : [];
    if (filePaths && filePaths.length > 0) {
      const fromStdin = yield* supportsPathspecFromFile(cwd);
      const selection = commitPathspecs(filePaths, fromStdin);
      if (env) {
        const head = yield* executeGit(
          "GitVcsDriver.prepareCommitContext.head",
          cwd,
          ["rev-parse", "--verify", "--quiet", "HEAD"],
          { allowNonZeroExit: true },
        );
        // Even with GIT_INDEX_FILE, reset clears the repository's merge state.
        yield* runGit(
          "GitVcsDriver.prepareCommitContext.readTree",
          cwd,
          [...config, "read-tree", ...(head.exitCode === 0 ? ["HEAD"] : ["--empty"])],
          { env },
        );
      } else {
        const inProgressHeads = [
          { head: "MERGE_HEAD", operation: "merge" },
          { head: "CHERRY_PICK_HEAD", operation: "cherry-pick" },
          { head: "REVERT_HEAD", operation: "revert" },
          // A multi-commit cherry-pick/revert leaves sequencer state even on a clean pause.
          { head: "sequencer", operation: "cherry-pick or revert" },
        ] as const;
        const headPaths = yield* runGitStdout("GitVcsDriver.commit.mergeHead", cwd, [
          "rev-parse",
          ...inProgressHeads.flatMap(({ head }) => ["--git-path", head]),
        ]);
        const resolvedHeadPaths = headPaths.trim().split("\n");
        const physicalCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
        const operationRefs = new Set<string>(["CHERRY_PICK_HEAD", "REVERT_HEAD"]);
        const isOperationRef = (head: string) =>
          runGitStdout(
            "GitVcsDriver.commit.operationRef",
            cwd,
            [
              "-c",
              "core.warnAmbiguousRefs=false",
              "rev-parse",
              "--verify",
              "--quiet",
              "--symbolic-full-name",
              head,
            ],
            true,
          ).pipe(Effect.map((ref) => ref.trim() === head));
        const inProgress = yield* Effect.findFirst(inProgressHeads, ({ head }, index) =>
          fileSystem.exists(path.resolve(physicalCwd, resolvedHeadPaths[index] ?? "")).pipe(
            Effect.filterOrElse(
              (exists) => exists || !operationRefs.has(head),
              () => isOperationRef(head),
            ),
          ),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                operation: "GitVcsDriver.commit.mergeHead",
                command: "git commit",
                cwd,
                detail: "Could not check whether a merge, cherry-pick or revert is in progress.",
                cause,
              }),
          ),
        );
        // Like git commit --only, reject partial commits before reset can discard their state.
        if (Option.isSome(inProgress)) {
          const { operation } = inProgress.value;
          return yield* new GitCommandError({
            operation: "GitVcsDriver.commit",
            command: "git commit",
            cwd,
            detail: `Cannot commit selected files during a ${operation}. Commit all files to finish the ${operation}.`,
          });
        }
        // A deletion already staged no longer matches git add unless we restore its index entry.
        yield* runGit("GitVcsDriver.commit.reset", cwd, ["reset", "--quiet", ...selection.args], {
          stdin: selection.stdin,
        }).pipe(Effect.catchTags({ GitCommandError: () => Effect.void }));
      }
      yield* runGit(
        "GitVcsDriver.commit.addSelected",
        cwd,
        [...config, "add", "-A", ...selection.args],
        {
          ...(env ? { env } : {}),
          stdin: selection.stdin,
        },
      );
      return { ...selection, filePaths, fromStdin };
    } else {
      yield* runGit(
        "GitVcsDriver.commit.addAll",
        cwd,
        [...config, "add", "-A"],
        env ? { env } : {},
      );
      return undefined;
    }
  });

  const prepareCommitContext: GitVcsDriver.GitVcsDriver["Service"]["prepareCommitContext"] =
    Effect.fn("prepareCommitContext")(function* (cwd, filePaths, options) {
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const indexValue = yield* runGitStdout(
            "GitVcsDriver.prepareCommitContext.indexPath",
            cwd,
            ["rev-parse", "--git-path", "index"],
          );
          const physicalCwd = yield* fileSystem.realPath(cwd);
          const indexPath = path.resolve(physicalCwd, indexValue.trim());
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3code-commit-index-",
          });
          const tempIndexPath = path.join(directory, "index");
          const env = { GIT_INDEX_FILE: tempIndexPath } satisfies NodeJS.ProcessEnv;
          const config = [
            "-c",
            "core.splitIndex=false",
            "-c",
            "splitIndex.sharedIndexExpire=never",
          ];
          if (yield* fileSystem.exists(indexPath)) {
            yield* copyIndexFile(indexPath, tempIndexPath);
            yield* runGit(
              "GitVcsDriver.prepareCommitContext.expandSplitIndex",
              cwd,
              [...config, "update-index", "--no-split-index"],
              { env },
            );
          } else {
            yield* runGit(
              "GitVcsDriver.prepareCommitContext.emptyIndex",
              cwd,
              [...config, "read-tree", "--empty"],
              { env },
            );
          }
          yield* stageCommitChanges(cwd, filePaths, env);

          const stagedSummary = yield* runGitStdoutWithOptions(
            "GitVcsDriver.prepareCommitContext.stagedSummary",
            cwd,
            ["-c", "diff.relative=false", "diff", "--cached", "--name-status"],
            { env, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
          ).pipe(Effect.map((stdout) => stdout.trim()));
          if (stagedSummary.length === 0) {
            return null;
          }

          const stagedPatch =
            options?.includePatch === false
              ? ""
              : yield* runGitStdoutWithOptions(
                  "GitVcsDriver.prepareCommitContext.stagedPatch",
                  cwd,
                  [
                    "-c",
                    "diff.relative=false",
                    "diff",
                    "--no-ext-diff",
                    "--cached",
                    "--patch",
                    "--minimal",
                  ],
                  {
                    env,
                    maxOutputBytes: PREPARED_COMMIT_PATCH_MAX_OUTPUT_BYTES,
                    appendTruncationMarker: true,
                  },
                );

          return {
            stagedSummary,
            stagedPatch,
          };
        }),
      ).pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.prepareCommitContext",
              command: "git",
              cwd,
              detail: "Failed to prepare the temporary commit index.",
              cause,
            }),
        }),
      );
    });

  // A failed git commit rolls back its index lock. Staging into the real index beforehand needs
  // the same rollback, or a rejected commit replaces what the user had staged.
  const snapshotCommitIndex = Effect.fn("GitVcsDriver.commit.snapshotIndex")(
    function* (cwd: string) {
      const indexLocation = yield* runGitStdout("GitVcsDriver.commit.snapshotIndex", cwd, [
        "rev-parse",
        "--git-path",
        "index",
      ]);
      const physicalCwd = yield* fileSystem.realPath(cwd);
      const indexLink = path.resolve(physicalCwd, indexLocation.replace(/\n$/, ""));
      const hasIndex = yield* fileSystem.exists(indexLink);
      const indexPath = hasIndex
        ? yield* fileSystem.realPath(indexLink)
        : path.join(yield* fileSystem.realPath(path.dirname(indexLink)), path.basename(indexLink));
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        directory: path.dirname(indexPath),
        prefix: "t3code-commit-index-",
      });
      const backup = path.join(directory, "index");
      if (hasIndex) {
        yield* copyIndexFile(indexPath, backup);
      } else {
        // A repository that never staged anything has no index yet; an empty one restores the same state.
        yield* runGit("GitVcsDriver.commit.snapshotIndex", cwd, ["read-tree", "--empty"], {
          env: { GIT_INDEX_FILE: backup },
        });
      }
      // A split index only points at its sharedindex base, which staging may expire. Unsplit it.
      yield* runGit(
        "GitVcsDriver.commit.snapshotIndex",
        cwd,
        ["-c", "core.splitIndex=false", "update-index", "--no-split-index"],
        { env: { GIT_INDEX_FILE: backup } },
      );
      const readHead = executeGit(
        "GitVcsDriver.commit.snapshotIndex",
        cwd,
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        { allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.stdout.trim()));
      const head = yield* readHead;
      const lockPath = `${indexPath}.lock`;
      // The rename replaces the whole index, so compare and patch it from the repository root.
      const root = (yield* runGitStdout("GitVcsDriver.commit.snapshotIndex", cwd, [
        "rev-parse",
        "--show-toplevel",
      ])).replace(/\n$/, "");
      const listEntries = executeGit(
        "GitVcsDriver.commit.snapshotIndex",
        root,
        ["ls-files", "--stage", "-z"],
        { maxOutputBytes: Number.POSITIVE_INFINITY },
      ).pipe(Effect.map((result) => indexEntriesByPath(result.stdout)));
      let staged: Map<string, string> | undefined;
      const restore = Effect.acquireUseRelease(
        fileSystem.writeFile(lockPath, new Uint8Array(), { flag: "wx" }),
        () =>
          Effect.gen(function* () {
            // The index belongs to whatever is checked out now; a stale snapshot would undo a switch.
            if ((yield* readHead) !== head) return;
            if (staged !== undefined) {
              // Git unlocks the index while pre-commit runs. Keep entries others staged meanwhile.
              const current = yield* listEntries;
              const records: string[] = [];
              for (const file of new Set([...staged.keys(), ...current.keys()])) {
                const entries = current.get(file);
                const stagedEntries = staged.get(file);
                if (entries === stagedEntries) continue;
                // Mode 0 removes the path; any full-length object id is accepted with it.
                const objectId = (entries ?? stagedEntries ?? "").split(" ")[1];
                records.push(`0 ${objectId}\t${file}\0`, entries ?? "");
              }
              if (records.length > 0) {
                yield* runGit(
                  "GitVcsDriver.commit.snapshotIndex",
                  root,
                  ["-c", "core.splitIndex=false", "update-index", "-z", "--index-info"],
                  { env: { GIT_INDEX_FILE: backup }, stdin: records.join("") },
                );
              }
            }
            yield* fileSystem.rename(backup, indexPath).pipe(Effect.uninterruptible);
          }),
        () => fileSystem.remove(lockPath).pipe(Effect.ignore({ log: "Debug" })),
      ).pipe(Effect.ignore({ log: true }));
      return {
        recordStaged: listEntries.pipe(
          Effect.map((entries) => {
            staged = entries;
          }),
        ),
        restore,
      };
    },
    (effect, cwd) =>
      effect.pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.commit.snapshotIndex",
              command: "git commit",
              cwd,
              detail: "Could not save the Git index before staging the commit.",
              cause,
            }),
        }),
      ),
  );

  const withLockedCommitIndex = Effect.fnUntraced(function* (
    cwd: string,
    update: (env: NodeJS.ProcessEnv) => Effect.Effect<boolean, GitCommandError>,
  ) {
    const operation = "GitVcsDriver.commit.syncSelectedIndex";
    const indexLocation = yield* runGitStdout(operation, cwd, ["rev-parse", "--git-path", "index"]);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const physicalCwd = yield* fileSystem.realPath(cwd);
        const indexPath = yield* fileSystem.realPath(
          path.resolve(physicalCwd, indexLocation.replace(/\n$/, "")),
        );
        const lockPath = `${indexPath}.lock`;
        const directory = yield* fileSystem.makeTempDirectoryScoped({
          directory: path.dirname(indexPath),
          prefix: "t3code-commit-index-",
        });
        const copy = path.join(directory, "index");
        // Git owns writes to the scratch index. Hold the real lock across the snapshot and install.
        return yield* Effect.acquireUseRelease(
          fileSystem.writeFile(lockPath, new Uint8Array(), { flag: "wx" }),
          () =>
            Effect.gen(function* () {
              yield* copyIndexFile(indexPath, copy);
              const indexSyncFailed = yield* update({ GIT_INDEX_FILE: copy });
              // Node's rename can still publish after interruption. Keep the lock until it returns.
              yield* fileSystem.rename(copy, indexPath).pipe(Effect.uninterruptible);
              return indexSyncFailed;
            }),
          () => fileSystem.remove(lockPath).pipe(Effect.ignore({ log: "Debug" })),
        );
      }),
    ).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          new GitCommandError({
            operation,
            command: "git reset",
            cwd,
            detail: "Could not lock or update the Git index after the partial commit.",
            cause,
          }),
      }),
    );
  });

  const commit: GitVcsDriver.GitVcsDriver["Service"]["commit"] = Effect.fn("commit")(function* (
    cwd,
    subject,
    body,
    options?: GitVcsDriver.GitCommitOptions,
  ) {
    const diff = ["-c", "diff.relative=false", "diff", "--no-ext-diff", "--no-textconv"];
    const diffCached = [...diff, "--cached"];
    const requireExpectedBranch = Effect.fnUntraced(function* () {
      if (
        options?.expectedBranch !== undefined &&
        (yield* readCurrentBranch("GitVcsDriver.commit.branch", cwd)) !== options.expectedBranch
      ) {
        return yield* new GitCommandError({
          ...gitCommandContext({ operation: "GitVcsDriver.commit", cwd, args: ["commit"] }),
          detail: `${options.expectedBranch} is no longer checked out at ${cwd}. Nothing was committed.`,
        });
      }
    });
    yield* requireExpectedBranch();
    if (options?.stage?.unverified) {
      const indexMatchesHead =
        (yield* executeGit("GitVcsDriver.commit.indexChanges", cwd, [...diffCached, "--quiet"], {
          allowNonZeroExit: true,
        })).exitCode === 0;
      // Staging an empty result would overwrite what is already staged, so check a scratch index.
      if (
        !indexMatchesHead &&
        (yield* prepareCommitContext(cwd, options.stage.filePaths, { includePatch: false })) ===
          null
      ) {
        return yield* new GitVcsDriver.GitNothingToCommitError({
          operation: "GitVcsDriver.commit",
          cwd,
          detail: "Staging found no changes.",
        });
      }
    }
    const { selection, result } = yield* Effect.scoped(
      Effect.gen(function* () {
        const snapshot = options?.stage !== undefined ? yield* snapshotCommitIndex(cwd) : undefined;
        return yield* Effect.gen(function* () {
          const selection =
            options?.stage !== undefined
              ? yield* stageCommitChanges(cwd, options.stage.filePaths)
              : undefined;
          if (snapshot) yield* snapshot.recordStaged;
          const hasStagedChanges = selection
            ? yield* runGit(
                "GitVcsDriver.commit.stagedChanges",
                cwd,
                [
                  "commit",
                  "--dry-run",
                  "--short",
                  "--untracked-files=no",
                  "--only",
                  ...selection.args,
                ],
                { stdin: selection.stdin, appendTruncationMarker: true },
              ).pipe(
                Effect.as(true),
                Effect.catchIf(
                  (error) => error.exitCode === 1,
                  () => Effect.succeed(false),
                ),
              )
            : (yield* executeGit(
                "GitVcsDriver.commit.stagedChanges",
                cwd,
                [...diffCached, "--quiet"],
                {
                  allowNonZeroExit: true,
                },
              )).exitCode !== 0;
          if (!hasStagedChanges) {
            // Like git commit, a merge resolved to HEAD's tree still records its merge commit.
            const mergeHeadPath = yield* runGitStdout("GitVcsDriver.commit.mergeHead", cwd, [
              "rev-parse",
              "--git-path",
              "MERGE_HEAD",
            ]);
            const merging = yield* fileSystem.realPath(cwd).pipe(
              Effect.orElseSucceed(() => cwd),
              Effect.flatMap((physicalCwd) =>
                fileSystem.exists(path.resolve(physicalCwd, mergeHeadPath.trim())),
              ),
              Effect.mapError(
                (cause) =>
                  new GitCommandError({
                    operation: "GitVcsDriver.commit.mergeHead",
                    command: "git commit",
                    cwd,
                    detail: "Could not check whether a merge is in progress.",
                    cause,
                  }),
              ),
            );
            if (!merging) {
              return yield* new GitVcsDriver.GitNothingToCommitError({
                operation: "GitVcsDriver.commit",
                cwd,
                detail: "Staging found no changes.",
              });
            }
          }
          // Staging can take a while, and another client may switch the checkout meanwhile.
          yield* requireExpectedBranch();
          const args = [...(selection ? ["-c", "core.abbrev=no"] : []), "commit", "-m", subject];
          const trimmedBody = body.trim();
          if (trimmedBody.length > 0) {
            args.push("-m", trimmedBody);
          }
          if (selection) {
            args.push("--only", ...selection.args);
          }
          const progress =
            options?.progress?.onOutputLine === undefined
              ? options?.progress
              : {
                  ...options.progress,
                  onStdoutLine: (line: string) =>
                    options.progress?.onOutputLine?.({ stream: "stdout", text: line }) ??
                    Effect.void,
                  onStderrLine: (line: string) =>
                    options.progress?.onOutputLine?.({ stream: "stderr", text: line }) ??
                    Effect.void,
                };
          const result = yield* executeGit("GitVcsDriver.commit.commit", cwd, args, {
            maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
            stdin: selection?.stdin,
            ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            ...(progress ? { progress } : {}),
          });
          return { selection, result };
        }).pipe(Effect.onError(() => snapshot?.restore ?? Effect.void));
      }),
    );
    // Git prints the commit it created even when a post-commit hook has already moved HEAD.
    const [summary, another] = result.stdout.matchAll(
      /^\[[^\r\n]*? ([0-9a-f]{40}(?:[0-9a-f]{24})?)\](?: |$)/gmu,
    );
    const created = selection && !another ? summary?.[1] : undefined;
    const head = yield* runGitStdout(
      "GitVcsDriver.commit.revParseHead",
      cwd,
      created ? ["rev-list", "--parents", "-1", created, "--"] : ["rev-parse", "--verify", "HEAD"],
    );
    const [commitSha = "", parent] = head.trim().split(" ");
    const syncSelectedIndex = Effect.fnUntraced(function* () {
      if (!selection) return false;
      const resetIndex = (paths: ReturnType<typeof commitPathspecs>, env?: NodeJS.ProcessEnv) =>
        runGit(
          "GitVcsDriver.commit.syncSelectedIndex",
          cwd,
          [
            // The real index still references its shared base until the scratch index is published.
            ...(env ? ["-c", "splitIndex.sharedIndexExpire=never"] : []),
            "reset",
            "--quiet",
            "HEAD",
            ...paths.args,
          ],
          { stdin: paths.stdin, env },
        );
      if (!created) {
        return yield* resetIndex(selection).pipe(Effect.as(false));
      }
      // --only commits from the hook's temporary index. Keep excluded entries that already
      // differed from the parent in the real index, even if the hook committed another version.
      const base = parent ?? (yield* readEmptyTreeHash(cwd));
      const names = ["--name-only", "--no-renames", "--ignore-submodules=none", "-z"];
      const output = {
        maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
        appendTruncationMarker: true,
      };
      const committed = yield* executeGit(
        "GitVcsDriver.commit.committedPaths",
        cwd,
        [...diff, ...names, base, commitSha, "--"],
        output,
      );
      const selected = new Set(selection.filePaths);
      const isSelected = (file: string) =>
        selected.has(file) || [...gitPathParents(file)].some((parent) => selected.has(parent));
      const extraPaths = splitNullSeparatedGitStdoutPaths(committed).filter(
        (file) => !isSelected(file),
      );
      let comparisonTruncated = false;
      if (extraPaths.length === 0) {
        yield* resetIndex(selection);
      } else {
        comparisonTruncated = yield* withLockedCommitIndex(cwd, (env) =>
          Effect.gen(function* () {
            const currentHead = (yield* runGitStdout("GitVcsDriver.commit.checkHead", cwd, [
              "rev-parse",
              "--verify",
              "HEAD",
            ])).trim();
            let advancedPaths: string[] = [];
            if (currentHead !== commitSha) {
              const ancestry = yield* executeGit(
                "GitVcsDriver.commit.checkAncestry",
                cwd,
                ["merge-base", "--is-ancestor", commitSha, currentHead],
                { allowNonZeroExit: true },
              );
              if (ancestry.exitCode !== 0) {
                return yield* resetIndex(selection, env).pipe(Effect.as(false));
              }
              const advanced = yield* executeGit(
                "GitVcsDriver.commit.advancedPaths",
                cwd,
                [...diff, ...names, commitSha, currentHead, "--"],
                output,
              );
              if (advanced.stdoutTruncated) {
                return yield* resetIndex(selection, env).pipe(Effect.as(true));
              }
              advancedPaths = splitNullSeparatedGitStdoutPaths(advanced);
            }
            const staged = yield* executeGit(
              "GitVcsDriver.commit.stagedPaths",
              cwd,
              [...diffCached, ...names, base, "--"],
              { ...output, env },
            );
            if (staged.stdoutTruncated) {
              return yield* resetIndex(selection, env).pipe(Effect.as(true));
            }
            const excluded = new Set([
              ...splitNullSeparatedGitStdoutPaths(staged).filter((file) => !isSelected(file)),
              ...advancedPaths,
            ]);
            const excludedDirectories = new Set(
              [...excluded].flatMap((file) => [...gitPathParents(file)]),
            );
            // A hook can replace a directory with a file, or vice versa.
            const safePaths = extraPaths.filter(
              (file) =>
                !excluded.has(file) &&
                !excludedDirectories.has(file) &&
                ![...gitPathParents(file)].some((parent) => excluded.has(parent)),
            );
            yield* resetIndex(
              commitPathspecs([...selection.filePaths, ...safePaths], selection.fromStdin),
              env,
            );
            return false;
          }),
        );
      }
      return committed.stdoutTruncated || comparisonTruncated;
    });
    // The commit is already recorded, so a failed sync is reported, not raised.
    const indexSyncFailed = yield* syncSelectedIndex().pipe(
      Effect.catch((cause) =>
        Effect.logWarning("committed, but could not sync the selected paths in the index", {
          cause,
        }).pipe(Effect.as(true)),
      ),
    );

    return { commitSha, indexSyncFailed };
  });
  const recordPushedUpstream = (
    cwd: string,
    branch: string,
    remoteName: string,
    publishBranch: string,
  ) =>
    Effect.gen(function* () {
      yield* writeConfigValue(cwd, `branch.${branch}.merge`, `refs/heads/${publishBranch}`);
      yield* writeConfigValue(cwd, `branch.${branch}.remote`, remoteName);
      const autoSetupRebase = yield* runGitStdout(
        "GitVcsDriver.pushCurrentBranch.autoSetupRebase",
        cwd,
        ["config", "--get", "branch.autoSetupRebase"],
        true,
      ).pipe(Effect.map((stdout) => stdout.trim()));
      if (autoSetupRebase === "always" || autoSetupRebase === "remote") {
        yield* writeConfigValue(cwd, `branch.${branch}.rebase`, "true");
      }
      return true;
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("pushed, but could not record the branch upstream", { cause }).pipe(
          Effect.as(false),
        ),
      ),
    );

  const pushCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["pushCurrentBranch"] = Effect.fn(
    "pushCurrentBranch",
  )(function* (cwd, fallbackBranch, options) {
    yield* refreshStatusUpstreamIfStale(cwd).pipe(Effect.ignore);
    const details = yield* readStatusDetailsRemote(cwd, true);
    if (options?.expectedBranch !== undefined && details.branch !== options.expectedBranch) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pushCurrentBranch",
          cwd,
          args: ["push"],
        }),
        detail: `${options.expectedBranch} is no longer checked out at ${cwd}. Nothing was pushed.`,
      });
    }
    const branch = details.branch ?? fallbackBranch;
    if (!branch) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pushCurrentBranch",
          cwd,
          args: ["push"],
        }),
        detail: "Cannot push from detached HEAD.",
      });
    }
    // The branch read above is compared and pushed by its own ref, so a checkout that changes
    // meanwhile cannot send, or vouch for, another branch's commits.
    const source = details.branch ? `refs/heads/${details.branch}` : "HEAD";

    const requestedRemoteName = options?.remoteName?.trim() || null;
    if (requestedRemoteName) {
      const publishBranch = yield* resolvePublishBranchName(cwd, branch);
      yield* runGit(
        "GitVcsDriver.pushCurrentBranch.pushWithRequestedRemote",
        cwd,
        ["push", "--", requestedRemoteName, `${source}:refs/heads/${publishBranch}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: `${requestedRemoteName}/${publishBranch}`,
        setUpstream: yield* recordPushedUpstream(cwd, branch, requestedRemoteName, publishBranch),
      };
    }

    const hasNoLocalDelta = details.aheadCount === 0 && details.behindCount === 0;
    if (hasNoLocalDelta) {
      if (details.hasUpstream) {
        return {
          status: "skipped_up_to_date" as const,
          branch,
          ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
        };
      }

      const comparableBaseBranch = yield* resolveBaseBranchForNoUpstream(cwd, branch).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (comparableBaseBranch) {
        const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (!publishRemoteName) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
          };
        }

        const hasRemoteBranch = yield* remoteBranchExists({
          cwd,
          remoteName: publishRemoteName,
          refName: branch,
        }).pipe(Effect.orElseSucceed(() => false));
        if (hasRemoteBranch) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
          };
        }
      }
    }

    if (!details.hasUpstream) {
      const publishRemoteName = yield* resolvePushRemoteName(cwd, branch);
      if (!publishRemoteName) {
        return yield* new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.pushCurrentBranch",
            cwd,
            args: ["push"],
          }),
          detail: "Cannot push because no git remote is configured for this repository.",
        });
      }
      const publishBranch = yield* resolvePublishBranchName(cwd, branch);
      yield* runGit(
        "GitVcsDriver.pushCurrentBranch.pushWithUpstream",
        cwd,
        ["push", "--", publishRemoteName, `${source}:refs/heads/${publishBranch}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: `${publishRemoteName}/${publishBranch}`,
        setUpstream: yield* recordPushedUpstream(cwd, branch, publishRemoteName, publishBranch),
      };
    }

    // Read the named branch's upstream, not HEAD's, which may have moved since `branch` was read.
    const currentUpstream = yield* resolveCurrentUpstream(cwd, branch).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (currentUpstream) {
      // A branch tracking a differently named ref was cut from it, the way
      // `git checkout -b feature origin/dev` and our own worktree flow leave
      // it. That upstream is the branch's base, not its publish target, and
      // pushing HEAD onto it would write feature commits to a shared branch
      // (bare `git push` refuses this under push.default=simple). The one
      // same-repo tracking setup that legitimately differs is a git-mangled
      // alias such as local `upstream/effect-atom` for my-org/upstream's
      // `effect-atom`: the branch name ends in the upstream head while the
      // upstream ref ends in the branch name.
      const isAliasOfUpstreamHead =
        branch === currentUpstream.branchName ||
        (branch.endsWith(`/${currentUpstream.branchName}`) &&
          currentUpstream.upstreamRef.endsWith(`/${branch}`));
      if (!isAliasOfUpstreamHead) {
        const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
          Effect.orElseSucceed(() => null),
        );
        const remoteName = publishRemoteName ?? currentUpstream.remoteName;
        const publishBranch = yield* resolvePublishBranchName(cwd, branch);
        // `-u` retargets the upstream to the published branch, so keep the
        // base recorded first; base resolution reads gh-merge-base before the
        // upstream ref.
        const configuredMergeBase = yield* runGitStdout(
          "GitVcsDriver.pushCurrentBranch.readMergeBase",
          cwd,
          ["config", "--get", `branch.${branch}.gh-merge-base`],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim()));
        if (configuredMergeBase.length === 0) {
          yield* writeConfigValue(
            cwd,
            `branch.${branch}.gh-merge-base`,
            currentUpstream.branchName,
          );
        }
        yield* runGit(
          "GitVcsDriver.pushCurrentBranch.pushOwnBranch",
          cwd,
          ["push", "--", remoteName, `${source}:refs/heads/${publishBranch}`],
          { timeoutMs: null },
        );
        return {
          status: "pushed" as const,
          branch,
          upstreamBranch: `${remoteName}/${publishBranch}`,
          setUpstream: yield* recordPushedUpstream(cwd, branch, remoteName, publishBranch),
        };
      }

      yield* runGit(
        "GitVcsDriver.pushCurrentBranch.pushUpstream",
        cwd,
        ["push", currentUpstream.remoteName, `${source}:refs/heads/${currentUpstream.branchName}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: currentUpstream.upstreamRef,
        setUpstream: false,
      };
    }

    if (options?.expectedBranch !== undefined) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pushCurrentBranch",
          cwd,
          args: ["push"],
        }),
        detail: `Could not resolve a safe push target for ${branch}. Nothing was pushed.`,
      });
    }
    return {
      status: "pushed" as const,
      branch,
      ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
      setUpstream: false,
    };
  });

  const pullCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["pullCurrentBranch"] = Effect.fn(
    "pullCurrentBranch",
  )(function* (cwd) {
    const details = yield* statusDetails(cwd);
    const refName = details.branch;
    if (!refName) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pullCurrentBranch",
          cwd,
          args: ["pull", "--ff-only"],
        }),
        detail: "Cannot pull from detached HEAD.",
      });
    }
    let hasConfiguredUpstream = details.hasUpstream;
    // `@{upstream}` needs the tracking ref, which `git pull` fetches when it is missing
    // (an unborn branch's first pull, or a deleted or pruned ref).
    if (!hasConfiguredUpstream) {
      const [configuredRemote, mergeRef] = yield* Effect.all([
        readConfigValue(cwd, `branch.${refName}.remote`),
        readConfigValue(cwd, `branch.${refName}.merge`),
      ]);
      const mergeBranch = mergeRef?.replace(/^refs\/heads\//, "");
      if (configuredRemote && mergeBranch) {
        hasConfiguredUpstream = true;
      }
    }
    if (!hasConfiguredUpstream) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pullCurrentBranch",
          cwd,
          args: ["pull", "--ff-only"],
        }),
        detail: "Current branch has no upstream configured. Push with upstream first.",
      });
    }
    const beforeSha = yield* runGitStdout(
      "GitVcsDriver.pullCurrentBranch.beforeSha",
      cwd,
      ["rev-parse", "HEAD"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    yield* executeGit("GitVcsDriver.pullCurrentBranch.pull", cwd, ["pull", "--ff-only"], {
      timeoutMs: 30_000,
      fallbackErrorDetail: "git pull failed",
    });
    const afterSha = yield* runGitStdout(
      "GitVcsDriver.pullCurrentBranch.afterSha",
      cwd,
      ["rev-parse", "HEAD"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    const refreshed = yield* statusDetails(cwd);
    return {
      status: beforeSha.length > 0 && beforeSha === afterSha ? "skipped_up_to_date" : "pulled",
      refName,
      upstreamRef: refreshed.upstreamRef,
    };
  });

  const readRangeContext: GitVcsDriver.GitVcsDriver["Service"]["readRangeContext"] = Effect.fn(
    "readRangeContext",
  )(function* (cwd, baseRef) {
    const commitRange = `${baseRef}..HEAD`;
    // PR diffs start at the common ancestor when the base branch has advanced.
    const diffRange = `${baseRef}...HEAD`;
    const [commitSummary, diffSummary, diffPatch] = yield* Effect.all(
      [
        runGitStdoutWithOptions(
          "GitVcsDriver.readRangeContext.log",
          cwd,
          ["log", "--oneline", commitRange],
          {
            maxOutputBytes: RANGE_COMMIT_SUMMARY_MAX_OUTPUT_BYTES,
            appendTruncationMarker: true,
          },
        ),
        runGitStdoutWithOptions(
          "GitVcsDriver.readRangeContext.diffStat",
          cwd,
          ["diff", "--stat", diffRange],
          {
            maxOutputBytes: RANGE_DIFF_SUMMARY_MAX_OUTPUT_BYTES,
            appendTruncationMarker: true,
          },
        ),
        runGitStdoutWithOptions(
          "GitVcsDriver.readRangeContext.diffPatch",
          cwd,
          ["diff", "--no-ext-diff", "--patch", "--minimal", diffRange],
          {
            maxOutputBytes: RANGE_DIFF_PATCH_MAX_OUTPUT_BYTES,
            appendTruncationMarker: true,
          },
        ),
      ],
      { concurrency: "unbounded" },
    );

    return {
      commitSummary,
      diffSummary,
      diffPatch,
    };
  });

  // Use the same temporary index for patch and statistics so unstaged renames agree.
  const prepareReviewIndex = Effect.fn("prepareReviewIndex")(function* (
    cwd: string,
    untrackedPaths: ReadonlyArray<string>,
    gitConfigArgs: ReadonlyArray<string> = [],
  ) {
    const [stagedDeletionsStdout, indexValue] = yield* Effect.all(
      [
        runGitStdoutWithOptions(
          "GitVcsDriver.readUnifiedWorkingTreeReviewDiff.stagedDeletions",
          cwd,
          [
            ...gitConfigArgs,
            "diff",
            "--cached",
            "--no-renames",
            "--name-only",
            "--diff-filter=D",
            "-z",
            "HEAD",
            "--",
          ],
          { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
        ),
        runGitStdout("GitVcsDriver.readUnifiedWorkingTreeReviewDiff.indexPath", cwd, [
          "rev-parse",
          "--git-path",
          "index",
        ]),
      ],
      { concurrency: 2 },
    );
    const stagedDeletions = new Set(stagedDeletionsStdout.split("\0").filter(Boolean));
    const pathsToAdd = untrackedPaths.filter((relativePath) => !stagedDeletions.has(relativePath));
    if (pathsToAdd.length === 0) return undefined;

    const indexPath = path.isAbsolute(indexValue.trim())
      ? indexValue.trim()
      : path.resolve(cwd, indexValue.trim());
    const tempIndexPath = yield* fileSystem.makeTempFileScoped({
      prefix: `t3code-review-index-${process.pid}-`,
    });
    const indexExists = yield* fileSystem.exists(indexPath);
    if (indexExists) {
      const { mtime } = yield* fileSystem.stat(indexPath);
      yield* fileSystem.copyFile(indexPath, tempIndexPath);
      // Node FileSystem.stat truncates bigint timestamps to milliseconds before creating its Date.
      // Flooring preserves the source second without making preceding-second files racy.
      const indexTime = Option.isSome(mtime)
        ? Math.max(0, Math.floor(mtime.value.getTime() / 1000))
        : 0;
      yield* fileSystem.utimes(tempIndexPath, indexTime, indexTime);
    }
    const env = { GIT_INDEX_FILE: tempIndexPath } satisfies NodeJS.ProcessEnv;
    const tempIndexConfig = [
      ...gitConfigArgs,
      "-c",
      "core.splitIndex=false",
      "-c",
      "splitIndex.sharedIndexExpire=never",
    ];
    if (!indexExists) {
      yield* executeGit(
        "GitVcsDriver.review.emptyIndex",
        cwd,
        [...gitConfigArgs, "read-tree", "--empty"],
        { env },
      );
    }
    yield* executeGit(
      "GitVcsDriver.readUnifiedWorkingTreeReviewDiff.expandSplitIndex",
      cwd,
      [...tempIndexConfig, "update-index", "--no-split-index"],
      { env },
    );
    const addSparse = yield* gitAtLeast(cwd, 34);
    yield* executeGit(
      "GitVcsDriver.readUnifiedWorkingTreeReviewDiff.addUntracked",
      cwd,
      [
        ...tempIndexConfig,
        // Avoid redundant tracked-entry pathspec matching in this disposable index.
        "-c",
        "core.preloadIndex=false",
        // Sparse checkout refuses to add untracked files outside the cone (Git 2.34+), failing the
        // whole review. Turning sparse checkout off instead corrupts a sparse index's directory entries.
        ...(addSparse ? [] : ["-c", "core.sparseCheckout=false"]),
        "--literal-pathspecs",
        "add",
        ...(addSparse ? ["--sparse"] : []),
        "--intent-to-add",
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
      ],
      { env, stdin: `${pathsToAdd.join("\0")}\0` },
    );
    return env;
  });

  // Before the first commit, review diffs compare with the empty tree instead of HEAD.
  const readEmptyTreeHash = Effect.fn("readEmptyTreeHash")(function* (cwd: string) {
    const stdout = yield* runGitStdout("GitVcsDriver.review.emptyTree", cwd, [
      "hash-object",
      "-t",
      "tree",
      (yield* HostProcessPlatform) === "win32" ? "NUL" : "/dev/null",
    ]);
    return stdout.trim();
  });

  // Lists untracked files and adds them to a temporary index, so a diff against any commit
  // shows them as new. Returns null when the list is too big to read or to index. Needs a Scope.
  const prepareUntrackedReviewIndex = Effect.fn("prepareUntrackedReviewIndex")(function* (
    cwd: string,
    pathArgs: ReadonlyArray<string>,
    onlyPath?: string,
    gitConfigArgs: ReadonlyArray<string> = [],
  ) {
    const untracked = yield* executeGit(
      "GitVcsDriver.review.listUntracked",
      cwd,
      [...gitConfigArgs, "ls-files", "--others", "--exclude-standard", "-z", "--", ...pathArgs],
      { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
    ).pipe(Effect.orElseSucceed(() => null));
    if (untracked === null) return null;
    const paths = splitNullSeparatedGitStdoutPaths(untracked).filter(
      (candidate) => onlyPath === undefined || candidate === onlyPath,
    );
    if (paths.length === 0) return { env: undefined };
    if (paths.length > REVIEW_UNTRACKED_MAX_FILES) return null;
    const env = yield* prepareReviewIndex(cwd, paths, gitConfigArgs).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(
            new GitCommandError({
              operation: "GitVcsDriver.prepareReviewIndex",
              cwd,
              command: "git diff",
              detail: "Could not prepare the review index.",
              cause,
            }),
          ),
      }),
    );
    return { env };
  });

  // The diff panel's Changes view compares the working tree with merge-base(base, HEAD).
  // With no usable base it compares with HEAD, so Changes equals Uncommitted.
  const resolveReviewMergeBase = Effect.fn("resolveReviewMergeBase")(function* (
    cwd: string,
    branch: string | null,
    explicitBaseRef?: string,
    knownOriginDefaultBranch?: string | null,
  ) {
    const baseRef =
      explicitBaseRef ??
      (branch
        ? yield* resolveBaseBranchForNoUpstream(cwd, branch, {
            allowRemoteOfCurrent: true,
            ...(knownOriginDefaultBranch === undefined ? {} : { knownOriginDefaultBranch }),
          }).pipe(Effect.orElseSucceed(() => null))
        : null);
    if (baseRef === null) return { baseRef, mergeBase: "HEAD" };
    const args = ["merge-base", baseRef, "HEAD"];
    const result = yield* executeGit("GitVcsDriver.resolveReviewMergeBase", cwd, args, {
      allowNonZeroExit: true,
    });
    const mergeBase = result.stdout.trim();
    if (result.exitCode !== 0 || mergeBase.length === 0) {
      // Before the first commit there is nothing to compare with, so Changes equals Uncommitted.
      const head = yield* executeGit(
        "GitVcsDriver.resolveReviewMergeBase.head",
        cwd,
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        { allowNonZeroExit: true },
      );
      if (explicitBaseRef === undefined && head.exitCode !== 0) {
        return { baseRef: null, mergeBase: "HEAD" };
      }
      return yield* new GitCommandError({
        ...gitCommandContext({ operation: "GitVcsDriver.resolveReviewMergeBase", cwd, args }),
        detail: `Could not find a common commit between '${baseRef}' and HEAD.`,
        exitCode: result.exitCode,
      });
    }
    return { baseRef, mergeBase };
  });

  // Totals for the thread panel's Changes row. Same base and untracked files as the Changes view.
  const readBranchChangeTotals = Effect.fn("readBranchChangeTotals")(function* (
    cwd: string,
    branch: string | null,
    options?: {
      readonly knownOriginDefaultBranch: string | null;
      readonly hasUntrackedFiles?: boolean;
      readonly hasWorkingTreeChanges?: boolean;
      readonly headNumstatEntries?: ReadonlyArray<{
        readonly insertions: number;
        readonly deletions: number;
      }>;
    },
  ) {
    const { baseRef, mergeBase } = yield* resolveReviewMergeBase(
      cwd,
      branch,
      undefined,
      options?.knownOriginDefaultBranch,
    );
    if (mergeBase === "HEAD" && options?.hasUntrackedFiles === false) {
      if (options.hasWorkingTreeChanges === false) {
        return { baseRef, insertions: 0, deletions: 0 };
      }
      if (options.headNumstatEntries !== undefined) {
        let insertions = 0;
        let deletions = 0;
        for (const entry of options.headNumstatEntries) {
          insertions += entry.insertions;
          deletions += entry.deletions;
        }
        return { baseRef, insertions, deletions };
      }
    }
    const untrackedEnv =
      options?.hasUntrackedFiles === false
        ? undefined
        : yield* prepareUntrackedReviewIndex(
            cwd,
            [],
            undefined,
            WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
          ).pipe(
            Effect.flatMap((prepared) =>
              prepared === null
                ? Effect.fail(
                    new GitCommandError({
                      operation: "GitVcsDriver.readBranchChangeTotals",
                      command: "git ls-files",
                      cwd,
                      detail: "Too many untracked files to count.",
                    }),
                  )
                : Effect.succeed(prepared.env),
            ),
          );
    // Plumbing avoids refreshing the index; -M preserves review-preview rename detection.
    const readNumstat = (ref: string) =>
      executeGit(
        "GitVcsDriver.readBranchChangeTotals",
        cwd,
        [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "diff-index", "-M", "--numstat", "-z", ref, "--"],
        {
          allowNonZeroExit: true,
          maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
          ...(untrackedEnv === undefined ? {} : { env: untrackedEnv }),
        },
      );
    let result = yield* readNumstat(mergeBase);
    if (result.exitCode !== 0 && mergeBase === "HEAD" && isUnbornHeadStderr(result.stderr)) {
      result = yield* readNumstat(yield* readEmptyTreeHash(cwd));
    }
    if (result.exitCode !== 0) {
      return yield* new GitCommandError({
        operation: "GitVcsDriver.readBranchChangeTotals",
        command: "git diff --numstat",
        cwd,
        detail: "Could not read Changes totals.",
        exitCode: result.exitCode,
      });
    }
    let insertions = 0;
    let deletions = 0;
    for (const file of parseReviewNumstat(result.stdout)) {
      insertions += file.additions;
      deletions += file.deletions;
    }
    return { baseRef, insertions, deletions };
  }, Effect.scoped);

  const getReviewDiffPreview = Effect.fn("getReviewDiffPreview")(function* (
    input: ReviewDiffPreviewInput,
  ) {
    const pathArgs = input.file
      ? [input.file.path, ...(input.file.previousPath ? [input.file.previousPath] : [])].map(
          (path) => `:(top,literal)${path}`,
        )
      : [];
    const patchLimit = input.file
      ? REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES
      : REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES;
    const repository = yield* resolveRepositoryPathsUncached(input.cwd).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    if (!repository?.worktreeRoot) {
      return {
        cwd: input.cwd,
        generatedAt: yield* DateTime.now,
        sources: [],
      };
    }

    const cwd = repository.worktreeRoot;
    // A per-file request only reads its own source.
    const dirtyRef = input.file?.sourceKind === "branch-range" ? null : "HEAD";
    const review =
      input.file?.sourceKind === "working-tree"
        ? { baseRef: input.baseRef ?? null, mergeBase: null }
        : yield* resolveReviewMergeBase(cwd, repository.currentBranch, input.baseRef);

    const diffArgs = [
      ...REVIEW_DIFF_ARGS,
      ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
    ];
    const readStats = Effect.fn("GitVcsDriver.getReviewDiffPreview.stat")(function* (
      ref: string,
      env?: NodeJS.ProcessEnv,
    ) {
      const args = [...diffArgs, "--numstat", "-z"];
      const result = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.stat",
        cwd,
        [...args, ref, "--", ...pathArgs],
        { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, env },
      );
      if (result.exitCode === 0) return { ref, files: parseReviewNumstat(result.stdout) };
      if (ref === "HEAD" && isUnbornHeadStderr(result.stderr)) {
        const emptyTree = yield* readEmptyTreeHash(cwd);
        const stdout = yield* runGitStdoutWithOptions(
          "GitVcsDriver.getReviewDiffPreview.unbornStat",
          cwd,
          [...args, emptyTree, "--", ...pathArgs],
          { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, env },
        );
        return { ref: emptyTree, files: parseReviewNumstat(stdout) };
      }
      return yield* new GitCommandError({
        operation: "GitVcsDriver.getReviewDiffPreview.stat",
        cwd,
        command: "git diff --numstat",
        detail: "Could not read complete diff statistics.",
        exitCode: result.exitCode,
      });
    });
    // One commit argument diffs that commit against the working tree.
    const readTrackedDiff = Effect.fn("GitVcsDriver.getReviewDiffPreview.tracked")(function* (
      ref: string | null,
      env?: NodeJS.ProcessEnv,
    ) {
      if (ref === null) return { stdout: "", stdoutTruncated: false, files: [] };
      const stat = yield* readStats(ref, env);
      if (stat.files.length === 0) return { stdout: "", stdoutTruncated: false, files: [] };
      const patch = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.patch",
        cwd,
        [...diffArgs, "--patch", stat.ref, "--", ...pathArgs],
        { maxOutputBytes: patchLimit, appendTruncationMarker: true, env },
      );
      return { ...patch, files: stat.files };
    });
    const [dirtyTrackedResult, baseResult] = yield* Effect.gen(function* () {
      const untracked = yield* prepareUntrackedReviewIndex(cwd, pathArgs, input.file?.path);
      // With no base both sources diff HEAD, so read it once.
      const [dirty, base] =
        review.mergeBase === dirtyRef
          ? yield* readTrackedDiff(dirtyRef, untracked?.env).pipe(
              Effect.map((result) => [result, result] as const),
            )
          : yield* Effect.all(
              [
                readTrackedDiff(dirtyRef, untracked?.env),
                readTrackedDiff(review.mergeBase, untracked?.env),
              ],
              { concurrency: 2 },
            );
      if (untracked !== null) return [dirty, base] as const;
      // Too many untracked files to list: show tracked changes and mark totals incomplete.
      const incomplete = (ref: string | null, result: typeof dirty) =>
        ref === null ? result : { ...result, files: undefined, stdoutTruncated: true };
      return [incomplete(dirtyRef, dirty), incomplete(review.mergeBase, base)] as const;
    }).pipe(Effect.scoped);
    const dirtyFiles = dirtyTrackedResult.files;
    const baseFiles = baseResult.files;
    const dirtyDiff = dirtyTrackedResult.stdout;
    const baseDiff = baseResult.stdout;
    const hashDiff = (diff: string, files: ReadonlyArray<ReviewDiffFileStat>) =>
      crypto.digest("SHA-256", new TextEncoder().encode(JSON.stringify([diff, files]))).pipe(
        Effect.map(Hex.encode),
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.getReviewDiffPreview.hash",
              command: "crypto.digest SHA-256",
              cwd,
              detail: "Failed to hash review diff.",
              cause,
            }),
        ),
      );
    const [dirtyDiffHash, baseDiffHash] = yield* Effect.all([
      hashDiff(dirtyDiff, dirtyFiles ?? []),
      hashDiff(baseDiff, baseFiles ?? []),
    ]);

    const sources: ReviewDiffPreviewSource[] = [
      {
        id: "working-tree",
        kind: "working-tree",
        title: "Uncommitted",
        baseRef: "HEAD",
        headRef: null,
        diff: dirtyDiff,
        ...(dirtyFiles === undefined ? {} : { files: dirtyFiles }),
        diffHash: dirtyDiffHash,
        truncated: dirtyTrackedResult.stdoutTruncated,
      },
      {
        id: "branch-range",
        kind: "branch-range",
        title: review.baseRef ? `Changes vs ${review.baseRef}` : "Changes",
        baseRef: review.baseRef,
        // For display only. The new side is the working tree.
        headRef: repository.currentBranch ?? "HEAD",
        diff: baseDiff,
        ...(baseFiles === undefined ? {} : { files: baseFiles }),
        diffHash: baseDiffHash,
        truncated: baseResult.stdoutTruncated,
      },
    ];

    return {
      cwd: input.cwd,
      generatedAt: yield* DateTime.now,
      sources,
    };
  });

  const reviewDiffFileError = (
    input: ReviewDiffFileContentsInput,
    detail: string,
    cause?: unknown,
  ) =>
    new GitCommandError({
      operation: "GitVcsDriver.getReviewDiffFileContents",
      command: "git",
      cwd: input.cwd,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const isPathWithinRoot = (root: string, candidate: string) => {
    const relative = path.relative(root, candidate);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };

  const readReviewFileAtRevision = Effect.fn("readReviewFileAtRevision")(function* (
    input: ReviewDiffFileContentsInput,
    revision: string,
    relativePath: string,
  ) {
    const result = yield* executeGit(
      "GitVcsDriver.getReviewDiffFileContents.revision",
      input.cwd,
      ["show", `${revision}:${relativePath}`],
      { maxOutputBytes: REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES },
    );
    if (result.stdout.includes("\0")) {
      return yield* reviewDiffFileError(input, `Cannot expand binary file '${relativePath}'.`);
    }
    return result.stdout;
  });

  const readWorkingTreeReviewFile = Effect.fn("readWorkingTreeReviewFile")(function* (
    input: ReviewDiffFileContentsInput,
    repositoryRoot: string,
  ) {
    const fileError = (stage: string, detail: string, cause?: unknown) =>
      new GitCommandError({
        operation: `GitVcsDriver.getReviewDiffFileContents.workingTree.${stage}`,
        command: stage,
        cwd: input.cwd,
        detail,
        ...(cause === undefined ? {} : { cause }),
      });
    const requestedPath = path.resolve(repositoryRoot, input.newPath);
    if (!isPathWithinRoot(repositoryRoot, requestedPath)) {
      return yield* fileError(
        "path.resolve",
        `Diff file '${input.newPath}' resolves outside the review workspace.`,
      );
    }

    const [realRepositoryRoot, realTarget] = yield* Effect.all([
      fileSystem.realPath(repositoryRoot),
      fileSystem.realPath(requestedPath),
    ]).pipe(
      Effect.mapError((cause) =>
        fileError("fs.realPath", `Could not resolve diff file '${input.newPath}'.`, cause),
      ),
    );
    if (!isPathWithinRoot(realRepositoryRoot, realTarget)) {
      return yield* fileError(
        "fs.realPath",
        `Diff file '${input.newPath}' resolves outside the review workspace.`,
      );
    }
    if (yield* isServerInternalPath(realTarget)) {
      return yield* fileError("fs.realPath", `Diff file '${input.newPath}' is not available.`);
    }

    const info = yield* fileSystem
      .stat(realTarget)
      .pipe(
        Effect.mapError((cause) =>
          fileError("fs.stat", `Could not inspect diff file '${input.newPath}'.`, cause),
        ),
      );
    if (info.type !== "File") {
      return yield* fileError("fs.stat", `Diff path '${input.newPath}' is not a file.`);
    }
    if (info.size > BigInt(REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES)) {
      return yield* fileError(
        "fs.stat",
        `Diff file '${input.newPath}' exceeds the 1 MB expansion limit.`,
      );
    }

    const bytes = yield* fileSystem
      .readFile(realTarget)
      .pipe(
        Effect.mapError((cause) =>
          fileError("fs.readFile", `Could not read diff file '${input.newPath}'.`, cause),
        ),
      );
    if (bytes.includes(0)) {
      return yield* fileError("fs.readFile", `Cannot expand binary file '${input.newPath}'.`);
    }
    return decodeGitText(bytes);
  });

  // Both views compare a commit with the working tree: HEAD for Uncommitted,
  // merge-base(base, HEAD) for Changes. The new side always comes from disk.
  const getReviewDiffFileContents = Effect.fn("getReviewDiffFileContents")(function* (
    input: ReviewDiffFileContentsInput,
  ) {
    const repositoryRoot = yield* runGitStdout(
      "GitVcsDriver.getReviewDiffFileContents.repositoryRoot",
      input.cwd,
      ["rev-parse", "--show-toplevel"],
    ).pipe(Effect.map((value) => value.trim()));
    if (repositoryRoot.length === 0) {
      return yield* reviewDiffFileError(input, "Could not resolve the Git repository root.");
    }
    const oldRevision =
      input.sourceKind === "working-tree"
        ? (input.baseRef ?? "HEAD")
        : (yield* resolveReviewMergeBase(input.cwd, null, input.baseRef ?? undefined)).mergeBase;
    const [oldContents, newContents] = yield* Effect.all(
      [
        input.changeType === "new"
          ? Effect.succeed("")
          : readReviewFileAtRevision(input, oldRevision, input.oldPath),
        input.changeType === "deleted"
          ? Effect.succeed("")
          : readWorkingTreeReviewFile(input, repositoryRoot),
      ],
      { concurrency: 2 },
    );
    return { oldContents, newContents };
  });

  const readConfigValue: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"] = (cwd, key) =>
    runGitStdout("GitVcsDriver.readConfigValue", cwd, ["config", "--get", key], true).pipe(
      Effect.map((stdout) => stdout.trim()),
      Effect.map((trimmed) => (trimmed.length > 0 ? trimmed : null)),
    );

  const readGitRefsSnapshot = Effect.fn("readGitRefsSnapshot")(function* (gitCommonDir: string) {
    const fetchCwd =
      path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
    const gitDirArgs = ["--git-dir", gitCommonDir] as const;
    const [refsResult, defaultRefResult, worktreeListResult, remoteNamesResult] = yield* Effect.all(
      [
        executeGitWithStableDiagnostics(
          "GitVcsDriver.listRefs.snapshotRefs",
          fetchCwd,
          [
            ...gitDirArgs,
            "for-each-ref",
            "--format=%(refname)%09%(committerdate:unix)%09%(symref)",
            "refs/heads",
            "refs/remotes",
          ],
          {
            timeoutMs: 30_000,
            maxOutputBytes: 16 * 1024 * 1024,
            fallbackErrorDetail: "Git ref snapshot enumeration failed.",
          },
        ),
        executeGit(
          "GitVcsDriver.listRefs.defaultRef",
          fetchCwd,
          [...gitDirArgs, "symbolic-ref", "refs/remotes/origin/HEAD"],
          {
            timeoutMs: 5_000,
            allowNonZeroExit: true,
          },
        ),
        executeGit(
          "GitVcsDriver.listRefs.worktreeList",
          fetchCwd,
          [...gitDirArgs, "worktree", "list", "--porcelain", "-z"],
          {
            timeoutMs: 30_000,
            allowNonZeroExit: true,
            maxOutputBytes: 16 * 1024 * 1024,
          },
        ),
        executeGit("GitVcsDriver.listRefs.remoteNames", fetchCwd, [...gitDirArgs, "remote"], {
          timeoutMs: 5_000,
          allowNonZeroExit: true,
        }),
      ],
      { concurrency: 2 },
    );

    const remoteNames =
      remoteNamesResult.exitCode === 0 ? parseRemoteNames(remoteNamesResult.stdout) : [];
    if (remoteNamesResult.exitCode !== 0 && remoteNamesResult.stderr.trim().length > 0) {
      yield* Effect.logWarning(
        `GitVcsDriver.listRefs: remote name lookup returned code ${remoteNamesResult.exitCode} for ${gitCommonDir}: ${remoteNamesResult.stderr.trim()}. Falling back to an empty remote name list.`,
      );
    }
    const defaultBranch =
      defaultRefResult.exitCode === 0
        ? defaultRefResult.stdout.trim().replace(/^refs\/remotes\/origin\//, "")
        : null;
    const parsedWorktreeEntries =
      worktreeListResult.exitCode === 0
        ? [...parseWorktreeBranchPaths(worktreeListResult.stdout)].map(
            ([branchName, worktreePath]) =>
              [branchName, path.normalize(path.resolve(worktreePath))] as const,
          )
        : [];
    const existingWorktreeEntries = yield* Effect.filter(
      parsedWorktreeEntries,
      ([, worktreePath]) =>
        fileSystem.stat(worktreePath).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 16 },
    );
    const worktreeMap = new Map(existingWorktreeEntries);
    const localBranches: Array<{ readonly ref: VcsRef; readonly lastCommit: number }> = [];
    const remoteBranches: Array<{ readonly ref: VcsRef; readonly lastCommit: number }> = [];

    for (const line of refsResult.stdout.split("\n")) {
      if (line.length === 0) continue;
      const [fullRefName, lastCommitRaw, symbolicTarget] = line.split("\t");
      if (!fullRefName || symbolicTarget) continue;
      const parsedLastCommit = Number.parseInt(lastCommitRaw ?? "0", 10);
      const lastCommit = Number.isFinite(parsedLastCommit) ? parsedLastCommit : 0;

      if (fullRefName.startsWith("refs/heads/")) {
        const name = fullRefName.slice("refs/heads/".length);
        localBranches.push({
          ref: {
            name,
            current: false,
            isRemote: false,
            isDefault: name === defaultBranch,
            worktreePath: worktreeMap.get(name) ?? null,
          },
          lastCommit,
        });
        continue;
      }
      if (!fullRefName.startsWith("refs/remotes/")) continue;

      const name = fullRefName.slice("refs/remotes/".length);
      const parsedRemoteRef = parseRemoteRefWithRemoteNames(name, remoteNames);
      const remoteBranch: VcsRef = {
        name,
        current: false,
        isRemote: true,
        isDefault:
          defaultBranch !== null &&
          parsedRemoteRef?.remoteName === "origin" &&
          parsedRemoteRef.branchName === defaultBranch,
        worktreePath: null,
        ...(parsedRemoteRef ? { remoteName: parsedRemoteRef.remoteName } : {}),
      };
      remoteBranches.push({ ref: remoteBranch, lastCommit });
    }

    const byRecencyThenName = (
      left: { readonly ref: VcsRef; readonly lastCommit: number },
      right: { readonly ref: VcsRef; readonly lastCommit: number },
    ) =>
      left.lastCommit !== right.lastCommit
        ? right.lastCommit - left.lastCommit
        : left.ref.name.localeCompare(right.ref.name);

    return {
      localBranches: localBranches.toSorted(byRecencyThenName).map(({ ref }) => ref),
      remoteBranches: remoteBranches.toSorted(byRecencyThenName).map(({ ref }) => ref),
      hasPrimaryRemote: remoteNames.includes("origin"),
    } satisfies GitRefsSnapshot;
  });

  const listRefsEpochByCommonDir = new Map<string, number>();
  let listRefsEpochSequence = 0;
  const bumpListRefsEpoch = (gitCommonDir: string): number => {
    const nextEpoch = ++listRefsEpochSequence;
    listRefsEpochByCommonDir.delete(gitCommonDir);
    listRefsEpochByCommonDir.set(gitCommonDir, nextEpoch);
    if (listRefsEpochByCommonDir.size > LIST_REFS_SNAPSHOT_CACHE_CAPACITY) {
      const oldestKey = listRefsEpochByCommonDir.keys().next().value;
      if (oldestKey !== undefined) {
        listRefsEpochByCommonDir.delete(oldestKey);
      }
    }
    return nextEpoch;
  };
  const listRefsGenerationByCommonDir = new Map<string, number>();
  let listRefsGenerationSequence = 0;
  const setListRefsGeneration = (gitCommonDir: string, generation: number): number => {
    listRefsGenerationByCommonDir.delete(gitCommonDir);
    listRefsGenerationByCommonDir.set(gitCommonDir, generation);
    if (listRefsGenerationByCommonDir.size > LIST_REFS_SNAPSHOT_CACHE_CAPACITY) {
      const oldestKey = listRefsGenerationByCommonDir.keys().next().value;
      if (oldestKey !== undefined) {
        listRefsGenerationByCommonDir.delete(oldestKey);
      }
    }
    return generation;
  };
  const currentListRefsGeneration = (gitCommonDir: string): number => {
    const current = listRefsGenerationByCommonDir.get(gitCommonDir);
    return current === undefined
      ? setListRefsGeneration(gitCommonDir, ++listRefsGenerationSequence)
      : setListRefsGeneration(gitCommonDir, current);
  };
  const bumpListRefsGeneration = (gitCommonDir: string): number =>
    setListRefsGeneration(gitCommonDir, ++listRefsGenerationSequence);
  const listRefsSnapshotCache = yield* Cache.makeWith(
    (cacheKey: GitRefsSnapshotCacheKey) => readGitRefsSnapshot(cacheKey.gitCommonDir),
    {
      capacity: LIST_REFS_SNAPSHOT_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? LIST_REFS_SNAPSHOT_CACHE_TTL : Duration.zero),
    },
  );
  const listRefsRefreshSnapshotCache = yield* Cache.makeWith(
    (cacheKey: GitRefsRefreshCacheKey) =>
      Effect.suspend(() => {
        const epoch = bumpListRefsEpoch(cacheKey.gitCommonDir);
        return Cache.get(
          listRefsSnapshotCache,
          new GitRefsSnapshotCacheKey({ gitCommonDir: cacheKey.gitCommonDir, epoch }),
        );
      }),
    {
      capacity: LIST_REFS_SNAPSHOT_CACHE_CAPACITY,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? LIST_REFS_REFRESH_COALESCE_TTL : LIST_REFS_REFRESH_FAILURE_COOLDOWN,
    },
  );
  const resolveListRefsSnapshot = Effect.fn("resolveListRefsSnapshot")(function* (
    gitCommonDir: string,
    refresh: boolean,
  ) {
    while (true) {
      const generation = currentListRefsGeneration(gitCommonDir);
      const currentEpoch = listRefsEpochByCommonDir.get(gitCommonDir);
      const snapshot =
        refresh || currentEpoch === undefined
          ? // The refresh cache owns the complete snapshot read, rather than only the
            // epoch bump. Slow repositories therefore remain singleflight for the
            // entire Git scan even when more refresh requests arrive after the
            // coalescing TTL would otherwise have elapsed.
            yield* Cache.get(
              listRefsRefreshSnapshotCache,
              new GitRefsRefreshCacheKey({ gitCommonDir, generation }),
            )
          : yield* Cache.get(
              listRefsSnapshotCache,
              new GitRefsSnapshotCacheKey({ gitCommonDir, epoch: currentEpoch }),
            );
      if (currentListRefsGeneration(gitCommonDir) === generation) {
        return snapshot;
      }
    }
  });
  const invalidateListRefsSnapshot = Effect.fn("invalidateListRefsSnapshot")(function* (
    cwd: string,
    gitCommonDir?: string | null,
  ) {
    const repositoryPathsCacheKey = normalizeRepositoryPathsCacheKey(cwd);
    const commonDir =
      gitCommonDir === undefined
        ? (yield* Cache.get(repositoryPathsCache, repositoryPathsCacheKey))?.gitCommonDir
        : gitCommonDir;
    if (commonDir == null) return;
    const previousGeneration = currentListRefsGeneration(commonDir);
    bumpListRefsGeneration(commonDir);
    bumpListRefsEpoch(commonDir);
    yield* Cache.invalidate(
      listRefsRefreshSnapshotCache,
      new GitRefsRefreshCacheKey({
        gitCommonDir: commonDir,
        generation: previousGeneration,
      }),
    );
    yield* Cache.invalidate(repositoryPathsRefreshCache, repositoryPathsCacheKey);
    yield* Cache.invalidate(repositoryPathsCache, repositoryPathsCacheKey);
  });

  const sha256Hex = (value: string) =>
    crypto
      .digest("SHA-256", new TextEncoder().encode(value))
      .pipe(Effect.map(Hex.encode), Effect.orDie);

  const readBranchPickerRefs = Effect.fn("GitVcsDriver.readBranchPickerRefs")(
    function* (cwd: string) {
      const result = yield* executeGit(
        "GitVcsDriver.readBranchPickerRefs",
        cwd,
        ["show-ref", "--head"],
        {
          allowNonZeroExit: true,
          maxOutputBytes: REF_SNAPSHOT_MAX_OUTPUT_BYTES,
        },
      );
      if (result.exitCode !== 0 || result.stdoutTruncated) return null;
      const visibleRefs = result.stdout
        .split("\n")
        .filter((line) => !line.includes(" refs/t3/checkpoints/"))
        .join("\n");
      const symbolicHead = yield* executeGit(
        "GitVcsDriver.readBranchPickerRefs",
        cwd,
        ["symbolic-ref", "--quiet", "HEAD"],
        { allowNonZeroExit: true },
      );
      if (symbolicHead.exitCode !== 0 && symbolicHead.exitCode !== 1) return null;
      const gitCommonDir = yield* resolveGitCommonDir(cwd);
      const shallowPath = path.join(gitCommonDir, "shallow");
      const shallow = (yield* fileSystem.exists(shallowPath))
        ? yield* fileSystem.readFileString(shallowPath)
        : "";
      return `${visibleRefs}\0${symbolicHead.stdout}\0${shallow}`;
    },
    Effect.orElseSucceed(() => null),
  );

  const lastRefSnapshotDigestByCwd = new Map<string, string>();
  const readRefSnapshot: GitVcsDriver.GitVcsDriver["Service"]["readRefSnapshot"] = Effect.fn(
    "GitVcsDriver.readRefSnapshot",
  )(
    function* (cwd) {
      const gitCommonDir = yield* resolveGitCommonDir(cwd);
      const snapshot = yield* readBranchPickerRefs(cwd);
      // Clients reload the branch list when this changes or is missing, so a coalesced list read
      // before the change must not answer that reload.
      const snapshotDigest = snapshot === null ? null : yield* sha256Hex(snapshot);
      if (snapshotDigest === null || lastRefSnapshotDigestByCwd.get(cwd) !== snapshotDigest) {
        lastRefSnapshotDigestByCwd.delete(cwd);
        if (snapshotDigest !== null) lastRefSnapshotDigestByCwd.set(cwd, snapshotDigest);
        if (lastRefSnapshotDigestByCwd.size > REPOSITORY_PATHS_CACHE_CAPACITY) {
          const oldestCwd = lastRefSnapshotDigestByCwd.keys().next().value;
          if (oldestCwd !== undefined) lastRefSnapshotDigestByCwd.delete(oldestCwd);
        }
        yield* invalidateListRefsSnapshot(cwd, gitCommonDir);
      }
      return snapshot;
    },
    Effect.orElseSucceed(() => null),
  );

  const listRefs: GitVcsDriver.GitVcsDriver["Service"]["listRefs"] = Effect.fn("listRefs")(
    function* (input) {
      const repositoryPaths = yield* resolveRepositoryPaths(input.cwd, input.refresh === true).pipe(
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
      if (repositoryPaths === null) {
        return {
          refs: [],
          isRepo: false,
          hasPrimaryRemote: false,
          nextCursor: null,
          totalCount: 0,
        };
      }

      const snapshot = yield* resolveListRefsSnapshot(
        repositoryPaths.gitCommonDir,
        input.refresh === true,
      );
      const hasCurrentWorktreeBranch =
        repositoryPaths.worktreeRoot !== null &&
        snapshot.localBranches.some((ref) => ref.worktreePath === repositoryPaths.worktreeRoot);
      const localBranches = snapshot.localBranches.map((ref) => ({
        ...ref,
        current: hasCurrentWorktreeBranch
          ? ref.worktreePath === repositoryPaths.worktreeRoot
          : ref.name === repositoryPaths.currentBranch,
      }));
      const combinedBranches = input.includeMatchingRemoteRefs
        ? [...localBranches, ...snapshot.remoteBranches]
        : dedupeRemoteBranchesWithLocalMatches([...localBranches, ...snapshot.remoteBranches]);
      // Keep current/default refs on the first page even when the default
      // only exists as origin/<default> (remote refs sort after all locals).
      const allBranches = combinedBranches.toSorted((left, right) => {
        const leftPriority = left.current ? 0 : left.isDefault ? 1 : 2;
        const rightPriority = right.current ? 0 : right.isDefault ? 1 : 2;
        return leftPriority - rightPriority;
      });
      const branchesForKind =
        input.refKind === "local"
          ? allBranches.filter((ref) => !ref.isRemote)
          : input.refKind === "remote"
            ? allBranches.filter((ref) => ref.isRemote)
            : allBranches;
      const refs = paginateBranches({
        refs: filterBranchesForListQuery(branchesForKind, input.query),
        cursor: input.cursor,
        limit: input.limit,
      });

      return {
        refs: [...refs.refs],
        isRepo: true,
        hasPrimaryRemote: snapshot.hasPrimaryRemote,
        nextCursor: refs.nextCursor,
        totalCount: refs.totalCount,
      };
    },
  );

  const updateWorktreeSubmodules: GitVcsDriver.GitVcsDriver["Service"]["updateWorktreeSubmodules"] =
    Effect.fn("updateWorktreeSubmodules")(function* (worktreePath, options) {
      const progress = options?.progress;
      // Ask HEAD rather than the working tree: sparse patterns can leave .gitmodules out.
      // `ls-tree` lists nothing for a missing file and fails only when it cannot read HEAD.
      const hasGitmodules = (repositoryPath: string) =>
        runGitStdout("GitVcsDriver.createWorktree.findSubmodules", repositoryPath, [
          "ls-tree",
          "-z",
          "HEAD",
          "--",
          ".gitmodules",
        ]).pipe(Effect.map((entry) => entry.length > 0));
      // worktree add leaves submodules empty, potentially omitting project skills, tools or source.
      const probe = yield* hasGitmodules(worktreePath).pipe(Effect.option);
      if (probe._tag === "None") return;
      const hasSubmodules = probe.value;
      const submoduleMode = !hasSubmodules
        ? { value: "none" as const, source: "environment" as const }
        : resolveProjectFileBackedSetting(
            "worktreeSubmodules",
            options?.submodules ?? null,
            options?.submodules != null
              ? null
              : // Read HEAD for the same reason: sparse patterns can leave t3.json out too.
                yield* executeGit(
                  "GitVcsDriver.createWorktree.readProjectFile",
                  worktreePath,
                  ["show", `HEAD:${T3_PROJECT_FILE_NAME}`],
                  { allowNonZeroExit: true },
                ).pipe(
                  Effect.flatMap((result) => {
                    if (result.exitCode !== 0) return Effect.succeed(null);
                    const file = parseT3ProjectFile(result.stdout);
                    return file === null
                      ? Effect.logWarning(
                          "t3.json is invalid; initializing submodules recursively",
                          {
                            worktreePath,
                          },
                        ).pipe(Effect.as(null))
                      : Effect.succeed(file);
                  }),
                  Effect.orElseSucceed(() => null),
                ),
          );
      if (hasSubmodules && submoduleMode.value === "none" && progress?.onSubmodulesDisabled) {
        yield* progress.onSubmodulesDisabled({
          source: submoduleMode.source === "t3.json" ? "t3.json" : "settings",
        });
      }
      if (submoduleMode.value !== "none") {
        if (progress?.onSubmodulesStarted) {
          yield* progress.onSubmodulesStarted();
        }
        const onSubmoduleLine = progress?.onSubmoduleLine;
        const updateSubmodules = (paths: readonly string[], cwd = worktreePath) =>
          runGit(
            "GitVcsDriver.createWorktree.updateSubmodules",
            cwd,
            [
              "submodule",
              "update",
              "--init",
              ...(submoduleMode.value === "recursive" ? ["--recursive"] : []),
              // Git reports transfer progress to a pipe only when forced.
              ...(onSubmoduleLine ? ["--progress"] : []),
              // A clone left by a failed update already has HEAD at the gitlink, so Git would skip it.
              // Literal, so `lib[1]` cannot also match a populated `lib1` and discard its edits.
              // --checkout, since a configured merge or rebase would not fill an existing clone.
              ...(paths.length > 0
                ? ["--force", "--checkout", "--", ...paths.map((entry) => `:(literal)${entry}`)]
                : []),
            ],
            {
              // Cloning scales with remote size; let it finish or be cancelled, like worktree add.
              timeoutMs: null,
              ...(onSubmoduleLine
                ? {
                    env: { LANGUAGE: "C" },
                    progress: { onStdoutLine: onSubmoduleLine, onStderrLine: onSubmoduleLine },
                    // Progress for many submodules can pass the output cap; truncate instead of failing.
                    appendTruncationMarker: true,
                    keepLineCallbacksAfterTruncation: true,
                  }
                : {}),
            },
          );
        // Git clones a submodule before checking it out, and a failed clone elsewhere or a stopped
        // update can leave a clone that was never checked out. Its HEAD already matches the gitlink,
        // so Git skips it unless forced; a clone with no index has no checkout whose edits to lose.
        // Recursive mode looks inside checked-out submodules too, where the same can happen.
        const checkOutUncheckedSubmodules: (
          repositoryPath: string,
        ) => Effect.Effect<void, GitCommandError> = Effect.fn(
          "GitVcsDriver.createWorktree.checkOutUncheckedSubmodules",
        )(function* (repositoryPath) {
          if (!(yield* hasGitmodules(repositoryPath))) return;
          const listInput = {
            operation: "GitVcsDriver.createWorktree.listSubmodules",
            cwd: repositoryPath,
            // HEAD, not the working tree: sparse patterns can leave .gitmodules out.
            args: [
              "config",
              "-z",
              "--blob",
              "HEAD:.gitmodules",
              "--get-regexp",
              "^submodule\..*\.path$",
            ],
          };
          const listed = yield* executeGit(listInput.operation, listInput.cwd, listInput.args, {
            allowNonZeroExit: true,
          });
          // Exit 1 means no submodule declares a path.
          if (listed.exitCode !== 0 && listed.exitCode !== 1) {
            const reason = classifyGitFailure(listed.stderr);
            return yield* new GitCommandError({
              ...gitCommandContext(listInput),
              ...(reason === null ? {} : { reason }),
              detail: "Git command exited with a non-zero status.",
              ...(listed.exitCode === null ? {} : { exitCode: listed.exitCode }),
              stdoutLength: listed.stdout.length,
              stderrLength: listed.stderr.length,
            });
          }
          // Records are "submodule.<name>.path\n<path>".
          const declaredPaths = splitNullSeparatedPaths(
            listed.exitCode === 0 ? listed.stdout : "",
            false,
          ).flatMap((record) => {
            const newline = record.indexOf("\n");
            if (newline === -1) return [];
            // .gitmodules paths use "/"; keep only those that resolve strictly inside the repository.
            const declared = record.slice(newline + 1);
            const segments: string[] = [];
            for (const segment of declared.split("/")) {
              if (segment === "" || segment === ".") continue;
              if (segment !== "..") segments.push(segment);
              else if (segments.pop() === undefined) return [];
            }
            return declared.startsWith("/") || segments.length === 0 ? [] : [segments.join("/")];
          });
          // .gitmodules is only a declaration; a path that is not a gitlink in HEAD (the repository
          // itself, a folder, a symlink) would recurse into what is already being checked.
          const submodulePaths =
            declaredPaths.length === 0
              ? []
              : splitNullSeparatedPaths(
                  yield* runGitStdout("GitVcsDriver.createWorktree.listGitlinks", repositoryPath, [
                    "--literal-pathspecs",
                    "ls-tree",
                    "-z",
                    "HEAD",
                    "--",
                    ...declaredPaths,
                  ]),
                  false,
                ).flatMap((entry) => {
                  // Entries are "<mode> <type> <object>\t<path>".
                  const tab = entry.indexOf("\t");
                  const entryPath = entry.slice(tab + 1);
                  return tab !== -1 &&
                    entry.startsWith("160000 ") &&
                    declaredPaths.includes(entryPath)
                    ? [entryPath]
                    : [];
                });
          const states = yield* Effect.forEach(submodulePaths, (submodulePath) => {
            const submoduleDir = path.join(repositoryPath, submodulePath);
            return fileSystem.exists(path.join(submoduleDir, ".git")).pipe(
              Effect.orElseSucceed(() => false),
              Effect.flatMap((cloned) =>
                cloned
                  ? runGitStdout("GitVcsDriver.createWorktree.findSubmoduleIndex", submoduleDir, [
                      "rev-parse",
                      "--git-path",
                      "index",
                    ]).pipe(
                      Effect.flatMap((index) =>
                        fileSystem
                          .exists(path.resolve(submoduleDir, index.trim()))
                          .pipe(Effect.orElseSucceed(() => false)),
                      ),
                      Effect.map((hasIndex) =>
                        hasIndex ? ("checkedOut" as const) : ("unchecked" as const),
                      ),
                    )
                  : Effect.succeed("absent" as const),
              ),
              Effect.map((state) => ({ submodulePath, submoduleDir, state })),
            );
          });
          const uncheckedPaths = states
            .filter(({ state }) => state === "unchecked")
            .map(({ submodulePath }) => submodulePath);
          if (uncheckedPaths.length > 0) {
            yield* updateSubmodules(uncheckedPaths, repositoryPath);
          }
          if (submoduleMode.value === "recursive") {
            yield* Effect.forEach(
              states.filter(({ state }) => state === "checkedOut"),
              ({ submoduleDir }) => checkOutUncheckedSubmodules(submoduleDir),
              { discard: true },
            );
          }
        });
        // Registering submodule URLs writes the shared config; the clones that follow do not.
        yield* runGit(
          "GitVcsDriver.createWorktree.initSubmodules",
          worktreePath,
          ["submodule", "init"],
          { writesSharedConfig: true },
        ).pipe(
          Effect.andThen(checkOutUncheckedSubmodules(worktreePath)),
          Effect.andThen(updateSubmodules([])),
          Effect.matchEffect({
            onFailure: (cause) =>
              Effect.logWarning(
                "worktree submodule checkout failed; submodules may be incomplete",
                {
                  worktreePath,
                  cause,
                },
              ).pipe(
                Effect.andThen(
                  checkOutUncheckedSubmodules(worktreePath).pipe(
                    Effect.catch((retryCause) =>
                      Effect.logWarning("could not check out the submodules that did clone", {
                        worktreePath,
                        cause: retryCause,
                      }),
                    ),
                  ),
                ),
                Effect.andThen(
                  progress?.onSubmodulesFinished
                    ? progress.onSubmodulesFinished({ ok: false, detail: cause.message })
                    : Effect.void,
                ),
              ),
            onSuccess: () =>
              progress?.onSubmodulesFinished
                ? progress.onSubmodulesFinished({ ok: true, detail: null })
                : Effect.void,
          }),
        );
      }
    });

  const createWorktree: GitVcsDriver.GitVcsDriver["Service"]["createWorktree"] = Effect.fn(
    "createWorktree",
  )(function* (input, options) {
    const targetBranch = input.newRefName ?? input.refName;
    const repoName = path.basename(input.cwd);
    let worktreePath = input.path;
    if (worktreePath == null) {
      const parentDir = resolveWorktreesDirectory(
        options?.worktreesDirectory ?? "",
        worktreesDir,
        path,
      );
      if (parentDir === null) {
        return yield* new GitCommandError({
          operation: "GitVcsDriver.createWorktree",
          command: "git worktree add",
          cwd: input.cwd,
          detail: `The worktree location "${options?.worktreesDirectory}" must be an absolute folder on this machine, not a drive root. Change it in Settings → Storage.`,
        });
      }
      let directoryName = targetBranch.replace(/\//g, "-");
      // Leave room for files beneath the worktree on Windows, regardless of branch length.
      if (directoryName.length > 40) {
        const digest = yield* crypto
          .digest("SHA-256", new TextEncoder().encode(targetBranch))
          .pipe(Effect.orDie);
        // Avoid splitting a surrogate pair, which Git would list back as a different path.
        const prefix = directoryName.slice(0, 23).replace(/[\uD800-\uDBFF]$/, "");
        directoryName = `${prefix}-${Hex.encode(digest).slice(0, 16)}`;
      }
      worktreePath = path.join(parentDir, repoName, directoryName);
    }
    if (input.newRefName) {
      yield* createBranchAt(
        "GitVcsDriver.createWorktree.createBranch",
        { cwd: input.cwd, branch: input.newRefName, startPoint: input.refName },
        "git worktree add failed",
      );
    }
    const args = ["worktree", "add", "--", worktreePath, input.newRefName ?? input.refName];
    const progress = options?.progress;
    const onCheckoutProgress = progress?.onCheckoutProgress;

    const checkoutWorkers = (yield* readConfigValue(input.cwd, "checkout.workers")) ?? "0";
    yield* executeGit(
      "GitVcsDriver.createWorktree",
      input.cwd,
      ["-c", `checkout.workers=${checkoutWorkers}`, ...args],
      {
        fallbackErrorDetail: "git worktree add failed",
        // Large checkouts and post-checkout hooks can legitimately run for many
        // minutes; a fixed deadline kills them and leaves an orphaned worktree.
        timeoutMs: null,
        ...(onCheckoutProgress
          ? {
              // Git only prints checkout progress when stderr is a tty or the
              // delay elapsed. GIT_PROGRESS_DELAY=0 forces it through the pipe.
              env: { GIT_PROGRESS_DELAY: "0", LC_ALL: "C" },
              progress: {
                onStderrLine: (line: string) => {
                  const parsed = parseGitCheckoutProgressLine(line);
                  return parsed ? onCheckoutProgress(parsed) : Effect.void;
                },
              },
            }
          : {}),
      },
    );

    if (progress?.onWorktreeClaimed) {
      yield* progress.onWorktreeClaimed(worktreePath);
    }

    yield* updateWorktreeSubmodules(worktreePath, options);

    if (input.newRefName && input.baseRefName) {
      const remoteNames = yield* listRemoteNames(input.cwd).pipe(Effect.orElseSucceed(() => []));
      const parsedBaseRef = parseRemoteRefWithRemoteNames(
        input.baseRefName,
        remoteNames.toSorted((left, right) => right.length - left.length),
      );
      const baseBranch = parsedBaseRef?.branchName ?? input.baseRefName;
      yield* writeConfigValue(
        input.cwd,
        `branch.${input.newRefName}.gh-merge-base`,
        baseBranch,
      ).pipe(
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.logWarning("could not record the worktree's base branch", { cause }),
        }),
      );
    }

    return {
      worktree: {
        path: worktreePath,
        refName: targetBranch,
      },
    };
  });

  const fetchPullRequestBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchPullRequestBranch"] =
    Effect.fn("fetchPullRequestBranch")(function* (input) {
      const remoteName = yield* resolvePrimaryRemoteName(input.cwd);
      yield* executeGit(
        "GitVcsDriver.fetchPullRequestBranch",
        input.cwd,
        [
          "fetch",
          "--quiet",
          "--no-tags",
          remoteName,
          `+refs/pull/${input.prNumber}/head:refs/heads/${input.branch}`,
        ],
        {
          fallbackErrorDetail: "git fetch pull request branch failed",
        },
      );
    });

  const resolveCommit: GitVcsDriver.GitVcsDriver["Service"]["resolveCommit"] = Effect.fn(
    "resolveCommit",
  )(function* (input) {
    const commitSha = yield* runGitStdout("GitVcsDriver.resolveCommit", input.cwd, [
      "rev-parse",
      "--verify",
      `${input.revision}^{commit}`,
    ]).pipe(Effect.map((stdout) => stdout.trim()));

    return { commitSha };
  });

  const fetchPullRequestHeadCommit: GitVcsDriver.GitVcsDriver["Service"]["fetchPullRequestHeadCommit"] =
    Effect.fn("fetchPullRequestHeadCommit")(function* (input) {
      const remoteName = yield* resolvePrimaryRemoteName(input.cwd);
      // No refspec destination: the pull head lands in FETCH_HEAD (per worktree) instead of a
      // branch, which is the only way to read it while that branch is checked out somewhere.
      yield* executeGit(
        "GitVcsDriver.fetchPullRequestHeadCommit",
        input.cwd,
        ["fetch", "--quiet", "--no-tags", remoteName, `refs/pull/${input.prNumber}/head`],
        {
          fallbackErrorDetail: "git fetch pull request head failed",
        },
      );

      return yield* resolveCommit({ cwd: input.cwd, revision: "FETCH_HEAD" });
    });

  const refreshCheckedOutBranch: GitVcsDriver.GitVcsDriver["Service"]["refreshCheckedOutBranch"] =
    Effect.fn("refreshCheckedOutBranch")(function* (input) {
      const readHeadRef = executeGit(
        "GitVcsDriver.refreshCheckedOutBranch.headRef",
        input.cwd,
        ["symbolic-ref", "--quiet", "HEAD"],
        { timeoutMs: 5_000, allowNonZeroExit: true },
      ).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)));
      const { commitSha: headCommit } = yield* resolveCommit({ cwd: input.cwd, revision: "HEAD" });
      if (headCommit === input.targetCommit) {
        if (input.branch === undefined) return { headCommit, moved: false, onTarget: true };
        // Another branch can sit at the same commit, and a switch can land between reads, so
        // confirm the requested branch stays checked out while its own tip is at the target.
        const branchRef = `refs/heads/${input.branch}`;
        const onTarget =
          (yield* readHeadRef) === branchRef &&
          (yield* resolveCommit({ cwd: input.cwd, revision: branchRef })).commitSha ===
            input.targetCommit &&
          (yield* readHeadRef) === branchRef;
        return { headCommit, moved: false, onTarget };
      }

      const worktreeChanges = yield* runGitStdout(
        "GitVcsDriver.refreshCheckedOutBranch.status",
        input.cwd,
        ["status", "--porcelain"],
      );
      if (worktreeChanges.trim().length > 0) {
        return { headCommit, moved: false, onTarget: false };
      }

      const isAncestor = yield* executeGit(
        "GitVcsDriver.refreshCheckedOutBranch.isAncestor",
        input.cwd,
        ["merge-base", "--is-ancestor", headCommit, input.targetCommit],
        { allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.exitCode === 0));
      // A rewritten head (rebase, squash, amend) does not descend from the checkout, so it can
      // only be taken by resetting. That is lossless exactly when the tree is clean and HEAD
      // never left the commit the upstream held before the fetch.
      if (!isAncestor && headCommit !== input.resetWhenHeadCommit) {
        return { headCommit, moved: false, onTarget: false };
      }

      const lockFailed = (cause: unknown) =>
        new GitCommandError({
          operation: "GitVcsDriver.refreshCheckedOutBranch.lockIndex",
          command: "lock index",
          cwd: input.cwd,
          detail: "Git index is locked by another command.",
          cause,
        });
      // Git's relative paths use the physical cwd, even when the project uses a symlink.
      const indexPath = path.resolve(
        yield* fileSystem.realPath(input.cwd).pipe(Effect.mapError(lockFailed)),
        yield* runGitStdout("GitVcsDriver.refreshCheckedOutBranch.indexPath", input.cwd, [
          "rev-parse",
          "--git-path",
          "index",
        ]).pipe(Effect.map((stdout) => stdout.trim())),
      );
      const lockPath = `${indexPath}.lock`;
      let lockHeld = false;
      // Holding index.lock keeps git switch, merge and reset from starting, so HEAD names the same
      // branch from the check below until the index is committed; the move edits that locked index.
      return yield* Effect.gen(function* () {
        yield* Effect.scoped(fileSystem.open(lockPath, { flag: "wx" })).pipe(
          Effect.mapError(lockFailed),
        );
        lockHeld = true;
        yield* fileSystem.copyFile(indexPath, lockPath).pipe(Effect.mapError(lockFailed));
        // A fresh index mtime would let git trust racily clean entries and overwrite an edit.
        const indexStat = yield* fileSystem.stat(indexPath).pipe(Effect.mapError(lockFailed));
        if (Option.isSome(indexStat.atime) && Option.isSome(indexStat.mtime)) {
          yield* fileSystem
            .utimes(lockPath, indexStat.atime.value, indexStat.mtime.value)
            .pipe(Effect.mapError(lockFailed));
        }
        const headRef = yield* readHeadRef;
        const { commitSha: lockedHead } = yield* resolveCommit({
          cwd: input.cwd,
          revision: "HEAD",
        });
        if (
          lockedHead !== headCommit ||
          (input.branch !== undefined && headRef !== `refs/heads/${input.branch}`)
        ) {
          return { headCommit: lockedHead, moved: false, onTarget: false };
        }

        if (!isAncestor) {
          // Retain the reset-away commit; rewritten remote heads no longer provide a path back.
          yield* executeGit(
            "GitVcsDriver.refreshCheckedOutBranch.keepPrevious",
            input.cwd,
            ["update-ref", "refs/t3code/pre-refresh", headCommit],
            { fallbackErrorDetail: "git failed to record the previous checkout commit" },
          );
        }

        const lockedIndex = { GIT_INDEX_FILE: lockPath };
        const checkout = (from: string, to: string) =>
          executeGit(
            "GitVcsDriver.refreshCheckedOutBranch.move",
            input.cwd,
            // A two-way merge refuses to overwrite edits racing our cleanliness check.
            ["read-tree", "-m", "-u", from, to],
            {
              env: lockedIndex,
              // Killing a slow checkout partway through strands a half-updated working tree.
              timeoutMs: null,
              fallbackErrorDetail: "git failed to move the checkout onto the pull request head",
            },
          );
        // Uninterruptible so a cancelled refresh cannot leave the files, branch and index apart.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            yield* checkout(headCommit, input.targetCommit);
            // Moves only the branch HEAD named under the lock, and only from the commit just checked.
            yield* executeGit(
              "GitVcsDriver.refreshCheckedOutBranch.moveRef",
              input.cwd,
              [
                "update-ref",
                "-m",
                `refresh: moving to ${input.targetCommit}`,
                ...(headRef === null ? ["--no-deref", "HEAD"] : [headRef]),
                input.targetCommit,
                headCommit,
              ],
              { fallbackErrorDetail: "git failed to move the branch onto the pull request head" },
            ).pipe(
              Effect.tapError(() => checkout(input.targetCommit, headCommit).pipe(Effect.ignore)),
            );
            yield* fileSystem.rename(lockPath, indexPath).pipe(Effect.mapError(lockFailed));
            lockHeld = false;
          }),
        );
        return { headCommit: input.targetCommit, moved: true, onTarget: true };
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            lockHeld
              ? fileSystem.remove(lockPath, { force: true }).pipe(Effect.ignore)
              : Effect.void,
          ),
        ),
      );
    });

  const fetchRemote: GitVcsDriver.GitVcsDriver["Service"]["fetchRemote"] = Effect.fn("fetchRemote")(
    function* (input) {
      const args = ["fetch", "--quiet", input.remoteName];
      const options = {
        env: STATUS_UPSTREAM_REFRESH_ENV,
        fallbackErrorDetail: `git fetch ${input.remoteName} failed`,
      };
      const fetchAll = executeGitWithStableDiagnostics(
        "GitVcsDriver.fetchRemote",
        input.cwd,
        args,
        {
          ...options,
          allowNonZeroExit: true,
        },
      ).pipe(
        Effect.flatMap((result) =>
          result.exitCode === 0
            ? Effect.void
            : Effect.fail(
                new GitCommandError({
                  ...gitCommandContext({
                    operation: "GitVcsDriver.fetchRemote",
                    cwd: input.cwd,
                    args,
                  }),
                  detail: fetchFailureDetail(result.stderr) ?? options.fallbackErrorDetail,
                  ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
                  stdoutLength: result.stdout.length,
                  stderrLength: result.stderr.length,
                }),
              ),
        ),
      );
      if (input.refName === undefined) {
        yield* fetchAll;
        yield* resolveGitCommonDir(input.cwd).pipe(
          Effect.flatMap((gitCommonDir) => refreshRemoteHead(gitCommonDir, input.remoteName)),
          Effect.ignore,
        );
        return;
      }
      const branch =
        parseRemoteRefWithRemoteNames(input.refName, [input.remoteName])?.branchName ??
        input.refName;
      const scopedArgs = [
        ...args,
        `+refs/heads/${branch}:refs/remotes/${input.remoteName}/${branch}`,
      ];
      const result = yield* executeGitWithStableDiagnostics(
        "GitVcsDriver.fetchRemote",
        input.cwd,
        scopedArgs,
        { ...options, allowNonZeroExit: true },
      );
      if (result.exitCode === 0) return;
      if (
        result.stderr
          .split(/\r?\n/)
          .includes(`fatal: couldn't find remote ref refs/heads/${branch}`)
      ) {
        return yield* fetchAll.pipe(Effect.asVoid);
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.fetchRemote",
          cwd: input.cwd,
          args: scopedArgs,
        }),
        detail: fetchFailureDetail(result.stderr) ?? options.fallbackErrorDetail,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      });
    },
  );

  const resolveRemoteTrackingCommit: GitVcsDriver.GitVcsDriver["Service"]["resolveRemoteTrackingCommit"] =
    Effect.fn("resolveRemoteTrackingCommit")(function* (input) {
      const remoteNames = yield* listRemoteNames(input.cwd);
      const parsedRemoteRef = parseRemoteRefWithRemoteNames(
        input.refName,
        remoteNames.toSorted((left, right) => right.length - left.length),
      );
      const remoteRefName =
        parsedRemoteRef?.remoteRef ?? `${input.fallbackRemoteName}/${input.refName}`;
      const commitSha = yield* runGitStdout("GitVcsDriver.resolveRemoteTrackingCommit", input.cwd, [
        "rev-parse",
        "--verify",
        `refs/remotes/${remoteRefName}^{commit}`,
      ]).pipe(Effect.map((stdout) => stdout.trim()));

      return { commitSha, remoteRefName };
    });

  const fetchRemoteBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchRemoteBranch"] = Effect.fn(
    "fetchRemoteBranch",
  )(function* (input) {
    yield* runGit("GitVcsDriver.fetchRemoteBranch.fetch", input.cwd, [
      "fetch",
      "--quiet",
      "--no-tags",
      input.remoteName,
      `+refs/heads/${input.remoteBranch}:refs/remotes/${input.remoteName}/${input.remoteBranch}`,
    ]);

    const localBranchAlreadyExists = yield* branchExists(input.cwd, input.localBranch);
    const targetRef = `${input.remoteName}/${input.remoteBranch}`;
    if (!localBranchAlreadyExists) {
      return yield* createBranchAt(
        "GitVcsDriver.fetchRemoteBranch.materialize",
        { cwd: input.cwd, branch: input.localBranch, startPoint: targetRef },
        "git branch create failed",
      );
    }
    yield* runGit(
      "GitVcsDriver.fetchRemoteBranch.materialize",
      input.cwd,
      ["branch", "--force", "--", input.localBranch, targetRef],
      { writesSharedConfig: true },
    );
  });

  const fetchRemoteTrackingBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchRemoteTrackingBranch"] =
    Effect.fn("fetchRemoteTrackingBranch")(function* (input) {
      yield* runGit("GitVcsDriver.fetchRemoteTrackingBranch", input.cwd, [
        "fetch",
        "--quiet",
        "--no-tags",
        input.remoteName,
        `+refs/heads/${input.remoteBranch}:refs/remotes/${input.remoteName}/${input.remoteBranch}`,
      ]);
    });

  const setBranchUpstream: GitVcsDriver.GitVcsDriver["Service"]["setBranchUpstream"] = (input) =>
    executeGitWithStableDiagnostics(
      "GitVcsDriver.setBranchUpstream",
      input.cwd,
      [
        "branch",
        "--set-upstream-to",
        `${input.remoteName}/${input.remoteBranch}`,
        "--",
        input.branch,
      ],
      { writesSharedConfig: true },
    ).pipe(retryWhileConfigLocked, Effect.asVoid);

  const removeWorktree: GitVcsDriver.GitVcsDriver["Service"]["removeWorktree"] = Effect.fn(
    "removeWorktree",
  )(function* (input) {
    // `safe.bareRepository=explicit` refuses to discover a bare repository from its own folder.
    // When `input.cwd` IS the worktree's common bare git dir, pass `--git-dir` explicitly so Git
    // accepts it without loosening ownership verification for any other repository.
    const explicitBareGitDir = yield* Effect.gen(function* () {
      const worktreeCommon = yield* readGitCommonDir(input.path).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (worktreeCommon === null) return null;
      const realCwd = yield* fileSystem
        .realPath(input.cwd)
        .pipe(Effect.orElseSucceed(() => path.resolve(input.cwd)));
      return path.relative(realCwd, worktreeCommon) === "" ? worktreeCommon : null;
    });
    // Git refuses to remove a worktree with untracked files unless forced, but
    // its check honors `status.showUntrackedFiles=no` and would delete them.
    const args = [
      ...(explicitBareGitDir !== null ? [`--git-dir=${explicitBareGitDir}`] : []),
      "-c",
      "status.showUntrackedFiles=normal",
      "worktree",
      "remove",
    ];
    if (input.force) {
      args.push("--force");
    }
    args.push(input.path);
    const result = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.removeWorktree",
      input.cwd,
      args,
      {
        // Removing dependency-heavy worktrees is filesystem-bound and can take
        // minutes, especially on Windows. Keep it bounded without interrupting
        // git midway through cleanup.
        timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
        allowNonZeroExit: true,
      },
    );
    if (result.exitCode === 0) {
      return;
    }
    // Threads can share a worktree path, and worktrees get removed or pruned
    // outside the app, so a worktree that is already gone is a no-op rather
    // than an error. Prune so no stale registration lingers to block a later
    // `worktree add` at the same path.
    const alreadyGone =
      isMissingWorktreeStderr(result.stderr) &&
      !(yield* fileSystem.exists(input.path).pipe(Effect.orElseSucceed(() => false)));
    if (alreadyGone) {
      yield* pruneWorktrees({ cwd: input.cwd });
      return;
    }
    // Raw stderr stays out of both the wire error and the log (it can carry
    // secrets); log bounded diagnostics so a genuine failure is visible
    // server-side.
    yield* Effect.logWarning(
      `GitVcsDriver.removeWorktree: git worktree remove exited with code ${result.exitCode} for ${input.path} (stderr length ${result.stderr.length}).`,
    );
    return yield* new GitCommandError({
      ...gitCommandContext({ operation: "GitVcsDriver.removeWorktree", cwd: input.cwd, args }),
      detail: "git worktree remove failed",
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      stdoutLength: result.stdout.length,
      stderrLength: result.stderr.length,
    });
  });

  const pruneWorktrees: GitVcsDriver.GitVcsDriver["Service"]["pruneWorktrees"] = Effect.fn(
    "pruneWorktrees",
  )(function* (input) {
    yield* executeGit("GitVcsDriver.pruneWorktrees", input.cwd, ["worktree", "prune"], {
      timeoutMs: 15_000,
      fallbackErrorDetail: "git worktree prune failed",
    });
  });

  const deleteLocalBranch: GitVcsDriver.GitVcsDriver["Service"]["deleteLocalBranch"] = Effect.fn(
    "deleteLocalBranch",
  )(function* (input) {
    yield* executeGit(
      "GitVcsDriver.deleteLocalBranch",
      input.cwd,
      ["branch", input.force === true ? "-D" : "-d", "--", input.refName],
      {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch delete failed",
        // Under contention Git deletes the ref but can leave its config section.
        writesSharedConfig: true,
      },
    );
  });

  const renameBranch: GitVcsDriver.GitVcsDriver["Service"]["renameBranch"] = Effect.fn(
    "renameBranch",
  )(function* (input) {
    if (input.oldBranch === input.newBranch) {
      return { branch: input.newBranch };
    }
    const targetBranch = input.exactName
      ? input.newBranch
      : yield* resolveAvailableBranchName(input.cwd, input.newBranch);

    yield* executeGit(
      "GitVcsDriver.renameBranch",
      input.cwd,
      ["branch", "-m", "--", input.oldBranch, targetBranch],
      {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch rename failed",
        writesSharedConfig: true,
      },
    );

    return { branch: targetBranch };
  });

  const switchRef: GitVcsDriver.GitVcsDriver["Service"]["switchRef"] = Effect.fn("switchRef")(
    function* (input) {
      const [localInputExists, remoteExists] = yield* Effect.all(
        [
          executeGit(
            "GitVcsDriver.switchRef.localInputExists",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/heads/${input.refName}`],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(Effect.map((result) => result.exitCode === 0)),
          executeGit(
            "GitVcsDriver.switchRef.remoteExists",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/remotes/${input.refName}`],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(Effect.map((result) => result.exitCode === 0)),
        ],
        { concurrency: "unbounded" },
      );

      const localTrackingBranch = remoteExists
        ? yield* executeGit(
            "GitVcsDriver.switchRef.localTrackingBranch",
            input.cwd,
            ["for-each-ref", "--format=%(refname:lstrip=2)\t%(upstream)", "refs/heads"],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(
            Effect.map((result) =>
              result.exitCode === 0
                ? parseTrackingBranchByUpstreamRef(result.stdout, `refs/remotes/${input.refName}`)
                : null,
            ),
          )
        : null;

      const checkoutArgs = localInputExists
        ? ["checkout", input.refName]
        : remoteExists && !localTrackingBranch
          ? ["checkout", "--track", input.refName]
          : remoteExists && localTrackingBranch
            ? ["checkout", localTrackingBranch]
            : ["checkout", input.refName];

      // A stale ref must not turn into a path checkout that discards local edits.
      yield* executeGit("GitVcsDriver.switchRef.checkout", input.cwd, [...checkoutArgs, "--"], {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git checkout failed",
        // Checking out a remote branch creates a local branch and tracking config.
        writesSharedConfig: !localInputExists,
      });

      const refName = yield* runGitStdout("GitVcsDriver.switchRef.currentBranch", input.cwd, [
        "branch",
        "--show-current",
      ]).pipe(Effect.map((stdout) => stdout.trim() || null));

      return { refName };
    },
  );

  const createBranch: GitVcsDriver.GitVcsDriver["Service"]["createBranch"] = Effect.fn(
    "createBranch",
  )(function* (input) {
    yield* createBranchAt("GitVcsDriver.createBranch", input, "git branch create failed");
  });

  const createRef: GitVcsDriver.GitVcsDriver["Service"]["createRef"] = Effect.fn("createRef")(
    function* (input) {
      yield* executeGit(
        "GitVcsDriver.createRef",
        input.cwd,
        ["branch", "--", input.refName, ...(input.startPoint ? [input.startPoint] : [])],
        {
          timeoutMs: 10_000,
          fallbackErrorDetail: "git branch create failed",
          // branch.autoSetupMerge=always records the starting branch as the upstream.
          writesSharedConfig: true,
        },
      );
      if (input.switchRef) {
        yield* switchRef({ cwd: input.cwd, refName: input.refName });
      }

      return { refName: input.refName };
    },
  );

  const initRepo: GitVcsDriver.GitVcsDriver["Service"]["initRepo"] = (input) =>
    executeGit("GitVcsDriver.initRepo", input.cwd, ["init"], {
      timeoutMs: 10_000,
      fallbackErrorDetail: "git init failed",
    }).pipe(Effect.asVoid);

  const listLocalBranchNames: GitVcsDriver.GitVcsDriver["Service"]["listLocalBranchNames"] = (
    cwd,
  ) =>
    runGitStdout("GitVcsDriver.listLocalBranchNames", cwd, [
      "branch",
      "--list",
      "--no-column",
      "--format=%(refname:short)",
    ]).pipe(
      Effect.map((stdout) => {
        const branchNames: Array<string> = [];
        for (const line of stdout.split("\n")) {
          const branchName = line.trim();
          if (branchName.length > 0) {
            branchNames.push(branchName);
          }
        }
        return branchNames;
      }),
    );

  const listWorktreePaths: GitVcsDriver.GitVcsDriver["Service"]["listWorktreePaths"] = Effect.fn(
    "GitVcsDriver.listWorktreePaths",
  )(function* (cwd) {
    const { stdout, stdoutTruncated } = yield* executeGit("GitVcsDriver.listWorktreePaths", cwd, [
      "worktree",
      "list",
      "--porcelain",
      "-z",
    ]);
    if (stdoutTruncated) return [];
    const candidates = stdout.split("\0\0").flatMap((record, index) => {
      const [header, ...fields] = record.split("\0");
      if (
        !header?.startsWith("worktree ") ||
        fields.some(
          (field) => field === "bare" || field === "prunable" || field.startsWith("prunable "),
        )
      ) {
        return [];
      }
      const worktree = header.slice("worktree ".length);
      return path.isAbsolute(worktree)
        ? [{ worktree: path.normalize(worktree), main: index === 0 }]
        : [];
    });
    if (candidates.length === 0) return [];
    const commonDir = yield* readGitCommonDir(cwd);
    if (commonDir === null) return [];

    const valid = yield* Effect.filter(
      candidates,
      ({ worktree, main }) =>
        Effect.gen(function* () {
          // Locked registrations can outlive their checkouts, and Git can list a separate metadata
          // directory as the main worktree. Probe the current directory before granting access.
          const physical = yield* fileSystem.realPath(worktree);
          const result = yield* executeGit(
            "GitVcsDriver.validateWorktreePath",
            physical,
            ["rev-parse", "--is-inside-git-dir", "--is-inside-work-tree", "--show-toplevel"],
            { allowNonZeroExit: true, timeoutMs: 5_000 },
          );
          const prefix = "false\ntrue\n";
          if (
            result.exitCode !== 0 ||
            result.stdoutTruncated ||
            !result.stdout.startsWith(prefix)
          ) {
            return false;
          }
          const root = result.stdout.slice(prefix.length).replace(/\r?\n$/, "");
          if (!path.isAbsolute(root)) return false;
          const physicalRoot = yield* fileSystem.realPath(root);
          if (path.relative(physicalRoot, physical) !== "") return false;
          const candidateCommonDir = yield* readGitCommonDir(physical);
          if (candidateCommonDir === null || path.relative(commonDir, candidateCommonDir) !== "") {
            return false;
          }

          const gitDir = yield* executeGit(
            "GitVcsDriver.validateWorktreePath.gitDir",
            physical,
            ["rev-parse", "--absolute-git-dir"],
            { timeoutMs: 5_000 },
          );
          const gitDirPath = gitDir.stdout.replace(/\r?\n$/, "");
          if (gitDir.stdoutTruncated || !path.isAbsolute(gitDirPath)) return false;
          const adminDir = yield* fileSystem.realPath(gitDirPath);
          if (main) return path.relative(commonDir, adminDir) === "";
          // Git lists the main entry first. A linked entry must point back from its own admin dir.
          if (path.relative(path.join(commonDir, "worktrees"), path.dirname(adminDir)) !== "") {
            return false;
          }
          const gitFile = yield* fileSystem.readFileString(path.join(adminDir, "gitdir"));
          const registered = path.resolve(adminDir, gitFile.replace(/\r?\n$/, ""));
          if (path.basename(registered) !== ".git") return false;
          const registeredRoot = yield* fileSystem.realPath(path.dirname(registered));
          return path.relative(registeredRoot, physical) === "";
        }).pipe(Effect.orElseSucceed(() => false)),
      { concurrency: 8 },
    );
    return valid.map(({ worktree }) => worktree);
  });

  const withListRefsInvalidation = <A, E>(
    cwd: string,
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<A, E> =>
    effect.pipe(
      Effect.ensuring(
        Effect.all([
          invalidateListRefsSnapshot(cwd).pipe(Effect.ignore),
          invalidateStatusStaticCaches(cwd).pipe(Effect.ignore),
        ]),
      ),
    );
  const invalidateWorktreeCreationCaches = Effect.fn(
    "GitVcsDriverCore.invalidateWorktreeCreationCaches",
  )(function* (cwd: string) {
    let gitCommonDir = yield* readGitCommonDir(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    if (gitCommonDir === null) {
      gitCommonDir = yield* Cache.getOption(
        repositoryPathsCache,
        normalizeRepositoryPathsCacheKey(cwd),
      ).pipe(
        Effect.map((cached) => Option.getOrNull(cached)?.gitCommonDir ?? null),
        Effect.orElseSucceed(() => null),
      );
    }
    yield* Effect.all([
      invalidateListRefsSnapshot(cwd, gitCommonDir).pipe(Effect.ignore),
      invalidateStatusStaticCaches(cwd, gitCommonDir).pipe(Effect.ignore),
    ]);
  });
  const initRepoWithListRefsInvalidation: GitVcsDriver.GitVcsDriver["Service"]["initRepo"] = (
    input,
  ) =>
    initRepo(input).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const cacheKey = normalizeRepositoryPathsCacheKey(input.cwd);
          yield* Cache.invalidate(repositoryPathsRefreshCache, cacheKey);
          yield* Cache.invalidate(repositoryPathsCache, cacheKey);
          yield* invalidateListRefsSnapshot(input.cwd).pipe(Effect.ignore);
        }),
      ),
    );

  return GitVcsDriver.GitVcsDriver.of({
    execute,
    status,
    statusDetails,
    statusDetailsLocal,
    statusDetailsRemote,
    prepareCommitContext,
    commit: (cwd, subject, body, options) =>
      withListRefsInvalidation(cwd, commit(cwd, subject, body, options)),
    pushCurrentBranch: (cwd, fallbackBranch, options) =>
      withListRefsInvalidation(cwd, pushCurrentBranch(cwd, fallbackBranch, options)),
    pullCurrentBranch: (cwd) => withListRefsInvalidation(cwd, pullCurrentBranch(cwd)),
    readRangeContext,
    getReviewDiffPreview,
    getReviewDiffFileContents,
    readConfigValue,
    listRefs,
    readRefSnapshot,
    createWorktree: (input, options) =>
      createWorktree(input, options).pipe(
        Effect.ensuring(invalidateWorktreeCreationCaches(input.cwd)),
      ),
    updateWorktreeSubmodules,
    fetchPullRequestBranch: (input) =>
      withListRefsInvalidation(input.cwd, fetchPullRequestBranch(input)),
    fetchPullRequestHeadCommit,
    resolveCommit,
    refreshCheckedOutBranch: (input) =>
      withListRefsInvalidation(input.cwd, refreshCheckedOutBranch(input)),
    ensureRemote: (input) => withListRefsInvalidation(input.cwd, ensureRemote(input)),
    resolvePrimaryRemoteName,
    resolveDefaultBranchName,
    fetchRemote: (input) => withListRefsInvalidation(input.cwd, fetchRemote(input)),
    remoteExists,
    remoteBranchExists,
    resolveRemoteTrackingCommit,
    fetchRemoteBranch: (input) => withListRefsInvalidation(input.cwd, fetchRemoteBranch(input)),
    fetchRemoteTrackingBranch: (input) =>
      withListRefsInvalidation(input.cwd, fetchRemoteTrackingBranch(input)),
    setBranchUpstream: (input) => withListRefsInvalidation(input.cwd, setBranchUpstream(input)),
    removeWorktree: (input) => withListRefsInvalidation(input.cwd, removeWorktree(input)),
    pruneWorktrees: (input) => withListRefsInvalidation(input.cwd, pruneWorktrees(input)),
    deleteLocalBranch: (input) => withListRefsInvalidation(input.cwd, deleteLocalBranch(input)),
    renameBranch: (input) => withListRefsInvalidation(input.cwd, renameBranch(input)),
    readCurrentBranch: (cwd) => readCurrentBranch("GitVcsDriver.readCurrentBranch", cwd),
    createBranch: (input) => withListRefsInvalidation(input.cwd, createBranch(input)),
    createRef: (input) => withListRefsInvalidation(input.cwd, createRef(input)),
    switchRef: (input) => withListRefsInvalidation(input.cwd, switchRef(input)),
    initRepo: initRepoWithListRefsInvalidation,
    listLocalBranchNames,
    listWorktreePaths,
  });
});
