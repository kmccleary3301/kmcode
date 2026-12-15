import type { InlineNode } from "@stream-mdx/core";
import { createMarkdownSnapshotCompiler } from "@stream-mdx/worker/direct";
import { describe, expect, it } from "vite-plus/test";

import { createKmMarkdownExtensions } from "./kmMarkdownExtensions.ts";

const compiler = createMarkdownSnapshotCompiler({
  extensionId: "km-markdown-extensions-test",
  extensions: createKmMarkdownExtensions(),
});

function isInlineNode(value: unknown): value is InlineNode {
  return (
    typeof value === "object" && value !== null && "kind" in value && typeof value.kind === "string"
  );
}

function inlineText(nodes: readonly InlineNode[]): string {
  return nodes.map((node) => ("text" in node ? node.text : "")).join("");
}

async function linksIn(markdown: string): Promise<Array<{ href: string; text: string }>> {
  const { blocks } = await compiler.compile({
    text: markdown,
    init: {
      docPlugins: { autolinkSingleLabelHosts: true, mathPipesInTables: true },
      mathOptions: { singleDollar: "currency-safe" },
    },
    finalize: true,
  });
  const links: Array<{ href: string; text: string }> = [];
  const visit = (node: InlineNode): void => {
    if (node.kind === "link")
      links.push({ href: node.href ?? "", text: inlineText(node.children) });
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) if (isInlineNode(child)) visit(child);
    }
  };
  for (const block of blocks) {
    const inline: unknown = block.payload.inline;
    if (Array.isArray(inline)) for (const node of inline) if (isInlineNode(node)) visit(node);
  }
  return links;
}

describe("bare URL autolinks", () => {
  it("links URLs on single-label hosts, which GFM autolinking skips", async () => {
    expect(
      await linksIn(
        "Pick: http://localhost:3166/dev/proto-trace-viewer?variant=raw-transcript\n\nTailnet: https://km-dev-kyle:8080/",
      ),
    ).toEqual([
      {
        href: "http://localhost:3166/dev/proto-trace-viewer?variant=raw-transcript",
        text: "http://localhost:3166/dev/proto-trace-viewer?variant=raw-transcript",
      },
      { href: "https://km-dev-kyle:8080/", text: "https://km-dev-kyle:8080/" },
    ]);
  });

  it("leaves trailing sentence punctuation and wrapping parentheses out of the link", async () => {
    expect(
      await linksIn("Open http://localhost:3167/dev/x?variant=iris. (see http://localhost:3000)"),
    ).toEqual([
      {
        href: "http://localhost:3167/dev/x?variant=iris",
        text: "http://localhost:3167/dev/x?variant=iris",
      },
      { href: "http://localhost:3000", text: "http://localhost:3000" },
    ]);
  });

  it("keeps dotted hosts whole and ignores URLs glued to a word", async () => {
    expect(await linksIn("http://example.com/x and foohttp://localhost:1/y")).toEqual([
      { href: "http://example.com/x", text: "http://example.com/x" },
    ]);
  });
});

