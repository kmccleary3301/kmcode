import * as NodeZlib from "node:zlib";

import { TurnItemId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const LEGACY_RECONCILE_MARKER = "upstream-81a4626be1";
const STATE_TABLE = "km_legacy_reconcile_state";
const HISTORY_TABLE = "km_legacy_migration_history";
const PACKED_IDS_PREFIX = "deflate-v1:";
const HANDOFF_PAGE_SIZE = 64;

type KmLegacyMigration = readonly [id: number, name: string];
export const kmLegacyMigrationNames: ReadonlyArray<KmLegacyMigration> = [
  [60, "PackContextHandoffDeliveryIds"],
  [61, "TurnItemPositionRunIds"],
  [62, "ActiveTurnItemIndexes"],
  [63, "SubagentDeliveryState"],
  [64, "ThreadMessageSearch"],
  [65, "ExcludeAttachmentPlaceholdersFromSearch"],
  [66, "OpenProviderTurnRecoveryIndex"],
  [67, "TurnItemConversationIndex"],
  [68, "CommandReadIndexes"],
  [69, "NodesLiveIndex"],
  [70, "DurableWorkflows"],
  [71, "WorkflowRunIndexes"],
  [72, "WorkflowTagsAndQuestionAnswers"],
  [73, "WorkflowPools"],
  [74, "WorkflowSubjects"],
  [75, "ProjectionProjectsTrackedFolders"],
  [76, "TaskFolders"],
  [77, "PeerLinks"],
  [78, "PeerLinkFence"],
  [79, "WaitingLinkRequestIndex"],
  [80, "PeerLinkReachabilityErrors"],
  [81, "ForkHistoryMembership"],
  [82, "RuntimeRecoveryCandidateIndexes"],
  [83, "StripStoredToolOutputImageBytes"],
  [84, "PullRequestThreadIndex"],
  [85, "ScheduledRunPromptIndex"],
  [86, "RunRestartContinuationIndex"],
  [87, "DropCommandReceiptSequenceIndex"],
  [88, "WorkflowRunReferenceLookup"],
  [89, "WorkflowRunResultPreviews"],
  [90, "CleanMessageSearchIndex"],
  [91, "ScheduledTaskPendingOutcome"],
];

const equivalentMigrationSources: ReadonlyMap<number, number> = new Map([
  [69, 64],
  [70, 77],
  [71, 78],
  [72, 79],
  [73, 62],
  [74, 65],
  [75, 63],
  [82, 67],
  [83, 68],
  [104, 75],
  [105, 76],
  [110, 70],
  [113, 71],
  [114, 71],
  [115, 72],
  [116, 81],
  [117, 72],
  [118, 73],
  [119, 74],
  [120, 80],
  [122, 74],
  [123, 74],
  [124, 84],
  [125, 88],
  [126, 91],
  [127, 85],
  [128, 86],
  [130, 90],
  [131, 89],
  [132, 87],
  [133, 83],
]);
export const isEquivalentUpstreamMigration = (id: number): boolean =>
  equivalentMigrationSources.has(id);

const decodeJsonRecord = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));
const decodeJsonRecordString = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeIds = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      itemIds: Schema.Array(TurnItemId),
      omittedItemIds: Schema.Array(TurnItemId),
    }),
  ),
);
const decodeTurnItemIds = Schema.decodeUnknownSync(Schema.Array(TurnItemId));

type MigrationHistoryRow = { readonly id: number; readonly name: string };
type UpstreamMigration = readonly [id: number, name: string];

const migrationError = (message: string) =>
  new Migrator.MigrationError({ kind: "BadState", message });

export function isKmLegacyMigrationHistory(
  recorded: ReadonlyArray<MigrationHistoryRow>,
  upstreamManifest: ReadonlyArray<UpstreamMigration>,
): boolean {
  if (recorded.length !== 91) return false;
  const rows = new Map<number, string>();
  for (const row of recorded) rows.set(row.id, row.name);
  if (rows.size !== recorded.length) return false;

  for (const [id, name] of upstreamManifest) {
    if (id > 59) break;
    if (rows.get(id) !== name) return false;
  }
  for (const [id, name] of kmLegacyMigrationNames) {
    if (rows.get(id) !== name) return false;
  }
  return true;
}

const reconciliationState = Effect.fn("KmLegacyReconciliation.state")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${STATE_TABLE}
  `;
  if (tables.length === 0) return false;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM ${sql(STATE_TABLE)} WHERE name = ${LEGACY_RECONCILE_MARKER}
  `;
  return rows.length > 0;
});

export const needsKmLegacyReconciliation = Effect.fn(
  "KmLegacyReconciliation.needsKmLegacyReconciliation",
)(function* () {
  return yield* reconciliationState();
});

