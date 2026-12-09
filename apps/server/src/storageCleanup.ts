import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2ProviderSessionJson,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
  ProjectId,
  ServerSettings,
  ServerSettingsError,
  TerminalSummary,
  WorktreeCleanupRules,
} from "@t3tools/contracts";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { threadHasQueuedTurnStart } from "./orchestration-v2/ThreadSettlementService.ts";
import { forkParked } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "./worktreesDirectory.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";

const decodeCleanupThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeCleanupSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);

const DAY_MS = 86_400_000;

const worktreeCleanupEnabled = (rules: WorktreeCleanupRules) =>
  rules.worktreeAfterDays !== null ||
  rules.worktreeOnMerge ||
  rules.worktreeOnDelete ||
  rules.worktreeUnchanged;

function anyWorktreePolicy(
  settings: ServerSettings,
  predicate: (rules: WorktreeCleanupRules) => boolean,
): boolean {
  return (
    predicate(resolveWorktreeCleanup(settings, null)) ||
    Object.keys(settings.projectSettingsOverrides).some((projectId) =>
      predicate(resolveWorktreeCleanup(settings, projectId as ProjectId)),
    )
  );
}

function sameProjectWorktreePolicies(left: ServerSettings, right: ServerSettings): boolean {
  return [
    ...new Set([
      ...Object.keys(left.projectSettingsOverrides),
      ...Object.keys(right.projectSettingsOverrides),
    ]),
  ].every((projectId) =>
    Equal.equals(
      left.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
      right.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
    ),
  );
}

/** Live sessions keep their cwd even when no turn is currently running. */
export function storageCleanupThreadIdle(thread: OrchestrationV2ThreadShell, now: number): boolean {
  return (
    thread.branch !== null &&
    thread.worktreePath !== null &&
    thread.activeRunId === null &&
    (thread.status === "idle" ||
      thread.status === "completed" ||
      thread.status === "interrupted" ||
      thread.status === "failed" ||
      thread.status === "cancelled" ||
      thread.status === "rolled_back") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now)
  );
}

/** PR metadata refreshes must not reset the inactivity clock. */
export function storageCleanupActivityAt(thread: OrchestrationV2ThreadShell): number {
  return Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      thread.latestRunRequestedAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)])),
  );
}

/**
 * Whether the host's pull request proves this worktree's head was merged. A
 * squash or rebase merge leaves the head outside the default branch, so the
 * merged pull request then has to name this exact commit.
 */
export function storageCleanupPullRequestMerged(
  pullRequest: Pick<
    GitManager.GitBranchPullRequest,
    "state" | "headRef" | "baseRef" | "headSha"
  > | null,
  worktree: {
    readonly branch: string;
    readonly defaultBranch: string;
    readonly headSha: string;
    readonly integrated: boolean;
  },
): boolean {
  return (
    pullRequest?.state === "merged" &&
    (worktree.integrated ||
      (pullRequest.headRef === worktree.branch &&
        pullRequest.baseRef === worktree.defaultBranch &&
        pullRequest.headSha === worktree.headSha))
  );
}

/**
 * Resolve a cleanup root without following a symlink at the root itself.
 * Symlinked parents, such as a linked T3 home, are allowed.
 */
export const resolveCleanFilesRoot = Effect.fn("StorageCleanup.resolveCleanFilesRoot")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(root))) return null;
  const realRoot = yield* fs.realPath(root);
  const realParent = yield* fs.realPath(path.dirname(root));
  if (realRoot !== path.join(realParent, path.basename(root))) return null;
  return realRoot;
});

export function storageCleanupSessionStopShouldSweep(input: {
  readonly waitingForStop: boolean;
  readonly deletionsSinceSweep: boolean;
  readonly cwd: string;
  readonly keptDeletedWorktrees: ReadonlyArray<string>;
  readonly pathKey: (value: string) => string;
  readonly inside: (root: string, target: string) => boolean;
}): boolean {
  if (input.waitingForStop || input.deletionsSinceSweep) return true;
  const cwd = input.pathKey(input.cwd);
  return input.keptDeletedWorktrees.some((worktreePath) => {
    const normalizedWorktreePath = input.pathKey(worktreePath);
    return normalizedWorktreePath === cwd || input.inside(normalizedWorktreePath, cwd);
  });
}

