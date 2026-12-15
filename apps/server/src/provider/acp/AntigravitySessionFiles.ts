import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { protoFields } from "./AntigravityChildWork.ts";
import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
const decodeSessionMetadata = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.String })),
);

// Field numbers from the runtime's TrajectoryMetadata proto in trajectory_metadata_blob.
const TRAJECTORY_WORKSPACES = 1;
const WORKSPACE_URI = 1;
const TRAJECTORY_SESSION_ID = 6;
const TRAJECTORY_WORKSPACE_URIS = 7;
const MAX_METADATA_BLOB_BYTES = 1024 * 1024;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeTrajectoryOwnership(blob: Uint8Array):
  | {
      readonly sessionId: string | undefined;
      readonly workspaceUris: ReadonlyArray<string>;
    }
  | undefined {
  try {
    let sessionId: string | undefined;
    const workspaceUris: Array<string> = [];
    for (const [field, value] of protoFields(blob)) {
      if (field === TRAJECTORY_SESSION_ID && sessionId === undefined) {
        const decoded = utf8Decoder.decode(value).trim();
        if (decoded.length > 0) sessionId = decoded;
      } else if (field === TRAJECTORY_WORKSPACES) {
        for (const [nestedField, nestedValue] of protoFields(value)) {
          if (nestedField !== WORKSPACE_URI) continue;
          const uri = utf8Decoder.decode(nestedValue).trim();
          if (uri.length > 0) workspaceUris.push(uri);
        }
      } else if (field === TRAJECTORY_WORKSPACE_URIS) {
        const uri = utf8Decoder.decode(value).trim();
        if (uri.length > 0) workspaceUris.push(uri);
      }
    }
    return { sessionId, workspaceUris };
  } catch {
    return undefined;
  }
}

async function readDatabaseWorkspacePaths(
  profileDirectory: string,
  sessionId: string,
): Promise<ReadonlyArray<string> | undefined> {
  const profileRoot = await antigravityProfileRoot(profileDirectory);
  if (profileRoot === undefined) return undefined;
  const databasePath = (
    await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "conversations", `${sessionId}.db`],
      "file",
    )
  )?.path;
  if (databasePath === undefined) return undefined;

  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 100");
    const rows = database
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE length(data) <= ? LIMIT 2")
      .all(MAX_METADATA_BLOB_BYTES);
    if (rows.length !== 1) return undefined;
    const row = rows[0];
    if (
      row === null ||
      typeof row !== "object" ||
      !("data" in row) ||
      !(row.data instanceof Uint8Array)
    ) {
      return undefined;
    }
    const metadata = decodeTrajectoryOwnership(row.data);
    if (
      metadata === undefined ||
      metadata.workspaceUris.length === 0 ||
      (metadata.sessionId !== undefined && metadata.sessionId !== sessionId)
    ) {
      return undefined;
    }
    return metadata.workspaceUris.map((uri) => NodeURL.fileURLToPath(uri));
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}

// The runtime may store the resolved path (macOS `/var` -> `/private/var`) or another drive-letter case.
const pathKey = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
) {
  const resolved = yield* fs
    .realPath(target)
    .pipe(Effect.orElseSucceed(() => path.resolve(target)));
  return path.sep === "\\" ? resolved.toLowerCase() : resolved;
});

/** Call after the process closes. The unique temporary cwd proves which session we own. */
export const removeAntigravitySessionFiles = Effect.fn("removeAntigravitySessionFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string | undefined;
    readonly cwd: string;
  }) {
    const { sessionId } = input;
    if (sessionId === undefined || !isNativeSessionId(sessionId)) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
    const base = path.join(acpDirectory, "conversations", sessionId);

    if (yield* fs.exists(`${base}.meta`)) {
      const metadata = yield* fs
        .readFileString(`${base}.meta`)
        .pipe(Effect.flatMap(decodeSessionMetadata));
      if (metadata.cwd !== input.cwd) {
        return;
      }
    } else {
      // Antigravity CLI 1.5+ writes no `.meta` sidecar; workspace URIs live in the session DB.
      const workspacePaths = yield* Effect.promise(() =>
        readDatabaseWorkspacePaths(input.profileDirectory, sessionId),
      );
      if (workspacePaths === undefined || workspacePaths.length === 0) {
        return;
      }
      const cwdKey = yield* pathKey(fs, path, input.cwd);
      for (const workspacePath of workspacePaths) {
        if ((yield* pathKey(fs, path, workspacePath)) !== cwdKey) {
          return;
        }
      }
    }

    for (const suffix of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"]) {
      yield* fs.remove(`${base}${suffix}`, { force: true });
    }
    yield* fs.remove(path.join(acpDirectory, "brain", sessionId), {
      recursive: true,
      force: true,
    });
    yield* fs.remove(path.join(acpDirectory, "annotations", `${sessionId}.pbtxt`), {
      force: true,
    });
  },
  Effect.catch(() => Effect.logWarning("Could not remove temporary Antigravity session files.")),
);

const warnRuntimeTempLeftovers = Effect.logWarning(
  "Could not remove leftover Antigravity runtime temp files.",
);

