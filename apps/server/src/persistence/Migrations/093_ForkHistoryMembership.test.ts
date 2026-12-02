import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("093_ForkHistoryMembership", (it) => {
  it.effect("leaves existing forks unset for the timestamp fallback", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 92 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (
          'fork', 'project', 'fork', 'codex', 'full-access', 'default',
          '2026-11-10T12:02:00.000Z', '2026-11-10T12:02:00.000Z',
          '{"forkedFrom":{"type":"run","threadId":"source","runId":"boundary"}}'
        )
      `;

      yield* runMigrations();

      const columns = yield* sql<{ readonly name: string; readonly notnull: number }>`
        PRAGMA table_info(orchestration_v2_projection_threads)
      `;
      const membershipColumn = columns.find(({ name }) => name === "fork_run_ids_json");
      assert.ok(membershipColumn);
      assert.equal(membershipColumn.notnull, 0);

      const rows = yield* sql<{ readonly fork_run_ids_json: string | null }>`
        SELECT fork_run_ids_json
        FROM orchestration_v2_projection_threads
        WHERE thread_id = 'fork'
      `;
      assert.deepStrictEqual(rows, [{ fork_run_ids_json: null }]);
    }),
  );
});
