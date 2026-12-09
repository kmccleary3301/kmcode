import {
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type ProjectTrackedFolder,
  type TaskFolder,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as GitWorkflowService from "./GitWorkflowService.ts";
import { assertCheckoutIdle, busyThreadsInCheckout } from "./sharedCheckoutGuard.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const projectId = ProjectId.make("project-1");
const nestedProjectId = ProjectId.make("project-nested");
const otherProjectId = ProjectId.make("project-other");
const childRepositoryProjectId = ProjectId.make("project-child-repo");
const trackedProjectId = ProjectId.make("project-tracked");
const trackedNestedProjectId = ProjectId.make("project-tracked-nested");
const missingTrackedProjectId = ProjectId.make("project-tracked-missing");

let threadCounter = 0;

interface MockThread extends Pick<
  OrchestrationV2ThreadShell,
  "id" | "title" | "projectId" | "worktreePath" | "activityRunStatus"
> {
  readonly archived?: boolean;
}

const thread = (title: string, overrides: Partial<MockThread> = {}): MockThread => ({
  id: ThreadId.make(`thread-${++threadCounter}`),
  title,
  projectId,
  worktreePath: null,
  activityRunStatus: "running",
  archived: false,
  ...overrides,
});

describe("sharedCheckoutGuard", () => {
  it("identifies only actively running threads sharing the checkout paths or projects", () => {
    const runningLocal = thread("running local");
    const idleLocal = thread("idle local", { activityRunStatus: null });
    const runningWorktree = thread("running worktree", {
      projectId: otherProjectId,
      worktreePath: "/repo",
    });
    const runningOtherWorktree = thread("other worktree", {
      projectId: otherProjectId,
      worktreePath: "/other",
    });

    const busy = busyThreadsInCheckout({
      checkoutPaths: ["/repo"],
      projectIds: new Set([projectId]),
      threads: [runningLocal, idleLocal, runningWorktree, runningOtherWorktree],
    });
    expect(busy.map((t) => t.title)).toEqual(["running local", "running worktree"]);
  });

  const guardLayer = (input: {
    readonly repositoryRoot: string | null | ((cwd: string) => string | null);
    readonly projects?: ReadonlyArray<{
      readonly id: ProjectId;
      readonly workspaceRoot: string;
      readonly trackedFolders?: ReadonlyArray<ProjectTrackedFolder>;
    }>;
    readonly threads: ReadonlyArray<MockThread>;
    readonly taskFolder?: Pick<TaskFolder, "root" | "projectPath"> | null;
  }) => {
    const resolveRoot = (cwd: string): string | null => {
      if (typeof input.repositoryRoot === "function") return input.repositoryRoot(cwd);
      if (cwd === "/repo/child-repo") return "/repo/child-repo";
      if (cwd === "/missing-repo") return null;
      return input.repositoryRoot;
    };
    const defaultProjects: ReadonlyArray<{
      readonly id: ProjectId;
      readonly workspaceRoot: string;
      readonly trackedFolders?: ReadonlyArray<ProjectTrackedFolder>;
    }> = [
      { id: projectId, workspaceRoot: "/repo", trackedFolders: [] },
      { id: nestedProjectId, workspaceRoot: "/repo/packages/web", trackedFolders: [] },
      { id: otherProjectId, workspaceRoot: "/other", trackedFolders: [] },
      { id: childRepositoryProjectId, workspaceRoot: "/repo/child-repo", trackedFolders: [] },
      {
        id: trackedProjectId,
        workspaceRoot: "/workspace",
        trackedFolders: [{ path: "/repo", name: "repo" }],
      },
      {
        id: trackedNestedProjectId,
        workspaceRoot: "/workspace-nested",
        trackedFolders: [{ path: "/repo/packages/lib", name: "lib" }],
      },
      {
        id: missingTrackedProjectId,
        workspaceRoot: "/workspace-missing",
        trackedFolders: [{ path: "/missing-repo", name: "missing" }],
      },
    ];
    return Layer.mergeAll(
      NodeServices.layer,
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        repositoryRoot: (cwd) => Effect.succeed(resolveRoot(cwd)),
      }),
      Layer.mock(TaskFolders.TaskFolders)({
        find: () =>
          Effect.succeed(
            input.taskFolder
              ? {
                  root: input.taskFolder.root,
                  projectId,
                  projectRoot: "/shop",
                  anchor: "/shop",
                  projectPath: input.taskFolder.projectPath,
                  projectIsWorktree: false,
                  repositories: [],
                }
              : null,
          ),
      }),
      Layer.mock(ProjectService.ProjectService)({
        snapshot: Effect.succeed({
          updatedAt: "2026-01-01T00:00:00.000Z",
          projects: (input.projects ?? defaultProjects).map((p) => ({
            id: p.id,
            title: p.id,
            workspaceRoot: p.workspaceRoot,
            trackedFolders: [...(p.trackedFolders ?? [])],
            scripts: [],
            defaultModelSelection: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          })),
        }),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getShellSnapshot: (options) =>
          Effect.sync((): OrchestrationV2ThreadShellSnapshot => {
            const matching = input.threads.filter(
              (candidate) =>
                (options?.projectId === undefined || candidate.projectId === options.projectId) &&
                (options?.worktreePath === undefined ||
                  candidate.worktreePath === options.worktreePath),
            );
            return {
              schemaVersion: 1,
              snapshotSequence: 0,
              threads: matching.filter(
                (candidate) => !candidate.archived,
              ) as unknown as ReadonlyArray<OrchestrationV2ThreadShell>,
              archivedThreads: matching.filter(
                (candidate) => candidate.archived,
              ) as unknown as ReadonlyArray<OrchestrationV2ThreadShell>,
            };
          }),
      }),
    );
  };

  it.effect("refuses a switch from a subdirectory of a busy checkout", () =>
    Effect.gen(function* () {
      const error = yield* assertCheckoutIdle("test", "/repo/src").pipe(
        Effect.flip,
        Effect.provide(guardLayer({ repositoryRoot: "/repo", threads: [thread("local running")] })),
      );
      expect(error.detail).toContain("'local running'");
    }),
  );

  it.effect(
    "refuses a switch in a repository of a running multi-repository thread's task folder",
    () =>
      Effect.gen(function* () {
        const error = yield* assertCheckoutIdle("test", "/tasks/a/shop/api").pipe(
          Effect.flip,
          Effect.provide(
            guardLayer({
              repositoryRoot: "/tasks/a/shop/api",
              projects: [
                {
                  id: projectId,
                  workspaceRoot: "/shop",
                  trackedFolders: [{ path: "/shop/api", name: "api" }],
                },
              ],
              threads: [thread("working on api", { worktreePath: "/tasks/a/shop" })],
              taskFolder: { root: "/tasks/a", projectPath: "/tasks/a/shop" },
            }),
          ),
        );
        expect(error.detail).toContain("'working on api'");
      }),
  );

  it.effect("refuses a switch while a nested project or archived thread is working", () =>
    Effect.gen(function* () {
      const error = yield* assertCheckoutIdle("test", "/repo").pipe(
        Effect.flip,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [
              thread("nested running", { projectId: nestedProjectId }),
              thread("archived running", { archived: true }),
              thread("other running", { projectId: otherProjectId }),
              thread("child repository running", { projectId: childRepositoryProjectId }),
            ],
          }),
        ),
      );
      expect(error.detail).toMatch(
        /^'(nested|archived) running' and '(nested|archived) running' are still working/,
      );
    }),
  );

  it.effect("refuses a switch while a local thread shares the checkout via a tracked folder", () =>
    Effect.gen(function* () {
      const error = yield* assertCheckoutIdle("test", "/repo/src").pipe(
        Effect.flip,
        Effect.provide(
          guardLayer({
            repositoryRoot: "/repo",
            threads: [
              thread("tracked running", { projectId: trackedProjectId }),
              thread("tracked nested running", { projectId: trackedNestedProjectId }),
              thread("tracked worktree running", {
                projectId: trackedProjectId,
                worktreePath: "/worktrees/a",
              }),
              thread("tracked missing running", { projectId: missingTrackedProjectId }),
            ],
          }),
        ),
      );
      expect(error.detail).toMatch(
        /^('tracked running' and 'tracked nested running'|'tracked nested running' and 'tracked running') are still working/,
      );
    }),
  );

  it.effect("refuses a switch in a freshly discovered child repo before snapshot sync", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-shared-guard-test-",
      });
      const workspace = path.join(tempRoot, "workspace");
      const otherWorkspace = path.join(tempRoot, "other-workspace");
      const newRepo = path.join(workspace, "new-repo");
      const newRepoSrc = path.join(newRepo, "src");
      const ignoredRepo = path.join(workspace, "ignored-repo");
      for (const dir of [
        otherWorkspace,
        newRepoSrc,
        path.join(newRepo, ".git"),
        path.join(ignoredRepo, ".git"),
      ]) {
        yield* fileSystem.makeDirectory(dir, { recursive: true });
      }
      yield* fileSystem.writeFileString(
        path.join(workspace, "t3.json"),
        JSON.stringify({ ignoreRepositories: ["ignored-repo"] }),
      );

      const projects = [
        { id: trackedProjectId, workspaceRoot: workspace, trackedFolders: [] },
        { id: otherProjectId, workspaceRoot: otherWorkspace, trackedFolders: [] },
      ];
      const threads = [
        thread("workspace local running", { projectId: trackedProjectId }),
        thread("sibling local running", { projectId: otherProjectId }),
      ];

      const error = yield* assertCheckoutIdle("test", newRepoSrc).pipe(
        Effect.flip,
        Effect.provide(
          guardLayer({
            repositoryRoot: newRepo,
            projects,
            threads,
          }),
        ),
      );
      expect(error.detail).toMatch(/^'workspace local running' is still working/);

      yield* assertCheckoutIdle("test", ignoredRepo).pipe(
        Effect.provide(
          guardLayer({
            repositoryRoot: ignoredRepo,
            projects,
            threads,
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("allows a switch when no thread is working", () =>
    assertCheckoutIdle("test", "/repo").pipe(
      Effect.provide(
        guardLayer({
          repositoryRoot: "/repo",
          threads: [
            thread("local idle", { activityRunStatus: null }),
            thread("tracked worktree running", {
              projectId: trackedProjectId,
              worktreePath: "/worktrees/a",
            }),
            thread("tracked missing running", { projectId: missingTrackedProjectId }),
          ],
        }),
      ),
    ),
  );
});
