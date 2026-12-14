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

export const kmMigrationEntries: ReadonlyArray<KmMigrationEntry> = [];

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
