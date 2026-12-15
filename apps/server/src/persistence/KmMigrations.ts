import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

export type KmMigrationEntry = readonly [
  name: string,
  migration: Effect.Effect<
    unknown,
    Migrator.MigrationError | SqlError.SqlError,
    SqlClient.SqlClient
  >,
];

const runStatements = Effect.fn("KmMigrations.runStatements")(function* (
  statements: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  for (const statement of statements) {
    yield* sql.unsafe(statement);
  }
});

export const kmMigrationEntries: ReadonlyArray<KmMigrationEntry> = [
  // ProjectionStore.getRecoveryThreadIds joins active sessions to their thread bindings.
  [
    "provider-sessions-recovery-index",
    runStatements([
      `CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_sessions_recovery_idx
      ON orchestration_v2_projection_provider_sessions(provider_session_id)
      WHERE status NOT IN ('stopped', 'error')`,
    ]),
  ],
  // ProjectionStore.canStartQueuedRun checks active runs by thread and status.
  [
    "runtime-runs-recovery-index",
    runStatements([
      `CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_runtime_recovery_idx
      ON orchestration_v2_projection_runs(status, thread_id)
      WHERE status IN ('preparing', 'starting', 'running', 'waiting')`,
    ]),
  ],
  // ProjectionStore.getRecoveryThreadIds finds child threads with live root nodes.
  [
    "subagent-child-recovery-index",
    runStatements([
      `CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_child_recovery_idx
      ON orchestration_v2_projection_subagents(child_thread_id)
      WHERE child_thread_id IS NOT NULL`,
    ]),
  ],
  // ProviderRuntimeRecovery settles open provider turns whose attempt ended
  // (km/undrift-recovery 41ec68f9e4); that scan filters on status alone.
  [
    "provider-turns-open-index",
    runStatements([
      `CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_open_idx
      ON orchestration_v2_projection_provider_turns(run_attempt_id, thread_id)
      WHERE status IN ('pending', 'running')`,
    ]),
  ],
  // Legacy KM databases carry these indexes, but no undrift query plan uses them:
  // upstream indexes cover recovery and queue reads, upstream 029 covers message
  // ordering, and upstream turn-item positions have no run_id. Each one only adds
  // write cost, so drop them.
  [
    "drop-unused-legacy-indexes",
    runStatements([
      "DROP INDEX IF EXISTS orchestration_v2_projection_provider_threads_recovery_idx",
      "DROP INDEX IF EXISTS orchestration_v2_projection_runs_unheld_queue_recovery_idx",
      "DROP INDEX IF EXISTS orchestration_v2_projection_subagents_recovery_idx",
      "DROP INDEX IF EXISTS idx_projection_thread_messages_thread_created_sequence",
      "DROP INDEX IF EXISTS orchestration_v2_turn_item_positions_run_idx",
    ]),
  ],
];

const ensureLedger = Effect.fn("KmMigrations.ensureLedger")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS km_sql_migrations (
      name TEXT PRIMARY KEY NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
});

const readAppliedNames = Effect.fn("KmMigrations.readAppliedNames")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'km_sql_migrations'
  `;
  if (tables.length === 0) return { exists: false, names: new Array<string>() };

  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM km_sql_migrations ORDER BY name
  `;
  const knownNames = new Set(kmMigrationEntries.map(([name]) => name));
  const seen = new Set<string>();
  for (const { name } of rows) {
    if (!knownNames.has(name)) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: `This KM Code build does not support KM database migration ${name}.`,
      });
    }
    if (seen.has(name)) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: `KM database migration history repeats ${name}.`,
      });
    }
    seen.add(name);
  }
  return { exists: true, names: [...seen] };
});

export const needsKmMigrations = Effect.fn("KmMigrations.needsKmMigrations")(function* () {
  const { exists, names } = yield* readAppliedNames();
  if (!exists) return true;
  const applied = new Set(names);
  return kmMigrationEntries.some(([name]) => !applied.has(name));
});

export const runKmMigrations = Effect.fn("KmMigrations.runKmMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ensureLedger();
  const { names: appliedNames } = yield* readAppliedNames();
  const applied = new Set(appliedNames);
  const names = new Set<string>();
  const executed: Array<string> = [];

  for (const [name] of kmMigrationEntries) {
    if (names.has(name)) {
      return yield* new Migrator.MigrationError({
        kind: "Duplicates",
        message: `KM database migration ${name} is registered more than once.`,
      });
    }
    names.add(name);
  }
  for (const [name, migration] of kmMigrationEntries) {
    if (applied.has(name)) continue;

    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* migration;
        yield* sql`INSERT INTO km_sql_migrations (name) VALUES (${name})`;
      }),
    );
    executed.push(name);
  }
  return executed;
});
