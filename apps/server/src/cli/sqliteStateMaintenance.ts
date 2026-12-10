// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect FileSystem has no statfs free-space query.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import { rebuildMessageSearch } from "../orchestration-v2/messageSearchIndex.ts";
import * as StateDirectoryLock from "../persistence/StateDirectoryLock.ts";

const VACUUM_COPY_OVERHEAD_FACTOR = 1.15;

const PARITY_TABLES = [
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_runs",
  "orchestration_events",
] as const;

const formatBytes = (bytes: number): string => {
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${gib.toFixed(2)} GiB`;
  const mib = bytes / 1024 ** 2;
  if (mib >= 1) return `${mib.toFixed(1)} MiB`;
  return `${Math.ceil(bytes / 1024)} KiB`;
};

export class SqliteStateDatabaseMissingError extends Schema.TaggedError<SqliteStateDatabaseMissingError>()(
  "SqliteStateDatabaseMissingError",
  { databasePath: Schema.String },
) {
  override get message(): string {
    return `Database does not exist at '${this.databasePath}'. Start T3 once to run migrations.`;
  }
}

export class SqliteStateOfflineMaintenanceRequiredError extends Schema.TaggedError<SqliteStateOfflineMaintenanceRequiredError>()(
  "SqliteStateOfflineMaintenanceRequiredError",
  {},
) {
  override get message(): string {
    return "Offline database compaction requires the explicit --offline-maintenance option.";
  }
}

export class SqliteStateDiskSpaceCheckError extends Schema.TaggedError<SqliteStateDiskSpaceCheckError>()(
  "SqliteStateDiskSpaceCheckError",
  { directory: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not check free disk space in '${this.directory}'.`;
  }
}

export class SqliteStateInsufficientSpaceError extends Schema.TaggedError<SqliteStateInsufficientSpaceError>()(
  "SqliteStateInsufficientSpaceError",
  {
    databasePath: Schema.String,
    directory: Schema.String,
    neededBytes: Schema.Number,
    freeBytes: Schema.Number,
  },
) {
  override get message(): string {
    return `Compacting '${this.databasePath}' requires at least ${formatBytes(this.neededBytes)} free in '${this.directory}', but only ${formatBytes(this.freeBytes)} is available. Set SQLITE_TMPDIR to a filesystem with enough space or free disk space before retrying.`;
  }
}

export class SqliteStateMaintenanceDatabaseError extends Schema.TaggedError<SqliteStateMaintenanceDatabaseError>()(
  "SqliteStateMaintenanceDatabaseError",
  { databasePath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to compact SQLite database at '${this.databasePath}'.`;
  }
}

export class SqliteStateMaintenanceError extends Schema.TaggedError<SqliteStateMaintenanceError>()(
  "SqliteStateMaintenanceError",
  {
    databasePath: Schema.String,
    backupPath: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not safely compact '${this.databasePath}' (${this.reason}). The original database is preserved at '${this.backupPath}'.`;
  }
}

const isKnownMaintenanceError = Schema.is(
  Schema.Union([
    SqliteStateInsufficientSpaceError,
    SqliteStateMaintenanceError,
    SqliteStateDatabaseMissingError,
    SqliteStateOfflineMaintenanceRequiredError,
  ]),
);

export interface SqliteStateMaintenanceResult {
  readonly operation: "compact";
  readonly database: string;
  readonly backup: string;
  readonly deletedEventCount: number;
  readonly deletedReceiptCount: number;
  readonly purgedRowCount: number;
  readonly reclaimableBytes: number;
  readonly bytesBefore: number;
  readonly bytesAfter: number;
}

export interface SpaceShortfall {
  readonly directory: string;
  readonly neededBytes: number;
  readonly freeBytes: number;
}

// SQLite's Unix temp directory search order (unixTempFileDir in os_unix.c).
export const resolveSqliteTempDirectory = Effect.fn(
  "sqliteStateMaintenance.resolveSqliteTempDirectory",
)(function* (env?: Readonly<Record<string, string | undefined>>) {
  if (process.platform === "win32") return NodeOS.tmpdir();
  const fs = yield* FileSystem.FileSystem;
  const resolvedEnv = env ?? process.env;
  const candidates = [
    resolvedEnv.SQLITE_TMPDIR,
    resolvedEnv.TMPDIR,
    "/var/tmp",
    "/usr/tmp",
    "/tmp",
  ];
  for (const directory of candidates) {
    if (directory === undefined || directory === "") continue;
    const info = yield* fs.stat(directory).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "Directory") continue;
    const usable = yield* Effect.tryPromise({
      try: () => NodeFSP.access(directory, NodeFSP.constants.W_OK | NodeFSP.constants.X_OK),
      catch: () => undefined,
    }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (usable) return directory;
  }
  return ".";
});

