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
