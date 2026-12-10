import * as NodeSqlite from "node:sqlite";
import * as NodeWorkerThreads from "node:worker_threads";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqliteClient from "./nodeSqliteClient.ts";
const startedWorkers = vi.hoisted((): Array<NodeWorkerThreads.Worker> => []);
const workerReady = vi.hoisted(() => new WeakMap<NodeWorkerThreads.Worker, Promise<void>>());
const workerErrors = vi.hoisted(() => new WeakMap<NodeWorkerThreads.Worker, Promise<void>>());
const workerExits = vi.hoisted(() => new WeakMap<NodeWorkerThreads.Worker, Promise<void>>());
const workerReplies = vi.hoisted(() => new WeakMap<NodeWorkerThreads.Worker, number>());
const silentWorkers = vi.hoisted(() => ({ on: false }));
const failingWorkers = vi.hoisted((): { message: string | undefined } => ({ message: undefined }));

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(...args: ConstructorParameters<typeof actual.Worker>) {
        const workerArgs: ConstructorParameters<typeof actual.Worker> =
          failingWorkers.message !== undefined
            ? [`throw new Error(${JSON.stringify(failingWorkers.message)});`, { eval: true }]
            : silentWorkers.on
              ? [
                  "const { parentPort } = require('node:worker_threads'); parentPort.on('message', () => {});",
                  { eval: true },
                ]
              : args;
        super(...workerArgs);
        startedWorkers.push(this);
        const ready = Promise.withResolvers<void>();
        const failed = Promise.withResolvers<void>();
        const exited = Promise.withResolvers<void>();
        this.once("message", () => ready.resolve());
        this.once("error", () => failed.resolve());
        this.once("exit", () => exited.resolve());
        workerReady.set(this, ready.promise);
        workerErrors.set(this, failed.promise);
        workerExits.set(this, exited.promise);
        workerReplies.set(this, 0);
        this.on("message", (message: unknown) => {
          if (typeof message === "object" && message !== null && "id" in message) {
            workerReplies.set(this, (workerReplies.get(this) ?? 0) + 1);
          }
        });
      }
    },
  };
});

const largeText = "x".repeat(64 * 1024 + 1);

const layer = it.layer(SqliteClient.layer({ filename: ":memory:" }));