const readFreeBytes = (directory: string) =>
  Effect.tryPromise({
    try: () => NodeFSP.statfs(directory),
    catch: (cause) => new SqliteStateDiskSpaceCheckError({ directory, cause }),
  }).pipe(Effect.map((stats) => Number(stats.bavail) * Number(stats.bsize)));

/**
 * Checks whether both the database filesystem and SQLite's temp filesystem have
 * enough free space for `VACUUM INTO <compactPath>` plus optional headroom.
 */
export const checkVacuumSpaceShortfall = Effect.fn("sqliteStateMaintenance.checkVacuumSpaceShortfall")(
  function* (
    databasePath: string,
    liveBytes: number,
    options?: {
      readonly minHeadroomBytes?: number | undefined;
    },
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolvedPath = yield* fs
      .realPath(databasePath)
      .pipe(Effect.orElseSucceed(() => databasePath));
    const databaseDirectory = path.dirname(resolvedPath);
    const tempDirectory = yield* resolveSqliteTempDirectory();
    const copyBytes = Math.ceil(Math.max(liveBytes, 0) * VACUUM_COPY_OVERHEAD_FACTOR);
    const headroomBytes = Math.max(options?.minHeadroomBytes ?? 0, 0);

    const [databaseFree, tempFree, databaseStat, tempStat] = yield* Effect.all([
      readFreeBytes(databaseDirectory),
      readFreeBytes(tempDirectory),
      fs.stat(databaseDirectory),
      fs.stat(tempDirectory),
    ]);

    if (databaseStat.dev === tempStat.dev) {
      // VACUUM INTO creates both its temporary file and the compacted output file on the same FS.
      const neededBytes = 2 * copyBytes + headroomBytes;
      return databaseFree < neededBytes
        ? { directory: databaseDirectory, neededBytes, freeBytes: databaseFree }
        : null;
    }

    const dbNeededBytes = copyBytes + headroomBytes;
    if (databaseFree < dbNeededBytes) {
      return { directory: databaseDirectory, neededBytes: dbNeededBytes, freeBytes: databaseFree };
    }
    if (tempFree < copyBytes) {
      return { directory: tempDirectory, neededBytes: copyBytes, freeBytes: tempFree };
    }
    return null;
  },
);

const readParityCounts = Effect.fn("sqliteStateMaintenance.readParityCounts")(function* (
  sql: SqlClient.SqlClient,
) {
  const existingRows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ${sql.in(PARITY_TABLES)}
  `;
  const existing = new Set(existingRows.map((row) => row.name));
  const counts = new Map<string, number>();
  for (const table of PARITY_TABLES) {
    if (!existing.has(table)) continue;
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM ${sql(table)}
    `;
    counts.set(table, rows[0]?.count ?? 0);
  }
  return counts;
});

const verifyMessageSearchIntegrity = Effect.fn(
  "sqliteStateMaintenance.verifyMessageSearchIntegrity",
)(function* (sql: SqlClient.SqlClient) {
  const index = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE name = 'orchestration_v2_message_search'
  `;
  if (index.length === 0) return { ftsTablePresent: false, indexedRowCount: 0 };
  yield* sql`
    INSERT INTO orchestration_v2_message_search (orchestration_v2_message_search)
    VALUES ('integrity-check')
  `;
  const countRows = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM orchestration_v2_message_search
  `;
  return { ftsTablePresent: true, indexedRowCount: countRows[0]?.count ?? 0 };
});

/**
 * Rebuilds the FTS5 `orchestration_v2_message_search` index on an offline database
 * (required after `VACUUM` or `VACUUM INTO` renumbers `orchestration_v2_projection_messages` rowids)
 * and runs SQLite's built-in FTS5 `integrity-check`.
 */
export const rebuildMessageSearchAtPath = Effect.fn(
  "sqliteStateMaintenance.rebuildMessageSearchAtPath",
)(function* (databasePath: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(databasePath))) {
    return yield* new SqliteStateDatabaseMissingError({ databasePath });
  }
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA busy_timeout = 5000").unprepared;
    yield* rebuildMessageSearch(sql);
    return yield* verifyMessageSearchIntegrity(sql);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
});

