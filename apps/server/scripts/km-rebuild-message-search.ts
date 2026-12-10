#!/usr/bin/env node

/**
 * Rebuilds the FTS5 `orchestration_v2_message_search` index on an offline SQLite
 * database using the canonical `rebuildMessageSearch` implementation, then runs
 * SQLite's FTS5 `integrity-check`.
 *
 * Usage:
 *   node apps/server/scripts/km-rebuild-message-search.ts --db /path/to/statev2.sqlite.compact
 */

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { rebuildMessageSearchAtPath } from "../src/cli/sqliteStateMaintenance.ts";

const RebuildResult = Schema.Struct({
  ok: Schema.Literal(true),
  database: Schema.String,
  ftsTablePresent: Schema.Boolean,
  indexedRowCount: Schema.Number,
});

const encodeRebuildResult = Schema.encodeEffect(fromJsonStringPretty(RebuildResult));

const command = Command.make(
  "km-rebuild-message-search",
  {
    db: Flag.String("db").pipe(
      Flag.withDescription("Path to the offline SQLite database to rebuild FTS5 search on."),
    ),
  },
  ({ db }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const database = path.resolve(db);
      const summary = yield* rebuildMessageSearchAtPath(database);
      const encoded = yield* encodeRebuildResult({
        ok: true,
        database,
        ftsTablePresent: summary.ftsTablePresent,
        indexedRowCount: summary.indexedRowCount,
      });
      yield* Console.log(encoded);
    }),
).pipe(
  Command.withDescription(
    "Rebuild the FTS5 orchestration_v2_message_search index after VACUUM / VACUUM INTO.",
  ),
);

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
