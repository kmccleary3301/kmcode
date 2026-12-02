import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as WorkflowAgents from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import * as Workflows from "./Workflows.ts";
import { workflow } from "./workflow.ts";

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

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const migratedDatabase = Layer.effectDiscard(runMigrations()).pipe(Layer.provideMerge(database));
const store = WorkflowStore.layer.pipe(Layer.provideMerge(migratedDatabase));
const layer = it.layer(
  WorkflowEngine.layer([definition]).pipe(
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
});
