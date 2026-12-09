import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const updatedAt = "2026-10-06T00:00:00.000Z";
const PNG_BASE64 = Buffer.alloc(3_000, 7).toString("base64");

function toolPayload(id: string) {
  return {
    id,
    threadId: "thread-1",
    runId: null,
    nodeId: "node-1",
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: updatedAt,
    completedAt: updatedAt,
    updatedAt,
    type: "dynamic_tool",
    toolName: "Read",
    input: { file_path: "/tmp/shot.png" },
    output: { type: "image", file: { base64: PNG_BASE64, type: "image/png" } },
  };
}

describe("340_StripStoredToolOutputImageBytes", () => {
  it.effect(
    "strips legacy image bytes from both turn item projections and orchestration events",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 82 });
        const data = "iVBORw0KGgo".padEnd(4096, "A");
        const payload = {
          id: "item-read",
          threadId: "thread-1",
          type: "dynamic_tool",
          status: "completed",
          toolName: "Read",
          viewedImagePath: "/repo/shot.png",
          input: { file_path: "/repo/shot.png" },
          output: {
            content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
            structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
          },
        };
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
          )
          VALUES (
            'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
            '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
          )
        `;
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
            command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
            application_event_version
          )
          VALUES (
            'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
            NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
          )
        `;

        yield* runMigrations({ toMigrationInclusive: 340 });

        const [row] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE turn_item_id = 'item-read'
        `;
        assert.isDefined(row);
        const parsed = JSON.parse(row.payload_json) as {
          readonly output: {
            readonly content: ReadonlyArray<{
              readonly source: { readonly data?: string; readonly sizeBytes?: number };
            }>;
          };
        };
        const source = parsed.output.content[0]?.source;
        assert.isDefined(source);
        assert.isUndefined(source.data);
        assert.strictEqual(source.sizeBytes, 3072);

        const [event] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
        `;
        assert.isDefined(event);
        assert.deepStrictEqual(JSON.parse(event.payload_json), parsed);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips every stored image across pages inserted out of id order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 82 });
      // More than one 200-row page, with ids descending so rowid order is the reverse of id order.
      const count = 450;
      for (let index = count; index > 0; index -= 1) {
        const id = `item-${String(index).padStart(4, "0")}`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, 'thread-1', ${index}, 'dynamic_tool', 'completed', ${updatedAt},
            ${JSON.stringify(toolPayload(id))}
          )
        `;
      }

      yield* runMigrations({ toMigrationInclusive: 340 });

      const [remaining] = yield* sql<{ readonly total: number; readonly withBytes: number }>`
        SELECT COUNT(*) AS total, SUM(instr(payload_json, ${PNG_BASE64}) > 0) AS withBytes
        FROM orchestration_v2_projection_turn_items
      `;
      assert.deepStrictEqual(remaining, { total: count, withBytes: 0 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
