import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, type TaskFolder } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import * as TaskFolders from "./TaskFolders.ts";

it.effect("discovers a child repository once when both layout paths reach its checkout", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "task-folder-discovery-" });
    const projectRoot = path.join(root, "project");
    const childRepository = path.join(projectRoot, "packages", "api");
    const taskRoot = path.join(root, "worktrees", "feature");
    const childCheckout = path.join(taskRoot, "packages", "api");
    yield* fs.makeDirectory(path.join(projectRoot, ".git"), { recursive: true });
    yield* fs.makeDirectory(path.join(childRepository, ".git"), { recursive: true });
    yield* fs.makeDirectory(path.join(taskRoot, ".git"), { recursive: true });
    yield* fs.makeDirectory(path.join(childCheckout, ".git"), { recursive: true });

    const projectId = ProjectId.make("project:task-folder-discovery");
    const project = {
      projectId,
      title: "Multi-repository project",
      workspaceRoot: projectRoot,
      defaultModelSelection: null,
      defaultThreadEnvMode: null,
      autoPull: false,
      faviconPath: null,
      projectIcon: null,
      scripts: [],
      trackedFolders: [
        { path: projectRoot, name: "project", discovered: true },
        { path: childRepository, name: "api", discovered: true },
      ],
      createdAt: "2026-07-28T00:00:00.000Z",
      updatedAt: "2026-07-28T00:00:00.000Z",
      deletedAt: null,
    } satisfies ProjectStore.ProjectRow;
    const taskFolder = {
      root: taskRoot,
      projectId,
      projectRoot,
      anchor: projectRoot,
      projectPath: taskRoot,
      projectIsWorktree: true,
      repositories: [{ repositoryPath: projectRoot, worktreePath: taskRoot, name: "project" }],
    } satisfies TaskFolder;
    const saved = yield* Ref.make<TaskFolder | null>(null);
    const dependencies = Layer.mergeAll(
      NodeServices.layer,
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () => Effect.succeedSome(project),
      }),
      Layer.mock(TaskFolderStore.TaskFolderStore)({
        findContaining: () => Effect.succeed(taskFolder),
        put: (updated) => Ref.set(saved, updated),
        list: Effect.succeed([]),
        remove: () => Effect.void,
      }),
    );
    const serviceLayer = TaskFolders.layer.pipe(Layer.provide(dependencies));
    const service = yield* TaskFolders.TaskFolders.pipe(Effect.provide(serviceLayer));
    const found = yield* service.find(taskRoot);

    assert.deepEqual(
      found?.repositories.map((repository) => repository.worktreePath),
      [taskRoot, childCheckout],
    );
    const savedFolder = yield* Ref.get(saved);
    assert.deepEqual(
      savedFolder?.repositories.map((repository) => repository.worktreePath),
      [taskRoot, childCheckout],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("finds a thread's task folder while the writer connection is busy", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-task-folder-reader-",
    });
    const root = path.join(directory, "task");
    const projectId = ProjectId.make("project:task-folder-reader");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* TaskFolderStore.TaskFolderStore;
      yield* store.put({
        root,
        projectId,
        projectRoot: directory,
        anchor: directory,
        projectPath: root,
        projectIsWorktree: false,
        repositories: [],
      });
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const writer = yield* sql
        .withTransaction(
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(held);
      const found = yield* store.findContaining(path.join(root, "src"));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(writer);
      assert.equal(found?.root, root);
    }).pipe(
      Effect.provide(
        TaskFolderStore.layer.pipe(
          Layer.provideMerge(
            SqlitePersistence.layerFromPath(path.join(directory, "statev2.sqlite")),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
