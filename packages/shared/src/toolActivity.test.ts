import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  dynamicToolSurface,
  dynamicToolTitle,
  mergeToolActivityData,
  readIrcNotice,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it("separates the OMP delivery instructions from a message without swallowing diagnostics", () => {
    const body = "Ready.\n\n- Review `parser.ts`\n- Keep the warning";
    const message = [
      "<irc>",
      "Incoming IRC message from agent `PhoneParity` (replying to msg-42):",
      "",
      body,
      "",
      "An agent sent this while you were waiting or working. Any active interruptible wait was stopped early so you can read it now.",
      "",
      'If a response is expected, reply with the `hub` tool (`op: "send"`, `to: "PhoneParity"`) — you may finish your current step first. Nobody replies on your behalf.',
      "</irc>",
    ].join("\n");
    expect(readIrcNotice({ message })).toEqual({ from: "PhoneParity", body });
    expect(readIrcNotice({ message: "Warning: " + message })).toBeNull();
    expect(readIrcNotice({ message: message.slice(0, -6) })).toBeNull();
    expect(readIrcNotice({ message: message + "\nCheck permissions" })).toBeNull();
  });

  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("recognizes computer actions only under their own tool names and namespaces", () => {
    for (const name of [
      "cua_desktop",
      "cua_batch",
      "cua_chrome",
      "t3-code-direct.cua_desktop",
      "mcp__t3_code_direct__cua_batch",
      "mcp__t3-code__cua_chrome",
      "kmcode/cua_desktop",
      "t3-code-0123456789abcdef_cua_batch",
      "cua_repl.js",
    ]) {
      expect(dynamicToolSurface(name, {}), name).toBe("computer");
    }
    for (const name of [
      "cua_docs",
      "mcp__t3_code_direct__cua_status",
      "cua_desktop_click",
      "other_cua_batch",
      "mcp__another-server__cua_chrome",
      "preview_act",
      "node_repl.js",
    ]) {
      expect(dynamicToolSurface(name, {}), name).toBeUndefined();
    }
    expect(dynamicToolSurface("js", { code: "sky.click()" })).toBe("computer");
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it.each([
    ["Run manage_task", { Action: "kill" }, "Stopped a background task"],
    ["Run manage_task", { Action: "status" }, "Checked a background task"],
    ["Run manage_task", { Action: "list" }, "Listed background tasks"],
    ["Run manage_task", {}, "Managed a background task"],
    ["Run schedule", { DurationSeconds: 3080 }, "Set a timer for 51 min"],
    ["Run schedule", { CronExpression: "0 9 * * *" }, "Set a timer"],
    ["Run update_steps", { steps: [] }, "Updated to-dos"],
    ["Run ask_question", {}, "Asked a question"],
    ["Run something_else", {}, undefined],
  ])("says what Antigravity's %s did for %j", (toolName, input, title) => {
    expect(dynamicToolTitle(toolName, input)).toBe(title);
  });
});
