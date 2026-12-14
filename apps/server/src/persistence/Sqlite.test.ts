// oxlint-disable effecttsgo/node-builtin-import -- makes temp database dirs synchronously; worker_threads is a type-only import for a mock
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { OrchestrationV2ContextHandoffJson, TurnItemId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import { installKmLegacySchemaFixture } from "./testkit/KmLegacySchema.ts";
const decodeHandoffJson = Schema.decodeSync(
  Schema.fromJsonString(OrchestrationV2ContextHandoffJson),
);
const decodeTurnItemId = Schema.decodeSync(TurnItemId);
const legacyV1TableNames: Readonly<Record<string, true>> = {
  projection_thread_activities: true,
  projection_turns: true,
  projection_thread_proposed_plans: true,
  projection_pending_approvals: true,
  projection_state: true,
  checkpoint_diff_blobs: true,
};

const kmMigrationExpectations: ReadonlyArray<{
  readonly migrationName: string;
  readonly indexName: string;
}> = [
  {
    migrationName: "projection-thread-messages-thread-created-sequence-index",
    indexName: "idx_projection_thread_messages_thread_created_sequence",
  },
  {
    migrationName: "provider-sessions-recovery-index",
    indexName: "orchestration_v2_projection_provider_sessions_recovery_idx",
  },
  {
    migrationName: "provider-threads-recovery-index",
    indexName: "orchestration_v2_projection_provider_threads_recovery_idx",
  },
  {
    migrationName: "provider-turns-open-index",
    indexName: "orchestration_v2_projection_provider_turns_open_idx",
  },
  {
    migrationName: "runtime-runs-recovery-index",
    indexName: "orchestration_v2_projection_runs_runtime_recovery_idx",
  },
  {
    migrationName: "runtime-unheld-queue-recovery-index",
    indexName: "orchestration_v2_projection_runs_unheld_queue_recovery_idx",
  },
  {
    migrationName: "subagent-child-recovery-index",
    indexName: "orchestration_v2_projection_subagents_child_recovery_idx",
  },
  {
    migrationName: "subagents-recovery-index",
    indexName: "orchestration_v2_projection_subagents_recovery_idx",
  },
  {
    migrationName: "turn-item-positions-run-index",
    indexName: "orchestration_v2_turn_item_positions_run_idx",
  },
];
const kmIndexNames = new Set(kmMigrationExpectations.map(({ indexName }) => indexName));
const workerData = vi.hoisted((): Array<unknown> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workerData.push(args[1]?.workerData);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

it.effect("upgrades an existing database on a read-write worker connection", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-upgrade-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* runMigrations({ toMigrationInclusive: 81 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    const startedBefore = workerData.length;

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`
          SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (
            'orchestration_v2_projection_nodes_parent_idx',
            'orchestration_v2_projection_nodes_provider_turn_idx',
            'orchestration_v2_projection_turn_items_provider_turn_idx'
          )
        `,
        [],
      );
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    assert.deepInclude(workerData.slice(startedBefore), {
      filename: dbPath,
      readOnly: false,
      requireWal: false,
      allowExtension: false,
      prepareCacheSize: 200,
    });
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const sqliteSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly type: string;
    readonly name: string;
    readonly tbl_name: string;
    readonly sql: string | null;
  }>`
    SELECT type, name, tbl_name, sql
    FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'index')
    ORDER BY type, name
  `;
});

it.effect("opens and reconciles a KM legacy database before upstream migrations", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-km-reconcile-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 59 });
      yield* installKmLegacySchemaFixture();

      const packedIds = `deflate-v1:${NodeZlib.deflateSync(
        Buffer.from(
          JSON.stringify({ itemIds: ["turn-item-packed"], omittedItemIds: ["turn-item-omitted"] }),
        ),
      ).toString("base64")}`;
      const handoff = {
        id: "handoff-legacy",
        threadId: "thread-legacy",
        targetRunId: "run-legacy",
        fromProviderThreadIds: ["provider-thread-source"],
        toProviderThreadId: "provider-thread-target",
        coveredRunOrdinals: { from: 1, to: 1 },
        strategy: "manual_context",
        status: "ready",
        summaryMessageId: null,
        summaryText: "legacy handoff",
        delivery: {
          nativeThreadId: "native-thread",
          status: "injected",
          itemIds: [],
          coverageIdsCompressed: packedIds,
        },
        createdByProviderInstanceId: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_context_handoffs (
          context_handoff_id, thread_id, target_run_id, to_provider_thread_id, strategy,
          status, updated_at, payload_json
        )
        VALUES (
          'handoff-legacy', 'thread-legacy', 'run-legacy', 'provider-thread-target',
          'manual_context', 'ready', '2026-12-01T00:00:00.000Z', ${JSON.stringify(handoff)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, attempt_count,
          available_at, created_at, updated_at, last_error
        )
        VALUES (
          'effect-legacy-cancelled', 'command-legacy', 'thread-legacy', 'handoff-delivery',
          '{}', 'cancelled', 0, '2026-12-01T00:00:00.000Z',
          '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'operator cancelled delivery'
        )
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

    yield* Effect.void.pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );

    const freshSchema = yield* Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const appliedKmMigrations = yield* sql<{ readonly name: string }>`
        SELECT name FROM km_sql_migrations ORDER BY name
      `;
      assert.deepStrictEqual(
        appliedKmMigrations.map(({ name }) => name),
        kmMigrationExpectations.map(({ migrationName }) => migrationName).sort(),
      );
      const schema = yield* sqliteSchema;
      assert.deepStrictEqual(
        schema
          .filter(({ type, name }) => type === "index" && kmIndexNames.has(name))
          .map(({ name }) => name)
          .sort(),
        [...kmIndexNames].sort(),
      );
      return schema;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const migratedSchema = yield* sqliteSchema;
      assert.deepStrictEqual(
        migratedSchema.filter(({ tbl_name }) => tbl_name === "orchestration_v2_effect_outbox"),
        freshSchema.filter(({ tbl_name }) => tbl_name === "orchestration_v2_effect_outbox"),
      );
      assert.deepStrictEqual(
        migratedSchema.filter(({ tbl_name }) => Object.hasOwn(legacyV1TableNames, tbl_name)),
        [],
      );
      const [handoff] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json
        FROM orchestration_v2_projection_context_handoffs
        WHERE context_handoff_id = 'handoff-legacy'
      `;
      assert.isDefined(handoff);
      const decoded = decodeHandoffJson(handoff.payload_json);
      assert.deepStrictEqual(decoded.delivery?.itemIds, [decodeTurnItemId("turn-item-packed")]);
      assert.deepStrictEqual(decoded.delivery?.omittedItemIds, [
        decodeTurnItemId("turn-item-omitted"),
      ]);
      assert.isNull(
        (yield* sql`
          SELECT json_extract(payload_json, '$.delivery.coverageIdsCompressed') AS compressed
          FROM orchestration_v2_projection_context_handoffs
          WHERE context_handoff_id = 'handoff-legacy'
        `)[0]?.compressed,
      );

      const [outbox] = yield* sql<{
        readonly status: string;
        readonly last_error: string | null;
      }>`
        SELECT status, last_error
        FROM orchestration_v2_effect_outbox
        WHERE effect_id = 'effect-legacy-cancelled'
      `;
      assert.deepStrictEqual(outbox, {
        status: "cancelled",
        last_error: "operator cancelled delivery",
      });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const ownT3Home = Effect.fn(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  // An empty home, so no boot service installed on this machine is read.
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const migrateTo = (toMigrationInclusive?: number) =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* runMigrations({ toMigrationInclusive }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
  });

const latestRecordedMigrationId = Effect.gen(function* () {
  const { dbPath } = yield* ServerConfig.ServerConfig;
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number }>`
      SELECT MAX(migration_id) AS id FROM effect_sql_migrations
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  return rows[0]?.id;
});

