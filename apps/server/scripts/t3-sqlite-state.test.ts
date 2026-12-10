import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import {
  compactStateDatabase,
  resolveSqliteTempDirectory,
} from "../src/cli/sqliteStateMaintenance.ts";
import { runMigrations } from "../src/persistence/Migrations.ts";
import * as StateDirectoryLock from "../src/persistence/StateDirectoryLock.ts";
import { runSqliteState } from "./t3-sqlite-state.ts";

const createFixtureDatabase = Effect.fn("createSqliteStateFixtureDatabase")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE fixtures (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`;
    yield* sql`INSERT INTO fixtures (id, label) VALUES (1, 'existing')`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
});

const createMigratedFixtureDatabase = Effect.fn("createMigratedSqliteStateFixtureDatabase")(
  function* (baseDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = path.join(baseDir, "userdata");
    const databasePath = path.join(stateDir, "statev2.sqlite");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* runMigrations();
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
    return databasePath;
  },
);

it.layer(NodeServices.layer)("t3-sqlite-state", (it) => {
  it.effect("reports each invalid SQL source with a specific error", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-input-" });

      const multipleSources = yield* runSqliteState({
        operation: "query",
        baseDir,
        sql: "SELECT 1",
        file: "fixture.sql",
      }).pipe(Effect.flip);
      assert.equal(multipleSources._tag, "SqliteStateMultipleSqlSourcesError");
      assert.equal(multipleSources.message, "Provide only one of --sql or --file.");

      const missingSource = yield* runSqliteState({ operation: "query", baseDir }).pipe(
        Effect.flip,
      );
      assert.equal(missingSource._tag, "SqliteStateMissingSqlSourceError");
      assert.equal(missingSource.message, "Provide one of --sql or --file.");

      const emptySql = yield* runSqliteState({
        operation: "query",
        baseDir,
        sql: "   ",
      }).pipe(Effect.flip);
      assert.equal(emptySql._tag, "SqliteStateEmptySqlError");
      assert.equal(emptySql.message, "SQL input is empty.");
    }),
  );

  it.effect("queries an isolated database through Effect SQL", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-query-" });
      yield* createFixtureDatabase(baseDir);

      const result = yield* runSqliteState({
        operation: "query",
        baseDir,
        sql: "SELECT id, label FROM fixtures",
      });

      assert.equal(result.operation, "query");
      if (result.operation === "query") {
        assert.deepStrictEqual(result.rows, [{ id: 1, label: "existing" }]);
      }
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "backs up isolated state before writes and refuses the shared home",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-exec-" });
        yield* createFixtureDatabase(baseDir);

        const mutation = yield* runSqliteState({
          operation: "exec",
          baseDir,
          sql: "INSERT INTO fixtures (id, label) VALUES (2, 'seeded')",
        });
        assert.equal(mutation.operation, "exec");
        if (mutation.operation === "exec" && (yield* HostProcessPlatform) !== "win32") {
          // NTFS has no POSIX mode bits to report.
          assert.equal((yield* fs.stat(mutation.backup)).mode & 0o777, 0o600);
        }

        const error = yield* runSqliteState(
          {
            operation: "exec",
            baseDir,
            sql: "DELETE FROM fixtures",
          },
          { sharedHome: baseDir },
        ).pipe(Effect.flip);
        assert.equal(error._tag, "SqliteStateSharedHomeMutationError");

        const aliasParent = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-sqlite-state-alias-",
        });
        const aliasBaseDir = path.join(aliasParent, "shared-home-alias");
        yield* fs.symlink(baseDir, aliasBaseDir);
        const aliasError = yield* runSqliteState(
          {
            operation: "exec",
            baseDir: aliasBaseDir,
            sql: "DELETE FROM fixtures",
          },
          { sharedHome: baseDir },
        ).pipe(Effect.flip);
        assert.equal(aliasError._tag, "SqliteStateSharedHomeMutationError");
      }),
  );

  it.effect("requires offline opt-in and leaves original DB untouched on schema validation failure", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-compact-" });
      const databasePath = path.join(baseDir, "userdata", "statev2.sqlite");
      yield* createFixtureDatabase(baseDir);

      const missingOptIn = yield* runSqliteState({
        operation: "compact",
        baseDir,
      }).pipe(Effect.flip);
      assert.equal(missingOptIn._tag, "SqliteStateOfflineMaintenanceRequiredError");

      const failure = yield* runSqliteState({
        operation: "compact",
        baseDir,
        offlineMaintenance: true,
      }).pipe(Effect.flip);
      assert.equal(failure._tag, "SqliteStateMaintenanceError");
      if (failure._tag === "SqliteStateMaintenanceError") {
        assert.equal(failure.databasePath, databasePath);
      }

      // No stale .compact file left behind and original DB remains intact.
      const entries = yield* fs.readDirectory(path.dirname(databasePath));
      assert.isFalse(entries.some((name) => name.includes(".compact-")));

      const originalRows = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ readonly id: number; readonly label: string }>`
          SELECT id, label FROM fixtures ORDER BY id
        `;
      }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: databasePath, readonly: true })),
      );
      assert.deepStrictEqual(originalRows, [{ id: 1, label: "existing" }]);
    }),
  );

  it.effect("fails fast with SqliteStateInsufficientSpaceError before running VACUUM INTO", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-space-" });
      const databasePath = yield* createMigratedFixtureDatabase(baseDir);

      const error = yield* compactStateDatabase({
        baseDir,
        offlineMaintenance: true,
        minHeadroomBytes: Number.MAX_SAFE_INTEGER,
      }).pipe(Effect.flip);
      assert.equal(error._tag, "SqliteStateInsufficientSpaceError");

      const entries = yield* fs.readDirectory(path.dirname(databasePath));
      assert.isFalse(entries.some((name) => name.includes(".compact-")));
      assert.isFalse(entries.some((name) => name.includes(".backup-")));
    }),
  );

  it.effect("refuses compaction with StateDirectoryLockError when another process holds the state directory lock", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-lock-" });
      const databasePath = yield* createMigratedFixtureDatabase(baseDir);

      const error = yield* StateDirectoryLock.withStateDirectoryLock(
        path.dirname(databasePath),
        compactStateDatabase({
          baseDir,
          offlineMaintenance: true,
        }).pipe(Effect.flip),
      );
      assert.equal(error._tag, "StateDirectoryLockError");

      const entries = yield* fs.readDirectory(path.dirname(databasePath));
      assert.isFalse(entries.some((name) => name.includes(".compact-")));
      assert.isFalse(entries.some((name) => name.includes(".backup-")));
    }),
  );

  it.effect("prefers SQLITE_TMPDIR and defaults to /var/tmp ahead of /tmp on Unix", () =>
    Effect.gen(function* () {
      if ((yield* HostProcessPlatform) === "win32") return;
      const fs = yield* FileSystem.FileSystem;
      const customTmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-tmpdir-" });

      const explicit = yield* resolveSqliteTempDirectory({ SQLITE_TMPDIR: customTmp });
      assert.equal(explicit, customTmp);

      if (yield* fs.exists("/var/tmp")) {
        const fallback = yield* resolveSqliteTempDirectory({});
        assert.equal(fallback, "/var/tmp");
      }
    }),
  );

  it.effect("restores the original database and preserves .compact when mid-swap rename fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-swap-fail-" });
      const databasePath = yield* createMigratedFixtureDatabase(baseDir);

      const failingSwapFs = FileSystem.FileSystem.of({
        ...fs,
        rename: (oldPath, newPath) =>
          oldPath.includes(".compact-") && newPath === databasePath
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                  pathOrDescriptor: newPath,
                }),
              )
            : fs.rename(oldPath, newPath),
      });

      const error = yield* compactStateDatabase({
        baseDir,
        offlineMaintenance: true,
      }).pipe(Effect.provideService(FileSystem.FileSystem, failingSwapFs), Effect.flip);

      assert.equal(error._tag, "SqliteStateMaintenanceError");
      if (error._tag === "SqliteStateMaintenanceError") {
        assert.equal(error.backupPath, databasePath);
        assert.isTrue(error.reason.includes("restored"));
      }

      // Original DB must still exist and be intact, no orphaned .backup-, and validated .compact- kept.
      assert.isTrue(yield* fs.exists(databasePath));
      const entries = yield* fs.readDirectory(path.dirname(databasePath));
      assert.isFalse(entries.some((name) => name.includes(".backup-")));
      assert.isTrue(entries.some((name) => name.includes(".compact-")));

      const integrity = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ readonly integrity_check: string }>`PRAGMA integrity_check`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath, readonly: true })));
      assert.deepStrictEqual(integrity, [{ integrity_check: "ok" }]);
    }),
  );

  it.effect("reports preserved .backup path and keeps .compact when both swap and rollback fail", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-sqlite-state-rollback-fail-",
      });
      const databasePath = yield* createMigratedFixtureDatabase(baseDir);

      const doubleFailFs = FileSystem.FileSystem.of({
        ...fs,
        rename: (oldPath, newPath) =>
          newPath === databasePath
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                  pathOrDescriptor: newPath,
                }),
              )
            : fs.rename(oldPath, newPath),
      });

      const error = yield* compactStateDatabase({
        baseDir,
        offlineMaintenance: true,
      }).pipe(Effect.provideService(FileSystem.FileSystem, doubleFailFs), Effect.flip);

      assert.equal(error._tag, "SqliteStateMaintenanceError");
      if (error._tag === "SqliteStateMaintenanceError") {
        assert.notEqual(error.backupPath, databasePath);
        assert.isTrue(error.backupPath.includes(".backup-"));
        assert.isTrue(yield* fs.exists(error.backupPath));
      }

      const entries = yield* fs.readDirectory(path.dirname(databasePath));
      assert.isTrue(entries.some((name) => name.includes(".compact-")));
    }),
  );

  it.effect("compacts via VACUUM INTO with auto_vacuum=INCREMENTAL and rebuilds FTS5 search after rowid renumbering", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-fts-" });
      const databasePath = yield* createMigratedFixtureDatabase(baseDir);
      const nowIso = "2026-12-01T00:00:00.000Z";

      // Seed a live thread and a deleted thread with messages so deleting/purging creates
      // rowid gaps before VACUUM INTO renumbers orchestration_v2_projection_messages.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
          )
          VALUES
            ('thread:deleted-gap', 'project:1', 'Old deleted', 'codex', 'full-access', 'default', NULL, ${nowIso}, ${nowIso}, NULL, ${nowIso}, '{"id":"thread:deleted-gap","title":"Old deleted","deletedAt":"2026-12-01T00:00:00.000Z"}'),
            ('thread:live-fts', 'project:1', 'Live searchable', 'codex', 'full-access', 'default', NULL, ${nowIso}, ${nowIso}, NULL, NULL, '{"id":"thread:live-fts","title":"Live searchable","deletedAt":null}')
        `;
        // Insert several deleted-thread messages first so the live message gets a higher rowid.
        for (let i = 1; i <= 5; i++) {
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            )
            VALUES (
              ${`msg:deleted:${i}`}, 'thread:deleted-gap', NULL, NULL, 'user', 0, ${nowIso}, ${nowIso},
              ${JSON.stringify({ id: `msg:deleted:${i}`, text: `obsolete payload ${i}`, createdBy: "user" })}
            )
          `;
        }
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          )
          VALUES (
            'msg:live:keep', 'thread:live-fts', NULL, NULL, 'user', 0, ${nowIso}, ${nowIso},
            ${JSON.stringify({ id: "msg:live:keep", text: "quantum_fluctuation_needle_2184", createdBy: "user" })}
          )
        `;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));

      const result = yield* runSqliteState({
        operation: "compact",
        baseDir,
        offlineMaintenance: true,
      });
      assert.equal(result.operation, "compact");
      if (result.operation !== "compact") return;

      assert.isAtLeast(result.purgedRowCount, 5);
      assert.isTrue(yield* fs.exists(result.backup));
      if ((yield* HostProcessPlatform) !== "win32") {
        assert.equal((yield* fs.stat(result.backup)).mode & 0o777, 0o600);
        assert.equal((yield* fs.stat(databasePath)).mode & 0o777, 0o600);
      }

      // Verify auto_vacuum=2 (INCREMENTAL), integrity_check=ok, and FTS5 match resolves the live message!
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const av = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
        assert.equal(av[0]?.auto_vacuum, 2);

        const ic = yield* sql<{ readonly integrity_check: string }>`PRAGMA integrity_check`;
        assert.deepEqual(ic, [{ integrity_check: "ok" }]);

        const ftsHits = yield* sql<{ readonly message_id: string }>`
          SELECT messages.message_id
          FROM orchestration_v2_message_search AS search
          JOIN orchestration_v2_projection_messages AS messages
            ON messages.rowid = search.rowid
          WHERE orchestration_v2_message_search MATCH '"quantum_fluctuation_needle_2184"'
        `;
        assert.deepEqual(ftsHits, [{ message_id: "msg:live:keep" }]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath, readonly: true })));
    }),
  );
});
