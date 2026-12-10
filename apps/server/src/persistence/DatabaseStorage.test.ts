import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as DatabaseStorage from "./DatabaseStorage.ts";
import * as Sqlite from "./Sqlite.ts";

const freePages = Effect.map(
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`,
  ),
  (rows) => rows[0]?.freelist_count ?? 0,
);

it.effect("reclaims freed pages online on incremental auto_vacuum databases without losing data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* DatabaseStorage.DatabaseStorage;
    assert.deepEqual(yield* sql`PRAGMA auto_vacuum`, [{ auto_vacuum: 2 }]);
    yield* sql`CREATE TABLE retained (value TEXT)`;
    yield* sql`INSERT INTO retained VALUES ('keep')`;
    yield* sql`CREATE TABLE discarded (value BLOB)`;
    yield* sql`INSERT INTO discarded VALUES (zeroblob(524288))`;
    yield* sql`DROP TABLE discarded`;
    const before = yield* freePages;
    assert.isAbove(before, 0);

    yield* storage.reclaim;
    assert.equal(yield* freePages, 0);
    assert.deepEqual(yield* sql`SELECT value FROM retained`, [{ value: "keep" }]);
  }).pipe(
    Effect.provide(
      DatabaseStorage.layer.pipe(
        Layer.provide(ProjectionMaintenance.layer),
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-db-reclaim-" })),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("runs periodic pruneEventStore, persists compacted-at-v2, and skips reclaim when auto_vacuum is NONE", () =>
  Effect.gen(function* () {
    let pruneCalls = 0;
    const mockMaintenance = Layer.succeed(ProjectionMaintenance.ProjectionMaintenanceV2, {
      pruneEventStore: () =>
        Effect.sync(() => {
          pruneCalls += 1;
          return {
            deletedEventCount: 0,
            deletedReceiptCount: 0,
            purgedRowCount: 0,
            reclaimableBytes: 0,
          };
        }),
      purgeDeletedThread: () => Effect.succeed(0),
    });

    const testLayer = DatabaseStorage.layer.pipe(
      Layer.provide(mockMaintenance),
      Layer.provide(
        Layer.effectDiscard(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`PRAGMA auto_vacuum = NONE`;
            yield* sql`VACUUM`;
          }),
        ).pipe(Layer.provideMerge(Sqlite.layerMemory)),
      ),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-db-storage-" })),
      Layer.provideMerge(NodeServices.layer),
    );

    yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const storage = yield* DatabaseStorage.DatabaseStorage;

      // Without a compacted-at-v2 stamp, first compaction runs after 1 minute.
      assert.equal(pruneCalls, 0);
      yield* TestClock.adjust("59 seconds");
      assert.equal(pruneCalls, 0);
      yield* TestClock.adjust("1 second");
      assert.equal(pruneCalls, 1);

      const stampPath = path.join(
        path.dirname(config.dbPath),
        DatabaseStorage.COMPACTED_AT_STAMP_FILE,
      );
      assert.isTrue(yield* fs.exists(stampPath));
      const stampMs = Number(yield* fs.readFileString(stampPath));
      assert.equal(stampMs, yield* Clock.currentTimeMillis);

      // Next compaction waits 6 hours.
      yield* TestClock.adjust("5 hours");
      assert.equal(pruneCalls, 1);
      yield* TestClock.adjust("1 hour");
      assert.equal(pruneCalls, 2);

      // reclaim is a safe no-op when auto_vacuum is NONE.
      yield* storage.reclaim;
    }).pipe(Effect.provide(testLayer));
  }),
);

it.effect("ignores a pre-upgrade compacted-at stamp so pre-existing deleted threads purge promptly", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-db-upgrade-stamp-" });
      const configLayer = ServerConfig.layerTest(process.cwd(), baseDir);

      // Seed a brand-new pre-upgrade `compacted-at` stamp (not v2).
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        yield* fs.makeDirectory(path.dirname(config.dbPath), { recursive: true });
        yield* fs.writeFileString(
          path.join(path.dirname(config.dbPath), "compacted-at"),
          String(yield* Clock.currentTimeMillis),
        );
      }).pipe(Effect.provide(configLayer));

      let pruneCalls = 0;
      const storageLayer = DatabaseStorage.layer.pipe(
        Layer.provide(
          Layer.succeed(ProjectionMaintenance.ProjectionMaintenanceV2, {
            pruneEventStore: () =>
              Effect.sync(() => {
                pruneCalls += 1;
                return {
                  deletedEventCount: 0,
                  deletedReceiptCount: 0,
                  purgedRowCount: 3,
                  reclaimableBytes: 0,
                };
              }),
            purgeDeletedThread: () => Effect.succeed(0),
          }),
        ),
        Layer.provide(Sqlite.layerMemory),
        Layer.provideMerge(configLayer),
      );

      yield* Effect.gen(function* () {
        yield* DatabaseStorage.DatabaseStorage;
        yield* TestClock.adjust("1 minute");
        assert.equal(pruneCalls, 1);
      }).pipe(Effect.provide(storageLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
