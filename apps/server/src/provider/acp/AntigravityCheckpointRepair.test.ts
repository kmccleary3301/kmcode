// @effect-diagnostics nodeBuiltinImport:off -- The session-log fixture writes native SQLite rows.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { removeOrphanedAntigravityCheckpoints } from "./AntigravityCheckpointRepair.ts";

const CHECKPOINT = 23;
const RUN_COMMAND = 21;
const USER_INPUT = 14;
const RUNNING = 2;
const DONE = 3;
const CANCELED = 5;

const writeSteps = (file: string, steps: ReadonlyArray<readonly [number, number, number]>) => {
  const database = new NodeSqlite.DatabaseSync(file);
  try {
    database.exec(
      "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, status INTEGER NOT NULL, step_payload BLOB)",
    );
    const insert = database.prepare("INSERT INTO steps VALUES (?, ?, ?, x'00')");
    for (const [idx, type, status] of steps) insert.run(idx, type, status);
  } finally {
    database.close();
  }
};

const readSteps = (file: string): ReadonlyArray<readonly [number, number, number]> => {
  const database = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    return database
      .prepare("SELECT idx, step_type AS type, status FROM steps ORDER BY idx")
      .all()
      .map((row) => [Number(row.idx), Number(row.type), Number(row.status)] as const);
  } finally {
    database.close();
  }
};

const SESSION_ID = "8a4a622a-395e-499e-a4e7-c81e5387ab58";

const makeProfile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profileDirectory = yield* fs.makeTempDirectoryScoped();
  const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
  yield* fs.makeDirectory(conversations, { recursive: true });
  return { profileDirectory, conversations };
});

const BRICKED: ReadonlyArray<readonly [number, number, number]> = [
  [10, CHECKPOINT, CANCELED],
  [11, CHECKPOINT, DONE],
  [12, RUN_COMMAND, RUNNING],
  [13, CHECKPOINT, RUNNING],
  [14, USER_INPUT, DONE],
];

describe("removeOrphanedAntigravityCheckpoints", () => {
  it.effect("removes only running checkpoint steps from the resumed session", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { profileDirectory, conversations } = yield* makeProfile;
      const file = path.join(conversations, `${SESSION_ID}.db`);
      const sibling = path.join(conversations, "0d6f3f61-7c2a-4bb2-9d0e-6f1c1d4f7a10.db");
      writeSteps(file, BRICKED);
      writeSteps(sibling, BRICKED);

      assert.strictEqual(
        yield* removeOrphanedAntigravityCheckpoints(profileDirectory, SESSION_ID),
        1,
      );
      assert.deepEqual(readSteps(file), [
        [10, CHECKPOINT, CANCELED],
        [11, CHECKPOINT, DONE],
        [12, RUN_COMMAND, RUNNING],
        [14, USER_INPUT, DONE],
      ]);
      assert.deepEqual(readSteps(sibling), BRICKED);
      assert.strictEqual(
        yield* removeOrphanedAntigravityCheckpoints(profileDirectory, SESSION_ID),
        0,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("leaves a session database reached through a link untouched", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { profileDirectory, conversations } = yield* makeProfile;
      const target = path.join(conversations, "0d6f3f61-7c2a-4bb2-9d0e-6f1c1d4f7a10.db");
      writeSteps(target, BRICKED);
      yield* fs.symlink(target, path.join(conversations, `${SESSION_ID}.db`));

      assert.strictEqual(
        yield* removeOrphanedAntigravityCheckpoints(profileDirectory, SESSION_ID),
        0,
      );
      assert.deepEqual(readSteps(target), BRICKED);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
