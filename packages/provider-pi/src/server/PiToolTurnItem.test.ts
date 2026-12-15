import { assert, describe, it } from "@effect/vitest";

import { piToolTurnItemFields } from "./PiToolTurnItem.ts";

describe("Pi tool turn item intents", () => {
  it("keeps OMP intent on command and file items and omits missing or blank intent", () => {
    const bash = piToolTurnItemFields({
      toolName: "bash",
      args: { command: "git status", i: "  Inspect repository status  " },
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.equal(bash.type, "command_execution");
    assert.equal(bash.intent, "Inspect repository status");
    const explicit = piToolTurnItemFields({
      toolName: "bash",
      args: { command: "git status", i: "Args fallback" },
      intent: "  Tool-start intent  ",
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.equal(explicit.intent, "Tool-start intent");

    const edit = piToolTurnItemFields({
      toolName: "edit",
      args: { path: "src/main.ts", i: "  Update main module  " },
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.equal(edit.type, "file_change");
    assert.equal(edit.intent, "Update main module");

    const missing = piToolTurnItemFields({
      toolName: "bash",
      args: { command: "pwd" },
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.isFalse(Object.hasOwn(missing, "intent"));

    const blank = piToolTurnItemFields({
      toolName: "bash",
      args: { command: "pwd", i: " \t " },
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.isFalse(Object.hasOwn(blank, "intent"));

    const device = piToolTurnItemFields({
      toolName: "write",
      args: {
        path: "xd://mcp__example__lookup",
        content: "{}",
        i: "  Invoke mounted tool  ",
      },
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.equal(device.type, "dynamic_tool");
    assert.equal(device.intent, "Invoke mounted tool");

    const fallback = piToolTurnItemFields({
      toolName: "custom",
      args: { i: " \t ", _i: "  Invoke custom tool  " },
      outputText: "",
      details: undefined,
      isError: false,
    });
    assert.equal(fallback.type, "dynamic_tool");
    assert.equal(fallback.intent, "Invoke custom tool");
  });
});
