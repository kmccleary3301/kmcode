// @effect-diagnostics nodeBuiltinImport:off - tests seed and inspect real SQLite conversation databases.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  patchCortexStepPayloadStatus,
  repairAllAntigravityConversationDbs,
  repairAntigravitySessionDb,
  trackLiveAntigravitySession,
} from "./AntigravitySessionFiles.ts";

function encodeVarint(value: number): Buffer {
  const bytes: Array<number> = [];
  let remaining = value >>> 0;
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}

function encodeTag(fieldNumber: number, wireType: number): Buffer {
  return encodeVarint((fieldNumber << 3) | wireType);
}

function encodeLengthDelimited(fieldNumber: number, payload: Buffer): Buffer {
  return Buffer.concat([encodeTag(fieldNumber, 2), encodeVarint(payload.length), payload]);
}

function makeStepPayload(input: {
  readonly stepType: number;
  readonly status?: number;
  readonly taskId?: string;
}): Buffer {
  const parts: Array<Buffer> = [encodeTag(1, 0), encodeVarint(input.stepType)];
  if (input.status !== undefined) {
    parts.push(encodeTag(4, 0), encodeVarint(input.status));
  }
  parts.push(encodeLengthDelimited(5, Buffer.from("metadata-bytes")));
  if (input.taskId !== undefined) {
    parts.push(encodeLengthDelimited(148, encodeLengthDelimited(1, Buffer.from(input.taskId))));
  }
  return Buffer.concat(parts);
}