describe("file links with spaces in the path", () => {
  it("links path destinations with spaces as their angle-bracket form would", async () => {
    const dir = "/Users/k/infiller";
    const links = await linksIn(
      `See [Amortized Infilling.md:7](${dir}/Amortized Infilling.md:7) and [Traces (1).md](${dir}/Distillation with Traces (1).md).`,
    );
    expect(links).toEqual(
      await linksIn(
        `See [Amortized Infilling.md:7](<${dir}/Amortized Infilling.md:7>) and [Traces (1).md](<${dir}/Distillation with Traces (1).md>).`,
      ),
    );
    expect(links.map((link) => link.text)).toEqual(["Amortized Infilling.md:7", "Traces (1).md"]);
  });

  it("keeps formatting in the label and links relative and home paths", async () => {
    expect(
      await linksIn("[**the** `plan`](./docs/my plan.md) or [notes](~/My Notes/today.md)"),
    ).toEqual(
      await linksIn("[**the** `plan`](<./docs/my plan.md>) or [notes](<~/My Notes/today.md>)"),
    );
  });

  it("leaves destinations that are not paths, or that carry a title, to CommonMark", async () => {
    expect(await linksIn('[a](not a path) [b](/x y "title") [c](/x y')).toEqual([]);
  });
});
async function rawTableRows(markdown: string, finalize = true): Promise<string[][]> {
  const { blocks } = await compiler.compile({
    text: markdown,
    init: {
      docPlugins: { autolinkSingleLabelHosts: true, mathPipesInTables: true },
      mathOptions: { singleDollar: "currency-safe" },
    },
    finalize,
  });
  const tableBlock = blocks.find((block) => block.type === "table");
  const table = tableBlock?.payload.meta?.table;
  if (
    typeof table !== "object" ||
    table === null ||
    !("rows" in table) ||
    !Array.isArray(table.rows)
  )
    return [];

  return table.rows.map((row: unknown) => {
    if (typeof row !== "object" || row === null || !("cells" in row) || !Array.isArray(row.cells)) {
      return [];
    }
    return row.cells.flatMap((cell: unknown) =>
      typeof cell === "object" && cell !== null && "raw" in cell && typeof cell.raw === "string"
        ? [cell.raw]
        : [],
    );
  });
}

describe("math-aware table splitting", () => {
  it("keeps the original formula pipe inside the third cell", async () => {
    const rows = await rawTableRows(
      [
        "| Criterion | Answer | Details |",
        "| --- | --- | --- |",
        "| **Pass-rate-gated length penalties** (`MAI-Thinking-1 Eq. 12`) | **YES — After SFT warm-up** | $R_{\\text{len}}(y_i) = \\rho_q \\cdot |y_i|/\\ell_{\\max}$ **auto-disables when prompt pass rate $\\rho_q \\approx 0$**, so hard tasks keep compute. |",
      ].join("\n"),
    );
    const row = rows[0] ?? [];

    expect(row).toHaveLength(3);
    expect(row[2]).toContain("$R_{\\text{len}}(y_i) = \\rho_q \\cdot |y_i|/\\ell_{\\max}$");
  });
  it("keeps a single-pipe expression inside its table cell", async () => {
    const rows = await rawTableRows("| Left | Formula |\n| --- | --- |\n| x | $P(a|b)$ |");
    expect(rows[0]).toEqual(["x", "$P(a|b)$"]);
  });

  it("keeps display math pipes inside one table cell", async () => {
    const rows = await rawTableRows("| Left | Formula |\n| --- | --- |\n| x | $$|x|$$ |");
    expect(rows[0]).toEqual(["x", "$$|x|$$"]);
  });

  it("continues splitting currency values into separate cells", async () => {
    const rows = await rawTableRows("| First | Second |\n| --- | --- |\n| $5 | $10 |");
    expect(rows[0]).toEqual(["$5", "$10"]);
  });

  it("keeps code-span pipe splitting identical to GFM", async () => {
    const rows = await rawTableRows(
      "| One | Two | Three | Four |\n| --- | --- | --- | --- |\n| `a|b` | c | d |",
    );
    expect(rows[0]).toEqual(["`a", "b`", "c", "d"]);
  });

  it("keeps backslash-escaped pipes inside one table cell", async () => {
    const rows = await rawTableRows("| First | Second |\n| --- | --- |\n| left\\|inside | right |");
    expect(rows[0]).toEqual(["left\\|inside", "right"]);
  });

  it("does not protect an unclosed dollar while a table is streaming", async () => {
    const rows = await rawTableRows(
      "| First | Second | Third |\n| --- | --- | --- |\n| $P(a | b | tail |\n",
      false,
    );
    expect(rows[0]).toEqual(["$P(a", "b", "tail"]);
  });
});