const isAtOrWithin = (root: string, target: string, path: Path.Path) => {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

/** Whether `target` is a Windows WSL UNC share (`\\wsl.localhost\...` or `\\wsl$\...`). */
export function isWslSharePath(target: string, hostPlatform: NodeJS.Platform): boolean {
  return hostPlatform === "win32" && /^\\\\wsl(?:\.localhost|\$)(?:\\|$)/i.test(target);
}

/**
 * Whether any other live thread occupies `guardedPaths` (the worktree, task folder root,
 * or any nested checkout/subdirectory inside them).
 */
export function hasThreadOccupyingWorktree(input: {
  readonly threadId: string;
  readonly guardedPaths: ReadonlyArray<string>;
  readonly threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "worktreePath">>;
  readonly pathKey: (value: string) => string;
  readonly inside: (root: string, target: string) => boolean;
}): boolean {
  const guardedKeys = input.guardedPaths.map((p) => input.pathKey(p));
  return input.threads.some((other) => {
    if (other.id === input.threadId || other.worktreePath === null) return false;
    const otherKey = input.pathKey(other.worktreePath);
    return guardedKeys.some(
      (guardedKey) => otherKey === guardedKey || input.inside(guardedKey, otherKey),
    );
  });
}

/**
 * Parses `git status --porcelain=v1 -z` and returns true when any entry represents a real
 * local change outside the already-tracked `nestedCheckouts` (whose gitlink may differ on disk).
 */
export function statusHasNonNestedChanges(
  porcelainNullStdout: string,
  nestedCheckouts: ReadonlySet<string>,
): boolean {
  const records = porcelainNullStdout.split("\0").filter(Boolean);
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (record[0] === " " && nestedCheckouts.has(record.slice(3))) continue;
    return true;
  }
  return false;
}