layer("NodeSqliteClient", (it) => {
  it.effect("retries preparing a query after the missing schema becomes available", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const select = sql<{ name: string }>`SELECT name FROM created_after_prepare_failure`;
      const error = yield* select.pipe(Effect.flip);
      assert.equal(error._tag, "SqlError");
      assert.equal(error.reason.operation, "prepare");

      yield* sql`CREATE TABLE created_after_prepare_failure(name TEXT NOT NULL)`;
      yield* sql`INSERT INTO created_after_prepare_failure VALUES ('recovered')`;
      assert.deepEqual(yield* select, [{ name: "recovered" }]);
      assert.deepEqual(yield* select.values, [["recovered"]]);
    }),
  );

  it.effect("runs prepared queries and returns positional values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* sql`CREATE TABLE entries(id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries(name) VALUES (${"alpha"}), (${"beta"})`;

      const rows = yield* sql<{ readonly id: number; readonly name: string }>`
      SELECT id, name FROM entries ORDER BY id
    `;
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.name, "alpha");
      assert.equal(rows[1]?.name, "beta");

      const values = yield* sql`SELECT id, name FROM entries ORDER BY id`.values;
      assert.equal(values.length, 2);
      assert.equal(values[0]?.[1], "alpha");
      assert.equal(values[1]?.[1], "beta");

      const unpreparedValues = yield* sql`SELECT id, name FROM entries ORDER BY id`
        .valuesUnprepared;
      assert.deepEqual(unpreparedValues, values);
    }),
  );

  it.effect("returns a typed failure when an unprepared statement cannot be prepared", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const error = yield* Effect.flip(sql.unsafe("SELECT FROM").unprepared);

      assert.equal(error._tag, "SqlError");
      assert.equal(error.reason.operation, "prepare");
    }),
  );

  it.effect("classifies constraint failures by their SQLite result code", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE constrained(name TEXT NOT NULL UNIQUE)`;
      yield* sql`INSERT INTO constrained VALUES ('taken')`;

      const duplicate = yield* sql`INSERT INTO constrained VALUES ('taken')`.pipe(Effect.flip);
      assert(duplicate.reason._tag === "UniqueViolation");
      assert.equal(duplicate.reason.constraint, "constrained.name");

      const missing = yield* sql`INSERT INTO constrained VALUES (NULL)`.pipe(Effect.flip);
      assert.equal(missing.reason._tag, "ConstraintError");
    }),
  );

  it.effect("uses caller safe-integer settings for cached and uncached value queries", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const value of ["small", largeText]) {
        const values = sql`SELECT 1 AS id, length(${value}) AS size`.values;
        assert.deepEqual(yield* values.pipe(Effect.provideService(SqlClient.SafeIntegers, true)), [
          [1n, BigInt(value.length)],
        ]);
        assert.deepEqual(yield* values, [[1, value.length]]);
      }
    }),
  );

  it.effect("does not evaluate named parameter getters while choosing the statement cache", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const throwing = {
        get $value(): string {
          throw new Error("unreadable");
        },
      };
      const error = yield* sql
        .unsafe("SELECT length($value) AS size", [throwing])
        .pipe(Effect.flip);
      assert.equal(error.reason.operation, "execute");

      let reads = 0;
      const counting = {
        get $value(): number {
          return ++reads;
        },
      };
      assert.deepEqual(yield* sql.unsafe("SELECT $value AS value", [counting]), [{ value: 1 }]);
      assert.equal(reads, 1);
    }),
  );
});
it.effect("keeps large text and blob parameters off cached statements", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const prepare = NodeSqlite.DatabaseSync.prototype.prepare;
    const preparedStatements = new Map<string, number>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(NodeSqlite.DatabaseSync.prototype, "prepare").mockImplementation(function (
          this: NodeSqlite.DatabaseSync,
          ...args
        ) {
          const statement = prepare.apply(this, args);
          const query = args[0];
          preparedStatements.set(query, (preparedStatements.get(query) ?? 0) + 1);
          return statement;
        }),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );

    const queries = [
      (value: string | Uint8Array) => sql`SELECT length(${value}) AS size`,
      (value: string | Uint8Array) =>
        sql.unsafe("SELECT length($value) AS size", [{ $value: value }]),
      (value: string | Uint8Array) =>
        sql.unsafe("SELECT length($value) AS callable", [
          Object.assign(() => {}, { $value: value }),
        ]),
    ];
    const largeBlobs = [new Uint8Array(64 * 1024 + 1)];
    for (const value of ["small", largeText, ...largeBlobs, "small"]) {
      const expected = typeof value === "string" ? value.length : value.byteLength;
      for (const query of queries) {
        assert.deepEqual(yield* query(value).values, [[expected]]);
      }
    }

    assert.equal(preparedStatements.size, queries.length);
    assert.deepEqual([...preparedStatements.values()], [3, 3, 3]);
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
);

const makeTempDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-transaction-" });
  const filename = path.join(directory, "state.sqlite");
  // node:sqlite connections fail a busy statement at once unless given a timeout.
  const other = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
    (database) => Effect.sync(() => database.close()),
  );
  yield* Effect.sync(() => {
    other.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE counters(id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
      INSERT INTO counters VALUES (1, 0);
    `);
  });
  return { filename, other };
});
const makeReaderDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-reader-" });
  const filename = path.join(directory, "state.sqlite");
  yield* Effect.sync(() => {
    const database = new NodeSqlite.DatabaseSync(filename);
    database.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE counters(id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
      INSERT INTO counters VALUES (1, 0);
    `);
    database.close();
  });
  return filename;
});
const readCounter = (sql: SqlClient.SqlClient) =>
  sql<{ readonly value: number }>`SELECT value FROM counters WHERE id = 1`;
// A read first classifies its SQL on the writer worker, so its reader starts a few event-loop
// turns later. Wait for it before moving the test clock past the reader's startup timeout.
const awaitWorkerStarts = (count: number) =>
  Effect.promise(async () => {
    while (startedWorkers.length < count) {
      const turn = Promise.withResolvers<void>();
      setImmediate(turn.resolve);
      await turn.promise;
    }
  }).pipe(Effect.andThen(Effect.yieldNow));

it.effect("cancels a transaction waiting for connection ownership", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE ownership_probe(value INTEGER)`;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        sql.withTransaction(
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(held);
      const entered = yield* Deferred.make<void>();
      const waiter = yield* Effect.forkChild(
        sql.withTransaction(
          sql`INSERT INTO ownership_probe VALUES (1)`.pipe(
            Effect.andThen(Deferred.succeed(entered, undefined)),
          ),
        ),
        { startImmediately: true },
      );
      const interrupted = yield* Effect.forkChild(Fiber.interrupt(waiter), {
        startImmediately: true,
      });
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
      assert.isFalse(yield* Deferred.isDone(entered));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      yield* Fiber.join(interrupted);
      assert.isFalse(yield* Deferred.isDone(entered));

      yield* sql.withTransaction(sql`INSERT INTO ownership_probe VALUES (2)`);
      assert.deepEqual(yield* sql`SELECT value FROM ownership_probe`.values, [[2]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("serves an uncached plain read while the writer worker is busy executing SQL", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 5000`;
      // Hold an external exclusive lock so the writer worker blocks inside SQLite itself.
      yield* Effect.sync(() => other.exec("BEGIN EXCLUSIVE"));
      const blockedWrite = yield* Effect.forkChild(
        sql`UPDATE counters SET value = 7 WHERE id = 1`,
        { startImmediately: true },
      );
      yield* Effect.sleep(Duration.millis(50));
      assert.isUndefined(blockedWrite.pollUnsafe());

      // Never-seen-before SQL must classify and execute on a reader worker without waiting on
      // the blocked writer worker.
      const rows = yield* sql<{ readonly value: number }>`
        SELECT value FROM counters WHERE id = 1 AND 42 = 42
      `;
      assert.deepEqual([...rows], [{ value: 0 }]);
      assert.isUndefined(blockedWrite.pollUnsafe());

      yield* Effect.sync(() => other.exec("ROLLBACK"));
      yield* Fiber.join(blockedWrite);
      assert.deepEqual(
        [...(yield* sql<{ readonly value: number }>`SELECT value FROM counters WHERE id = 1`)],
        [{ value: 7 }],
      );
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("serves plain reads while another fiber holds the writer", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        sql.withTransaction(
          sql`UPDATE counters SET value = 1 WHERE id = 1`.pipe(
            Effect.andThen(Deferred.succeed(held, undefined)),
            Effect.andThen(Deferred.await(release)),
          ),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(held);

      // Sees the last committed value instead of waiting for the open transaction.
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[0]]);
      // Connection-state reads must come from the writer, so they still wait for it.
      const rowid = yield* Effect.forkChild(sql`SELECT last_insert_rowid() AS id`.values, {
        startImmediately: true,
      });
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
      assert.isUndefined(rowid.pollUnsafe());

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      yield* Fiber.join(rowid);
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[1]]);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("spreads concurrent reads across the worker pool", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const workersBefore = startedWorkers.length;
      const readerCount = 4;
      const read = sql`
        WITH RECURSIVE numbers(value) AS (
          SELECT 1
          UNION ALL SELECT value + 1 FROM numbers WHERE value < 100000
        )
        SELECT MAX(value) AS maximum FROM numbers
      `.values;
      const readers = yield* Effect.forEach(Array.from({ length: readerCount }), () =>
        Effect.forkChild(read, { startImmediately: true }),
      );

      assert.deepEqual(
        yield* Effect.forEach(readers, Fiber.join),
        Array.from({ length: readerCount }, () => [[100_000]]),
      );
      assert.equal(startedWorkers.length - workersBefore, readerCount);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps a read snapshot consistent without holding the writer", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const readValue = sql<{ value: number }>`SELECT value FROM counters WHERE id = 1`.pipe(
        Effect.map((rows) => rows[0]?.value),
      );
      const opened = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const snapshot = yield* Effect.forkChild(
        SqliteClient.withReadSnapshot(sql)(
          Effect.gen(function* () {
            const first = yield* readValue;
            yield* Deferred.succeed(opened, undefined);
            yield* Deferred.await(release);
            return [first, yield* readValue];
          }),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(opened);

      // The write commits while the snapshot is open, and a plain read sees it.
      yield* sql`UPDATE counters SET value = 1 WHERE id = 1`;
      assert.equal(yield* readValue, 1);

      yield* Deferred.succeed(release, undefined);
      assert.deepEqual(yield* Fiber.join(snapshot), [0, 0]);
      assert.equal(yield* SqliteClient.withReadSnapshot(sql)(readValue), 1);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("serves plain reads while every read snapshot slot is held", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const release = yield* Deferred.make<void>();
      const held = yield* Effect.forEach(Array.from({ length: 3 }), () =>
        Effect.gen(function* () {
          const opened = yield* Deferred.make<void>();
          const fiber = yield* Effect.forkChild(
            SqliteClient.withReadSnapshot(sql)(
              sql`SELECT value FROM counters WHERE id = 1`.pipe(
                Effect.andThen(Deferred.succeed(opened, undefined)),
                Effect.andThen(Deferred.await(release)),
              ),
            ),
            { startImmediately: true },
          );
          yield* Deferred.await(opened);
          return fiber;
        }),
      );

      yield* sql`UPDATE counters SET value = 2 WHERE id = 1`;
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[2]]);

      yield* Deferred.succeed(release, undefined);
      yield* Effect.forEach(held, Fiber.join);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { failure: "a crash", failWith: "reader start failed", silent: false },
  { failure: "a startup timeout", failWith: null, silent: true },
])("uses the writer after $failure until a retry starts the reader again", ({ failWith, silent }) =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    const available = Promise.withResolvers<void>();
    const logger = Logger.make(({ message }) => {
      if (
        Array.isArray(message) &&
        message[0] === "SQLite reader worker available again; reads use the reader workers"
      ) {
        available.resolve();
      }
    });
    const clientLayer = SqliteClient.layer({
      filename,
      workerConnection: true,
      readerConnection: true,
    }).pipe(Layer.provideMerge(Layer.mergeAll(TestClock.layer(), Logger.layer([logger]))));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const read = readCounter(sql);
      const workersBefore = startedWorkers.length;
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          silentWorkers.on = silent;
          failingWorkers.message = failWith ?? undefined;
        }),
        () =>
          Effect.gen(function* () {
            const pending = yield* Effect.forkChild(read, { startImmediately: true });
            yield* awaitWorkerStarts(workersBefore + 1);
            const failedWorker = startedWorkers.at(-1)!;
            if (silent) {
              yield* TestClock.adjust(Duration.seconds(10));
            } else {
              yield* Effect.promise(() => workerErrors.get(failedWorker)!);
            }
            assert.deepEqual(yield* Fiber.join(pending), [{ value: 0 }]);
            yield* Effect.promise(() => workerExits.get(failedWorker)!);
          }),
        () =>
          Effect.sync(() => {
            silentWorkers.on = false;
            failingWorkers.message = undefined;
          }),
      );

      assert.equal(startedWorkers.length, workersBefore + 1);
      yield* TestClock.adjust(Duration.seconds(1));
      assert.equal(startedWorkers.length, workersBefore + 2);
      const recoveredWorker = startedWorkers.at(-1)!;
      yield* Effect.promise(() => workerReady.get(recoveredWorker)!);
      yield* Effect.promise(() => available.promise);

      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        sql.withTransaction(
          sql`UPDATE counters SET value = 1 WHERE id = 1`.pipe(
            Effect.andThen(Deferred.succeed(held, undefined)),
            Effect.andThen(Deferred.await(release)),
          ),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(held);
      const query = yield* Effect.forkChild(read, { startImmediately: true });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      assert.equal((yield* Fiber.join(query)).length, 1);
      assert.equal(workerReplies.get(recoveredWorker), 1);
    }).pipe(Effect.provide(clientLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("backs off reader startup retries while the reader stays unavailable", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The writer worker is already running; only reader workers start silent.
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          silentWorkers.on = true;
        }),
        () =>
          Effect.gen(function* () {
            const workersBefore = startedWorkers.length;
            const pending = yield* Effect.forkChild(readCounter(sql), { startImmediately: true });
            yield* awaitWorkerStarts(workersBefore + 1);
            yield* TestClock.adjust(Duration.seconds(10));
            assert.deepEqual(yield* Fiber.join(pending), [{ value: 0 }]);

            const startedBeforeRetries = startedWorkers.length;
            yield* TestClock.adjust(Duration.minutes(10));
            assert.equal(startedWorkers.length - startedBeforeRetries, 12);
          }),
        () =>
          Effect.sync(() => {
            silentWorkers.on = false;
          }),
      );
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }).pipe(
          Layer.provideMerge(TestClock.layer()),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("stops retrying when a reader retry finds a non-WAL database", () => {
  const retriesStopped = Promise.withResolvers<void>();
  const logger = Logger.make(({ message }) => {
    if (
      Array.isArray(message) &&
      message[0] === "SQLite reader worker retries stopped permanently; reads use the writer"
    ) {
      retriesStopped.resolve();
    }
  });
  return Effect.gen(function* () {
    const filename = yield* makeReaderDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const workersBefore = startedWorkers.length;
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          silentWorkers.on = true;
        }),
        () =>
          Effect.gen(function* () {
            const pending = yield* Effect.forkChild(readCounter(sql), {
              startImmediately: true,
            });
            yield* awaitWorkerStarts(workersBefore + 1);
            const firstWorker = startedWorkers.at(-1)!;
            yield* TestClock.adjust(Duration.seconds(10));
            assert.deepEqual(yield* Fiber.join(pending), [{ value: 0 }]);
            yield* Effect.promise(() => workerExits.get(firstWorker)!);
          }),
        () =>
          Effect.sync(() => {
            silentWorkers.on = false;
          }),
      );
      assert.equal(startedWorkers.length, workersBefore + 1);
      yield* sql.unsafe("PRAGMA journal_mode = DELETE");

      yield* TestClock.adjust(Duration.seconds(1));
      const retryWorker = startedWorkers.at(-1)!;
      yield* Effect.promise(() => workerExits.get(retryWorker)!);
      yield* Effect.promise(() => retriesStopped.promise);
      const startedAfterPermanentFailure = startedWorkers.length;
      yield* TestClock.adjust(Duration.hours(1));
      assert.equal(startedWorkers.length, startedAfterPermanentFailure);
      assert.deepEqual(yield* readCounter(sql), [{ value: 0 }]);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename, workerConnection: true, readerConnection: true }).pipe(
          Layer.provideMerge(Layer.mergeAll(TestClock.layer(), Logger.layer([logger]))),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));
});

it.effect("keeps another connection from committing between a transaction's read and write", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly value: number }>`
            SELECT value FROM counters WHERE id = 1
          `;
          // With a deferred BEGIN this commit lands and the write below fails
          // with SQLITE_BUSY_SNAPSHOT, which no busy timeout can wait out.
          yield* Effect.sync(() =>
            assert.throws(
              () => other.exec("UPDATE counters SET value = value + 1 WHERE id = 1"),
              /database is locked/,
            ),
          );
          yield* sql`UPDATE counters SET value = ${(row?.value ?? 0) + 10} WHERE id = 1`;
        }),
      );
      yield* Effect.sync(() => other.exec("UPDATE counters SET value = value + 1 WHERE id = 1"));
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[11]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reports a transaction blocked by another writer as a lock timeout", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 0`;
      const read = sql.withTransaction(sql`SELECT value FROM counters WHERE id = 1`.values);

      yield* Effect.sync(() => other.exec("BEGIN IMMEDIATE"));
      const error = yield* read.pipe(Effect.flip);
      assert.equal(error.reason._tag, "LockTimeoutError");

      yield* Effect.sync(() => other.exec("COMMIT"));
      assert.deepEqual(yield* read, [[0]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("returns a typed failure when the database cannot be opened", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      Layer.build(SqliteClient.layer({ filename: "\0" })).pipe(Effect.scoped),
    );

    assert.equal(error._tag, "SqlError");
    assert.equal(error.reason.operation, "open");
  }),
);

it.effect(
  "recovers a prepared query immediately after an exclusive database lock is released",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-prepare-" });
      const filename = path.join(directory, "state.sqlite");
      const blocker = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
        (database) => Effect.sync(() => database.close()),
      );
      yield* Effect.sync(() => {
        blocker.exec("CREATE TABLE entries(value TEXT); INSERT INTO entries VALUES ('retained')");
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* Effect.sync(() => blocker.exec("BEGIN EXCLUSIVE"));
        const select = sql`SELECT value FROM entries`;
        const error = yield* select.values.pipe(Effect.flip);
        assert.equal(error._tag, "SqlError");
        assert.equal(error.reason.operation, "prepare");
        yield* Effect.sync(() => blocker.exec("ROLLBACK"));
        assert.deepEqual(yield* select.values, [["retained"]]);
        assert.deepEqual(yield* select, [{ value: "retained" }]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename })));
    }).pipe(Effect.provide(NodeServices.layer)),
);
