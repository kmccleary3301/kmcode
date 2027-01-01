import { describe, expect, it } from "vite-plus/test";

import {
  apertureEmbedFromToolItem,
  commandIndicatesFailure,
  compactDynamicToolOutput,
  compactT3McpToolOutput,
  computerUseFrame,
  mcpToolResultOutput,
  SEND_TO_USER_MAX_LENGTH,
  sentMessageFromToolItem,
  toolOutputImages,
  toolOutputIndicatesFailure,
} from "./toolOutput.ts";

describe("compactDynamicToolOutput", () => {
  it("extracts IDs through the MCP result envelopes used by T3 summaries", () => {
    const metadata = { threadId: "thread-1", messageId: "message-1" };
    const json = JSON.stringify({ ...metadata, response: "Private response body" });
    for (const value of [
      { ...metadata, response: "Private response body" },
      { structuredContent: JSON.parse(json), content: "Ignored alternative body" },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
    ]) {
      expect(compactDynamicToolOutput(value)).toEqual(metadata);
    }
  });

  it("keeps a send_to_user message up to its limit, even in 3-byte characters", () => {
    const longest = "界".repeat(SEND_TO_USER_MAX_LENGTH);
    for (const sentMessage of ["Draft:\n\n> Hi Sam,", longest]) {
      const json = JSON.stringify({ sentMessage, message: "Shown to the user." });
      expect(compactDynamicToolOutput([{ type: "text", text: json }])).toEqual({ sentMessage });
    }
    expect(compactDynamicToolOutput({ sentMessage: `${longest}界` })).toBeUndefined();
    // OpenCode 2 Code Mode reports a script's nested send_to_user call as one `execute` item.
    const output = JSON.stringify({ sentMessage: "Draft", message: "Shown to the user." });
    expect(sentMessageFromToolItem({ toolName: "execute", output })).toBe("Draft");
    expect(compactT3McpToolOutput("t3-code.send_to_user", output)).toEqual({
      sentMessage: "Draft",
    });
    expect(
      compactT3McpToolOutput("t3-code.preview_recording_stop", {
        structuredContent: { id: "thread-rec-1", path: "/tmp/rec.webm" },
      }),
    ).toEqual({ id: "thread-rec-1" });
    expect(
      compactT3McpToolOutput("t3-code.preview_recording_stop", { isError: true, id: "ignored" }),
    ).toEqual({ isError: true });
    expect(compactT3McpToolOutput("other.send_to_user", output)).toBeUndefined();
  });

  it("keeps explicit envelope failure while dropping error text and arbitrary output", () => {
    for (const failure of [
      { isError: true },
      { is_error: true },
      { _tag: "OrchestratorMcpFailure" },
      { error: { message: "Private error" } },
    ]) {
      expect(
        compactDynamicToolOutput({
          ...failure,
          structuredContent: { threadId: "thread-1", error: "Private details" },
        }),
      ).toEqual({ isError: true, threadId: "thread-1" });
    }
    expect(compactDynamicToolOutput("Private plain text")).toBeUndefined();
    expect(compactDynamicToolOutput({ result: { body: "Private result" } })).toBeUndefined();
  });

  it("bounds parsing and envelope scanning while preserving an outer failure marker", () => {
    const oversizedJson = JSON.stringify({ threadId: "hidden", body: "😄".repeat(5_000) });
    for (const content of [
      "x".repeat(1_000_000),
      oversizedJson,
      Array.from({ length: 33 }, () => ({ text: JSON.stringify({ threadId: "hidden" }) })),
      { content: { content: { content: { content: { threadId: "too-deep" } } } } },
    ]) {
      expect(compactDynamicToolOutput({ isError: true, content })).toEqual({ isError: true });
    }
    expect(compactDynamicToolOutput({ threadId: "known", body: "x".repeat(1_000_000) })).toEqual({
      threadId: "known",
    });
  });
});

describe("apertureEmbedFromToolItem", () => {
  const reference = {
    refId: "ref-1",
    kind: "figure",
    spec: { mark: "line" },
    entity: "admin",
    project: "demo",
    title: "Loss",
    height: 320,
    mode: "pinned",
    asOf: "2026-11-04T12:00:00.000Z",
    runtime: { version: "runtime-1" },
    embedToken: "signed-token",
  };

  it("extracts render references from T3 tools and preserves them in compact output", () => {
    for (const toolName of [
      "mcp__t3-code__aperture_figure_render",
      "mcp__t3-code__aperture_widget_render",
    ]) {
      expect(
        apertureEmbedFromToolItem({
          toolName,
          output: { structuredContent: { apertureEmbed: reference } },
        }),
      ).toEqual(reference);
    }
    const toolName = "mcp__t3-code__aperture_figure_render";
    const compact = compactDynamicToolOutput(
      { structuredContent: { apertureEmbed: reference } },
      toolName,
    );
    expect(compact?.apertureEmbed).toEqual(reference);
    expect(apertureEmbedFromToolItem({ toolName, output: compact })).toEqual(reference);
  });

  it("drops render references that exceed the compact metadata budget", () => {
    const toolName = "mcp__t3-code__aperture_figure_render";
    const oversizedReference = { ...reference, spec: { data: "x".repeat(9_000) } };
    const compact = compactDynamicToolOutput(
      { structuredContent: { apertureEmbed: oversizedReference } },
      toolName,
    );
    expect(compact?.apertureEmbed).toBeUndefined();
  });

  it("rejects errors, malformed references, and unrelated tools", () => {
    for (const item of [
      {
        toolName: "mcp__t3-code__aperture_figure_render",
        output: { isError: true, structuredContent: { apertureEmbed: reference } },
      },
      {
        toolName: "mcp__t3-code__aperture_figure_render",
        output: { apertureEmbed: { ...reference, height: 79 } },
      },
      {
        toolName: "mcp__t3-code__aperture_figure_preview",
        output: { apertureEmbed: reference },
      },
      {
        toolName: "mcp__other__aperture_figure_render",
        output: { apertureEmbed: reference },
      },
      { toolName: null, output: { apertureEmbed: reference } },
    ]) {
      expect(apertureEmbedFromToolItem(item)).toBeUndefined();
    }
  });
});

