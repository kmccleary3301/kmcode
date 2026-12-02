import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  checkOutput,
  outputInstructions,
  outputRequestProblem,
  rejectionText,
} from "./runOutput.ts";

it.effect(
  "preserves submitted JSON for open schemas and rejects undeclared keys for closed schemas",
  () =>
    Effect.gen(function* () {
      const openSchema = {
        type: "object",
        properties: { verdict: { type: "string" } },
        required: ["verdict"],
      } as const;
      const value = { verdict: "merge", note: "preserved" };
      const accepted = yield* checkOutput(openSchema, JSON.stringify(value));
      assert.isTrue(Result.isSuccess(accepted));
      if (Result.isSuccess(accepted)) assert.deepStrictEqual(accepted.success, value);

      const closed = yield* checkOutput(
        { ...openSchema, additionalProperties: false },
        JSON.stringify(value),
      );
      assert.isTrue(Result.isFailure(closed));
    }),
);

it("tells the provider to submit the schema-matching JSON through the internal tool", () => {
  const schema = { type: "object", required: ["verdict"] };
  const instructions = outputInstructions(schema);
  assert.include(instructions, JSON.stringify(schema));
  assert.include(instructions, "t3_submit_output");
});
it("does not ask provider commands for typed results", () => {
  const schema = { type: "object" };
  assert.isNull(outputRequestProblem(schema, { text: "Review the change" }));
  assert.isNotNull(outputRequestProblem(schema, { text: "/compact" }));
  assert.isNotNull(outputRequestProblem(schema, { text: "/goal review" }));
});

it("keeps rejection details bounded and well-formed at the surrogate boundary", () => {
  const text = rejectionText({
    problem: "The result does not match the schema.",
    cause: new Error(`x${"😀".repeat(1_100)}`),
  });
  const detail = text.split("\n")[1];
  assert.equal(detail?.length, 1_999);
  assert.isTrue(detail?.endsWith("😀") ?? false);
});
