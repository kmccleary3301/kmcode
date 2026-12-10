import { ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";

const makeTestLayer = () =>
  Layer.mergeAll(ProjectionMaintenance.layer, OrchestrationEventStore.layer).pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const insertEvent = (
  sql: SqlClient.SqlClient,
  input: {
    readonly id: string;
    readonly aggregateKind?: "project" | "thread";
    readonly streamId: string;
    readonly streamVersion: number;
    readonly eventType: string;
    readonly occurredAt: string;
    readonly payloadJson?: string;
    readonly version?: 1 | 2;
  },
) => sql`
  INSERT INTO orchestration_events (
    event_id,
    aggregate_kind,
    stream_id,
    stream_version,
    event_type,
    occurred_at,
    actor_kind,
    payload_json,
    metadata_json,
    application_event_version
  )
  VALUES (
    ${input.id},
    ${input.aggregateKind ?? "thread"},
    ${input.streamId},
    ${input.streamVersion},
    ${input.eventType},
    ${input.occurredAt},
    'server',
    ${input.payloadJson ?? "{}"},
    '{}',
    ${input.version ?? 2}
  )
`;

const setProjectionSequence = (sql: SqlClient.SqlClient, sequence: number, nowIso: string) => sql`
  INSERT INTO orchestration_v2_projection_metadata (
    projection_name, schema_version, last_sequence, updated_at
  )
  VALUES ('thread-projections', 1, ${sequence}, ${nowIso})
  ON CONFLICT(projection_name) DO UPDATE SET
    last_sequence = excluded.last_sequence,
    updated_at = excluded.updated_at
`;

const seedThread = (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly title: string;
    readonly nowIso: string;
    readonly deletedAt: string | null;
    readonly forkedFrom?: { readonly type: "run"; readonly threadId: string } | null;
    readonly guestShare?: { readonly shareId: string } | null;
  },
) => {
  const payload = {
    id: input.threadId,
    title: input.title,
    deletedAt: input.deletedAt,
    ...(input.forkedFrom !== undefined ? { forkedFrom: input.forkedFrom } : {}),
    ...(input.guestShare !== undefined ? { guestShare: input.guestShare } : {}),
  };
  return sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
    )
    VALUES (
      ${input.threadId}, 'project:test', ${input.title}, 'codex', 'full-access', 'default',
      NULL, ${input.nowIso}, ${input.nowIso}, NULL, ${input.deletedAt}, ${JSON.stringify(payload)}
    )
  `;
};

const seedMessageAndTurnItem = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  suffix: string,
  nowIso: string,
) =>
  Effect.gen(function* () {
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      )
      VALUES (
        ${`msg:${suffix}`}, ${threadId}, NULL, NULL, 'user', 0, ${nowIso}, ${nowIso},
        ${JSON.stringify({ id: `msg:${suffix}`, text: `secret message ${suffix}` })}
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
        parent_item_id, ordinal, type, status, updated_at, payload_json
      )
      VALUES (
        ${`item:${suffix}`}, ${threadId}, NULL, NULL, NULL, NULL,
        NULL, 1, 'user_message', 'completed', ${nowIso},
        ${JSON.stringify({ id: `item:${suffix}`, text: `secret item ${suffix}` })}
      )
    `;
  });

