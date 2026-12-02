import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("087_PeerLinks", (it) => {
  it.effect(
    "creates link storage, fences legacy rows, indexes waiting requests, and clears stale reachability errors",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 76 });
        yield* runMigrations({ toMigrationInclusive: 77 });
        yield* sql`
        INSERT INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at, last_error
        ) VALUES (
          'peer-1', 'peer-secret-1', 'Peer', '[]', 'auto',
          '2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z',
          'https://peer.example.ts.net did not answer'
        )
      `;

        yield* runMigrations({ toMigrationInclusive: 80 });

        const links = yield* sql<{
          readonly environmentId: string;
          readonly fenced: number;
          readonly lastError: string | null;
        }>`
        SELECT environment_id AS "environmentId", fenced, last_error AS "lastError"
        FROM peer_environment_links
      `;
        assert.deepEqual(links, [{ environmentId: "peer-1", fenced: 0, lastError: null }]);

        const indexes = yield* sql<{ readonly name: string }>`
        PRAGMA index_list('orchestration_v2_projection_turn_items')
      `;
        assert(
          indexes.some(
            (index) => index.name === "orchestration_v2_projection_turn_items_waiting_link_idx",
          ),
        );
      }),
  );
});
