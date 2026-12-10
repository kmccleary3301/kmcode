// @effect-diagnostics nodeBuiltinImport:off - node:sqlite repairs Antigravity's persisted conversation databases in place.
import * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
const decodeSessionMetadata = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.String })),
);

// CortexStepStatus enum values from Antigravity's localharness_external protobuf schema.
const CORTEX_STEP_STATUS_PENDING = 1;
const CORTEX_STEP_STATUS_RUNNING = 2;
const CORTEX_STEP_STATUS_CANCELED = 6;
const CORTEX_STEP_STATUS_GENERATING = 8;
const CORTEX_STEP_STATUS_WAITING = 9;
const CORTEX_STEP_STATUS_QUEUED = 11;
const ORPHANED_STEP_STATUS_SQL = `${CORTEX_STEP_STATUS_PENDING}, ${CORTEX_STEP_STATUS_RUNNING}, ${CORTEX_STEP_STATUS_GENERATING}, ${CORTEX_STEP_STATUS_WAITING}, ${CORTEX_STEP_STATUS_QUEUED}`;
const CORTEX_STEP_STATUS_FIELD_NUMBER = 4;
const CORTEX_STEP_STATUS_TAG_BYTE = (CORTEX_STEP_STATUS_FIELD_NUMBER << 3) | 0;
const RAW_PROTOBUF_STEP_FORMAT = 0;
// Runtime leases identify which Antigravity profile databases KM may currently use.
// New-session runtimes hold a profile-wide lease because their native session ID is not known yet.
const liveSessionsByInstance = new Map<string, Map<string | undefined, number>>();

export const trackLiveAntigravitySession = (instanceId: string, sessionId: string | undefined) =>
  Effect.sync(() => {
    const sessions =
      liveSessionsByInstance.get(instanceId) ?? new Map<string | undefined, number>();
    sessions.set(sessionId, (sessions.get(sessionId) ?? 0) + 1);
    liveSessionsByInstance.set(instanceId, sessions);
    return Effect.sync(() => {
      const currentSessions = liveSessionsByInstance.get(instanceId);
      const count = currentSessions?.get(sessionId);
      if (currentSessions === undefined || count === undefined) return;
      if (count > 1) {
        currentSessions.set(sessionId, count - 1);
      } else {
        currentSessions.delete(sessionId);
      }
      if (currentSessions.size === 0) liveSessionsByInstance.delete(instanceId);
    });
  });

function hasSessionLease(instanceId: string, sessionId: string): boolean {
  return liveSessionsByInstance.get(instanceId)?.has(sessionId) === true;
}

function hasNewSessionLease(instanceId: string): boolean {
  return liveSessionsByInstance.get(instanceId)?.has(undefined) === true;
}

function decodeOrphanedStepRow(row: Record<string, unknown>): OrphanedStepRow | undefined {
  const idx = row.idx;
  const stepFormat = row.step_format;
  const stepPayload = row.step_payload;
  if (
    typeof idx !== "number" ||
    !Number.isSafeInteger(idx) ||
    typeof stepFormat !== "number" ||
    !Number.isSafeInteger(stepFormat) ||
    (stepPayload !== null && !(stepPayload instanceof Uint8Array))
  ) {
    return undefined;
  }
  return { idx, step_format: stepFormat, step_payload: stepPayload };
}

function readOrphanedStepRows(
  rows: ReadonlyArray<Record<string, unknown>>,
): ReadonlyArray<OrphanedStepRow> {
  return rows.flatMap((row) => {
    const decoded = decodeOrphanedStepRow(row);
    return decoded === undefined ? [] : [decoded];
  });
}

interface OrphanedStepRow {
  readonly idx: number;
  readonly step_format: number;
  readonly step_payload: Uint8Array | null;
}

function readVarint(
  bytes: Uint8Array,
  offset: number,
): { value: number; nextOffset: number } | null {
  let value = 0n;
  let pos = offset;
  for (let shift = 0n; shift < 70n; shift += 7n) {
    const byte = bytes[pos++];
    if (byte === undefined || (shift === 63n && byte > 1)) {
      return null;
    }
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
        return null;
      }
      return { value: Number(value), nextOffset: pos };
    }
  }
  return null;
}

/**
 * Rewrites top-level field 4 (`CortexStep.status`) of a raw protobuf `CortexStep`
 * payload while leaving every other field byte-for-byte intact. Returns `null` if
 * the payload is truncated or uses an unsupported wire type.
 */
