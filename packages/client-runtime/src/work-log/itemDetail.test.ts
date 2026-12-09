import {
  CheckpointId,
  CheckpointScopeId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  fileReadExcerpt,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
  turnItemOutputImages,
  turnItemOutputText,
} from "./itemDetail.ts";

const screenshot = {
  id: TurnItemId.make("tool-screenshot"),
  type: "dynamic_tool" as const,
  threadId: ThreadId.make("thread-1"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  toolName: "mcp__t3-code__device_screenshot",
  input: { deviceId: "phone" },
  // What a detail read returns: the image's position without its bytes.
  output: {
    content: [
      { type: "text", text: "Captured the home screen." },
      { type: "image", mimeType: "image/png" },
    ],
  },
  startedAt: DateTime.makeUnsafe("2026-10-05T00:00:00.000Z"),
  completedAt: DateTime.makeUnsafe("2026-10-05T00:00:01.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-10-05T00:00:01.000Z"),
};

function toolItem(output: unknown): Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> {
  return {
    ...screenshot,
    id: TurnItemId.make("tool-read"),
    toolName: "Read",
    input: {},
    output,
  };
}

describe("fileReadExcerpt", () => {
  const path = "/repo/src/main.ts";
  const excerpt = { path, startLine: 21, lines: ["  const rows = [", "", "\t];"] };

  it.each([
    {
      output: {
        type: "text",
        file: { filePath: path, startLine: 21, numLines: 3, content: "  const rows = [\n\n\t];\n" },
      },
    },
    { output: "   21\t  const rows = [\n   22\t\n   23\t\t];" },
    {
      output: [
        {
          type: "text",
          text: `Read file ${path}, lines 21-23\r\n21:   const rows = [\r\n22:\r\n23: \t];`,
        },
      ],
    },
  ])("keeps the original indentation, blank lines, and offset in %j", ({ output }) => {
    const item = { ...toolItem(output), toolName: "Read", input: { file_path: path } };
    expect(fileReadExcerpt(item)).toEqual(excerpt);
  });

  const body = "  const rows = [\n\n\t];";
  it.each([
    { name: "Cursor SDK", output: { content: body + "\n", totalLines: 4, fileSize: 22 } },
    {
      name: "Claude structured",
      output: {
        type: "text",
        file: { filePath: path, content: body, startLine: 1, numLines: 3, totalLines: 3 },
      },
    },
    {
      name: "Antigravity's child projection",
      output: "1:   const rows = [\n2:\n3: \t];",
      input: { Path: path, path },
    },
    { name: "Pi plain text", output: body },
    {
      name: "Kiro's ACP file envelope",
      output: {
        message:
          '<file name="' +
          path +
          '" language="typescript" >\n<content>\n' +
          body +
          "\n</content>\n</file>",
      },
    },
    { name: "Muse tool output", output: body, toolName: "read_file" },
    {
      name: "fx numbered ACP text",
      output: [
        {
          type: "content",
          content: {
            type: "text",
            text:
              "<path>" + path + "</path>\n<content>\n1\t  const rows = [\n2\t\n3\t\t];\n</content>",
          },
        },
      ],
    },
    { name: "generic ACP raw output", output: { content: body } },
    {
      name: "OpenCode 2",
      output: [
        {
          type: "text",
          text: "Read file " + path + ", lines 1-3\n1:   const rows = [\n2:\n3: \t];",
        },
      ],
    },
  ])("shows a whole $name read without line numbers", ({ output, input, toolName }) => {
    expect(
      fileReadExcerpt({
        ...toolItem(output),
        toolName: toolName ?? "Read",
        input: input ?? { path },
      }),
    ).toEqual({ path, startLine: null, lines: excerpt.lines });
  });

  it("keeps a Pi continuation note separate from the numbered file content", () => {
    const note = "[Showing lines 21-23 of 100. Use offset=24 to continue.]";
    const item = {
      ...toolItem(body + "\n\n" + note),
      toolName: "read",
      input: { path, offset: 21 },
    };
    expect(fileReadExcerpt(item)).toEqual({ ...excerpt, note });
  });

  it("shows the available lines from an fx preview clipped before the closing tag", () => {
    const item = {
      ...toolItem("<path>" + path + "</path>\n<content>\n21\t  const rows = [\n22\t"),
      toolName: "Read",
      input: { path, start_line: 21, line_count: 3 },
    };
    expect(fileReadExcerpt(item)).toEqual({
      path,
      startLine: 21,
      lines: excerpt.lines.slice(0, 2),
    });
  });

  it("leaves tab-separated values in the source of an unnumbered read", () => {
    const item = {
      ...toolItem("1\tred\n2\tblue\n"),
      toolName: "Read",
      input: { path: "colors.tsv" },
    };
    expect(fileReadExcerpt(item)).toEqual({
      path: "colors.tsv",
      startLine: null,
      lines: ["1\tred", "2\tblue"],
    });
  });

  it("removes line prefixes from OpenCode reads without an EOF footer", () => {
    const item = {
      ...toolItem("1: hello\n2: </content> literal\n3: world"),
      toolName: "read",
      input: { filePath: path },
    };
    expect(
      fileReadExcerpt({
        ...item,
        nativeItemRef: {
          driver: ProviderDriverKind.make("opencode"),
          nativeId: "read",
          strength: "strong",
        },
      }),
    ).toEqual({ path, startLine: null, lines: ["hello", "</content> literal", "world"] });
    expect(fileReadExcerpt(item)?.lines).toEqual(["1: hello", "2: </content> literal", "3: world"]);
  });

  it.each([
    `Read file ${path}, lines 21-23\n21: first\n23: third`,
    `Read file ${path}, lines 21-22\n21: first\n22: second\nOutput truncated`,
    "The file could not be read.",
  ])("keeps unrecognized output available as text: %j", (output) => {
    const item = toolItem(output);
    expect(fileReadExcerpt(item)).toBeNull();
  });
});

describe("tool output images", () => {
  it("shows a screenshot as an image asset, not as text", () => {
    expect(turnItemOutputImages(screenshot)).toEqual([
      {
        _tag: "tool-output-image",
        threadId: screenshot.threadId,
        itemId: screenshot.id,
        index: 0,
      },
    ]);
    expect(turnItemOutputText(screenshot)).toBe("Captured the home screen.");
    expect(
      turnItemOutputText({ ...screenshot, output: { content: [screenshot.output.content[1]] } }),
    ).toBeNull();
  });

  it("keeps a placeholder for images it cannot show", () => {
    const output = { content: [{ type: "image", mimeType: "image/svg+xml" }] };
    expect(turnItemOutputImages({ ...screenshot, output })).toEqual([]);
    expect(turnItemOutputText({ ...screenshot, output })).toBe("[image]");
  });
});

describe("viewed image previews", () => {
  function readItem(output: unknown, viewedImagePath?: string): OrchestrationV2TurnItem {
    return {
      ...screenshot,
      toolName: "Read",
      output,
      ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
    };
  }
  const PNG = "iVBORw0KGgo".repeat(8);

  it.each([
    ["stored", { data: PNG }, { base64: PNG }],
    ["stripped", { sizeBytes: 66 }, { sizeBytes: 66 }],
  ])("shows only the viewed image for Claude's %s Read result", (_, body, fileBody) => {
    const output = {
      content: [{ type: "image", source: { type: "base64", media_type: "image/png", ...body } }],
      structuredContent: {
        type: "image",
        file: { type: "image/png", originalSize: 66, ...fileBody },
      },
    };
    const viewed = readItem(output, "/repo/shot.png");

    expect(turnItemOutputImages(viewed)).toEqual([]);
    expect(turnItemOutputText(viewed)).toBeNull();
    for (const viewedImagePath of [undefined, "/repo/notes.txt", "/repo/sh\not.png"]) {
      expect(turnItemOutputImages(readItem(output, viewedImagePath))).toHaveLength(1);
    }
  });

  it("keeps a Read's text beside the viewed image without an image marker", () => {
    const viewed = readItem(
      {
        content: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", mimeType: "image/png", sizeBytes: 66 },
        ],
      },
      "/repo/shot.png",
    );

    expect(turnItemOutputImages(viewed)).toEqual([]);
    expect(turnItemOutputText(viewed)).toBe("Read image file [image/png]");
  });
});

