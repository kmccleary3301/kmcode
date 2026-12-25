import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";
import { OMP_MEMORY_SOURCE } from "./ompMemoryExtension.ts";

// Run the same standalone module OMP loads, without importing the harness into the server.
const source = NodeModule.stripTypeScriptTypes(
  OMP_MEMORY_SOURCE.replace("export default function", "function"),
);
function exercise(expression: string, input: object): unknown {
  return NodeVM.runInNewContext(source + "\n" + expression, input);
}
const tool = (id: string, value: string, isError = false) => ({
  type: "message",
  id,
  message: {
    role: "toolResult",
    toolName: "bash",
    toolCallId: id,
    isError,
    content: [{ type: "text", text: value }],
  },
});
const request = (id: string, content: string) => ({
  type: "message",
  id,
  message: { role: "user", content },
});
const reset = { type: "reset_boundary", id: "reset" };
const cut = {
  type: "compaction",
  id: "cut",
  firstKeptEntryId: "tail",
  timestamp: "2026-01-01T00:00:00Z",
};
const projection = `project("adaptive", () => enabled)({ messages }, {
  sessionManager: { getBranch: () => history, getSessionId: () => "test" },
  getContextUsage: () => ({ percent })
}).messages`;

describe("OMP working memory", () => {
  it("retains source material for paging, but not after clear or off branch", () => {
    const original = "first" + "x".repeat(8187) + "last";
    const history = [tool("old", original)];
    assert.include(String(exercise('recall(history, "old", 0)', { history })), "offset 8192");
    assert.equal(exercise('recall(history, "old", 8192)', { history }), "last");
    assert.isUndefined(exercise('recall(history, "old", 0)', { history: [...history, reset] }));
    assert.isUndefined(exercise('recall(history, "other", 0)', { history }));
  });

  it("shortens a stale result only when retrievable, without breaking the pair or losing a fresh failure", () => {
    const value = "a".repeat(9999);
    const history = [
      tool("read", value),
      tool("failure", value, true),
      ...Array.from({ length: 5 }, (_, i) => request(String(i), "tail")),
    ];
    function run(percent: number, enabled: boolean) {
      const messages = history.map((e) => e.message);
      return exercise(projection, { history, messages, percent, enabled });
    }
    assert.deepEqual(
      run(25, true),
      history.map((e) => e.message),
    );
    assert.deepEqual(
      run(90, false),
      history.map((e) => e.message),
    );
    const output = run(90, true);
    if (!Array.isArray(output)) throw new Error("Missing projected messages");
    assert.include(JSON.stringify(output[0]), "km_recall id=read");
    assert.include(JSON.stringify(output[0]), '"toolCallId":"read"');
    assert.deepEqual(
      output.slice(1),
      history.slice(1).map((e) => e.message),
    );
    assert.equal(
      exercise('recall(history, "read", 0)', { history }),
      value.slice(0, 8192) + "\n[Continue at offset 8192]",
    );
  });

  it("reconstructs the objective, corrections and evidence across cuts without promoting hidden reasoning or duplicating the tail", () => {
    const history = [
      request("before", "private cleared history"),
      reset,
      request("goal", "Keep the footer fixed."),
      tool("bad", "Rejected: position absolute", true),
      { ...cut, id: "previous", firstKeptEntryId: "bad" },
      {
        type: "message",
        id: "note",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "private thought" },
            { type: "toolCall", name: "edit", arguments: { path: "layout.css" } },
            { type: "text", text: "Reserved the footer slot." },
          ],
        },
      },
      tool("proof", "42 px; local://proof.png"),
      tool("work", "Pending: AR-252 and the scroll-layout-audit"),
      request("fix", "Correction: no reserved slot."),
      request("tail", "live text"),
      cut,
    ];
    const messages = [
      { role: "compactionSummary", summary: "native summary" },
      request("tail", "live text").message,
    ];
    const result = exercise(projection, { history, messages, percent: 80, enabled: true });
    if (!Array.isArray(result)) throw new Error("Missing compacted messages");
    assert.lengthOf(result, 3);
    assert.deepEqual(result[0], { role: "compactionSummary", summary: "native summary" });
    assert.deepEqual(result[2], request("tail", "live text").message);
    const record = JSON.stringify(result[1]);
    assert.match(
      record,
      /Keep the footer fixed.*Rejected: position absolute.*layout.css.*42 px; local:\/\/proof.png.*Correction: no reserved slot/,
    );
    assert.include(record, "AR-252, scroll-layout-audit");
    assert.notMatch(record, /private|live text/);
  });
});