export function patchCortexStepPayloadStatus(
  payload: Uint8Array,
  nextStatus: number,
): Uint8Array | null {
  if (!Number.isInteger(nextStatus) || nextStatus <= 0 || nextStatus >= 128) {
    return null;
  }
  const replacement = new Uint8Array([CORTEX_STEP_STATUS_TAG_BYTE, nextStatus]);
  const chunks: Array<Uint8Array> = [];
  let offset = 0;
  let replaced = false;

  while (offset < payload.length) {
    const fieldStart = offset;
    const tag = readVarint(payload, offset);
    if (tag === null) return null;
    offset = tag.nextOffset;
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value % 8;
    if (fieldNumber <= 0) return null;

    if (wireType === 0) {
      const value = readVarint(payload, offset);
      if (value === null) return null;
      offset = value.nextOffset;
      if (fieldNumber === CORTEX_STEP_STATUS_FIELD_NUMBER) {
        chunks.push(replacement);
        replaced = true;
      } else {
        chunks.push(payload.subarray(fieldStart, offset));
      }
    } else if (wireType === 1) {
      if (payload.length - offset < 8) return null;
      offset += 8;
      chunks.push(payload.subarray(fieldStart, offset));
    } else if (wireType === 2) {
      const length = readVarint(payload, offset);
      if (length === null || length.value > payload.length - length.nextOffset) return null;
      offset = length.nextOffset + length.value;
      chunks.push(payload.subarray(fieldStart, offset));
    } else if (wireType === 5) {
      if (payload.length - offset < 4) return null;
      offset += 4;
      chunks.push(payload.subarray(fieldStart, offset));
    } else {
      return null;
    }
  }

  if (!replaced) {
    chunks.push(replacement);
  }
  return Buffer.concat(chunks);
}

/**
 * Transitions orphaned in-flight steps (`PENDING`, `RUNNING`, `GENERATING`,
 * `WAITING`, `QUEUED`) in a persisted Antigravity conversation database to
 * `CANCELED` (both SQL column and protobuf payload).
 *
 * Antigravity's `localharness_external` does not reconcile persisted `RUNNING`
 * background-task or timer steps from a previous dead process on `session/resume`
 * or `session/load`, which causes every subsequent `session/prompt` on that
 * conversation to hang forever after producing its final response.
 */
function repairAntigravityConversationDbFile(dbPath: string): number {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 2000;");
    const hasStepsTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'")
      .get();
    if (hasStepsTable === undefined) {
      return 0;
    }
    const selectOrphans = db.prepare(
      `SELECT idx, step_format, step_payload FROM steps WHERE status IN (${ORPHANED_STEP_STATUS_SQL})`,
    );
    const initialRows = readOrphanedStepRows(selectOrphans.all());
    if (initialRows.length === 0) {
      return 0;
    }

    db.exec("BEGIN IMMEDIATE;");
    try {
      const rows = readOrphanedStepRows(selectOrphans.all());
      if (rows.length === 0) {
        db.exec("COMMIT;");
        return 0;
      }
      const updateWithPayload = db.prepare(
        `UPDATE steps SET status = ?, step_payload = ? WHERE idx = ? AND status IN (${ORPHANED_STEP_STATUS_SQL})`,
      );
      const updateStatusOnly = db.prepare(
        `UPDATE steps SET status = ? WHERE idx = ? AND status IN (${ORPHANED_STEP_STATUS_SQL})`,
      );
      let repaired = 0;
      for (const row of rows) {
        const patchedPayload =
          row.step_format === RAW_PROTOBUF_STEP_FORMAT &&
          row.step_payload instanceof Uint8Array &&
          row.step_payload.byteLength > 0
            ? patchCortexStepPayloadStatus(row.step_payload, CORTEX_STEP_STATUS_CANCELED)
            : null;
        const result =
          patchedPayload !== null
            ? updateWithPayload.run(CORTEX_STEP_STATUS_CANCELED, patchedPayload, row.idx)
            : updateStatusOnly.run(CORTEX_STEP_STATUS_CANCELED, row.idx);
        repaired += Number(result.changes);
      }
      db.exec("COMMIT;");
      return repaired;
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure when propagating the original SQLite error.
      }
      throw error;
    }
  } finally {
    db.close();
  }
}