const layerT3Home = ServerConfig.layerTest(process.cwd(), { prefix: "t3-sqlite-cli-" });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerCliConfig", (it) => {
  it.effect("does not migrate a T3 home a running server owns", () =>
    Effect.gen(function* () {
      const recorded = BUILD_MIGRATION_HEAD - 1;
      yield* migrateTo(recorded);
      yield* ownT3Home();

      const opened = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.result,
      );

      assert.equal(yield* latestRecordedMigrationId, recorded);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") {
        assert.instanceOf(opened.failure, SqlitePersistence.ServerOwnsDatabaseError);
      }
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect("rejects a newer schema before changing the journal mode or clearing statistics", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* migrateTo();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FutureLayout')`;
        yield* sql`ANALYZE`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      const before = yield* fs.readFile(dbPath);
      const failure = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.flip,
      );
      assert.include(failure.message, "FutureLayout");
      assert.deepEqual(yield* fs.readFile(dbPath), before);
    }).pipe(Effect.provide(layerT3Home)),
  );

  it.effect("refuses a migration committed only in the WAL without checkpointing it", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* migrateTo();
      // Save a crash snapshot before closing the last connection checkpoints the WAL.
      const { main, wal } = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL`;
        const main = yield* fs.readFile(dbPath);
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FutureInWal')`;
        return { main, wal: yield* fs.readFile(`${dbPath}-wal`) };
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      yield* fs.writeFile(dbPath, main);
      yield* fs.writeFile(`${dbPath}-wal`, wal);

      const startedBefore = workerData.length;
      const failure = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.flip,
      );
      assert.include(failure.message, "FutureInWal");
      expect(workerData.slice(startedBefore)).not.toContainEqual(
        expect.objectContaining({ filename: dbPath, readOnly: false }),
      );
      assert.deepEqual(yield* fs.readFile(dbPath), main);
      assert.deepEqual(yield* fs.readFile(`${dbPath}-wal`), wal);
    }).pipe(Effect.provide(layerT3Home)),
  );

  it.effect("opens a current T3 home while a running server owns it", () =>
    Effect.gen(function* () {
      yield* migrateTo();
      yield* ownT3Home();

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerCliConfig));
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );
});
