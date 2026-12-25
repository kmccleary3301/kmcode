import { STREAM_MDX_SCHEMA_VERSION, type InlineNode, type WorkerOut } from "@stream-mdx/core";
import { MarkdownEngine } from "@stream-mdx/worker/engine";
import { describe, expect, it } from "vite-plus/test";

import {
  createKmMarkdownExtensions,
  createKmMarkdownInitOptions,
  KM_MARKDOWN_EXTENSION_ID,
} from "./kmMarkdownExtensions.ts";
const kmMarkdownInit = createKmMarkdownInitOptions();

// Force the raw-text fallback with a small budget. Items that scrolled out of
// the reparse window used to keep literal `**` and `[x](y)` after finalization.
async function streamListItemInline(
  markdown: string,
  chunkSize: number,
): Promise<ListItemInline[]> {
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
      ...kmMarkdownInit,
      docPlugins: {
        ...kmMarkdownInit.docPlugins,
        lookaheadBudgets: { ...kmMarkdownInit.docPlugins.lookaheadBudgets, maxScanChars: 512 },
      },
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

interface ListItemInline {
  readonly nodes: readonly InlineNode[];
  readonly spanProvisional: readonly unknown[];
}

function listItemInline(nested: unknown): ListItemInline[] {
  if (
    typeof nested !== "object" ||
    nested === null ||
    !("children" in nested) ||
    !Array.isArray(nested.children)
  ) {
    return [];
  }
  return nested.children.map((item: unknown): ListItemInline => {
    const props = typeof item === "object" && item !== null && "props" in item ? item.props : null;
    if (typeof props !== "object" || props === null) return { nodes: [], spanProvisional: [] };
    const children: readonly unknown[] =
      typeof item === "object" &&
      item !== null &&
      "children" in item &&
      Array.isArray(item.children)
        ? item.children
        : [];
    const paragraph = children.find(
      (child) =>
        typeof child === "object" &&
        child !== null &&
        "type" in child &&
        child.type === "paragraph",
    );
    const paragraphData =
      typeof paragraph === "object" && paragraph !== null && "paragraph" in paragraph
        ? paragraph.paragraph
        : null;
    const spans: readonly unknown[] =
      typeof paragraphData === "object" &&
      paragraphData !== null &&
      "spans" in paragraphData &&
      Array.isArray(paragraphData.spans)
        ? paragraphData.spans
        : [];
    if (spans.length > 0) {
      return {
        nodes: spans.flatMap((span) => {
          if (
            typeof span !== "object" ||
            span === null ||
            !("nodes" in span) ||
            !Array.isArray(span.nodes)
          ) {
            return [];
          }
          return span.nodes.filter(isInlineNode);
        }),
        spanProvisional: spans.map((span) =>
          typeof span === "object" && span !== null && "isProvisional" in span
            ? span.isProvisional
            : undefined,
        ),
      };
    }
    const inline = "inline" in props ? props.inline : null;
    return {
      nodes: Array.isArray(inline) ? inline.filter(isInlineNode) : [],
      spanProvisional: [],
    };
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
      for (const { nodes, spanProvisional } of items) {
        expect(nodes[0]?.kind).toBe("strong");
        expect(nodes.some((node) => node.kind === "text" && node.text.includes("**"))).toBe(false);
        expect(spanProvisional.every((provisional) => provisional === false)).toBe(true);
      }
    },
  );
});
