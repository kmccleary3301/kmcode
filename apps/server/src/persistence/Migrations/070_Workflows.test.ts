import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../Migrations.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("070_Workflows", (it) => {
  it.effect("adds workflow tables, metadata columns, and query indexes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 53 });
      yield* runMigrations({ toMigrationInclusive: 69 });
      const executed = yield* runMigrations({ toMigrationInclusive: 74 });

      assert.deepStrictEqual(executed, [
        [70, "DurableWorkflows"],
        [71, "WorkflowRunIndexes"],
        [72, "WorkflowTagsAndQuestionAnswers"],
        [73, "WorkflowPools"],
        [74, "WorkflowSubjects"],
      ]);

      const runColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(workflow_runs)`;
      for (const column of [
        "tags_json",
        "subject_kind",
        "subject_key",
        "subject_url",
        "subject_json",
      ]) {
        assert.ok(
          runColumns.some(({ name }) => name === column),
          `workflow_runs.${column}`,
        );
      }

      const mailColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(workflow_mail)`;
      assert.ok(mailColumns.some(({ name }) => name === "sender_json"));

      const workflowTables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table'
          AND name IN ('workflow_opened_run_receipts', 'workflow_pool_places')
        ORDER BY name
      `;
      assert.deepStrictEqual(
        workflowTables.map(({ name }) => name),
        ["workflow_opened_run_receipts", "workflow_pool_places"],
      );

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'index'
      `;
      const indexNames = new Set(indexes.map(({ name }) => name));
      for (const name of [
        "workflow_runs_skipped",
        "workflow_runs_status_started",
        "workflow_runs_listed",
        "workflow_runs_unfinished",
        "workflow_pool_places_pool",
        "workflow_runs_subject",
        "workflow_runs_subject_url",
        "workflow_runs_status_tags",
      ]) {
        assert.ok(indexNames.has(name), name);
      }
    }),
  );
});
