import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

export type KmMigrationEntry = readonly [
  name: string,
  migration: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>,
];

const providerTurnsOpenIndex: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient> =
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_open_idx
    ON orchestration_v2_projection_provider_turns(run_attempt_id, thread_id)
    WHERE status IN ('pending', 'running')
  `;
  });

export const kmMigrationEntries: ReadonlyArray<KmMigrationEntry> = [
  ["provider-turns-open-index", providerTurnsOpenIndex],
];

export const needsKmMigrations = Effect.fn("needsKmMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'km_sql_migrations'
  `;
  if (tables.length === 0) return kmMigrationEntries.length > 0;

  const applied = new Set(
    (yield* sql<{ readonly name: string }>`SELECT name FROM km_sql_migrations`).map(
      ({ name }) => name,
    ),
  );
  return kmMigrationEntries.some(([name]) => !applied.has(name));
});

export const runKmMigrations = Effect.fn("runKmMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS km_sql_migrations (
      name TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;

  for (const [name, migration] of kmMigrationEntries) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const applied = yield* sql<{ readonly name: string }>`
          SELECT name FROM km_sql_migrations WHERE name = ${name}
        `;
        if (applied.length > 0) return;
        yield* migration;
        yield* sql`INSERT INTO km_sql_migrations (name) VALUES (${name})`;
      }),
    );
  }
});
