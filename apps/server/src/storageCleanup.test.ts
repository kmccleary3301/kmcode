import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "vite-plus/test";
import {
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import {
  hasThreadOccupyingWorktree,
  isWslSharePath,
  resolveCleanFilesRoot,
  statusHasNonNestedChanges,
  storageCleanupActivityAt,
  storageCleanupPullRequestMerged,
  storageCleanupSessionStopShouldSweep,
  storageCleanupTaskFolderRepositories,
  storageCleanupThreadIdle,
} from "./storageCleanup.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

describe("V2 storage cleanup eligibility", () => {
  const candidate = () => shell({ branch: "feature", worktreePath: "/worktrees/feature" });

  it("allows an idle worktree and rejects the project checkout", () => {
    expect(storageCleanupThreadIdle(candidate(), NOW_MS)).toBe(true);
    expect(storageCleanupThreadIdle(shell(), NOW_MS)).toBe(false);
  });

  it.each(["running", "starting", "preparing", "waiting", "queued"] as const)(
    "retains a worktree while its thread is %s",
    (status) => {
      expect(storageCleanupThreadIdle(candidateWithStatus(status), NOW_MS)).toBe(false);
    },
  );

  it.each(["idle", "completed", "interrupted", "failed", "cancelled", "rolled_back"] as const)(
    "allows cleanup once its thread is %s",
    (status) => {
      expect(storageCleanupThreadIdle(candidateWithStatus(status), NOW_MS)).toBe(true);
    },
  );

  it.each(["completed", "interrupted", "cancelled", "rolled_back"] as const)(
    "retains %s while background work is pending",
    (status) => {
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus(status),
            pendingBackgroundTasks: [{ taskId: "task-1", kind: "command" }],
          },
          NOW_MS,
        ),
      ).toBe(false);
    },
  );

  it.each(["completed", "interrupted", "cancelled", "rolled_back"] as const)(
    "retains %s while a runtime request is pending",
    (status) => {
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus(status),
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("request-1"),
              kind: "command",
              createdAt: at(0),
            },
          },
          NOW_MS,
        ),
      ).toBe(false);
    },
  );

  it("retains an active run even if the shell status is idle", () => {
    expect(
      storageCleanupThreadIdle({ ...candidate(), activeRunId: RunId.make("run") }, NOW_MS),
    ).toBe(false);
  });

  it("retains a queued prompt before the new run has been projected", () => {
    expect(
      storageCleanupThreadIdle({ ...candidate(), latestUserMessageAt: at(-1_000) }, NOW_MS),
    ).toBe(false);
  });

  it("uses V2 run activity instead of metadata refreshes for retention", () => {
    const thread = candidate();
    const runTime = at(-3 * DAY_MS);
    expect(
      storageCleanupActivityAt({ ...thread, latestRunCompletedAt: runTime, updatedAt: at(0) }),
    ).toBe(DateTime.toEpochMillis(runTime));
  });

  function candidateWithStatus(status: OrchestrationV2ThreadShell["status"]) {
    return { ...candidate(), status };
  }
});

