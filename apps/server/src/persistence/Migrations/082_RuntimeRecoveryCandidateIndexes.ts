import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE INDEX orchestration_v2_projection_runs_runtime_recovery_idx
    ON orchestration_v2_projection_runs(status, thread_id)
    WHERE status IN ('preparing', 'starting', 'running', 'waiting')
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_runs_unheld_queue_recovery_idx
    ON orchestration_v2_projection_runs(thread_id)
    WHERE status = 'queued'
      AND CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.queueHeld') IS NOT 1
        ELSE 1 END
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_provider_sessions_recovery_idx
    ON orchestration_v2_projection_provider_sessions(provider_session_id)
    WHERE status NOT IN ('stopped', 'error')
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_provider_threads_recovery_idx
    ON orchestration_v2_projection_provider_threads(provider_thread_id, thread_id, owner_node_id)
    WHERE status = 'active'
      OR CASE WHEN json_valid(payload_json)
        THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
        ELSE 0 END
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_subagents_recovery_idx
    ON orchestration_v2_projection_subagents(thread_id, subagent_id)
    WHERE status IN ('pending', 'starting', 'running', 'waiting')
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_subagents_child_recovery_idx
    ON orchestration_v2_projection_subagents(child_thread_id)
    WHERE child_thread_id IS NOT NULL
  `;
});