/** Recorded task-folder checkouts only; discard duplicate and out-of-folder paths. */
export const storageCleanupTaskFolderRepositories = (
  input: {
    readonly root: string;
    readonly repositories: ReadonlyArray<TaskFolders.TaskFolderRepository>;
  },
  path: Path.Path,
) => {
  const seen = new Set<string>();
  return input.repositories.filter((repository) => {
    const checkout = path.resolve(repository.worktreePath);
    if (!isAtOrWithin(input.root, checkout, path) || seen.has(checkout)) return false;
    seen.add(checkout);
    return true;
  });
};

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const terminals = yield* TerminalManager.TerminalManager;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcessPlatform;
  const liveTerminals = new Map<string, Map<string, TerminalSummary>>();
  const noteTerminal = (terminal: TerminalSummary) => {
    const threadTerminals =
      liveTerminals.get(terminal.threadId) ?? new Map<string, TerminalSummary>();
    threadTerminals.set(terminal.terminalId, terminal);
    liveTerminals.set(terminal.threadId, threadTerminals);
  };

  const inside = (root: string, target: string) => {
    const relative = path.relative(root, target);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  const pathKey = (value: string) => {
    const resolved = path.resolve(value);
    return hostPlatform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const hasTerminal = (worktreePath: string) =>
    [...liveTerminals.values()]
      .flatMap((entries) => [...entries.values()])
      .some((terminal) => {
        if (terminal.status !== "starting" && terminal.status !== "running") return false;
        const cwd = path.resolve(terminal.cwd);
        return (
          (terminal.worktreePath !== null &&
            pathKey(terminal.worktreePath) === pathKey(worktreePath)) ||
          pathKey(cwd) === pathKey(worktreePath) ||
          inside(worktreePath, cwd)
        );
      });

  const readThreads = Effect.fn("StorageCleanup.readThreads")(function* () {
    const active = yield* projections.getShellSnapshot();
    const archived = yield* projections.getShellSnapshot({ location: "archive" });
    const projects = yield* projectStore.listShells();
    return { projects, threads: [...active.threads, ...archived.threads] };
  });

  // Local threads under another project need not have a worktreePath of their own.
  const containsProjectRoot = Effect.fn("StorageCleanup.containsProjectRoot")(function* (
    worktreePath: string,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
  ) {
    for (const project of projects) {
      if (isWslSharePath(project.workspaceRoot, hostPlatform)) continue;
      const projectPath = path.resolve(project.workspaceRoot);
      if (projectPath === worktreePath || inside(worktreePath, projectPath)) return true;
      const realPath = yield* fs
        .realPath(projectPath)
        .pipe(Effect.orElseSucceed(() => projectPath));
      if (realPath === worktreePath || inside(worktreePath, realPath)) return true;
    }
    return false;
  });

  const cleanWorktrees = Effect.fn("StorageCleanup.cleanWorktrees")(function* (
    serverSettings: ServerSettings,
    now: number,
  ) {
    if (!anyWorktreePolicy(serverSettings, worktreeCleanupEnabled))
      return { waiting: false, kept: [] };
    let waiting = false;
    const kept = new Set<string>();
    const roots: Array<string> = [];
    for (const directory of managedWorktreesDirectories(
      serverSettings,
      config.worktreesDir,
      path,
    )) {
      // An unmounted drive only skips its own worktrees.
      const root = yield* fs.exists(directory).pipe(
        Effect.flatMap((exists) => (exists ? fs.realPath(directory) : Effect.succeed(null))),
        Effect.orElseSucceed(() => null),
      );
      if (root !== null && !isFilesystemRoot(root, path)) roots.push(root);
    }
    if (roots.length === 0) return { waiting, kept: Array.from(kept) };
    const hasDeleteRule = anyWorktreePolicy(serverSettings, (rules) => rules.worktreeOnDelete);
    const deletedRows = hasDeleteRule
      ? yield* sql<{ payload_json: string; workspaceRoot: string }>`
          SELECT t.payload_json, p.workspace_root AS "workspaceRoot"
          FROM orchestration_v2_projection_threads t
          JOIN projection_projects p ON p.project_id = t.project_id
          WHERE t.deleted_at IS NOT NULL
        `
      : [];
    const deletedThreads = (yield* Effect.forEach(deletedRows, (row) =>
      decodeCleanupThread(row.payload_json).pipe(
        Effect.map((thread) => ({ ...thread, workspaceRoot: row.workspaceRoot })),
      ),
    )).filter(
      (thread) =>
        thread.worktreePath !== null &&
        thread.branch !== null &&
        resolveWorktreeCleanup(serverSettings, thread.projectId).worktreeOnDelete,
    );
    const snapshot = yield* readThreads();
    const refreshedDefaultRefs = new Map<string, Set<string>>();
    const groups = Map.groupBy(
      snapshot.threads.filter((thread) => thread.worktreePath !== null),
      (thread) => path.resolve(thread.worktreePath!),
    );
    type CleanupProject = Pick<OrchestrationProjectShell, "workspaceRoot" | "trackedFolders">;
    type DeletedCleanupThread = Pick<
      OrchestrationV2AppThreadJson,
      "id" | "projectId" | "branch" | "worktreePath"
    > & { readonly workspaceRoot: string };
    type ActiveCleanupCandidate = {
      readonly thread: OrchestrationV2ThreadShell;
      readonly project: CleanupProject | undefined;
      readonly deleted: false;
    };
    type DeletedCleanupCandidate = {
      readonly thread: DeletedCleanupThread;
      readonly project: CleanupProject;
      readonly deleted: true;
    };
    const activeCandidates: ReadonlyArray<ActiveCleanupCandidate> = [
      ...[...groups.values()].flatMap((group): ReadonlyArray<ActiveCleanupCandidate> =>
        group.length === 1
          ? [
              {
                thread: group[0]!,
                project: snapshot.projects.find((entry) => entry.id === group[0]!.projectId),
                deleted: false,
              },
            ]
          : [],
      ),
    ];
    const deletedCandidates: ReadonlyArray<DeletedCleanupCandidate> = deletedThreads
      .filter((thread) => !groups.has(path.resolve(thread.worktreePath!)))
      .map((thread): DeletedCleanupCandidate => ({
        thread,
        project: { workspaceRoot: thread.workspaceRoot, trackedFolders: [] },
        deleted: true,
      }));
    const candidates: ReadonlyArray<ActiveCleanupCandidate | DeletedCleanupCandidate> = [
      ...activeCandidates,
      ...deletedCandidates,
    ];
    for (const { thread, project, deleted } of candidates) {
      const settings = resolveWorktreeCleanup(serverSettings, thread.projectId);
      if (!worktreeCleanupEnabled(settings) || isWslSharePath(thread.worktreePath!, hostPlatform))
        continue;
      const worktreePath = path.resolve(thread.worktreePath!);
      if (project === undefined || (!deleted && !storageCleanupThreadIdle(thread, now))) continue;
      const keepDeletedWorktree = () => {
        if (deleted && settings.worktreeOnDelete) kept.add(worktreePath);
      };
      const waitForStop = () => {
        if (deleted && settings.worktreeOnDelete) waiting = true;
        keepDeletedWorktree();
      };
      if (hasTerminal(worktreePath)) {
        waitForStop();
        continue;
      }
      keepDeletedWorktree();
      yield* Effect.gen(function* () {
        const taskFolder = yield* taskFolders.find(worktreePath);
        const guardedPaths =
          taskFolder === null
            ? [worktreePath]
            : [
                worktreePath,
                path.resolve(taskFolder.root),
                ...taskFolder.repositories.map((repo) => path.resolve(repo.worktreePath)),
              ];
        if (
          hasThreadOccupyingWorktree({
            threadId: thread.id,
            guardedPaths,
            threads: snapshot.threads,
            pathKey,
            inside,
          })
        ) {
          return;
        }
        if (!(yield* fs.exists(worktreePath))) {
          kept.delete(worktreePath);
          return;
        }
        // Roots are canonical, so compare canonical paths. A symlinked parent
        // (a linked drive) is fine; a symlinked worktree directory is not.
        const realPath = yield* fs.realPath(worktreePath);
        const realParent = yield* fs.realPath(path.dirname(worktreePath));
        if (realPath !== path.join(realParent, path.basename(worktreePath))) return;
        if (!roots.some((root) => inside(root, realPath))) return;
        if (yield* containsProjectRoot(worktreePath, [project, ...snapshot.projects])) return;
        // A linked worktree has a .git file. Never remove a main checkout.
        if ((yield* fs.stat(path.join(worktreePath, ".git"))).type !== "File") return;
        const nestedCheckouts = new Set(
          (taskFolder?.repositories ?? [])
            .filter((nested) => inside(worktreePath, path.resolve(nested.worktreePath)))
            .map((nested) =>
              path
                .relative(worktreePath, path.resolve(nested.worktreePath))
                .split(path.sep)
                .join("/"),
            ),
        );
        const hasLocalChanges = (checkoutPath: string, nested: ReadonlySet<string>) =>
          Effect.gen(function* () {
            const st = yield* git.statusDetailsLocal(checkoutPath);
            if (!st.isRepo) return { isRepo: false, branch: null as string | null, dirty: true };
            if (!st.hasWorkingTreeChanges) {
              return { isRepo: true, branch: st.branch, dirty: false };
            }
            if (nested.size === 0) {
              return { isRepo: true, branch: st.branch, dirty: true };
            }
            const porcelain = yield* git.execute({
              operation: "StorageCleanup.localChanges",
              cwd: checkoutPath,
              args: [
                "-c",
                "status.showUntrackedFiles=normal",
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=normal",
              ],
              maxOutputBytes: 256 * 1024,
            });
            return {
              isRepo: true,
              branch: st.branch,
              dirty:
                porcelain.stdoutTruncated || statusHasNonNestedChanges(porcelain.stdout, nested),
            };
          });
        const status = yield* hasLocalChanges(worktreePath, nestedCheckouts);
        if (!status.isRepo || status.branch !== thread.branch || status.dirty) return;
        const head = yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" });
        const ignored = yield* git.execute({
          operation: "StorageCleanup.ignoredFiles",
          cwd: worktreePath,
          args: ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
          maxOutputBytes: 64 * 1024,
        });
        // Ignored files can contain secrets or local datasets. Dependency installs
        // are reproducible; every other ignored path prevents automatic removal.
        if (
          ignored.stdoutTruncated ||
          ignored.stdout
            .split("\0")
            .some((entry) => entry !== "" && !/(^|\/)node_modules\/$/.test(entry))
        )
          return;
        const old =
          !deleted &&
          settings.worktreeAfterDays !== null &&
          storageCleanupActivityAt(thread) < now - settings.worktreeAfterDays * DAY_MS;
        let eligible = deleted || old;
        if (!eligible && (settings.worktreeUnchanged || settings.worktreeOnMerge)) {
          // Use the worktree itself (always a valid checkout even for bare-repo projects or tracked folders).
          const repositoryCwd = worktreePath;
          const remote = yield* git.resolvePrimaryRemoteName(repositoryCwd);
          const branch = yield* git.resolveDefaultBranchName(repositoryCwd, remote);
          if (branch === null) return;
          const defaultRef = `refs/remotes/${remote}/${branch}`;
          const refreshed = refreshedDefaultRefs.get(repositoryCwd) ?? new Set<string>();
          if (!refreshed.has(defaultRef)) {
            yield* git.fetchRemoteTrackingBranch({
              cwd: repositoryCwd,
              remoteName: remote,
              remoteBranch: branch,
            });
            refreshed.add(defaultRef);
            refreshedDefaultRefs.set(repositoryCwd, refreshed);
          }
          const base = yield* git.resolveCommit({
            cwd: worktreePath,
            revision: defaultRef,
          });
          const ancestor = yield* git.execute({
            operation: "StorageCleanup.integratedBranch",
            cwd: worktreePath,
            args: ["merge-base", "--is-ancestor", head.commitSha, base.commitSha],
            allowNonZeroExit: true,
          });
          // A rebase or cherry-pick land rewrites SHAs; patch-equivalent commits still count.
          const integrated =
            ancestor.exitCode === 0 ||
            (yield* git
              .execute({
                operation: "StorageCleanup.integratedPatches",
                cwd: worktreePath,
                args: [
                  "rev-list",
                  "--cherry-pick",
                  "--right-only",
                  `${base.commitSha}...${head.commitSha}`,
                ],
                allowNonZeroExit: true,
              })
              .pipe(Effect.map((result) => result.exitCode === 0 && result.stdout.trim() === "")));
          eligible = integrated && settings.worktreeUnchanged;
          if (!eligible && settings.worktreeOnMerge && thread.branch !== null) {
            const pullRequest = yield* gitManager.branchPullRequest(
              { cwd: worktreePath, branch: thread.branch },
              { refresh: true },
            );
            eligible = storageCleanupPullRequestMerged(pullRequest, {
              branch: thread.branch,
              defaultBranch: branch,
              headSha: head.commitSha,
              integrated,
            });
          }
        }
        if (!eligible) return;
        // Re-read after Git/host calls so a queued turn, resumed session or new
        // thread sharing this path cancels the removal.
        const latestSnapshot = yield* readThreads();
        if (yield* containsProjectRoot(worktreePath, [project, ...latestSnapshot.projects])) return;
        if (
          hasThreadOccupyingWorktree({
            threadId: thread.id,
            guardedPaths,
            threads: latestSnapshot.threads,
            pathKey,
            inside,
          })
        ) {
          return;
        }
        const latest = latestSnapshot.threads.filter(
          (entry) =>
            entry.worktreePath !== null && path.resolve(entry.worktreePath) === worktreePath,
        );
        if (hasTerminal(worktreePath)) return;
        if (deleted) {
          if (
            latest.length > 0 ||
            !resolveWorktreeCleanup(yield* settingsService.getSettings, thread.projectId)
              .worktreeOnDelete
          )
            return;
          // V2 deletion queues durable cleanup. Do not remove its checkout until
          // every effect has finished successfully or was explicitly cancelled.
          const pendingCleanup = yield* sql<{ readonly status: string }>`
            SELECT status FROM orchestration_v2_effect_outbox
            WHERE thread_id = ${thread.id} AND status NOT IN ('succeeded', 'cancelled')
          `;
          if (pendingCleanup.some((row) => row.status !== "failed")) {
            waitForStop();
            return;
          }
          if (pendingCleanup.length > 0) {
            kept.delete(worktreePath);
            return;
          }
        } else if (
          latest.length !== 1 ||
          latest[0]!.id !== thread.id ||
          !storageCleanupThreadIdle(latest[0]!, now) ||
          storageCleanupActivityAt(latest[0]!) !== storageCleanupActivityAt(thread)
        )
          return;
        // Sessions can outlive their run and can be shared across app threads.
        const sessionRows = yield* sql<{ payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_provider_sessions
          WHERE status NOT IN ('stopped', 'error')
        `;
        const sessions = yield* Effect.forEach(sessionRows, (row) =>
          decodeCleanupSession(row.payload_json),
        );
        const sessionWorktreeIsOpen = sessions.some((session) => {
          const cwd = path.resolve(session.cwd);
          return pathKey(cwd) === pathKey(worktreePath) || inside(worktreePath, cwd);
        });
        if (sessionWorktreeIsOpen) {
          waitForStop();
          return;
        }
        const finalStatus = yield* hasLocalChanges(worktreePath, nestedCheckouts);
        if (!finalStatus.isRepo || finalStatus.branch !== thread.branch || finalStatus.dirty)
          return;
        if (
          (yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" })).commitSha !==
          head.commitSha
        )
          return;
        const finalIgnored = yield* git.execute({
          operation: "StorageCleanup.ignoredFiles",
          cwd: worktreePath,
          args: ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
          maxOutputBytes: 64 * 1024,
        });
        if (
          finalIgnored.stdoutTruncated ||
          finalIgnored.stdout
            .split("\0")
            .some((entry) => entry !== "" && !/(^|\/)node_modules\/$/.test(entry))
        )
          return;
        const current = resolveWorktreeCleanup(
          yield* settingsService.getSettings,
          thread.projectId,
        );
        if (
          Object.keys(settings).some(
            (key) =>
              current[key as keyof typeof settings] !== settings[key as keyof typeof settings],
          )
        )
          return;
        let repositories =
          taskFolder === null
            ? TaskFolders.taskFolderRepositories(project.trackedFolders ?? [], worktreePath, path)
            : storageCleanupTaskFolderRepositories(
                { root: taskFolder.root, repositories: taskFolder.repositories },
                path,
              );
        if (taskFolder !== null) {
          const rootPath = path.resolve(taskFolder.root);
          const root = yield* fs.realPath(rootPath).pipe(Effect.option);
          const parent = yield* fs.realPath(path.dirname(rootPath)).pipe(Effect.option);
          if (
            Option.isNone(root) ||
            Option.isNone(parent) ||
            root.value !== path.join(parent.value, path.basename(rootPath))
          )
            return;
          const safeRepositories: Array<TaskFolders.TaskFolderRepository> = [];
          for (const repository of repositories) {
            const checkoutPath = path.resolve(repository.worktreePath);
            const checkout = yield* fs.realPath(checkoutPath).pipe(Effect.option);
            const checkoutParent = yield* fs
              .realPath(path.dirname(checkoutPath))
              .pipe(Effect.option);
            if (Option.isNone(checkout) || Option.isNone(checkoutParent)) continue;
            if (
              checkout.value !== path.join(checkoutParent.value, path.basename(checkoutPath)) ||
              (checkout.value !== root.value && !inside(root.value, checkout.value))
            )
              continue;
            safeRepositories.push(repository);
          }
          repositories = safeRepositories;
        }
        const primaryRepository =
          taskFolder === null
            ? {
                repositoryPath: project.trackedFolders?.[0]?.path ?? project.workspaceRoot,
                worktreePath,
              }
            : repositories.find(
                (repository) => path.resolve(repository.worktreePath) === worktreePath,
              );
        if (primaryRepository === undefined) return;
        const additionalRepositories = repositories
          .filter(
            (candidate) =>
              path.resolve(candidate.worktreePath) !== path.resolve(primaryRepository.worktreePath),
          )
          .toSorted(
            (left, right) =>
              path.resolve(right.worktreePath).split(path.sep).length -
              path.resolve(left.worktreePath).split(path.sep).length,
          );
        // Verify each existing sibling repository in the task folder is clean before removal.
        for (const repository of additionalRepositories) {
          if (!(yield* fs.exists(repository.worktreePath).pipe(Effect.orElseSucceed(() => false))))
            continue;
          const siblingStatus = yield* git.statusDetailsLocal(repository.worktreePath);
          if (!siblingStatus.isRepo || siblingStatus.hasWorkingTreeChanges) return;
        }
        for (const repository of additionalRepositories) {
          if (
            !(yield* fs.exists(repository.worktreePath).pipe(Effect.orElseSucceed(() => false)))
          ) {
            yield* git.pruneWorktrees({ cwd: repository.repositoryPath }).pipe(Effect.ignore);
            continue;
          }
          yield* git.removeWorktree({
            cwd: repository.repositoryPath,
            path: repository.worktreePath,
            force: false,
          });
        }
        // Git removes a worktree whose nested checkout's gitlink is gone only with force.
        // Force only when every remaining gitlink on disk belongs to our removed nested checkouts.
        const forcePrimary =
          nestedCheckouts.size > 0 &&
          (yield* git
            .execute({
              operation: "StorageCleanup.nestedGitlinks",
              cwd: primaryRepository.worktreePath,
              args: ["ls-files", "--stage", "-z"],
              maxOutputBytes: 16 * 1024 * 1024,
            })
            .pipe(
              Effect.flatMap((index) =>
                Effect.gen(function* () {
                  if (index.stdoutTruncated) return false;
                  let nested = false;
                  for (const entry of index.stdout.split("\0")) {
                    if (!entry.startsWith("160000 ")) continue;
                    const file = entry.slice(entry.indexOf("\t") + 1);
                    if (nestedCheckouts.has(file)) nested = true;
                    else if (
                      yield* fs
                        .exists(path.join(primaryRepository.worktreePath, file))
                        .pipe(Effect.orElseSucceed(() => true))
                    ) {
                      return false;
                    }
                  }
                  return nested;
                }),
              ),
              Effect.orElseSucceed(() => false),
            ));
        yield* git.removeWorktree({
          cwd: primaryRepository.repositoryPath,
          path: primaryRepository.worktreePath,
          force: forcePrimary,
        });
        if (taskFolder !== null) yield* taskFolders.remove(taskFolder.root);
        kept.delete(worktreePath);
        yield* gitManager.invalidateStatus(primaryRepository.repositoryPath);
        // Preserve branch and path: ProviderTurnStartService recreates the checkout
        // from that branch when the thread is resumed.
        yield* Effect.logInfo("storage cleanup removed worktree", { threadId: thread.id });
      }).pipe(
        (effect) => withWorkspaceLease(worktreePath, effect),
        Effect.catch((error) =>
          Effect.logDebug("storage cleanup skipped worktree", { threadId: thread.id, error }),
        ),
      );
    }
    return { waiting, kept: Array.from(kept) };
  });

  const cleanFiles = Effect.fn("StorageCleanup.cleanFiles")(function* (
    root: string,
    days: number | null,
    now: number,
    rotatedLogs: boolean,
  ) {
    if (days === null) return;
    const realRoot = yield* resolveCleanFilesRoot(root);
    if (realRoot === null) return;
    const visit = Effect.fn("StorageCleanup.visitFiles")(function* (
      directory: string,
    ): Effect.fn.Return<void, PlatformError | ServerSettingsError> {
      for (const name of yield* fs.readDirectory(directory)) {
        const target = path.join(directory, name);
        if ((yield* fs.realPath(target)) !== target || !inside(realRoot, target)) continue;
        const stat = yield* fs.stat(target);
        if (stat.type === "Directory" && rotatedLogs) {
          yield* visit(target);
        } else if (stat.type === "File" && (!rotatedLogs || /\.(?:log|ndjson)\.\d+$/.test(name))) {
          const modified = Option.getOrNull(stat.mtime);
          if (modified !== null && modified.getTime() < now - days * DAY_MS) {
            const current = (yield* settingsService.getSettings).storageCleanup;
            if ((rotatedLogs ? current.logsAfterDays : current.browserArtifactsAfterDays) !== days)
              return;
            yield* fs.remove(target);
          }
        }
      }
    });
    yield* visit(realRoot);
  });
  let deletedWorktreeWaits = true;
  let keptDeletedWorktrees: ReadonlyArray<string> = [];
  let deletions = 0;
  let sweptDeletions = 0;

  const sweep = Effect.fn("StorageCleanup.sweep")(function* () {
    const deletionsAtStart = deletions;
    const serverSettings = yield* settingsService.getSettings;
    const settings = serverSettings.storageCleanup;
    const now = yield* Clock.currentTimeMillis;
    const deletedWorktrees = yield* cleanWorktrees(serverSettings, now).pipe(
      Effect.catch((error) =>
        Effect.logWarning("worktree cleanup failed", { error }).pipe(
          Effect.as({ waiting: true, kept: [] }),
        ),
      ),
    );
    deletedWorktreeWaits = deletedWorktrees.waiting;
    keptDeletedWorktrees = deletedWorktrees.kept;
    sweptDeletions = deletionsAtStart;
    yield* cleanFiles(
      config.browserArtifactsDir,
      settings.browserArtifactsAfterDays,
      now,
      false,
    ).pipe(
      Effect.catch((error) => Effect.logWarning("browser artifact cleanup failed", { error })),
    );
    yield* cleanFiles(config.logsDir, settings.logsAfterDays, now, true).pipe(
      Effect.catch((error) => Effect.logWarning("rotated log cleanup failed", { error })),
    );
  });
  const worker = yield* makeDrainableWorker(() =>
    sweep().pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => Effect.logWarning("storage cleanup failed", { cause }),
      ),
    ),
  );

  const start = Effect.fn("StorageCleanup.start")(function* () {
    const unsubscribe = yield* terminals.subscribeMetadata((event) =>
      Effect.sync(() => {
        if (event.type === "snapshot") {
          liveTerminals.clear();
          for (const terminal of event.terminals) noteTerminal(terminal);
        } else if (event.type === "upsert") {
          noteTerminal(event.terminal);
        } else {
          const threadTerminals = liveTerminals.get(event.threadId);
          threadTerminals?.delete(event.terminalId);
          if (threadTerminals?.size === 0) liveTerminals.delete(event.threadId);
        }
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    const changes = yield* settingsService.subscribeChanges;
    const events = engine.streamDomainEvents;
    let lastSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    yield* forkParked(
      worker
        .enqueue(undefined)
        .pipe(
          Effect.andThen(worker.drain),
          Effect.repeat(Schedule.spaced("1 hour")),
          Effect.asVoid,
        ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) => {
        if (
          Equal.equals(settings.storageCleanup, lastSettings.storageCleanup) &&
          Equal.equals(settings.worktreeCleanup, lastSettings.worktreeCleanup) &&
          sameProjectWorktreePolicies(settings, lastSettings)
        )
          return Effect.void;
        lastSettings = settings;
        return worker.enqueue(undefined);
      }),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) => {
        if (event.type === "thread.deleted") {
          deletions += 1;
        } else if (event.type === "thread.archived") {
          return anyWorktreePolicy(lastSettings, worktreeCleanupEnabled)
            ? worker.enqueue(undefined)
            : Effect.void;
        } else if (
          event.type !== "provider-session.updated" ||
          (event.payload.status !== "stopped" && event.payload.status !== "error")
        ) {
          return Effect.void;
        } else if (
          !storageCleanupSessionStopShouldSweep({
            waitingForStop: deletedWorktreeWaits,
            deletionsSinceSweep: deletions !== sweptDeletions,
            cwd: event.payload.cwd,
            keptDeletedWorktrees,
            pathKey,
            inside,
          })
        ) {
          return Effect.void;
        }
        return anyWorktreePolicy(lastSettings, (rules) => rules.worktreeOnDelete)
          ? worker.enqueue(undefined)
          : Effect.void;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Storage cleanup event stream failed", { cause }),
        ),
      ),
    );
  });
  return { start, drain: worker.drain };
});