describe("compacted item bodies", () => {
  it("flags compacted reasoning, subagent, and checkpoint items for detail fetch and disclosure", () => {
    const reasoning: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "reasoning",
      text: "",
      streaming: false,
      textOmitted: true,
    };
    expect(turnItemNeedsDetailFetch(reasoning)).toBe(true);
    expect(turnItemHasDetail(reasoning)).toBe(true);
    const fullReasoning: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "reasoning",
      text: "",
      streaming: false,
    };
    expect(turnItemNeedsDetailFetch(fullReasoning)).toBe(false);
    expect(turnItemHasDetail(fullReasoning)).toBe(false);

    const subagent: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "subagent",
      subagentId: NodeId.make("sub-1"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "",
      result: null,
      promptOmitted: true,
    };
    expect(turnItemNeedsDetailFetch(subagent)).toBe(true);
    expect(turnItemHasDetail(subagent)).toBe(true);
    const subagentResultOmitted: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "subagent",
      subagentId: NodeId.make("sub-1"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "",
      result: null,
      resultOmitted: true,
    };
    expect(turnItemNeedsDetailFetch(subagentResultOmitted)).toBe(true);
    expect(turnItemHasDetail(subagentResultOmitted)).toBe(true);
    const fullSubagent: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "subagent",
      subagentId: NodeId.make("sub-1"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "",
      result: null,
    };
    expect(turnItemNeedsDetailFetch(fullSubagent)).toBe(false);
    expect(turnItemHasDetail(fullSubagent)).toBe(false);

    const checkpoint: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "checkpoint",
      checkpointId: CheckpointId.make("cp-1"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: [],
      filesTotal: { count: 4, additions: 10, deletions: 2 },
      filesOmitted: true,
    };
    expect(turnItemNeedsDetailFetch(checkpoint)).toBe(true);
    const fullCheckpoint: OrchestrationV2TurnItem = {
      ...screenshot,
      type: "checkpoint",
      checkpointId: CheckpointId.make("cp-1"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: [],
      filesTotal: { count: 4, additions: 10, deletions: 2 },
    };
    expect(turnItemNeedsDetailFetch(fullCheckpoint)).toBe(false);
  });
});
