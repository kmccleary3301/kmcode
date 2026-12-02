import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";

const base = Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" }), NodeServices.layer);
const layer = it.layer(TaskFolderStore.layer.pipe(Layer.provideMerge(base)));

layer("TaskFolderStore", (it) => {
  it.effect("persists the repositories selected for a task folder", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 84 });
      const store = yield* TaskFolderStore.TaskFolderStore;
      const sql = yield* SqlClient.SqlClient;
      const taskFolder = {
        root: "/worktrees/feature",
        projectId: ProjectId.make("project:multi-repo"),
        projectRoot: "/workspace",
        anchor: "/workspace",
        projectPath: "/worktrees/feature",
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/workspace/api",
            worktreePath: "/worktrees/feature",
            name: "api",
          },
          {
            repositoryPath: "/workspace/web",
            worktreePath: "/worktrees/feature/.t3-repositories/1-web",
            name: "web",
          },
        ],
      } as const;

      yield* store.put(taskFolder);

      const [saved] = yield* sql<{ readonly repositories_json: string }>`
        SELECT repositories_json FROM task_folders WHERE root = ${taskFolder.root}
      `;
      assert.equal(saved?.repositories_json, JSON.stringify(taskFolder.repositories));
      assert.deepEqual(yield* store.findContaining(`${taskFolder.root}/nested/path`), taskFolder);
      assert.isNull(yield* store.findContaining("/worktrees/unrelated"));
    }),
  );
});
