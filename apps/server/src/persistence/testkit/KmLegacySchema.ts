import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

type KmLegacyMigrationRow = readonly [migration_id: number, name: string];

export const kmLegacyMigrationRows: ReadonlyArray<KmLegacyMigrationRow> = [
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

export const installKmLegacySchemaFixture = Effect.fn("installKmLegacySchemaFixture")(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE orchestration_v2_effect_outbox_next (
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
    INSERT INTO orchestration_v2_effect_outbox_next (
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
    ALTER TABLE orchestration_v2_effect_outbox_next
    RENAME TO orchestration_v2_effect_outbox
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_claim_idx
    ON orchestration_v2_effect_outbox(status, available_at, lease_expires_at, created_at)
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_command_idx
    ON orchestration_v2_effect_outbox(command_id, effect_id)
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_thread_status_idx
    ON orchestration_v2_effect_outbox(thread_id, status, effect_type)
  `;

  for (const [migration_id, name] of kmLegacyMigrationRows) {
    yield* sql`
      INSERT INTO effect_sql_migrations (migration_id, name)
      VALUES (${migration_id}, ${name})
    `;
  }
});