describe("merged pull request cleanup", () => {
  const HEAD_SHA = "a".repeat(40);
  const integrated = {
    branch: "feature",
    defaultBranch: "main",
    headSha: HEAD_SHA,
    integrated: true,
  };
  const squashed = { ...integrated, integrated: false };
  const pullRequest = (
    overrides: Partial<NonNullable<Parameters<typeof storageCleanupPullRequestMerged>[0]>> = {},
  ) => ({
    state: "merged" as const,
    headRef: "feature",
    baseRef: "main",
    headSha: HEAD_SHA,
    ...overrides,
  });

  it("removes a worktree whose head reached the default branch through a merged pull request", () => {
    expect(storageCleanupPullRequestMerged(pullRequest({ headSha: null }), integrated)).toBe(true);
  });

  it("removes a squash-merged worktree when the pull request names its exact head", () => {
    expect(storageCleanupPullRequestMerged(pullRequest(), squashed)).toBe(true);
  });

  it.each([
    ["has a later commit than the merged head", { headSha: "c".repeat(40) }],
    ["was merged into a release branch", { baseRef: "release" }],
    ["was merged into its stack parent", { baseRef: "stack-parent" }],
    ["was merged without a reported head commit", { headSha: null }],
    ["belongs to a different branch", { headRef: "other" }],
    ["is still open", { state: "open" }],
    ["was closed without merging", { state: "closed" }],
  ] as const)("keeps a squash worktree whose pull request %s", (_name, overrides) => {
    expect(storageCleanupPullRequestMerged(pullRequest(overrides), squashed)).toBe(false);
  });

  it("keeps a worktree with no pull request, or one that is not merged", () => {
    expect(storageCleanupPullRequestMerged(null, squashed)).toBe(false);
    expect(storageCleanupPullRequestMerged(null, integrated)).toBe(false);
    expect(storageCleanupPullRequestMerged(pullRequest({ state: "open" }), integrated)).toBe(false);
  });
});

describe("session-stop worktree cleanup scheduling", () => {
  const matchesWorktree = (root: string, target: string) => target.startsWith(`${root}/`);
  const pathKey = (value: string) => value.toLowerCase();
  const base = {
    waitingForStop: false,
    deletionsSinceSweep: false,
    cwd: "/elsewhere",
    keptDeletedWorktrees: ["/worktrees/deleted"],
    pathKey,
    inside: matchesWorktree,
  };

  it("does not sweep for unrelated session stops when no deleted worktree is waiting", () => {
    expect(storageCleanupSessionStopShouldSweep(base)).toBe(false);
  });

  it("retries a kept deleted worktree when a stopped session is inside it", () => {
    expect(
      storageCleanupSessionStopShouldSweep({
        ...base,
        cwd: "/WORKTREES/DELETED/nested",
      }),
    ).toBe(true);
  });
  it.each(["win32", "linux"] as const)(
    "uses host path casing rules when matching a stopped session (%s)",
    (platform) => {
      const pathKeyForHost = (value: string) =>
        platform === "win32" ? value.toLowerCase() : value;
      expect(
        storageCleanupSessionStopShouldSweep({
          ...base,
          cwd: "/WORKTREES/DELETED/nested",
          pathKey: pathKeyForHost,
        }),
      ).toBe(platform === "win32");
    },
  );

  it("sweeps when a worktree or deletion is pending even if the session stops elsewhere", () => {
    expect(storageCleanupSessionStopShouldSweep({ ...base, waitingForStop: true })).toBe(true);
    expect(storageCleanupSessionStopShouldSweep({ ...base, deletionsSinceSweep: true })).toBe(true);
  });

  it("does not retry a failed deletion effect when no worktree is waiting", () => {
    expect(
      storageCleanupSessionStopShouldSweep({
        ...base,
        keptDeletedWorktrees: [],
        cwd: "/worktrees/deleted",
      }),
    ).toBe(false);
  });
});
it("limits an archived task folder cleanup to unique in-folder checkouts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const taskFolder = {
        root: "/worktrees/feature",
        repositories: [
          {
            name: "api",
            repositoryPath: "/repos/api",
            worktreePath: "/worktrees/feature",
          },
          {
            name: "web",
            repositoryPath: "/repos/web",
            worktreePath: "/worktrees/feature/.t3-repositories/1-web",
          },
          {
            name: "outside",
            repositoryPath: "/repos/outside",
            worktreePath: "/worktrees/outside",
          },
          {
            name: "sibling",
            repositoryPath: "/repos/sibling",
            worktreePath: "/worktrees/feature-neighbor",
          },
          {
            name: "parent traversal",
            repositoryPath: "/repos/outside",
            worktreePath: "/worktrees/feature/../outside",
          },
          {
            name: "duplicate",
            repositoryPath: "/repos/web",
            worktreePath: "/worktrees/feature/nested/../.t3-repositories/1-web",
          },
        ],
      };

      expect(
        storageCleanupTaskFolderRepositories(taskFolder, path).map(
          (repository) => repository.worktreePath,
        ),
      ).toEqual(["/worktrees/feature", "/worktrees/feature/.t3-repositories/1-web"]);
      expect(
        storageCleanupThreadIdle(
          shell({
            branch: "feature",
            worktreePath: "/worktrees/feature",
            archivedAt: at(0),
          }),
          NOW_MS,
        ),
      ).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  ));