describe("ProjectionMaintenance.pruneEventStore", () => {
  it.effect("marks head on first pass, prunes covered events after 24h, and publishes watermark", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;
      const nowIso = DateTime.formatIso(yield* DateTime.now);

      yield* insertEvent(sql, {
        id: "ev:create",
        streamId: "thread-1",
        streamVersion: 0,
        eventType: "thread.created",
        occurredAt: nowIso,
      });
      yield* insertEvent(sql, {
        id: "ev:msg-1",
        streamId: "thread-1",
        streamVersion: 1,
        eventType: "message.updated",
        occurredAt: nowIso,
      });
      yield* insertEvent(sql, {
        id: "ev:run-running",
        streamId: "thread-1",
        streamVersion: 2,
        eventType: "run.updated",
        occurredAt: nowIso,
        payloadJson: JSON.stringify({ status: "running" }),
      });
      yield* insertEvent(sql, {
        id: "ev:msg-2",
        streamId: "thread-1",
        streamVersion: 3,
        eventType: "message.updated",
        occurredAt: nowIso,
      });
      yield* insertEvent(sql, {
        id: "ev:head",
        streamId: "thread-1",
        streamVersion: 4,
        eventType: "thread.visited",
        occurredAt: nowIso,
      });
      yield* setProjectionSequence(sql, 5, nowIso);

      // Pass 1: records mark at seq 5, deletes 0 v2 events, watermark stays 0.
      const first = yield* maintenance.pruneEventStore();
      assert.equal(first.deletedEventCount, 0);
      assert.equal(yield* eventStore.prunedThroughSequence, 0);

      // Before 24h elapses, nothing is pruned.
      yield* TestClock.adjust("23 hours");
      const beforeDue = yield* maintenance.pruneEventStore();
      assert.equal(beforeDue.deletedEventCount, 0);
      assert.equal(yield* eventStore.prunedThroughSequence, 0);

      // Append one newer event after the mark; it stays within the 24h retention tail.
      yield* insertEvent(sql, {
        id: "ev:recent",
        streamId: "thread-1",
        streamVersion: 5,
        eventType: "message.updated",
        occurredAt: DateTime.formatIso(yield* DateTime.now),
      });
      yield* setProjectionSequence(sql, 6, DateTime.formatIso(yield* DateTime.now));

      // Advance past 24h from mark: prunes through seq 5 (publishes watermark = 5),
      // keeps thread.created, running run.updated, and recent seq 6 (which is now stream head).
      yield* TestClock.adjust("1 hour");
      let paceCalls = 0;
      const second = yield* maintenance.pruneEventStore(
        Effect.sync(() => {
          paceCalls += 1;
        }),
      );
      assert.isAbove(paceCalls, 0);
      assert.equal(yield* eventStore.prunedThroughSequence, 5);
      // ev:msg-1, ev:msg-2, and ev:head (superseded by seq 6 as stream head) are deleted.
      assert.equal(second.deletedEventCount, 3);

      const remaining = yield* sql<{ readonly event_id: string }>`
        SELECT event_id FROM orchestration_events ORDER BY sequence ASC
      `;
      assert.deepEqual(
        remaining.map((row) => row.event_id),
        ["ev:create", "ev:run-running", "ev:recent"],
      );
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("retains promptSequence anchors referenced by newer events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);

      yield* insertEvent(sql, {
        id: "ev:anchor-create",
        streamId: "thread-anchor",
        streamVersion: 0,
        eventType: "thread.created",
        occurredAt: nowIso,
      });
      yield* insertEvent(sql, {
        id: "ev:anchor-prompt",
        streamId: "thread-anchor",
        streamVersion: 1,
        eventType: "turn-item.updated",
        occurredAt: nowIso,
        payloadJson: JSON.stringify({ id: "item-1", prompt: "large prompt" }),
      });
      const anchorSeq =
        (
          yield* sql<{ readonly sequence: number }>`
            SELECT sequence FROM orchestration_events WHERE event_id = 'ev:anchor-prompt'
          `
        )[0]?.sequence ?? 0;
      yield* insertEvent(sql, {
        id: "ev:anchor-other",
        streamId: "thread-anchor",
        streamVersion: 2,
        eventType: "message.updated",
        occurredAt: nowIso,
      });
      const latestSeq =
        (
          yield* sql<{ readonly sequence: number }>`
            SELECT MAX(sequence) AS sequence FROM orchestration_events
          `
        )[0]?.sequence ?? 0;
      yield* setProjectionSequence(sql, latestSeq, nowIso);

      yield* maintenance.pruneEventStore();

      // Newer event borrows promptSequence from ev:anchor-prompt.
      yield* insertEvent(sql, {
        id: "ev:borrower",
        streamId: "thread-anchor",
        streamVersion: 3,
        eventType: "turn-item.updated",
        occurredAt: nowIso,
        payloadJson: JSON.stringify({ id: "item-1", promptSequence: anchorSeq }),
      });
      yield* setProjectionSequence(sql, latestSeq + 1, nowIso);

      yield* TestClock.adjust("1 day");
      yield* maintenance.pruneEventStore();

      const remaining = yield* sql<{ readonly event_id: string }>`
        SELECT event_id FROM orchestration_events
        WHERE stream_id = 'thread-anchor'
        ORDER BY sequence ASC
      `;
      assert.deepEqual(
        remaining.map((row) => row.event_id),
        ["ev:anchor-create", "ev:anchor-prompt", "ev:borrower"],
      );
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("prunes imported legacy v1 events and receipts while keeping pending ones", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);

      yield* insertEvent(sql, {
        id: "ev:v1-imported",
        streamId: "legacy-imported",
        streamVersion: 0,
        eventType: "thread.message-sent",
        occurredAt: nowIso,
        version: 1,
      });
      yield* insertEvent(sql, {
        id: "ev:v1-pending",
        streamId: "legacy-pending",
        streamVersion: 0,
        eventType: "thread.message-sent",
        occurredAt: nowIso,
        version: 1,
      });
      yield* sql`
        INSERT INTO orchestration_v2_legacy_imports (
          thread_id, source_updated_at, shell_imported_at, transcript_imported_at,
          imported_message_count, last_error
        )
        VALUES
          ('legacy-imported', ${nowIso}, ${nowIso}, ${nowIso}, 1, NULL),
          ('legacy-pending', ${nowIso}, ${nowIso}, NULL, 0, NULL)
      `;
      yield* sql`
        INSERT INTO orchestration_command_receipts (
          command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
        )
        VALUES
          ('cmd:legacy-imported', 'thread', 'legacy-imported', ${nowIso}, 1, 'accepted', 'legacy'),
          ('cmd:legacy-pending', 'thread', 'legacy-pending', ${nowIso}, 1, 'accepted', 'legacy'),
          ('cmd:v2-live', 'thread', 'legacy-imported', ${nowIso}, 1, 'accepted', 'thread.create')
      `;

      const summary = yield* maintenance.pruneEventStore();
      assert.equal(summary.deletedEventCount, 1);
      assert.equal(summary.deletedReceiptCount, 1);

      const remainingEvents = yield* sql<{ readonly event_id: string }>`
        SELECT event_id FROM orchestration_events WHERE application_event_version = 1
      `;
      assert.deepEqual(
        remainingEvents.map((row) => row.event_id),
        ["ev:v1-pending"],
      );

      const remainingReceipts = yield* sql<{ readonly command_id: string }>`
        SELECT command_id FROM orchestration_command_receipts ORDER BY command_id ASC
      `;
      assert.deepEqual(
        remainingReceipts.map((row) => row.command_id),
        ["cmd:legacy-pending", "cmd:v2-live"],
      );
    }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("ProjectionMaintenance.purgeDeletedThread", () => {
  it.effect("tombstones a deleted thread and removes its conversation content and events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const threadId = ThreadId.make("thread:purge-direct");

      yield* seedThread(sql, {
        threadId,
        title: "Private secret title",
        nowIso,
        deletedAt: nowIso,
        guestShare: { shareId: "share-1" },
      });
      yield* seedMessageAndTurnItem(sql, threadId, "direct", nowIso);
      yield* insertEvent(sql, {
        id: "ev:direct-created",
        streamId: threadId,
        streamVersion: 0,
        eventType: "thread.created",
        occurredAt: nowIso,
        payloadJson: JSON.stringify({ id: threadId, title: "Private secret title" }),
      });
      yield* insertEvent(sql, {
        id: "ev:direct-msg",
        streamId: threadId,
        streamVersion: 1,
        eventType: "message.updated",
        occurredAt: nowIso,
        payloadJson: JSON.stringify({ text: "secret body" }),
      });
      yield* insertEvent(sql, {
        id: "ev:direct-deleted",
        streamId: threadId,
        streamVersion: 2,
        eventType: "thread.deleted",
        occurredAt: nowIso,
        payloadJson: JSON.stringify({
          id: threadId,
          title: "Private secret title",
          deletedAt: nowIso,
          guestShare: { shareId: "share-1" },
        }),
      });
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          attempt_count, available_at, created_at, updated_at, last_error
        )
        VALUES
          ('eff:done', 'cmd:1', ${threadId}, 'terminal.cleanup', '{}', 'succeeded', 1, ${nowIso}, ${nowIso}, ${nowIso}, NULL),
          ('eff:fail', 'cmd:2', ${threadId}, 'runtime-request.respond', '{"feedback":"secret","answers":{"a":"b"}}', 'failed', 3, ${nowIso}, ${nowIso}, ${nowIso}, 'sensitive stack trace')
      `;

      const purged = yield* maintenance.purgeDeletedThread(threadId);
      assert.isAbove(purged, 0);

      // Content tables wiped; tombstone thread row kept with sanitized title and no guestShare.
      const messages = yield* sql`
        SELECT message_id FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}
      `;
      const items = yield* sql`
        SELECT turn_item_id FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}
      `;
      assert.lengthOf(messages, 0);
      assert.lengthOf(items, 0);

      const threadRows = yield* sql<{ readonly title: string; readonly payload_json: string }>`
        SELECT title, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
      `;
      assert.equal(threadRows[0]?.title, ProjectionMaintenance.DELETED_THREAD_TITLE);
      const parsedTombstone = JSON.parse(threadRows[0]?.payload_json ?? "{}");
      assert.equal(parsedTombstone.title, ProjectionMaintenance.DELETED_THREAD_TITLE);
      assert.isUndefined(parsedTombstone.guestShare);

      // Only thread.created and thread.deleted remain, both with tombstone title.
      const events = yield* sql<{ readonly event_type: string; readonly payload_json: string }>`
        SELECT event_type, payload_json FROM orchestration_events
        WHERE stream_id = ${threadId} ORDER BY sequence ASC
      `;
      assert.deepEqual(
        events.map((row) => row.event_type),
        ["thread.created", "thread.deleted"],
      );
      for (const row of events) {
        assert.equal(JSON.parse(row.payload_json).title, ProjectionMaintenance.DELETED_THREAD_TITLE);
      }

      // Settled outbox deleted; failed outbox preserved for worktree safety with text/error scrubbed.
      const outbox = yield* sql<{
        readonly effect_id: string;
        readonly payload_json: string;
        readonly last_error: string | null;
      }>`
        SELECT effect_id, payload_json, last_error FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${threadId}
      `;
      assert.lengthOf(outbox, 1);
      assert.equal(outbox[0]?.effect_id, "eff:fail");
      assert.isNull(outbox[0]?.last_error);
      assert.deepEqual(JSON.parse(outbox[0]?.payload_json ?? "{}"), {});
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("preserves a deleted thread while a live run-fork (or transitive fork) references it, then purges when the fork is deleted", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const rootId = ThreadId.make("thread:fork-root");
      const midId = ThreadId.make("thread:fork-mid");
      const leafId = ThreadId.make("thread:fork-leaf");

      // Root (deleted) <- Mid (deleted, run-fork of Root) <- Leaf (live, run-fork of Mid).
      yield* seedThread(sql, { threadId: rootId, title: "Root secret", nowIso, deletedAt: nowIso });
      yield* seedThread(sql, {
        threadId: midId,
        title: "Mid secret",
        nowIso,
        deletedAt: nowIso,
        forkedFrom: { type: "run", threadId: rootId },
      });
      yield* seedThread(sql, {
        threadId: leafId,
        title: "Leaf live",
        nowIso,
        deletedAt: null,
        forkedFrom: { type: "run", threadId: midId },
      });
      yield* seedMessageAndTurnItem(sql, rootId, "root", nowIso);
      yield* seedMessageAndTurnItem(sql, midId, "mid", nowIso);
      yield* seedMessageAndTurnItem(sql, leafId, "leaf", nowIso);

      // Purging root, mid, or running full sweep must NOT touch root or mid while leaf is live.
      assert.equal(yield* maintenance.purgeDeletedThread(rootId), 0);
      assert.equal(yield* maintenance.purgeDeletedThread(midId), 0);
      const sweepWhileLive = yield* maintenance.pruneEventStore();
      assert.equal(sweepWhileLive.purgedRowCount, 0);

      const rootMsgsBefore = yield* sql`
        SELECT message_id FROM orchestration_v2_projection_messages WHERE thread_id = ${rootId}
      `;
      const midMsgsBefore = yield* sql`
        SELECT message_id FROM orchestration_v2_projection_messages WHERE thread_id = ${midId}
      `;
      assert.lengthOf(rootMsgsBefore, 1);
      assert.lengthOf(midMsgsBefore, 1);

      // Now delete leaf and purge leaf: should transitively release and purge leaf, mid, AND root!
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET deleted_at = ${nowIso}
        WHERE thread_id = ${leafId}
      `;
      const purgedAll = yield* maintenance.purgeDeletedThread(leafId);
      assert.isAtLeast(purgedAll, 6);

      const remainingMsgs = yield* sql`SELECT message_id FROM orchestration_v2_projection_messages`;
      assert.lengthOf(remainingMsgs, 0);
      const titles = yield* sql<{ readonly title: string }>`
        SELECT title FROM orchestration_v2_projection_threads ORDER BY thread_id ASC
      `;
      assert.deepEqual(
        titles.map((row) => row.title),
        [
          ProjectionMaintenance.DELETED_THREAD_TITLE,
          ProjectionMaintenance.DELETED_THREAD_TITLE,
          ProjectionMaintenance.DELETED_THREAD_TITLE,
        ],
      );
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("holds off purging while a live pending merge_back or active delegated subagent references the thread", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const mergeSourceId = ThreadId.make("thread:merge-source");
      const mergeTargetId = ThreadId.make("thread:merge-target");
      const childId = ThreadId.make("thread:delegated-child");
      const parentId = ThreadId.make("thread:delegated-parent");

      yield* seedThread(sql, { threadId: mergeSourceId, title: "Merge source", nowIso, deletedAt: nowIso });
      yield* seedThread(sql, { threadId: mergeTargetId, title: "Merge target", nowIso, deletedAt: null });
      yield* seedMessageAndTurnItem(sql, mergeSourceId, "merge-src", nowIso);
      yield* sql`
        INSERT INTO orchestration_v2_projection_context_transfers (
          context_transfer_id, source_thread_id, target_thread_id, target_run_id,
          type, status, source_provider, target_provider, updated_at, payload_json
        )
        VALUES (
          'xfer:1', ${mergeSourceId}, ${mergeTargetId}, NULL,
          'merge_back', 'pending', 'codex', 'codex', ${nowIso}, '{}'
        )
      `;

      yield* seedThread(sql, { threadId: childId, title: "Delegated child", nowIso, deletedAt: nowIso });
      yield* seedThread(sql, { threadId: parentId, title: "Delegated parent", nowIso, deletedAt: null });
      yield* seedMessageAndTurnItem(sql, childId, "child", nowIso);
      yield* sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, run_id, parent_node_id, provider, provider_thread_id,
          child_thread_id, origin, status, started_at, completed_at, updated_at, payload_json
        )
        VALUES (
          'sub:1', ${parentId}, NULL, 'node:1', 'codex', NULL,
          ${childId}, 'delegated', 'running', ${nowIso}, NULL, ${nowIso}, '{}'
        )
      `;

      // Both must be protected while pending merge_back / running subagent exist.
      assert.equal(yield* maintenance.purgeDeletedThread(mergeSourceId), 0);
      assert.equal(yield* maintenance.purgeDeletedThread(childId), 0);

      // Once settled, periodic sweep purges both.
      yield* sql`
        UPDATE orchestration_v2_projection_context_transfers
        SET status = 'applied' WHERE context_transfer_id = 'xfer:1'
      `;
      yield* sql`
        UPDATE orchestration_v2_projection_subagents
        SET status = 'completed' WHERE subagent_id = 'sub:1'
      `;
      const sweep = yield* maintenance.pruneEventStore();
      assert.isAtLeast(sweep.purgedRowCount, 4);
      assert.lengthOf(yield* sql`SELECT message_id FROM orchestration_v2_projection_messages`, 0);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("periodic sweep purges pre-existing deleted threads and allows their legacy v1 events to prune", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const legacyDeletedId = ThreadId.make("thread:preexisting-deleted");

      yield* seedThread(sql, {
        threadId: legacyDeletedId,
        title: "Old deleted thread",
        nowIso,
        deletedAt: nowIso,
      });
      yield* seedMessageAndTurnItem(sql, legacyDeletedId, "old", nowIso);
      yield* insertEvent(sql, {
        id: "ev:v1-old-deleted",
        streamId: legacyDeletedId,
        streamVersion: 0,
        eventType: "thread.message-sent",
        occurredAt: nowIso,
        version: 1,
      });
      yield* sql`
        INSERT INTO orchestration_v2_legacy_imports (
          thread_id, source_updated_at, shell_imported_at, transcript_imported_at,
          imported_message_count, last_error
        )
        VALUES (${legacyDeletedId}, ${nowIso}, ${nowIso}, NULL, 0, NULL)
      `;

      const summary = yield* maintenance.pruneEventStore();
      assert.isAtLeast(summary.purgedRowCount, 2);
      // Because purgeThreads marked transcript_imported_at before pruneImportedLegacyHistory,
      // the v1 event is also removed in the same pass!
      assert.equal(summary.deletedEventCount, 1);

      const v1Remaining = yield* sql`
        SELECT event_id FROM orchestration_events WHERE stream_id = ${legacyDeletedId}
      `;
      assert.lengthOf(v1Remaining, 0);
    }).pipe(Effect.provide(makeTestLayer())),
  );
});
