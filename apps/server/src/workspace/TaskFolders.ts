import {
  TaskFolder,
  TaskFolderError,
  type GitCommandError,
  type GitManagerServiceError,
  type ProjectId,
  type ProjectTrackedFolder,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Result from "effect/Result";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import * as WorkspaceFolders from "./WorkspaceFolders.ts";

export interface TaskFolderRepository {
  readonly name: string;
  readonly repositoryPath: string;
  readonly worktreePath: string;
}
type CreateAdditionalRepositoriesInput = {
  readonly repositories: ReadonlyArray<TaskFolderRepository>;
  readonly baseRef: string;
  readonly preferExistingBranch?: boolean;
  readonly branch: string;
  readonly git: GitWorkflow.GitWorkflowService["Service"];
};

type RemoveAdditionalRepositoriesInput = {
  readonly repositories: ReadonlyArray<TaskFolderRepository>;
  readonly git: GitWorkflow.GitWorkflowService["Service"];
  readonly force: boolean;
};

/** Persisted worktree membership, shared by every thread that uses its root. */
export class TaskFolders extends Context.Service<
  TaskFolders,
  {
    readonly find: (target: string) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    readonly put: (taskFolder: TaskFolder) => Effect.Effect<void, TaskFolderError>;
    readonly remove: (root: string) => Effect.Effect<void, TaskFolderError>;
    readonly createAdditionalRepositories: (
      input: CreateAdditionalRepositoriesInput,
    ) => Effect.Effect<ReadonlyArray<TaskFolderRepository>, GitManagerServiceError | PlatformError>;
    readonly removeAdditionalRepositories: (
      input: RemoveAdditionalRepositoriesInput,
    ) => Effect.Effect<void, GitCommandError>;
  }
>()("t3/workspace/TaskFolders") {}

const worktreeName = (name: string) =>
  name.replaceAll(/[^a-zA-Z0-9._-]/g, "-").replaceAll(/^-+|-+$/g, "") || "repository";

export const taskFolderRepositories = (
  folders: ReadonlyArray<ProjectTrackedFolder>,
  worktreeRoot: string,
  path: Path.Path,
): ReadonlyArray<TaskFolderRepository> =>
  folders.map((folder, index) => ({
    name: folder.name,
    repositoryPath: folder.path,
    worktreePath:
      index === 0
        ? worktreeRoot
        : path.join(worktreeRoot, ".t3-repositories", `${index}-${worktreeName(folder.name)}`),
  }));
/** Builds the durable record for a worktree whose first repository is its root. */
export const taskFolderRecord = (input: {
  readonly root: string;
  readonly projectId: ProjectId;
  readonly projectRoot: string;
  readonly repositories: ReadonlyArray<ProjectTrackedFolder>;
  readonly path: Path.Path;
}): TaskFolder => ({
  root: input.root,
  projectId: input.projectId,
  projectRoot: input.projectRoot,
  anchor: input.projectRoot,
  projectPath: input.root,
  projectIsWorktree: true,
  repositories: taskFolderRepositories(input.repositories, input.root, input.path),
});

const make = Effect.gen(function* () {
  const store = yield* TaskFolderStore.TaskFolderStore;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const removeAdditionalRepositories: TaskFolders["Service"]["removeAdditionalRepositories"] =
    Effect.fn("TaskFolders.removeAdditionalRepositories")(function* (input) {
      let firstError: GitCommandError | null = null;
      for (const repository of input.repositories.toReversed()) {
        const exists = yield* fileSystem
          .exists(repository.worktreePath)
          .pipe(Effect.orElseSucceed(() => true));
        const result = yield* Effect.result(
          exists
            ? input.git.removeWorktree({
                cwd: repository.repositoryPath,
                path: repository.worktreePath,
                force: input.force,
              })
            : input.git.pruneWorktrees({ cwd: repository.repositoryPath }),
        );
        if (Result.isFailure(result) && firstError === null) firstError = result.failure;
      }
      if (firstError !== null) return yield* Effect.fail(firstError);
    });
  const createAdditionalRepositories: TaskFolders["Service"]["createAdditionalRepositories"] =
    Effect.fn("TaskFolders.createAdditionalRepositories")(function* (input) {
      const created: Array<TaskFolderRepository> = [];
      for (const repository of input.repositories.slice(1)) {
        yield* Effect.gen(function* () {
          yield* fileSystem.makeDirectory(path.dirname(repository.worktreePath), {
            recursive: true,
          });
          yield* input.git.pruneWorktrees({ cwd: repository.repositoryPath });
          const existingBranch =
            input.preferExistingBranch === true &&
            (yield* input.git.hasCommit({
              cwd: repository.repositoryPath,
              refName: `refs/heads/${input.branch}`,
            }));
          const hasBase =
            existingBranch ||
            (yield* input.git.hasCommit({
              cwd: repository.repositoryPath,
              refName: input.baseRef,
            }));
          const refName = existingBranch
            ? input.branch
            : hasBase
              ? input.baseRef
              : ((yield* input.git.currentBranch(repository.repositoryPath)) ?? "HEAD");
          const result = yield* input.git.createWorktree({
            cwd: repository.repositoryPath,
            refName,
            ...(existingBranch ? {} : { newRefName: input.branch }),
            baseRefName: existingBranch ? input.branch : input.baseRef,
            path: repository.worktreePath,
          });
          created.push({ ...repository, worktreePath: result.worktree.path });
        }).pipe(
          Effect.onError(() =>
            removeAdditionalRepositories({
              repositories: created,
              git: input.git,
              force: true,
            }).pipe(Effect.ignore),
          ),
        );
      }
      return created;
    });

  const readFailure = (cause: unknown) =>
    new TaskFolderError({
      operation: "read",
      detail: "Could not discover repositories in the task folder.",
      cause,
    });
  const inside = (root: string, target: string) => {
    const relative = path.relative(path.resolve(root), path.resolve(target));
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };
  const isGitCheckout = (folder: string) =>
    Effect.gen(function* () {
      const metadataPath = path.join(folder, ".git");
      const metadata = yield* fileSystem.stat(metadataPath).pipe(Effect.option);
      if (Option.isNone(metadata)) return false;
      if (metadata.value.type === "Directory") return true;
      if (metadata.value.type !== "File") return false;
      return yield* fileSystem.readFileString(metadataPath).pipe(
        Effect.map((contents) => /^\s*gitdir:\s*\S.*$/m.test(contents)),
        Effect.orElseSucceed(() => false),
      );
    });

  const discoverCheckedOutRepositories = Effect.fn("TaskFolders.discoverCheckedOutRepositories")(
    function* (taskFolder: TaskFolder) {
      const project = yield* projects
        .get(taskFolder.projectId, { includeDeleted: true })
        .pipe(Effect.mapError(readFailure));
      if (Option.isNone(project)) return taskFolder;

      const trackedFolders = WorkspaceFolders.mergeProjectFolders(
        yield* WorkspaceFolders.discoverFolders(project.value.workspaceRoot).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
        project.value.trackedFolders,
      );
      const recordedSources = new Set(
        taskFolder.repositories.map((repository) => path.resolve(repository.repositoryPath)),
      );
      const recordedCheckouts = new Set(
        taskFolder.repositories.map((repository) => path.resolve(repository.worktreePath)),
      );
      const candidates = new Map<string, ProjectTrackedFolder>();
      const addCandidate = (folder: ProjectTrackedFolder, checkout: string) => {
        const resolved = path.resolve(checkout);
        if (
          !recordedSources.has(path.resolve(folder.path)) &&
          !recordedCheckouts.has(resolved) &&
          inside(taskFolder.root, resolved) &&
          !candidates.has(resolved)
        ) {
          candidates.set(resolved, folder);
        }
      };

      for (const folder of trackedFolders) {
        const relativeToProject = path.relative(project.value.workspaceRoot, folder.path);
        addCandidate(folder, path.resolve(taskFolder.projectPath, relativeToProject));
        const primary = taskFolder.repositories[0];
        if (primary !== undefined && inside(primary.repositoryPath, folder.path)) {
          const relativeToPrimary = path.relative(primary.repositoryPath, folder.path);
          addCandidate(folder, path.resolve(primary.worktreePath, relativeToPrimary));
        }
      }

      const additions: Array<TaskFolder["repositories"][number]> = [];
      for (const [worktreePath, folder] of candidates) {
        if (yield* isGitCheckout(worktreePath)) {
          additions.push({
            name: folder.name,
            repositoryPath: folder.path,
            worktreePath,
          });
        }
      }
      if (additions.length === 0) return taskFolder;

      const updated = { ...taskFolder, repositories: [...taskFolder.repositories, ...additions] };
      yield* store.put(updated);
      return updated;
    },
  );

  return TaskFolders.of({
    find: Effect.fn("TaskFolders.find")(function* (target) {
      const taskFolder = yield* store.findContaining(target);
      return taskFolder === null ? null : yield* discoverCheckedOutRepositories(taskFolder);
    }),
    createAdditionalRepositories,
    removeAdditionalRepositories,
    put: store.put,
    remove: store.remove,
  });
});

export const layer = Layer.effect(TaskFolders, make);
