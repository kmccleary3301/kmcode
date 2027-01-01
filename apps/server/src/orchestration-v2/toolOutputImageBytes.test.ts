import { NodeId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import {
  computerUseFrame,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { stripUnservedToolOutputImageBytes } from "./toolOutputImageBytes.ts";

const PNG_BYTES = 3_000;
const PNG_BASE64 = Buffer.alloc(PNG_BYTES, 7).toString("base64");
const PADDED_BASE64 = Buffer.alloc(PNG_BYTES + 1, 9).toString("base64");

const now = DateTime.makeUnsafe("2026-10-06T00:00:00.000Z");

const itemBase = {
  id: TurnItemId.make("turn-item:tool"),
  threadId: ThreadId.make("thread:tool"),
  runId: null,
  nodeId: NodeId.make("node:tool"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
} as const;

function toolItem(
  output: unknown,
  toolName = "Read",
  viewedImagePath?: string,
): OrchestrationV2TurnItem {
  return {
    ...itemBase,
    type: "dynamic_tool",
    toolName,
    input: { file_path: "/tmp/shot.png" },
    output,
    ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
  };
}

function outputOf(item: OrchestrationV2TurnItem): unknown {
  return item.type === "dynamic_tool" ? item.output : undefined;
}

describe("stripUnservedToolOutputImageBytes", () => {
  it("replaces the base64 of Claude's structured Read result with its measured size", () => {
    const item = toolItem({
      type: "image",
      file: {
        base64: PNG_BASE64,
        type: "image/png",
        originalSize: PNG_BYTES,
        dimensions: { originalWidth: 180, originalHeight: 180 },
      },
    });

    expect(outputOf(stripUnservedToolOutputImageBytes(item))).toEqual({
      type: "image",
      file: {
        type: "image/png",
        originalSize: PNG_BYTES,
        dimensions: { originalWidth: 180, originalHeight: 180 },
        sizeBytes: PNG_BYTES,
      },
    });
  });

  it("keeps the screenshots a tool-output-image asset serves", () => {
    const claudeImage = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: PNG_BASE64 },
    };
    const mcpImage = { type: "image", data: PADDED_BASE64, mimeType: "image/jpeg" };
    const item = toolItem(
      { content: [{ type: "text", text: "captured" }, claudeImage, mcpImage] },
      "mcp__t3-code__device_screenshot",
    );

    const stripped = stripUnservedToolOutputImageBytes(item);

    expect(stripped).toBe(item);
    expect(toolOutputImages(outputOf(stripped))).toEqual([
      { mimeType: "image/png", data: PNG_BASE64 },
      { mimeType: "image/jpeg", data: PADDED_BASE64 },
    ]);
  });

  const evidence = {
    surface: "desktop",
    hostId: "local",
    targetId: "window:12:34",
    observationRevision: 9,
    imageMimeType: "image/png",
    imageBase64: PNG_BASE64,
    raw: { images: [{ mimeType: "image/png", base64: PNG_BASE64, width: 900 }] },
  };
  const desktop = {
    action: "observe",
    targetKey: "desktop:local:window:12:34",
    sensitiveSuppressed: false,
    outcome: { status: "delivered", data: { evidence } },
    receipt: "observed",
  };

  it("moves only the delivered observation into one served block across MCP encodings", () => {
    const name = "mcp__t3_code_direct__cua_desktop";
    const json = JSON.stringify(desktop);
    const text = { type: "text", text: json };
    for (const output of [
      desktop,
      json,
      [text],
      { result: { content: [text] } },
      { structuredContent: desktop, content: [text] },
    ]) {
      const stored = outputOf(stripUnservedToolOutputImageBytes(toolItem(output, name)));
      expect(toolOutputImages(stored)).toEqual([{ mimeType: "image/png", data: PNG_BASE64 }]);
      expect(JSON.stringify(stored).split(PNG_BASE64)).toHaveLength(2);
      expect(stored).toMatchObject({
        structuredContent: {
          receipt: "observed",
          outcome: {
            data: { evidence: { observationRevision: 9, raw: { images: [{ width: 900 }] } } },
          },
        },
      });
      expect(computerUseFrame(name, stored)).toEqual({ targetKey: desktop.targetKey, index: 0 });
    }
  });

  it("ignores intermediate receipts and deduplicates a batch's JSON final observation", () => {
    const name = "t3-code.cua_batch";
    const finalObservation = { evidence };
    const batch = {
      surface: "desktop",
      finalObservation,
      outcome: {
        status: "delivered",
        data: { finalObservation, finalObservationSuppressed: false },
      },
      stepReceipts: [
        {
          outcome: {
            status: "delivered",
            data: { evidence: { ...evidence, imageBase64: PADDED_BASE64 } },
          },
        },
      ],
      finalObservationSuppressed: false,
      sensitiveSuppressed: false,
    };
    const ingest = (value: unknown) =>
      outputOf(
        stripUnservedToolOutputImageBytes(
          toolItem({ content: [{ type: "text", text: { text: JSON.stringify(value) } }] }, name),
        ),
      );
    const stored = ingest(batch);
    expect(JSON.stringify(stored).split(PNG_BASE64)).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toContain(PADDED_BASE64);
    expect(computerUseFrame(name, stored)).toEqual({ targetKey: desktop.targetKey, index: 0 });
    const locked = ingest({ ...batch, finalObservationSuppressed: true });
    expect(computerUseFrame(name, locked)).toBe("suppressed");
    expect(JSON.stringify(locked)).not.toContain(PNG_BASE64);
    expect(toolOutputImages(ingest({ ...batch, finalObservation: undefined }))).toEqual([]);
  });

  it("does not serve sensitive evidence even alongside a standard image", () => {
    const name = "cua_desktop";
    const output = {
      structuredContent: { ...desktop, sensitiveSuppressed: true },
      content: [{ type: "image", mimeType: "image/png", data: PNG_BASE64 }],
    };
    for (const value of [output, { ...output.structuredContent, content: output.content }]) {
      const stored = outputOf(stripUnservedToolOutputImageBytes(toolItem(value, name)));
      expect(computerUseFrame(name, stored)).toBe("suppressed");
      expect(toolOutputImages(stored)).toEqual([]);
      expect(JSON.stringify(stored)).not.toContain(PNG_BASE64);
    }
  });

  it("rejects failed calls, wrong tools, non-observation actions and unservable images", () => {
    const name = "cua_desktop";
    for (const item of [
      { ...toolItem(desktop, name), status: "failed" as const },
      toolItem({ isError: true, result: desktop }, name),
      toolItem({ ...desktop, outcome: { ...desktop.outcome, status: "partial" } }, name),
      toolItem({ ...desktop, action: "click" }, name),
      toolItem(desktop, "mcp__unrelated__cua_desktop"),
      toolItem(desktop, "cua_chrome"),
      toolItem(desktop, name, "/tmp/shot.png"),
      ...[
        { imageMimeType: "image/svg+xml" },
        { imageBase64: "A".repeat(MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH + 4) },
      ].map((change) =>
        toolItem(
          {
            ...desktop,
            outcome: { status: "delivered", data: { evidence: { ...evidence, ...change } } },
          },
          name,
        ),
      ),
    ]) {
      const stored = outputOf(stripUnservedToolOutputImageBytes(item));
      expect(toolOutputImages(stored)).toEqual([]);
      expect(computerUseFrame(name, stored)).toBeUndefined();
    }
  });

  it("strips every image body when viewedImagePath previews Claude's Read result", () => {
    const item = toolItem(
      {
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_BASE64 } },
        ],
        structuredContent: {
          type: "image",
          file: { base64: PADDED_BASE64, type: "image/png", originalSize: PNG_BYTES + 1 },
        },
      },
      "Read",
      "/repo/shot.png",
    );

    expect(outputOf(stripUnservedToolOutputImageBytes(item))).toEqual({
      content: [
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", sizeBytes: PNG_BYTES },
        },
      ],
      structuredContent: {
        type: "image",
        file: { type: "image/png", originalSize: PNG_BYTES + 1, sizeBytes: PNG_BYTES + 1 },
      },
    });
  });

  it.each([["a non-image path", "/repo/notes.txt"]])(
    "keeps served images when viewedImagePath is %s",
    (_, viewedImagePath) => {
      const item = toolItem(
        { content: [{ type: "image", data: PNG_BASE64, mimeType: "image/png" }] },
        "Read",
        viewedImagePath,
      );

      expect(stripUnservedToolOutputImageBytes(item)).toBe(item);
    },
  );

  it("keeps image fields whose value is not a base64 body", () => {
    const item = toolItem({
      nested: {
        byId: { type: "image", data: "asset-id-42" },
        svg: {
          mimeType: "image/svg+xml",
          data: `<svg xmlns='http://www.w3.org/2000/svg'>${"<circle r='4'/>".repeat(8)}</svg>`,
        },
        dataUrl: { type: "image", data: `data:image/png;base64,${PNG_BASE64}` },
        remote: { type: "image", source: { type: "url", url: "https://example.test/shot.png" } },
        tiny: { type: "image", data: "AA==", mimeType: "image/png" },
        notImage: { mimeType: "application/pdf", data: PNG_BASE64 },
      },
    });

    expect(stripUnservedToolOutputImageBytes(item)).toBe(item);
  });
});
