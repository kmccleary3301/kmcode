import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationEntries, runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("055_OrchestrationV2", (it) => {
  it.effect("keeps released migration ids in order", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        migrationEntries.map(([id]) => id),
        Array.from({ length: 91 }, (_, index) => index + 1),
      );
    }),
  );

  it.effect("upgrades released schema 53 through the latest migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 53 });

      const executed = yield* runMigrations();
      assert.deepStrictEqual(executed, [
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [55, "OrchestrationV2"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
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
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);

      const migrations = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`
        SELECT migration_id, name
        FROM effect_sql_migrations
        WHERE migration_id >= 48
        ORDER BY migration_id
      `;
      assert.deepStrictEqual(migrations, [
        { migration_id: 48, name: "ProjectionThreadBranchPullRequest" },
        { migration_id: 49, name: "ProjectionThreadsActiveOrderKey" },
        { migration_id: 50, name: "ProjectionThreadPullRequests" },
        { migration_id: 51, name: "ProjectionThreadMessageContext" },
        { migration_id: 52, name: "ProjectionThreadTitleState" },
        { migration_id: 53, name: "PullRequestFilesViewed" },
        { migration_id: 54, name: "ProjectionThreadsAutoSettleDisabledAt" },
        { migration_id: 55, name: "OrchestrationV2" },
        { migration_id: 56, name: "RemoveRedundantProjectionIndexes" },
        { migration_id: 57, name: "ScheduledTaskWebhooks" },
        { migration_id: 58, name: "WebhookRelayDeliveries" },
        { migration_id: 59, name: "McpAppModelContext" },
        { migration_id: 60, name: "PackContextHandoffDeliveryIds" },
        { migration_id: 61, name: "TurnItemPositionRunIds" },
        { migration_id: 62, name: "ActiveTurnItemIndexes" },
        { migration_id: 63, name: "SubagentDeliveryState" },
        { migration_id: 64, name: "ThreadMessageSearch" },
        { migration_id: 65, name: "ExcludeAttachmentPlaceholdersFromSearch" },
        { migration_id: 66, name: "OpenProviderTurnRecoveryIndex" },
        { migration_id: 67, name: "TurnItemConversationIndex" },
        { migration_id: 68, name: "CommandReadIndexes" },
        { migration_id: 69, name: "NodesLiveIndex" },
        { migration_id: 70, name: "DurableWorkflows" },
        { migration_id: 71, name: "WorkflowRunIndexes" },
        { migration_id: 72, name: "WorkflowTagsAndQuestionAnswers" },
        { migration_id: 73, name: "WorkflowPools" },
        { migration_id: 74, name: "WorkflowSubjects" },
        { migration_id: 75, name: "ProjectionProjectsTrackedFolders" },
        { migration_id: 76, name: "TaskFolders" },
        { migration_id: 77, name: "PeerLinks" },
        { migration_id: 78, name: "PeerLinkFence" },
        { migration_id: 79, name: "WaitingLinkRequestIndex" },
        { migration_id: 80, name: "PeerLinkReachabilityErrors" },
        { migration_id: 81, name: "ForkHistoryMembership" },
        { migration_id: 82, name: "RuntimeRecoveryCandidateIndexes" },
        { migration_id: 83, name: "StripStoredToolOutputImageBytes" },
        { migration_id: 84, name: "PullRequestThreadIndex" },
        { migration_id: 85, name: "ScheduledRunPromptIndex" },
        { migration_id: 86, name: "RunRestartContinuationIndex" },
        { migration_id: 87, name: "DropCommandReceiptSequenceIndex" },
        { migration_id: 88, name: "WorkflowRunReferenceLookup" },
        { migration_id: 89, name: "WorkflowRunResultPreviews" },
        { migration_id: 90, name: "CleanMessageSearchIndex" },
        { migration_id: 91, name: "ScheduledTaskPendingOutcome" },
      ]);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            'orchestration_v2_projection_threads',
            'orchestration_v2_projection_subagents',
            'orchestration_v2_effect_outbox',
            'orchestration_v2_turn_item_positions',
            'orchestration_v2_projection_metadata',
            'orchestration_v2_projection_provider_session_bindings',
            'orchestration_v2_thread_launch_workflows',
            'orchestration_v2_legacy_imports',
            'scheduled_tasks',
            'task_folders',
            'workflow_hooks',
            'workflow_mail',
            'workflow_marks',
            'workflow_opened_run_receipts',
            'workflow_pool_places',
            'workflow_run_references',
            'workflow_runs',
            'workflow_signals',
            'workflow_steps',
            'workflow_store',
            'workflow_triggers',
            'workflow_waits'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        tables.map(({ name }) => name),
        [
          "orchestration_v2_effect_outbox",
          "orchestration_v2_legacy_imports",
          "orchestration_v2_projection_metadata",
          "orchestration_v2_projection_provider_session_bindings",
          "orchestration_v2_projection_subagents",
          "orchestration_v2_projection_threads",
          "orchestration_v2_thread_launch_workflows",
          "orchestration_v2_turn_item_positions",
          "scheduled_tasks",
          "task_folders",
          "workflow_hooks",
          "workflow_mail",
          "workflow_marks",
          "workflow_opened_run_receipts",
          "workflow_pool_places",
          "workflow_run_references",
          "workflow_runs",
          "workflow_signals",
          "workflow_steps",
          "workflow_store",
          "workflow_triggers",
          "workflow_waits",
        ],
      );

      const eventColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_events)
      `;
      const receiptColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_command_receipts)
      `;
      const threadColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_threads)
      `;
      const subagentColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_subagents)
      `;
      assert.ok(eventColumns.some(({ name }) => name === "application_event_version"));
      assert.ok(receiptColumns.some(({ name }) => name === "command_type"));
      assert.ok(threadColumns.some(({ name }) => name === "provider_instance_id"));
      assert.ok(subagentColumns.some(({ name }) => name === "driver"));
      assert.ok(subagentColumns.some(({ name }) => name === "provider_instance_id"));
      assert.ok(subagentColumns.some(({ name }) => name === "completion_delivery_state"));

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'idx_orchestration_events_application_high_water',
            'orchestration_events_v2_created_threads_idx',
            'orchestration_v2_projection_context_transfers_source_thread_idx',
            'orchestration_v2_projection_context_transfers_source_thread_status_idx',
            'orchestration_v2_projection_nodes_live_idx',
            'orchestration_v2_projection_nodes_settled_leaf_idx',
            'orchestration_v2_projection_provider_sessions_recovery_idx',
            'orchestration_v2_projection_provider_threads_recovery_idx',
            'orchestration_v2_projection_runs_runtime_recovery_idx',
            'orchestration_v2_projection_runs_unheld_queue_recovery_idx',
            'orchestration_v2_projection_subagents_child_recovery_idx',
            'orchestration_v2_projection_subagents_recovery_idx',
            'orchestration_v2_projection_subagents_settled_idx',
            'orchestration_v2_projection_turn_items_conversation_idx',
            'orchestration_v2_projection_turn_items_shell_pending_idx'
            )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        indexes.map(({ name }) => name),
        [
          "idx_orchestration_events_application_high_water",
          "orchestration_events_v2_created_threads_idx",
          "orchestration_v2_projection_context_transfers_source_thread_status_idx",
          "orchestration_v2_projection_nodes_live_idx",
          "orchestration_v2_projection_nodes_settled_leaf_idx",
          "orchestration_v2_projection_provider_sessions_recovery_idx",
          "orchestration_v2_projection_provider_threads_recovery_idx",
          "orchestration_v2_projection_runs_runtime_recovery_idx",
          "orchestration_v2_projection_runs_unheld_queue_recovery_idx",
          "orchestration_v2_projection_subagents_child_recovery_idx",
          "orchestration_v2_projection_subagents_recovery_idx",
          "orchestration_v2_projection_subagents_settled_idx",
          "orchestration_v2_projection_turn_items_conversation_idx",
          "orchestration_v2_projection_turn_items_shell_pending_idx",
        ],
      );
    }),
  );
});
