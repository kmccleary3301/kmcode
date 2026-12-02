import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { every, webhook, Tick, WebhookRequest } from "./triggers.ts";
import { ask, workflow } from "./workflow.ts";
describe("workflow definitions", () => {
  it("keeps schedules and webhooks as local definition triggers", () => {
    const interval = every("1 minute");
    const hook = webhook("review", { key: (request) => request.headers["x-delivery"] });
    const definition = workflow(
      "review",
      {
        version: 1,
        payload: Schema.Union([Tick, WebhookRequest]),
        triggers: [interval, hook],
        asks: { approval: "Review decision" },
      },
      () => Effect.succeed(undefined),
    );
    assert.equal(definition.triggers.length, 2);
    assert.equal(definition.asks.approval, "Review decision");
  });

  it("requires a choice and a title before declaring a durable question", () => {
    assert.throws(() => ask("approve", { title: "", choices: [{ value: "yes", label: "Yes" }] }));
    assert.throws(() => ask("approve", { title: "Approve?", choices: [] }));
  });
});