/**
 * Sweep only private runtimes before launch; Windows does not protect live extracted data files from deletion.
 * Moves leftovers aside and returns their slow deletion (seconds on Windows) to run off the startup path.
 */
export const retireAntigravityRuntimeTempDirs = Effect.fn("retireAntigravityRuntimeTempDirs")(
  function* (tempDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = path.dirname(tempDirectory);
    const prefix = `${path.basename(tempDirectory)}.old-`;
    if (yield* fs.exists(tempDirectory)) {
      yield* fs.makeTempDirectory({ directory: parent, prefix }).pipe(
        Effect.flatMap((retired) => fs.rename(tempDirectory, path.join(retired, "runtime"))),
        Effect.catch(() => fs.remove(tempDirectory, { recursive: true, force: true })),
      );
    }
    const entries = yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []));
    return Effect.forEach(
      entries.filter((entry) => entry.startsWith(prefix)),
      (entry) =>
        fs
          .remove(path.join(parent, entry), { recursive: true, force: true })
          .pipe(Effect.catch(() => warnRuntimeTempLeftovers)),
      { discard: true },
    );
  },
  Effect.catch(() => warnRuntimeTempLeftovers.pipe(Effect.as(Effect.void))),
);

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

interface OrphanedStepRow {
  readonly idx: number;
  readonly step_format: number;
  readonly step_payload: Uint8Array | null;
}

function readOrphanedStepRows(
  rows: ReadonlyArray<Record<string, unknown>>,
): ReadonlyArray<OrphanedStepRow> {
  return rows.flatMap((row) => {
    const { idx, step_format: stepFormat, step_payload: stepPayload } = row;
    if (
      typeof idx !== "number" ||
      !Number.isSafeInteger(idx) ||
      typeof stepFormat !== "number" ||
      !Number.isSafeInteger(stepFormat) ||
      (stepPayload !== null && !(stepPayload instanceof Uint8Array))
    ) {
      return [];
    }
    return [{ idx, step_format: stepFormat, step_payload: stepPayload }];
  });
}

function readVarint(
  bytes: Uint8Array,
  offset: number,
): { readonly value: number; readonly nextOffset: number } | null {
  let value = 0n;
  let position = offset;
  for (let shift = 0n; shift < 70n; shift += 7n) {
    const byte = bytes[position++];
    if (byte === undefined || (shift === 63n && byte > 1)) return null;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      return { value: Number(value), nextOffset: position };
    }
  }
  return null;
}

export function patchCortexStepPayloadStatus(
  payload: Uint8Array,
  nextStatus: number,
): Uint8Array | null {
  if (!Number.isInteger(nextStatus) || nextStatus <= 0 || nextStatus >= 128) return null;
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

  if (!replaced) chunks.push(replacement);
  return Buffer.concat(chunks);
}

function repairAntigravityConversationDbFile(dbPath: string): number {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 2000;");
    const hasStepsTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'")
      .get();
    if (hasStepsTable === undefined) return 0;
    const selectOrphans = db.prepare(
      `SELECT idx, step_format, step_payload FROM steps WHERE status IN (${ORPHANED_STEP_STATUS_SQL})`,
    );
    if (readOrphanedStepRows(selectOrphans.all()).length === 0) return 0;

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
        // Preserve the original SQLite failure if rollback also fails.
      }
      throw error;
    }
  } finally {
    db.close();
  }
}

class AntigravitySessionDatabaseRepairError extends Schema.TaggedError<AntigravitySessionDatabaseRepairError>()(
  "AntigravitySessionDatabaseRepairError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not repair Antigravity conversation database.";
  }
}

export const repairAntigravitySessionDb = Effect.fn("repairAntigravitySessionDb")(
  function* (input: {
    readonly profileDirectory: string;
    readonly instanceId: string;
    readonly sessionId: string | undefined;
  }) {
    if (input.sessionId === undefined || !isNativeSessionId(input.sessionId)) return 0;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dbPath = path.join(
      input.profileDirectory,
      "antigravity-acp",
      "conversations",
      `${input.sessionId}.db`,
    );
    if (!(yield* fs.exists(dbPath))) return 0;
    if (hasSessionLease(input.instanceId, input.sessionId)) return 0;
    const repaired = yield* Effect.try({
      try: () => repairAntigravityConversationDbFile(dbPath),
      catch: (cause) => new AntigravitySessionDatabaseRepairError({ cause }),
    });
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

export const repairAllAntigravityConversationDbs = Effect.fn("repairAllAntigravityConversationDbs")(
  function* (input: { readonly profileDirectory: string; readonly instanceId: string }) {
    const { profileDirectory, instanceId } = input;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const conversationsDir = path.join(profileDirectory, "antigravity-acp", "conversations");
    if (!(yield* fs.exists(conversationsDir))) return 0;
    const entries = yield* fs.readDirectory(conversationsDir);
    let totalRepaired = 0;
    for (const entry of entries) {
      if (!entry.endsWith(".db")) continue;
      const sessionId = entry.slice(0, -".db".length);
      if (!isNativeSessionId(sessionId) || hasNewSessionLease(instanceId)) continue;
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