function readTopLevelStatusField(payload: Uint8Array): number | undefined {
  let offset = 0;
  let status: number | undefined;
  const readByte = () => {
    const byte = payload[offset];
    if (byte === undefined) throw new Error("Unexpected end of protobuf payload");
    offset += 1;
    return byte;
  };

  while (offset < payload.length) {
    let tag = 0;
    let shift = 0;
    while (true) {
      const byte = readByte();
      tag |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag % 8;
    if (wireType === 0) {
      let value = 0;
      let valShift = 0;
      while (true) {
        const byte = readByte();
        value |= (byte & 0x7f) << valShift;
        if ((byte & 0x80) === 0) break;
        valShift += 7;
      }
      if (fieldNumber === 4) status = value;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 2) {
      let length = 0;
      let lenShift = 0;
      while (true) {
        const byte = readByte();
        length |= (byte & 0x7f) << lenShift;
        if ((byte & 0x80) === 0) break;
        lenShift += 7;
      }
      offset += length;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      throw new Error(`Unexpected wire type ${wireType}`);
    }
  }
  return status;
}

function createConversationDb(
  dbPath: string,
  steps: ReadonlyArray<{
    readonly idx: number;
    readonly stepType: number;
    readonly status: number;
    readonly stepFormat?: number;
    readonly payload: Uint8Array | null;
    readonly taskDetails?: Uint8Array | null;
  }>,
): void {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE steps (
        idx INTEGER PRIMARY KEY,
        step_type INTEGER NOT NULL DEFAULT 0,
        status INTEGER NOT NULL DEFAULT 0,
        task_details BLOB,
        step_payload BLOB,
        step_format INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_steps_status ON steps(status);
    `);
    const insert = db.prepare(
      "INSERT INTO steps (idx, step_type, status, task_details, step_payload, step_format) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const step of steps) {
      insert.run(
        step.idx,
        step.stepType,
        step.status,
        step.taskDetails ?? null,
        step.payload,
        step.stepFormat ?? 0,
      );
    }
  } finally {
    db.close();
  }
}

it.layer(NodeServices.layer)("AntigravitySessionFiles", (it) => {
  it.effect("patches CortexStep protobuf status field while preserving surrounding fields", () =>
    Effect.sync(() => {
      const original = Buffer.concat([
        makeStepPayload({ stepType: 21, status: 2, taskId: "session/task-125" }),
        encodeTag(50, 5),
        Buffer.from([1, 2, 3, 4]),
        encodeTag(51, 1),
        Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
      ]);
      const patched = patchCortexStepPayloadStatus(original, 6);
      expect(patched).not.toBeNull();
      if (patched === null) throw new Error("Expected patched CortexStep payload.");
      expect(readTopLevelStatusField(patched)).toBe(6);
      expect(Buffer.from(patched).includes(Buffer.from("session/task-125"))).toBe(true);
      expect(Buffer.from(patched).includes(Buffer.from("metadata-bytes"))).toBe(true);

      // Appends field 4 when absent from the original payload.
      const withoutStatus = makeStepPayload({ stepType: 132 });
      const appended = patchCortexStepPayloadStatus(withoutStatus, 6);
      expect(appended).not.toBeNull();
      if (appended === null) throw new Error("Expected appended CortexStep status.");
      expect(readTopLevelStatusField(appended)).toBe(6);

      // Rejects truncated payloads without throwing.
      expect(patchCortexStepPayloadStatus(Buffer.from([0x2a, 0x10, 0x01]), 6)).toBeNull();
    }),
  );

  it.effect(
    "repairs orphaned in-flight steps in a conversation database and leaves terminal steps alone",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-session-files-",
        });
        const conversationsDir = path.join(profileDirectory, "antigravity-acp", "conversations");
        yield* fs.makeDirectory(conversationsDir, { recursive: true });

        const instanceId = "antigravity-session-repair-test";
        const sessionId = "0b01a90d-09bf-4e97-849f-c1c60db96c56";
        const dbPath = path.join(conversationsDir, `${sessionId}.db`);
        const donePayload = makeStepPayload({ stepType: 21, status: 3 });
        const runningTaskPayload = makeStepPayload({
          stepType: 21,
          status: 2,
          taskId: `${sessionId}/task-125`,
        });
        const runningTimerPayload = makeStepPayload({
          stepType: 132,
          status: 2,
          taskId: `${sessionId}/task-291`,
        });
        const generatingPayload = makeStepPayload({ stepType: 15, status: 8 });
        const waitingPayload = makeStepPayload({ stepType: 21, status: 9 });
        const errorPayload = makeStepPayload({ stepType: 21, status: 7 });
        const nonRawPayload = Buffer.from("compressed-payload");

        createConversationDb(dbPath, [
          { idx: 1, stepType: 21, status: 3, payload: donePayload },
          {
            idx: 125,
            stepType: 21,
            status: 2,
            payload: runningTaskPayload,
            taskDetails: Buffer.from("task-125"),
          },
          {
            idx: 291,
            stepType: 132,
            status: 2,
            payload: runningTimerPayload,
            taskDetails: Buffer.from("task-291"),
          },
          { idx: 523, stepType: 15, status: 8, payload: generatingPayload },
          { idx: 600, stepType: 21, status: 9, payload: waitingPayload },
          { idx: 610, stepType: 21, status: 7, payload: errorPayload },
          { idx: 620, stepType: 21, status: 1, stepFormat: 1, payload: nonRawPayload },
        ]);

        const repaired = yield* repairAntigravitySessionDb({
          profileDirectory,
          instanceId,
          sessionId,
        });
        expect(repaired).toBe(5);

        // Second repair is a no-op.
        const repairedAgain = yield* repairAntigravitySessionDb({
          profileDirectory,
          instanceId,
          sessionId,
        });
        expect(repairedAgain).toBe(0);

        const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          const rows = db.prepare("SELECT idx, status, step_payload FROM steps ORDER BY idx").all();
          const stepPayloadFor = (idx: number): Uint8Array => {
            const payload = rows.find((row) => row.idx === idx)?.step_payload;
            if (!(payload instanceof Uint8Array)) {
              throw new Error(`Expected a protobuf payload for step ${idx}.`);
            }
            return payload;
          };
          expect(rows.map((row) => [row.idx, row.status])).toEqual([
            [1, 3],
            [125, 6],
            [291, 6],
            [523, 6],
            [600, 6],
            [610, 7],
            [620, 6],
          ]);
          expect(readTopLevelStatusField(stepPayloadFor(1))).toBe(3);
          expect(readTopLevelStatusField(stepPayloadFor(125))).toBe(6);
          expect(readTopLevelStatusField(stepPayloadFor(291))).toBe(6);
          expect(readTopLevelStatusField(stepPayloadFor(523))).toBe(6);
          expect(readTopLevelStatusField(stepPayloadFor(600))).toBe(6);
          expect(readTopLevelStatusField(stepPayloadFor(610))).toBe(7);
          // Non-raw step_format payloads are left byte-identical.
          expect(Buffer.from(stepPayloadFor(620))).toEqual(nonRawPayload);
        } finally {
          db.close();
        }
      }),
  );
  it.effect("does not repair a session owned by a live KM Antigravity ACP runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-antigravity-live-owner-",
      });
      const conversationsDir = path.join(profileDirectory, "antigravity-acp", "conversations");
      yield* fs.makeDirectory(conversationsDir, { recursive: true });

      const instanceId = "antigravity-live-owner-test";
      const sessionId = "d5b62bea-1099-40ea-a5ba-75913de8222e";
      const dbPath = path.join(conversationsDir, `${sessionId}.db`);
      createConversationDb(dbPath, [
        { idx: 7, stepType: 21, status: 2, payload: makeStepPayload({ stepType: 21, status: 2 }) },
      ]);

      // The exact KM owner lease is authoritative; process PIDs cannot identify which conversation DB they own.
      const releaseOwner = yield* trackLiveAntigravitySession(instanceId, sessionId);
      try {
        const repairedWhileLive = yield* repairAllAntigravityConversationDbs({
          profileDirectory,
          instanceId,
        });
        expect(repairedWhileLive).toBe(0);

        const liveDb = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          const row = liveDb.prepare("SELECT status, step_payload FROM steps WHERE idx = 7").get();
          expect(row?.status).toBe(2);
          const payload = row?.step_payload;
          if (!(payload instanceof Uint8Array)) {
            throw new Error("Expected the live step's protobuf payload.");
          }
          expect(readTopLevelStatusField(payload)).toBe(2);
        } finally {
          liveDb.close();
        }
      } finally {
        yield* releaseOwner;
      }

      const repairedAfterExit = yield* repairAntigravitySessionDb({
        profileDirectory,
        instanceId,
        sessionId,
      });
      expect(repairedAfterExit).toBe(1);
    }),
  );

  it.effect("repairs a conversation before resume while a new-session runtime is live", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-antigravity-resume-repair-",
      });
      const conversationsDir = path.join(profileDirectory, "antigravity-acp", "conversations");
      yield* fs.makeDirectory(conversationsDir, { recursive: true });

      const instanceId = "antigravity-resume-repair-test";
      const sessionId = "6a1f0c5e-3b0d-4c4e-9a59-2f3c8d7e9b10";
      createConversationDb(path.join(conversationsDir, `${sessionId}.db`), [
        { idx: 7, stepType: 21, status: 2, payload: makeStepPayload({ stepType: 21, status: 2 }) },
      ]);

      // A restarted process holds the profile-wide lease while it opens a new session,
      // then resumes the thread's existing conversation in place.
      const releaseNewSession = yield* trackLiveAntigravitySession(instanceId, undefined);
      try {
        const swept = yield* repairAllAntigravityConversationDbs({ profileDirectory, instanceId });
        expect(swept).toBe(0);
        const repaired = yield* repairAntigravitySessionDb({
          profileDirectory,
          instanceId,
          sessionId,
        });
        expect(repaired).toBe(1);
      } finally {
        yield* releaseNewSession;
      }
    }),
  );

  it.effect("sweeps all valid conversation databases and ignores corrupt or non-UUID files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-antigravity-sweep-",
      });
      const conversationsDir = path.join(profileDirectory, "antigravity-acp", "conversations");
      yield* fs.makeDirectory(conversationsDir, { recursive: true });

      const poisonedId = "1c494cb3-b04b-4719-8241-4f00a45b4168";
      const healthyId = "ee97ff88-b9bf-4845-8a26-556922f24967";
      const corruptId = "bf08db87-e01a-4dd3-8d32-42651a67db44";

      createConversationDb(path.join(conversationsDir, `${poisonedId}.db`), [
        {
          idx: 291,
          stepType: 132,
          status: 2,
          payload: makeStepPayload({ stepType: 132, status: 2, taskId: `${poisonedId}/task-291` }),
        },
      ]);
      createConversationDb(path.join(conversationsDir, `${healthyId}.db`), [
        { idx: 1, stepType: 21, status: 3, payload: makeStepPayload({ stepType: 21, status: 3 }) },
      ]);
      yield* fs.writeFileString(path.join(conversationsDir, `${corruptId}.db`), "not sqlite");
      yield* fs.writeFileString(path.join(conversationsDir, "not-a-uuid.db"), "ignored");

      const totalRepaired = yield* repairAllAntigravityConversationDbs({
        profileDirectory,
        instanceId: "antigravity-sweep-test",
      });
      expect(totalRepaired).toBe(1);
    }),
  );
});
