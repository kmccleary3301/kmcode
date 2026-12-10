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