const unpackHandoffPayload = (payloadJson: string): string | undefined => {
  const payload = decodeJsonRecordString(payloadJson);
  const deliveryValue = payload.delivery;
  if (deliveryValue === undefined) return undefined;

  const delivery = decodeJsonRecord(deliveryValue);
  const compressedValue = delivery.coverageIdsCompressed;
  if (compressedValue === undefined) return undefined;
  if (typeof compressedValue !== "string" || !compressedValue.startsWith(PACKED_IDS_PREFIX)) {
    throw new Error("Cannot reconcile a KM context handoff with an unsupported packed ID format.");
  }

  const packedIds = decodeIds(
    NodeZlib.inflateSync(
      Buffer.from(compressedValue.slice(PACKED_IDS_PREFIX.length), "base64"),
    ).toString("utf8"),
  );
  const inlineItemIds = decodeTurnItemIds(delivery.itemIds);
  const inlineOmittedItemIds =
    delivery.omittedItemIds === undefined ? [] : decodeTurnItemIds(delivery.omittedItemIds);
  const unpackedDelivery = { ...delivery };
  delete unpackedDelivery.coverageIdsCompressed;
  unpackedDelivery.itemIds = [...new Set([...packedIds.itemIds, ...inlineItemIds])];
  unpackedDelivery.omittedItemIds = [
    ...new Set([...packedIds.omittedItemIds, ...inlineOmittedItemIds]),
  ];
  return JSON.stringify({ ...payload, delivery: unpackedDelivery });
};

const unpackPackedHandoffs = Effect.fn("KmLegacyReconciliation.unpackPackedHandoffs")(function* () {
  const sql = yield* SqlClient.SqlClient;
  let afterRowId = 0;
  while (true) {
    const rows = yield* sql<{ readonly row_id: number; readonly payload_json: string }>`
      SELECT rowid AS row_id, payload_json
      FROM orchestration_v2_projection_context_handoffs
      WHERE rowid > ${afterRowId} AND instr(payload_json, 'coverageIdsCompressed') > 0
      ORDER BY rowid ASC
      LIMIT ${HANDOFF_PAGE_SIZE}
    `;
    for (const row of rows) {
      const payloadJson = yield* Effect.try({
        try: () => unpackHandoffPayload(row.payload_json),
        catch: () =>
          migrationError(
            `Cannot reconcile KM Code context handoff row ${row.row_id}: packed payload is invalid.`,
          ),
      });
      if (payloadJson === undefined) continue;
      yield* sql`
        UPDATE orchestration_v2_projection_context_handoffs
        SET payload_json = ${payloadJson}
        WHERE rowid = ${row.row_id}
      `;
    }
    const lastRow = rows.at(-1);
    if (lastRow === undefined || rows.length < HANDOFF_PAGE_SIZE) break;
    afterRowId = lastRow.row_id;
  }
});

const validateOutboxColumns = Effect.fn("KmLegacyReconciliation.validateOutboxColumns")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`
    SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name = 'orchestration_v2_effect_outbox'
  `;
    if (tables.length !== 1) {
      return yield* migrationError(
        "Cannot reconcile KM Code migration history: the effect outbox table is missing.",
      );
    }
    const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info('orchestration_v2_effect_outbox')
  `;
    const expected = [
      "effect_id",
      "command_id",
      "thread_id",
      "effect_type",
      "payload_json",
      "status",
      "attempt_count",
      "available_at",
      "lease_owner",
      "lease_expires_at",
      "created_at",
      "updated_at",
      "completed_at",
      "last_error",
    ];
    if (
      columns.length !== expected.length ||
      columns.some((column, index) => column.name !== expected[index])
    ) {
      return yield* migrationError(
        "Cannot reconcile KM Code migration history: the effect outbox columns do not match the supported KM schema.",
      );
    }
  },
);

const rebuildEffectOutbox = Effect.fn("KmLegacyReconciliation.rebuildEffectOutbox")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_effect_outbox_km_next (
      effect_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      effect_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (
        status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')
      ),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      available_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      last_error TEXT
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_effect_outbox_km_next (
      effect_id, command_id, thread_id, effect_type, payload_json, status, attempt_count,
      available_at, lease_owner, lease_expires_at, created_at, updated_at, completed_at, last_error
    )
    SELECT
      effect_id, command_id, thread_id, effect_type, payload_json, status, attempt_count,
      available_at, lease_owner, lease_expires_at, created_at, updated_at, completed_at, last_error
    FROM orchestration_v2_effect_outbox
  `;
  yield* sql`DROP TABLE orchestration_v2_effect_outbox`;
  yield* sql`
    ALTER TABLE orchestration_v2_effect_outbox_km_next
    RENAME TO orchestration_v2_effect_outbox
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_command_idx
    ON orchestration_v2_effect_outbox(command_id, effect_id)
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_thread_status_idx
    ON orchestration_v2_effect_outbox(thread_id, status, effect_type)
  `;
});

