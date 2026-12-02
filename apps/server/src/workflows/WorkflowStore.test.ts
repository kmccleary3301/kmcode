import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { jsonText, jsonValue, subjectOf } from "./WorkflowStore.ts";

describe("workflow store JSON boundaries", () => {
  it("round-trips JSON values and decodes generic run subjects", () => {
    const value = { answer: ["yes", 3, null], active: true };
    assert.deepEqual(jsonValue(jsonText(value)), value);
    assert.deepEqual(
      subjectOf(
        jsonText({
          kind: "thread",
          key: "thread-1",
          address: { threadId: "thread-1" },
          title: "Review",
          url: null,
        }),
      ),
      {
        kind: "thread",
        key: "thread-1",
        address: { threadId: "thread-1" },
        title: "Review",
        url: null,
      },
    );
  });
});