export const compactStateDatabase = Effect.fn("compactStateDatabase")(function* (input: {
  readonly baseDir: string;
  readonly offlineMaintenance: boolean;
  readonly minHeadroomBytes?: number | undefined;
}) {
  if (!input.offlineMaintenance) return yield* new SqliteStateOfflineMaintenanceRequiredError();

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = path.resolve(input.baseDir);
  const databasePath = path.join(baseDir, "userdata", "statev2.sqlite");
  if (!(yield* fs.exists(databasePath))) {
    return yield* new SqliteStateDatabaseMissingError({ databasePath });
  }

  const timestamp = DateTime.formatIso(yield* DateTime.now).replaceAll(":", "-");
  const crypto = yield* Crypto.Crypto;
  const runId = yield* crypto.randomUUIDv4;
  const backupPath = `${databasePath}.backup-${timestamp}-${runId}`;
  const compactPath = `${databasePath}.compact-${timestamp}-${runId}`;

  const removeCompactArtifacts = Effect.all([
    fs.remove(compactPath, { force: true }).pipe(Effect.ignore),
    fs.remove(`${compactPath}-wal`, { force: true }).pipe(Effect.ignore),
    fs.remove(`${compactPath}-shm`, { force: true }).pipe(Effect.ignore),
  ]).pipe(Effect.asVoid);

  const validateIntegrity = (
    sql: SqlClient.SqlClient,
    stage: string,
    preservedPath: string,
  ) =>
    Effect.gen(function* () {
      const rows = yield* sql<{ readonly integrity_check: string }>`PRAGMA integrity_check`;
      if (rows.length !== 1 || rows[0]?.integrity_check !== "ok") {
        return yield* new SqliteStateMaintenanceError({
          databasePath,
          backupPath: preservedPath,
          reason: `SQLite integrity validation failed ${stage}`,
        });
      }
    });

  let swapStarted = false;
  let originalMoved = false;
  let swapCompleted = false;
  let rollbackFailed = false;

  const compactProgram = Effect.gen(function* () {
    const bytesBefore = Number((yield* fs.stat(databasePath)).size);

    // Phase 1: integrity check, prune history/deleted threads, checkpoint WAL, precheck free space,
    // capture parity counts, and VACUUM INTO a fresh incremental-auto_vacuum compact file.
    const sourceLayer = NodeSqliteClient.layer({ filename: databasePath });
    const phase1Layer = Layer.mergeAll(
      sourceLayer,
      ProjectionMaintenance.layer.pipe(Layer.provide(sourceLayer)),
    );

    const phase1 = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      yield* sql.unsafe("PRAGMA busy_timeout = 5000").unprepared;
      yield* validateIntegrity(sql, "before compaction", databasePath);

      const summary = yield* maintenance.pruneEventStore();

      const checkpoint = yield* sql<{ readonly busy: number }>`PRAGMA wal_checkpoint(TRUNCATE)`;
      if (checkpoint[0]?.busy !== 0) {
        return yield* new SqliteStateMaintenanceError({
          databasePath,
          backupPath: databasePath,
          reason: "WAL checkpoint could not complete while offline",
        });
      }

      const [pageCountRows, freelistRows, pageSizeRows] = yield* Effect.all([
        sql<{ readonly page_count: number }>`PRAGMA page_count`,
        sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`,
        sql<{ readonly page_size: number }>`PRAGMA page_size`,
      ]);
      const pageCount = pageCountRows[0]?.page_count ?? 0;
      const freelistCount = freelistRows[0]?.freelist_count ?? 0;
      const pageSize = pageSizeRows[0]?.page_size ?? 0;
      const liveBytes = Math.max((pageCount - freelistCount) * pageSize, 0);

      const shortfall = yield* checkVacuumSpaceShortfall(databasePath, liveBytes, {
        minHeadroomBytes: input.minHeadroomBytes,
      });
      if (shortfall !== null) {
        return yield* new SqliteStateInsufficientSpaceError({
          databasePath,
          directory: shortfall.directory,
          neededBytes: shortfall.neededBytes,
          freeBytes: shortfall.freeBytes,
        });
      }

      const preCounts = yield* readParityCounts(sql);
      yield* sql`PRAGMA auto_vacuum = INCREMENTAL`;
      yield* sql`VACUUM INTO ${compactPath}`;

      return { summary, preCounts };
    }).pipe(Effect.provide(phase1Layer));

    // Phase 2: validate compacted DB, verify auto_vacuum = INCREMENTAL (2), rebuild FTS5 message
    // search index for renumbered rowids, and verify row-count parity before swapping.
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe("PRAGMA busy_timeout = 5000").unprepared;
      yield* validateIntegrity(sql, "after VACUUM INTO", databasePath);

      const autoVacuumRows = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
      if (autoVacuumRows[0]?.auto_vacuum !== 2) {
        return yield* new SqliteStateMaintenanceError({
          databasePath,
          backupPath: databasePath,
          reason: `expected compacted database auto_vacuum=2 (INCREMENTAL), got ${autoVacuumRows[0]?.auto_vacuum ?? "unknown"}`,
        });
      }

      yield* rebuildMessageSearch(sql);
      yield* verifyMessageSearchIntegrity(sql);

      const postCounts = yield* readParityCounts(sql);
      for (const [table, beforeCount] of phase1.preCounts.entries()) {
        const afterCount = postCounts.get(table);
        if (afterCount !== beforeCount) {
          return yield* new SqliteStateMaintenanceError({
            databasePath,
            backupPath: databasePath,
            reason: `row-count parity mismatch on '${table}': expected ${beforeCount}, got ${afterCount ?? "missing"}`,
          });
        }
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: compactPath })));

    // Phase 3: uninterruptible atomic swap keeping the original DB at backupPath (mode 0600).
    // chmod compactPath before swap and chmod backupPath only after both renames succeed,
    // so nothing executes between the two renames.
    yield* fs.chmod(compactPath, 0o600);
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        swapStarted = true;
        yield* fs.rename(databasePath, backupPath);
        originalMoved = true;
        yield* fs.rename(compactPath, databasePath).pipe(
          Effect.tapError(() =>
            fs.rename(backupPath, databasePath).pipe(
              Effect.tapError(() =>
                Effect.sync(() => {
                  rollbackFailed = true;
                }),
              ),
              Effect.ignore,
            ),
          ),
        );
        swapCompleted = true;
      }),
    );

    yield* fs.chmod(backupPath, 0o600).pipe(Effect.ignore);
    yield* fs.remove(`${databasePath}-wal`, { force: true }).pipe(Effect.ignore);
    yield* fs.remove(`${databasePath}-shm`, { force: true }).pipe(Effect.ignore);

    return {
      operation: "compact",
      database: databasePath,
      backup: backupPath,
      deletedEventCount: phase1.summary.deletedEventCount,
      deletedReceiptCount: phase1.summary.deletedReceiptCount,
      purgedRowCount: phase1.summary.purgedRowCount,
      reclaimableBytes: phase1.summary.reclaimableBytes,
      bytesBefore,
      bytesAfter: Number((yield* fs.stat(databasePath)).size),
    } satisfies SqliteStateMaintenanceResult;
  }).pipe(
    Effect.tapError(() => (swapStarted ? Effect.void : removeCompactArtifacts)),
    Effect.onInterrupt(() => (swapStarted ? Effect.void : removeCompactArtifacts)),
    Effect.mapError((cause) => {
      if (isKnownMaintenanceError(cause)) return cause;
      if (rollbackFailed) {
        return new SqliteStateMaintenanceError({
          databasePath,
          backupPath,
          reason: `compaction swap and rollback both failed; original database remains at '${backupPath}' and validated compact copy remains at '${compactPath}'`,
          cause,
        });
      }
      if (swapCompleted) {
        return new SqliteStateMaintenanceError({
          databasePath,
          backupPath,
          reason: `compaction swap completed but post-swap check failed; original database is preserved at '${backupPath}'`,
          cause,
        });
      }
      if (originalMoved) {
        return new SqliteStateMaintenanceError({
          databasePath,
          backupPath: databasePath,
          reason: `compaction swap failed and original database was restored; validated compact copy preserved at '${compactPath}'`,
          cause,
        });
      }
      if (swapStarted) {
        return new SqliteStateMaintenanceError({
          databasePath,
          backupPath: databasePath,
          reason: `compaction swap failed before replacing original database; validated compact copy preserved at '${compactPath}'`,
          cause,
        });
      }
      return new SqliteStateMaintenanceError({
        databasePath,
        backupPath: databasePath,
        reason: "compaction failed; original database was not replaced",
        cause,
      });
    }),
  );

  return yield* StateDirectoryLock.withStateDirectoryLock(
    path.dirname(databasePath),
    compactProgram,
  );
});