const startKmLegacyReconciliation = Effect.fn("KmLegacyReconciliation.start")(function* (
  upstreamManifest: ReadonlyArray<UpstreamMigration>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return false;

      const stateTables = yield* sql`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${STATE_TABLE}
      `;
      if (stateTables.length > 0) {
        const active = yield* reconciliationState();
        if (!active) {
          return yield* migrationError(
            "Cannot reconcile KM Code migration history: the legacy reconciliation marker is invalid.",
          );
        }
        return true;
      }

      const historyTables = yield* sql`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${HISTORY_TABLE}
      `;
      if (historyTables.length > 0) {
        return yield* migrationError(
          "Cannot reconcile KM Code migration history: stale legacy migration staging data exists.",
        );
      }

      const history = yield* sql<MigrationHistoryRow>`
        SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      if (!isKmLegacyMigrationHistory(history, upstreamManifest)) return false;

      yield* validateOutboxColumns();
      yield* sql`
        CREATE TABLE ${sql(HISTORY_TABLE)} (
          migration_id INTEGER PRIMARY KEY NOT NULL,
          created_at TEXT NOT NULL
        )
      `;
      yield* sql`
        INSERT INTO ${sql(HISTORY_TABLE)} (migration_id, created_at)
        SELECT migration_id, created_at
        FROM effect_sql_migrations
        WHERE migration_id BETWEEN 60 AND 91
      `;
      yield* sql`
        CREATE TABLE ${sql(STATE_TABLE)} (name TEXT PRIMARY KEY NOT NULL)
      `;
      yield* sql`
        INSERT INTO ${sql(STATE_TABLE)} (name) VALUES (${LEGACY_RECONCILE_MARKER})
      `;

      yield* unpackPackedHandoffs();
      yield* rebuildEffectOutbox();
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 60 AND 91`;
      return true;
    }),
  );
});

export const prepareKmLegacyReconciliation = Effect.fn(
  "KmLegacyReconciliation.prepareKmLegacyReconciliation",
)(function* (upstreamManifest: ReadonlyArray<UpstreamMigration>) {
  const sql = yield* SqlClient.SqlClient;
  const inProgress = yield* reconciliationState();
  if (inProgress) return true;

  const tables = yield* sql`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return false;
  const history = yield* sql<MigrationHistoryRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  if (!isKmLegacyMigrationHistory(history, upstreamManifest)) return false;
  return yield* startKmLegacyReconciliation(upstreamManifest);
});

export const recordEquivalentMigration = Effect.fn(
  "KmLegacyReconciliation.recordEquivalentMigration",
)(function* (id: number, name: string) {
  const sql = yield* SqlClient.SqlClient;
  const sourceId = equivalentMigrationSources.get(id);
  if (sourceId === undefined) {
    return yield* migrationError(
      `Cannot reconcile KM Code migration history: migration ${id}_${name} has no equivalent KM record.`,
    );
  }
  const sourceRows = yield* sql<{ readonly migration_id: number }>`
    SELECT migration_id FROM ${sql(HISTORY_TABLE)} WHERE migration_id = ${sourceId}
  `;
  if (sourceRows.length !== 1) {
    return yield* migrationError(
      `Cannot reconcile KM Code migration history: equivalent KM migration ${sourceId} is missing.`,
    );
  }
  yield* sql`
    INSERT INTO effect_sql_migrations (migration_id, name, created_at)
    SELECT ${id}, ${name}, created_at
    FROM ${sql(HISTORY_TABLE)}
    WHERE migration_id = ${sourceId}
  `;
});

export const finishKmLegacyReconciliation = Effect.fn(
  "KmLegacyReconciliation.finishKmLegacyReconciliation",
)(function* (migrationHead: number) {
  const sql = yield* SqlClient.SqlClient;
  const inProgress = yield* reconciliationState();
  if (!inProgress) return false;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const latest = yield* sql<{ readonly latest: number | null }>`
        SELECT MAX(migration_id) AS latest FROM effect_sql_migrations
      `;
      if (latest[0]?.latest !== migrationHead) {
        return yield* migrationError(
          "Cannot finish KM Code migration reconciliation before all upstream migrations have completed.",
        );
      }
      yield* sql`DROP TABLE ${sql(HISTORY_TABLE)}`;
      yield* sql`DROP TABLE ${sql(STATE_TABLE)}`;
      return true;
    }),
  );
});
