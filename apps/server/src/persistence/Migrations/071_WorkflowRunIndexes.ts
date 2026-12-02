import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_skipped
    ON workflow_runs (workflow, started_at)
    WHERE status = 'skipped' AND parent_run_id IS NULL
  `;
  yield* sql`
    UPDATE workflow_runs SET input_json = NULL
    WHERE status = 'skipped' AND parent_run_id IS NULL AND input_json IS NOT NULL
  `;
  yield* sql`DROP INDEX IF EXISTS workflow_runs_status`;
  yield* sql`CREATE INDEX IF NOT EXISTS workflow_runs_status_started ON workflow_runs (status, started_at)`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_listed ON workflow_runs (started_at)
    WHERE NOT (status = 'skipped' AND parent_run_id IS NULL)
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS workflow_runs_unfinished ON workflow_runs (workflow, version) WHERE ended_at IS NULL`;
});
