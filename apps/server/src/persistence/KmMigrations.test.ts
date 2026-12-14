import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as KmMigrations from "./KmMigrations.ts";
import * as Migrations from "./Migrations.ts";

describe("KM name-keyed migrations", () => {
  it.effect("records and idempotently applies the open provider-turn index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.isTrue(yield* KmMigrations.needsKmMigrations());

      yield* Migrations.runMigrations();

      assert.isFalse(yield* KmMigrations.needsKmMigrations());
      const applied = yield* sql<{ readonly name: string }>`
        SELECT name FROM km_sql_migrations ORDER BY name
      `;
      assert.deepEqual(
        applied.map(({ name }) => name),
        ["provider-turns-open-index"],
      );
      const indexes = yield* sql<{ readonly definition: string | null }>`
        SELECT sql AS definition FROM sqlite_master
        WHERE type = 'index' AND name = 'orchestration_v2_projection_provider_turns_open_idx'
      `;
      assert.include(indexes[0]?.definition ?? "", "WHERE status IN ('pending', 'running')");

      yield* KmMigrations.runKmMigrations();
      assert.isFalse(yield* KmMigrations.needsKmMigrations());
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
