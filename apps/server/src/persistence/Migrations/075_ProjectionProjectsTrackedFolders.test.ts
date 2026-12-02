import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("083_ProjectionProjectsTrackedFolders", (it) => {
  it.effect(
    "preserves existing single-repository projects and defaults tracked folders to empty",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        yield* runMigrations({ toMigrationInclusive: 74 });
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (
          'project-1', 'Existing project', '/workspace', '[]', '2026-12-01', '2026-12-01'
        )
      `;
        yield* runMigrations({ toMigrationInclusive: 75 });

        const [project] = yield* sql<{
          readonly project_id: string;
          readonly title: string;
          readonly workspace_root: string;
          readonly tracked_folders_json: string;
        }>`
        SELECT project_id, title, workspace_root, tracked_folders_json
        FROM projection_projects
        WHERE project_id = 'project-1'
      `;
        assert.deepEqual(project, {
          project_id: "project-1",
          title: "Existing project",
          workspace_root: "/workspace",
          tracked_folders_json: "[]",
        });
      }),
  );
});
