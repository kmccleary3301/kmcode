import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as WorkflowAgents from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import * as Workflows from "./Workflows.ts";
import { sleep, wait, workflow } from "./workflow.ts";

const agents = WorkflowAgents.WorkflowAgents.of({
  start: () =>
    Effect.fail(new WorkflowAgents.WorkflowAgentError({ reason: "No agent is configured." })),
  result: () =>
    Effect.fail(new WorkflowAgents.WorkflowAgentError({ reason: "No agent is configured." })),
  interrupt: () => Effect.succeed("ended"),
});

const definition = workflow(
  "echo",
  {
    version: 1,
    payload: Schema.Struct({ value: Schema.String }),
    returns: Schema.String,
  },
  (payload) => Effect.succeed(payload.value),
);

const infiniteWaitDef = workflow(
  "wait-infinity",
  {
    version: 1,
    payload: Schema.Struct({}),
    returns: Schema.String,
  },
  () =>
    wait("reply", { returns: Schema.String, timeout: Duration.infinity }).pipe(
      Effect.map(Option.getOrElse(() => "expired")),
    ),
);

const channelWaitDef = workflow(
  "channel-wait",
  {
    version: 1,
    payload: Schema.Struct({}),
    returns: Schema.String,
  },
  () =>
    wait("inbox", { returns: Schema.String, channel: "updates" }).pipe(
      Effect.map(Option.getOrElse(() => "expired")),
    ),
);

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const migratedDatabase = Layer.effectDiscard(runMigrations()).pipe(Layer.provideMerge(database));
const store = WorkflowStore.layer.pipe(Layer.provideMerge(migratedDatabase));
const layer = it.layer(
  WorkflowEngine.layer([definition, infiniteWaitDef, channelWaitDef]).pipe(
    Layer.provideMerge(store),
    Layer.provide(Layer.succeed(WorkflowAgents.WorkflowAgents, agents)),
    Layer.provideMerge(NodeServices.layer),
  ),
);

layer("durable workflows", (it) => {
  it.effect("deduplicates starts and waits for a persisted run to finish", () =>
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const first = yield* workflows.start(
        "echo",
        { value: "durable" },
        { idempotencyKey: "same" },
      );
      const duplicate = yield* workflows.start(
        "echo",
        { value: "durable" },
        { idempotencyKey: "same" },
      );

      assert.equal(duplicate.runId, first.runId);
      const completed = yield* workflows.waitFor(first.runId, (run) => run.status === "completed");
      assert.equal(completed.status, "completed");
    }),
  );

  it.effect("opens infinite waits, rejects infinite sleep, handles infinite ttl and duplicate signals", () =>
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const forever = yield* Effect.exit(sleep("z", "Infinity") as unknown as Effect.Effect<void>);
      assert.include(
        String(Exit.isFailure(forever) ? Cause.squash(forever.cause) : ""),
        'sleep("z") needs a finite duration. Use wait(...) to wait without a timeout.',
      );

      const { runId } = yield* workflows.start("wait-infinity", {}, { idempotencyKey: "inf-1" });
      yield* workflows.waitFor(runId, (run) => run.status === "waiting");
      assert.equal(
        yield* workflows.signal({ runId, wait: "reply" }, "hello", {
          id: "sig-inf-1",
          ttl: Duration.infinity,
        }),
        "delivered",
      );
      assert.equal(
        yield* workflows.signal({ runId, wait: "reply" }, "hello", {
          id: "sig-inf-1",
          ttl: Duration.infinity,
        }),
        "already_delivered",
      );
      const done = yield* workflows.waitFor(runId, (run) => run.status === "completed");
      assert.equal(done.result, "hello");
    }),
  );

  it.effect("takes the oldest kept signal across direct and channel addresses", () =>
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      assert.equal(
        yield* workflows.signal({ workflow: "channel-wait", channel: "updates" }, "older-channel", {
          id: "sig-ch-1",
        }),
        "buffered",
      );
      const { runId } = yield* workflows.start("channel-wait", {}, { idempotencyKey: "ch-1" });
      const done = yield* workflows.waitFor(runId, (run) => run.status === "completed");
      assert.equal(done.result, "older-channel");
    }),
  );

  it.effect("includes invoked child runs in detail and matches touched references in list", () =>
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const sql = yield* SqlClient.SqlClient;
      const parent = yield* workflows.start("echo", { value: "parent" }, { idempotencyKey: "p-1" });
      yield* workflows.waitFor(parent.runId, (run) => run.status === "completed");
      const child = yield* workflows.start(
        "echo",
        { value: "child" },
        { idempotencyKey: "c-1", parent: { runId: parent.runId, wait: "invoke-child" } },
      );
      yield* workflows.waitFor(child.runId, (run) => run.status === "completed");
      const detail = yield* workflows.get(parent.runId);
      assert.deepStrictEqual(
        detail.children?.map((item) => item.runId),
        [child.runId],
      );

      yield* sql`
        INSERT INTO workflow_run_references (run_id, kind, key, address_json, title, url, state, steps_json, origin, noted_at)
        VALUES (${parent.runId}, 'pullRequest', 'github.com/org/repo#42', '{"number":42}', 'PR 42', 'https://github.com/org/repo/pull/42', 'open', '[]', 'step', '2026-12-01T00:00:00Z')
      `;
      const byUrl = yield* workflows.list({ subject: "https://github.com/org/repo/pull/42" });
      assert.ok(byUrl.some((item) => item.runId === parent.runId));
      const byKey = yield* workflows.list({ subject: "github.com/org/repo#42" });
      assert.ok(byKey.some((item) => item.runId === parent.runId));
    }),
  );
});