/**
 * Repairs one existing conversation's orphaned in-flight steps unless a live KM
 * runtime has resumed it. A new-session runtime writes only a conversation it
 * creates, so its profile-wide lease does not block repairing an existing one.
 * Call before a process loads the session.
 */
export const repairAntigravitySessionDb = Effect.fn("repairAntigravitySessionDb")(
  function* (input: {
    readonly profileDirectory: string;
    readonly instanceId: string;
    readonly sessionId: string | undefined;
  }) {
    if (input.sessionId === undefined || !isNativeSessionId(input.sessionId)) {
      return 0;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dbPath = path.join(
      input.profileDirectory,
      "antigravity-acp",
      "conversations",
      `${input.sessionId}.db`,
    );
    if (!(yield* fs.exists(dbPath))) {
      return 0;
    }
    // Recheck after the async path lookup; SQLite repair runs synchronously after this guard.
    if (hasSessionLease(input.instanceId, input.sessionId)) {
      return 0;
    }
    const repaired = yield* Effect.try(() => repairAntigravityConversationDbFile(dbPath));
    if (repaired > 0) {
      yield* Effect.logInfo("Repaired orphaned in-flight Antigravity conversation steps.", {
        sessionId: input.sessionId,
        repaired,
      });
    }
    return repaired;
  },
  Effect.catch((error) =>
    Effect.logWarning("Could not repair Antigravity session database.", { error }).pipe(
      Effect.as(0),
    ),
  ),
);

/**
 * Sweeps every persisted conversation database under an instance profile and
 * transitions orphaned in-flight steps to `CANCELED`. Call once when the driver
 * starts, before any Antigravity process for this instance is spawned.
 */
export const repairAllAntigravityConversationDbs = Effect.fn("repairAllAntigravityConversationDbs")(
  function* (input: { readonly profileDirectory: string; readonly instanceId: string }) {
    const { profileDirectory, instanceId } = input;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const conversationsDir = path.join(profileDirectory, "antigravity-acp", "conversations");
    if (!(yield* fs.exists(conversationsDir))) {
      return 0;
    }
    const entries = yield* fs.readDirectory(conversationsDir);
    let totalRepaired = 0;
    for (const entry of entries) {
      if (!entry.endsWith(".db")) {
        continue;
      }
      const sessionId = entry.slice(0, -".db".length);
      // A live new-session runtime may own any conversation it has created.
      if (!isNativeSessionId(sessionId) || hasNewSessionLease(instanceId)) {
        continue;
      }
      totalRepaired += yield* repairAntigravitySessionDb({
        profileDirectory,
        instanceId,
        sessionId,
      });
    }
    return totalRepaired;
  },
  Effect.catch((error) =>
    Effect.logWarning("Could not sweep Antigravity conversation databases.", { error }).pipe(
      Effect.as(0),
    ),
  ),
);

/** Call after the process closes. The unique temporary cwd proves which session we own. */
export const removeAntigravitySessionFiles = Effect.fn("removeAntigravitySessionFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string | undefined;
    readonly cwd: string;
  }) {
    if (input.sessionId === undefined || !isNativeSessionId(input.sessionId)) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
    const base = path.join(acpDirectory, "conversations", input.sessionId);
    if (!(yield* fs.exists(`${base}.meta`))) {
      return;
    }
    const metadata = yield* fs
      .readFileString(`${base}.meta`)
      .pipe(Effect.flatMap(decodeSessionMetadata));
    if (metadata.cwd !== input.cwd) {
      return;
    }
    for (const suffix of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"]) {
      yield* fs.remove(`${base}${suffix}`, { force: true });
    }
    yield* fs.remove(path.join(acpDirectory, "brain", input.sessionId), {
      recursive: true,
      force: true,
    });
  },
  Effect.catch(() => Effect.logWarning("Could not remove temporary Antigravity session files.")),
);

/**
 * Removes every per-process runtime temp directory under an instance's root.
 * Call once when the driver starts, before it launches any process, so a
 * previous server that was killed mid-session cannot leave unpacked runtimes
 * behind. Only T3-owned directories are touched. The system temp directory
 * belongs to other programs and Windows does not lock data files, so sweeping
 * it could gut a live extraction.
 */
export const removeAntigravityRuntimeTempDirs = Effect.fn("removeAntigravityRuntimeTempDirs")(
  function* (tempDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(tempDirectory, { recursive: true, force: true });
  },
  Effect.catch(() =>
    Effect.logWarning("Could not remove leftover Antigravity runtime temp files."),
  ),
);
