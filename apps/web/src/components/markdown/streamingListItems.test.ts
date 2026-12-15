import { STREAM_MDX_SCHEMA_VERSION, type InlineNode, type WorkerOut } from "@stream-mdx/core";
import { MarkdownEngine } from "@stream-mdx/worker/engine";
import { describe, expect, it } from "vite-plus/test";

import { createKmMarkdownExtensions, KM_MARKDOWN_EXTENSION_ID } from "./kmMarkdownExtensions.ts";

// While a list item streams, stream-mdx shows it as raw text once it outgrows the
// 512-char lookahead budget. Items that later scroll out of the reparse window kept
// that raw text for good, so finished long items showed literal `**` and `[x](y)`.
async function streamListItemInline(markdown: string, chunkSize: number): Promise<InlineNode[][]> {
  const messages: WorkerOut[] = [];
  const engine = new MarkdownEngine({
    post: (message) => messages.push(message),
    extensions: createKmMarkdownExtensions(),
    extensionId: KM_MARKDOWN_EXTENSION_ID,
  });
  try {
    await engine.handle({
      type: "INIT",
      schemaVersion: STREAM_MDX_SCHEMA_VERSION,
      extensionId: KM_MARKDOWN_EXTENSION_ID,
      docPlugins: { tables: true, math: true, html: true, listIndentation: true },
    });
    for (let offset = 0; offset < markdown.length; offset += chunkSize) {
      await engine.handle({ type: "APPEND", text: markdown.slice(offset, offset + chunkSize) });
    }
    await engine.handle({ type: "FINALIZE" });
    await engine.handle({ type: "DUMP_BLOCKS" });
  } finally {
    engine.dispose();
  }
  const dump = messages.findLast((message) => message.type === "DUMP_BLOCKS");
  const list =
    dump?.type === "DUMP_BLOCKS" ? dump.blocks.find((block) => block.type === "list") : undefined;
  return listItemInline(list?.payload.meta?.preparedNested);
}

function isInlineNode(value: unknown): value is InlineNode {
  return (
    typeof value === "object" && value !== null && "kind" in value && typeof value.kind === "string"
  );
}

function listItemInline(nested: unknown): InlineNode[][] {
  if (typeof nested !== "object" || nested === null || !("children" in nested)) return [];
  if (!Array.isArray(nested.children)) return [];
  return nested.children.map((item: unknown) => {
    const props = typeof item === "object" && item !== null && "props" in item ? item.props : null;
    const inline =
      typeof props === "object" && props !== null && "inline" in props ? props.inline : null;
    return Array.isArray(inline) ? inline.filter(isInlineNode) : [];
  });
}

const longTail = "the remaining zero-compute gates before spending GPU hours ".repeat(10);
const markdown = [
  "Tracks:",
  "",
  `1. **First track:** wire [aperture_export.py](/Users/k/p/aperture_export.py) and \`Showcase\` ${longTail}`,
  `2. **Second track (\`$0\` gate):** drive [wave3_prep.py](/Users/k/p/wave3_prep.py) ${longTail}`,
  "3. **Third track:** short.",
  "",
  "**Cadence:** one milestone at a time.",
].join("\n");

describe("streamed list items", () => {
  it.each([7, 64, 300])(
    "parse finished items over the lookahead budget (chunk %i)",
    async (chunk) => {
      const items = await streamListItemInline(markdown, chunk);
      expect(items).toHaveLength(3);
      for (const inline of items) {
        expect(inline[0]?.kind).toBe("strong");
        expect(inline.some((node) => node.kind === "text" && node.text.includes("**"))).toBe(false);
      }
    },
  );
});