it.skipIf(!symlinksSupported)("allows symlinked parents but rejects a symlinked cleanup root", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-clean-files-root-" });
      const realHome = path.join(root, "real");
      const realLogs = path.join(realHome, "logs");
      const linkedHome = path.join(root, "home");
      const linkedLogs = path.join(root, "linked-logs");
      yield* fs.makeDirectory(realLogs, { recursive: true });
      yield* fs.symlink(realHome, linkedHome);
      const realLogsPath = yield* fs.realPath(realLogs);
      yield* fs.symlink(realLogs, linkedLogs);
      expect(yield* resolveCleanFilesRoot(path.join(linkedHome, "logs"))).toBe(realLogsPath);
      expect(yield* resolveCleanFilesRoot(linkedLogs)).toBeNull();
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  ),
);

describe("srv-plat-05 storage cleanup safety helpers", () => {
  it("detects Windows WSL UNC shares only on win32 (#49928)", () => {
    expect(isWslSharePath("\\\\wsl.localhost\\Ubuntu\\home\\dev", "win32")).toBe(true);
    expect(isWslSharePath("\\\\wsl$\\Ubuntu\\home\\dev", "win32")).toBe(true);
    expect(isWslSharePath("C:\\Users\\dev\\repo", "win32")).toBe(false);
    expect(isWslSharePath("\\\\wsl.localhost\\Ubuntu\\home\\dev", "linux")).toBe(false);
  });

  it("keeps a worktree or task folder occupied by another thread inside it (#49939, #50790)", () => {
    const inside = (root: string, target: string) =>
      target.startsWith(`${root}/`) && target.length > root.length + 1;
    const pathKey = (value: string) => value;

    expect(
      hasThreadOccupyingWorktree({
        threadId: "thread-a",
        guardedPaths: ["/wt/task-1", "/wt/task-1/packages/api"],
        threads: [
          { id: ThreadId.make("thread-a"), worktreePath: "/wt/task-1" },
          { id: ThreadId.make("thread-b"), worktreePath: "/wt/task-1/packages/api" },
        ],
        pathKey,
        inside,
      }),
    ).toBe(true);

    expect(
      hasThreadOccupyingWorktree({
        threadId: "thread-a",
        guardedPaths: ["/wt/task-1"],
        threads: [
          { id: ThreadId.make("thread-a"), worktreePath: "/wt/task-1" },
          { id: ThreadId.make("thread-b"), worktreePath: "/wt/task-1/subdir" },
        ],
        pathKey,
        inside,
      }),
    ).toBe(true);

    expect(
      hasThreadOccupyingWorktree({
        threadId: "thread-a",
        guardedPaths: ["/wt/task-1"],
        threads: [
          { id: ThreadId.make("thread-a"), worktreePath: "/wt/task-1" },
          { id: ThreadId.make("thread-b"), worktreePath: "/wt/task-2" },
        ],
        pathKey,
        inside,
      }),
    ).toBe(false);
  });

  it("ignores unstaged gitlink entries for tracked nested checkouts (#50153)", () => {
    const nested = new Set(["packages/api"]);
    expect(statusHasNonNestedChanges(" M packages/api\0", nested)).toBe(false);
    expect(statusHasNonNestedChanges("M  packages/api\0", nested)).toBe(true);
    expect(statusHasNonNestedChanges(" M packages/api\0 M src/index.ts\0", nested)).toBe(true);
    expect(statusHasNonNestedChanges("?? untracked.txt\0", nested)).toBe(true);
  });
});
