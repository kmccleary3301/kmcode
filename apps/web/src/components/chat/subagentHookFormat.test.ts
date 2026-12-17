import { describe, expect, it } from "vite-plus/test";

import {
  formatLiveHookLine,
  formatNativeDuration,
  formatSubagentLiveText,
} from "./subagentHookFormat";

describe("formatNativeDuration", () => {
  it.each([
    [-5, "0ms"],
    [0, "0ms"],
    [42.4, "42ms"],
    [42.5, "43ms"],
    [999, "999ms"],
    [1_000, "1s"],
    [4_999, "4s"],
    [119_999, "1m"],
    [5_400_000, "1.5h"],
    [38_000_000, "10h"],
  ] as const)("formats %i milliseconds as %s", (ms, expected) => {
    expect(formatNativeDuration(ms)).toBe(expected);
  });
});

describe("formatLiveHookLine", () => {
  it("prefers a distinct intent over the tool name and arguments", () => {
    expect(
      formatLiveHookLine({
        name: "read",
        intent: "  Reviewing the parser  ",
        argsPreview: "parser.ts",
        elapsedMs: 4_900,
      }),
    ).toBe("└ Reviewing the parser · 4s");
  });

  it("uses the active verb and trimmed arguments when the intent repeats the name", () => {
    expect(
      formatLiveHookLine({
        name: "read",
        intent: " read ",
        argsPreview: " waiting.ts:50-140 ",
        elapsedMs: 999,
      }),
    ).toBe("└ Reading waiting.ts:50-140");
  });

  it("omits blank arguments and starts the suffix at one second", () => {
    expect(
      formatLiveHookLine({ name: "bash", intent: " ", argsPreview: " ", elapsedMs: 1_000 }),
    ).toBe("└ Running · 1s");
    expect(formatLiveHookLine({ name: "custom_tool" })).toBe("└ Running custom_tool");
  });
});

describe("formatSubagentLiveText", () => {
  it("formats native call previews without rewriting tool output or assistant text", () => {
    const text = 'read {"path":"file with spaces.ts"}';
    expect(formatSubagentLiveText({ kind: "tool", text })).toBe(
      '└ Reading {"path":"file with spaces.ts"}',
    );
    expect(formatSubagentLiveText({ kind: "tool", text, truncated: true })).toBe(text);
    expect(formatSubagentLiveText({ kind: "assistant", text })).toBe(text);
    expect(formatSubagentLiveText({ kind: "tool", text: "12 tests passed\n" })).toBe(
      "12 tests passed\n",
    );
  });
});
