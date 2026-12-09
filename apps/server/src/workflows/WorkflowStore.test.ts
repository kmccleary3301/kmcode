import { assert, describe, it } from "@effect/vitest";
import { detailCut, jsonText, jsonValue, subjectOf } from "./WorkflowStore.ts";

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

  it("cuts a long detail between grapheme clusters", () => {
    const flag = "\u{1F1FA}\u{1F1F8}";
    assert.strictEqual(detailCut(`${"a".repeat(1998)}${flag}`), "a".repeat(1998));
    assert.strictEqual(detailCut(`${"a".repeat(1999)}e\u0301`), "a".repeat(1999));
    assert.strictEqual(detailCut("a".repeat(2001)), "a".repeat(2000));
  });
});
