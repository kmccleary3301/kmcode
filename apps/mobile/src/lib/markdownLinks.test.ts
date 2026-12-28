import { describe, expect, it } from "vite-plus/test";

import { resolveMarkdownLinkPresentation, writtenLinkUrls } from "./markdownLinks";
import {
  parseEnrichedMarkdown,
  type EnrichedMarkdownAstNode,
} from "./parseEnrichedMarkdown.test-support";

describe("resolveMarkdownLinkPresentation", () => {
  it.each([
    ["file:///Users/julius/project/src/main.ts#L42C7", "/Users/julius/project/src/main.ts"],
  ])("preserves the file URL path and position for %s", (href, path) => {
    expect(resolveMarkdownLinkPresentation(href)).toEqual({
      kind: "file",
      href,
      icon: "typescript",
      label: "main.ts · L42:C7",
      path,
      line: 42,
      column: 7,
    });
  });

  it("recognizes relative source paths and bare filenames", () => {
    expect(resolveMarkdownLinkPresentation("apps/mobile/src/index.ts:10")).toEqual({
      kind: "file",
      href: "apps/mobile/src/index.ts:10",
      icon: "typescript",
      label: "index.ts · L10",
      path: "apps/mobile/src/index.ts",
      line: 10,
    });
    expect(resolveMarkdownLinkPresentation("AGENTS.md")).toEqual({
      kind: "file",
      href: "AGENTS.md",
      icon: "agents",
      label: "AGENTS.md",
      path: "AGENTS.md",
    });
    expect(resolveMarkdownLinkPresentation("package.json")).toEqual({
      kind: "file",
      href: "package.json",
      icon: "npm",
      label: "package.json",
      path: "package.json",
    });
  });
});

it("guesses the links the native parser will report, in its order", async () => {
  const markdown = [
    'See [src/a.ts:2](<src/a.ts:2>), [docs](https://docs.test/a_(b) "Docs") and `[no](code)`.',
    "",
    "| File | Link |",
    "| --- | --- |",
    "| [C:\\\\me\\\\b.ts](<C:\\\\me\\\\b.ts>) | https://t3.gg/x. |",
    "",
    "```md",
    "[not](a-link.md)",
    "```",
    "",
    "<https://auto.test/y> and [src/a.ts:2](<src/a.ts:2>) again.",
  ].join("\n");
  const reported = new Set<string>();
  const visit = (node: EnrichedMarkdownAstNode) => {
    if (node.type === "Link" && node.attributes?.url) reported.add(node.attributes.url);
    node.children?.forEach(visit);
  };
  visit(await parseEnrichedMarkdown(markdown));
  expect(reported.size).toBe(5);
  expect(writtenLinkUrls(markdown)).toEqual([...reported]);
});