describe("toolOutputIndicatesFailure", () => {
  it("preserves the command failure phrases across shells without copying the output", () => {
    for (const text of [
      "FILE NOT FOUND",
      "No files found",
      "ENOENT",
      "No such file or directory",
      "CommandNotFoundException",
      "command not found",
      "Cannot find path 'a' because it does not exist",
      "The term 'example' is not recognized",
      "is not recognized as the name of a cmdlet",
      "A parameter cannot be found that matches parameter name",
      "<exited with exit code 2>",
      "Exited with exit code 1",
      "Command exited with code 1.",
      "exit with code 2",
      "exit code: 127",
      "clean exit first, then ExIt CoDe: 3",
    ])
      expect(toolOutputIndicatesFailure(text)).toBe(true);
  });

  it("does not mark successful exit codes or incomplete failure phrases", () => {
    for (const text of [
      "Done",
      "exit code: 0",
      "Exited with exit code 0",
      "Command exited with code 0.",
      "exit with code\n2\n",
      "243:  // A backend started while another server holds this home's lock can only exit with code 78.",
      "cannot find path",
      "is not recognized",
      "exit",
      "not found",
      "the path cannot be found",
    ]) {
      expect(toolOutputIndicatesFailure(text)).toBe(false);
    }
  });
});

describe("commandIndicatesFailure", () => {
  it("reads a failure at the end of long output without an exit code", () => {
    const log = "compiling module\n".repeat(4_000);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 1>` })).toBe(true);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 0>` })).toBe(false);
  });
});

describe("computerUseFrame", () => {
  const image = { type: "image", mimeType: "image/png", data: "AAAA" };
  const name = "cua_repl.js";

  it("indexes the final raster image in both full and compact output", () => {
    const value = [image, { type: "text", text: "done" }, { ...image, data: "BBBB" }];
    const frame = { targetKey: "computer", index: 1 };
    expect(computerUseFrame(name, value)).toEqual(frame);
    const compact = compactDynamicToolOutput(value, name);
    expect(compact).toEqual({ computerUseFrame: frame });
    expect(computerUseFrame(name, compact)).toEqual(frame);
    expect(computerUseFrame("node_repl.js", compact)).toBeUndefined();
    expect(computerUseFrame("mcp__other__cua_batch", value)).toBeUndefined();
  });

  it("clears on sensitive takeover or refusal, including failed MCP envelopes", () => {
    for (const result of [
      { outcome: { status: "delivered", data: { sensitiveLocked: true } } },
      { outcome: { status: "refused", refusalCode: "egress_blocked_secret_taint" } },
      { finalObservationSuppressed: true },
    ]) {
      const value = { isError: true, structuredContent: result, content: [image] };
      const tool = "t3-code-direct.cua_chrome";
      expect(computerUseFrame(tool, value)).toBe("suppressed");
      expect(computerUseFrame(tool, compactDynamicToolOutput(value, tool))).toBe("suppressed");
    }
  });

  it("derives compact references only from this item's images and rejects forged identities", () => {
    const marker = { targetKey: "computer", index: 3 };
    expect(compactDynamicToolOutput({ computerUseFrame: marker }, name)).toBeUndefined();
    expect(computerUseFrame(name, { computerUseFrame: marker, content: [image] })).toEqual({
      targetKey: "computer",
      index: 0,
    });
    for (const change of [
      { index: -1 },
      { index: 8 },
      { targetKey: "x".repeat(257) },
      { sourceItemId: "other" },
    ]) {
      expect(
        computerUseFrame(name, { computerUseFrame: { ...marker, ...change } }),
      ).toBeUndefined();
    }
    expect(computerUseFrame(name, { isError: true, content: [image] })).toBeUndefined();
  });
});

describe("toolOutputImages", () => {
  const mcpImage = { type: "image", data: "AAAA", mimeType: "image/png" };
  const claudeImage = {
    type: "image",
    source: { type: "base64", media_type: "image/JPEG", data: "BBBB" },
  };
  const text = { type: "text", text: "{}" };

  it("finds images in each place providers store them, in order", () => {
    expect(toolOutputImages({ content: [text, claudeImage, mcpImage] })).toEqual([
      { mimeType: "image/jpeg", data: "BBBB" },
      { mimeType: "image/png", data: "AAAA" },
    ]);
    expect(toolOutputImages([mcpImage])).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(toolOutputImages(mcpImage)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    const structuredContent = { screenshot: { mimeType: "image/png", width: 728, height: 354 } };
    const content = [text, mcpImage];
    const output = mcpToolResultOutput({ content, structuredContent });
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(output).toEqual({ content, structuredContent });
    expect(mcpToolResultOutput({ content: [text], structuredContent })).toBe(structuredContent);
    expect(mcpToolResultOutput({ content })).toBe(content);
    expect(mcpToolResultOutput({ content: [text], structuredContent: {} })).toEqual([text]);
    expect(mcpToolResultOutput({ content: [text], structuredContent: [] })).toEqual([text]);
  });

  it("skips types the server must not serve inline", () => {
    expect(
      toolOutputImages([
        { ...mcpImage, mimeType: "image/svg+xml" },
        { ...mcpImage, mimeType: "text/html" },
        { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      ]),
    ).toEqual([]);
  });
});
