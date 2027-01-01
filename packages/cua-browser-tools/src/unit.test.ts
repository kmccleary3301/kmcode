import { describe, expect, it } from "vite-plus/test";

import {
  STYLE_PRESETS,
  UNTRUSTED_MARKDOWN_NOTE,
  compactDiagnosticLine,
  computeDynamicFence,
  createUnifiedPatch,
  diffLayoutSnapshots,
  diffStyleSnapshots,
  diffTextBaseline,
  formatNewErrorsMarkdown,
  formatPaginatedMarkdown,
  normalizeDomHtml,
  normalizeSnapshotText,
  parseScenario,
  parseScenarioArgs,
  resolveStyleProperties,
} from "./index.ts";

describe("diff utilities", () => {
  it("normalizes CRLF and outer whitespace", () => {
    expect(normalizeSnapshotText("  a\r\nb\rc  \r\n")).toBe("a\nb\nc");
  });

  it("reports equal baselines without emitting a patch", () => {
    const result = diffTextBaseline("line 1\r\nline 2\n", "line 1\nline 2");
    expect(result.equal).toBe(true);
    expect(result.patch).toBe("");
    expect(result.truncated).toBe(false);
  });

  it("creates minimal unified patches across replacements, insertions, and deletions", () => {
    const expected = ["alpha", "beta", "gamma", "delta", "epsilon"].join("\n");
    const actual = ["alpha", "BETA", "gamma", "delta", "epsilon", "zeta"].join("\n");

    const result = diffTextBaseline(expected, actual, { label: "sample.txt", context: 1 });
    expect(result.equal).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.patch).toContain("--- sample.txt\tbaseline");
    expect(result.patch).toContain("+++ sample.txt\tcurrent");
    expect(result.patch).toContain("-beta");
    expect(result.patch).toContain("+BETA");
    expect(result.patch).toContain("+zeta");
  });

  it("bounds unified patches to maxLines with trailing ellipsis", () => {
    const expected = Array.from({ length: 40 }, (_, i) => `old-${i}`).join("\n");
    const actual = Array.from({ length: 40 }, (_, i) => `new-${i}`).join("\n");

    const { patch, truncated } = createUnifiedPatch("big.txt", expected, actual, { maxLines: 12 });
    expect(truncated).toBe(true);
    const lines = patch.split("\n");
    expect(lines).toHaveLength(13);
    expect(lines[12]).toBe("...");
  });

  it("normalizes DOM HTML by stripping scripts/styles and empty style attributes", () => {
    const raw =
      '<div style="">Hello  \r\n<script>alert(1)</script><style>.x{color:red}</style>\n\n\n\n<span>World</span></div>';
    expect(normalizeDomHtml(raw, { stripScripts: true, stripStyles: false })).toBe(
      "<div>Hello\n<style>.x{color:red}</style>\n\n<span>World</span></div>",
    );
    expect(normalizeDomHtml(raw, { stripScripts: true, stripStyles: true })).toBe(
      "<div>Hello\n\n<span>World</span></div>",
    );
    expect(
      normalizeDomHtml(raw, { stripScripts: false, stripStyles: false, normalize: "none" }),
    ).toBe(raw);
  });
});

describe("markdown formatting and fencing", () => {
  it("computes dynamic backtick fences longer than any embedded run", () => {
    expect(computeDynamicFence("plain text")).toBe("```");
    expect(computeDynamicFence("inline `code`")).toBe("```");
    expect(computeDynamicFence("```ts\nconst x = 1;\n```")).toBe("````");
    expect(computeDynamicFence("`````nested`````")).toBe("``````");
  });

  it("formats paginated markdown with untrusted preamble and truncation footer", () => {
    const extracted = {
      title: "Docs",
      url: "https://example.test/docs",
      markdown: "0123456789ABCDEFGHIJ",
    };

    const page1 = formatPaginatedMarkdown(extracted, { maxChars: 8, offset: 0 });
    expect(page1.formatted).toContain("Title: Docs");
    expect(page1.formatted).toContain("URL: https://example.test/docs");
    expect(page1.formatted).toContain(UNTRUSTED_MARKDOWN_NOTE);
    expect(page1.formatted).toContain(
      "```markdown\n01234567\n```\n[truncated: chars 0-8 of 20; call again with offset=8]",
    );
    expect(page1.truncated).toBe(true);
    expect(page1.nextOffset).toBe(8);
    expect(page1.fullFormatted).toContain("0123456789ABCDEFGHIJ");

    const page3 = formatPaginatedMarkdown(extracted, { maxChars: 8, offset: 16 });
    expect(page3.pageContent).toBe("GHIJ");
    expect(page3.truncated).toBe(false);
    expect(page3.nextOffset).toBeUndefined();
    expect(page3.formatted).not.toContain("[truncated:");
  });

  it("rejects non-positive maxChars and negative offset", () => {
    const extracted = { title: "", url: "https://example.test", markdown: "abc" };
    expect(() => formatPaginatedMarkdown(extracted, { maxChars: 0 })).toThrow(/maxChars/);
    expect(() => formatPaginatedMarkdown(extracted, { offset: -1 })).toThrow(/offset/);
  });
});

describe("style and layout snapshot helpers", () => {
  it("resolves style presets and deduplicates custom properties", () => {
    expect(resolveStyleProperties()).toEqual([...STYLE_PRESETS.typography]);
    expect(resolveStyleProperties({ preset: "codeblock" })).toEqual([...STYLE_PRESETS.codeblock]);
    expect(resolveStyleProperties({ preset: "layout", properties: ["width", "z-index"] })).toEqual([
      "width",
      "z-index",
      ...STYLE_PRESETS.layout.filter((prop) => prop !== "width"),
    ]);
  });

  it("diffs style and layout snapshots including missing and extra targets", () => {
    const baseline = {
      targets: [
        {
          target: "#hero",
          styles: { color: "rgb(0, 0, 0)", "font-size": "16px" },
          layout: {
            x: 0,
            y: 0,
            width: 100,
            height: 40,
            top: 0,
            right: 100,
            bottom: 40,
            left: 0,
            scrollWidth: 100,
            scrollHeight: 40,
            clientWidth: 100,
            clientHeight: 40,
          },
        },
        {
          target: "#removed",
          styles: { color: "red" },
          layout: {
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            top: 0,
            right: 10,
            bottom: 10,
            left: 0,
            scrollWidth: 10,
            scrollHeight: 10,
            clientWidth: 10,
            clientHeight: 10,
          },
        },
      ],
    };

    const actual = {
      targets: [
        {
          target: "#hero",
          styles: { color: "rgb(255, 0, 0)", "font-size": "16px" },
          layout: {
            x: 0,
            y: 0,
            width: 120,
            height: 40,
            top: 0,
            right: 120,
            bottom: 40,
            left: 0,
            scrollWidth: 120,
            scrollHeight: 40,
            clientWidth: 120,
            clientHeight: 40,
          },
        },
        {
          target: "#added",
          styles: { color: "blue" },
          layout: {
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            top: 0,
            right: 10,
            bottom: 10,
            left: 0,
            scrollWidth: 10,
            scrollHeight: 10,
            clientWidth: 10,
            clientHeight: 10,
          },
        },
      ],
    };

    expect(diffStyleSnapshots(baseline, actual)).toEqual([
      {
        target: "#hero",
        type: "style",
        property: "color",
        expected: "rgb(0, 0, 0)",
        actual: "rgb(255, 0, 0)",
      },
      { target: "#removed", type: "missing", message: "Target missing in current snapshot" },
      { target: "#added", type: "extra", message: "Target missing in baseline snapshot" },
    ]);

    expect(diffLayoutSnapshots(baseline, actual)).toEqual([
      { target: "#hero", type: "layout", property: "width", expected: 100, actual: 120 },
      { target: "#hero", type: "layout", property: "right", expected: 100, actual: 120 },
      { target: "#hero", type: "layout", property: "scrollWidth", expected: 100, actual: 120 },
      { target: "#hero", type: "layout", property: "clientWidth", expected: 100, actual: 120 },
      { target: "#removed", type: "missing", message: "Target missing in current snapshot" },
      { target: "#added", type: "extra", message: "Target missing in baseline snapshot" },
    ]);
  });
});

describe("scenario parser", () => {
  it("parses setup metadata, steps, and quoted key=value arguments", () => {
    const scenario = `
# Checkout smoke
## Setup
- baseUrl: http://127.0.0.1:4123
- note: smoke test

## Steps
1. goto /checkout
2. fill target=#email value="ada@example.test"
- click role=button name='Place order'
4. snapshot "order confirmation"
`;

    const parsed = parseScenario(scenario);
    expect(parsed.setup).toEqual({
      baseUrl: "http://127.0.0.1:4123",
      note: "smoke test",
    });
    expect(parsed.steps).toEqual([
      "goto /checkout",
      'fill target=#email value="ada@example.test"',
      "click role=button name='Place order'",
      'snapshot "order confirmation"',
    ]);
    expect(parseScenarioArgs('role=button name="Place order" target=#btn')).toEqual({
      role: "button",
      name: "Place order",
      target: "#btn",
    });
  });
});

describe("error diagnostic formatting", () => {
  it("compacts whitespace and truncates long lines with an ellipsis", () => {
    expect(compactDiagnosticLine("  hello \n\t world  ", 20)).toBe("hello world");
    expect(compactDiagnosticLine("abcdefghij", 6)).toBe("abcde…");
  });

  it("formats capped ### New errors sections and omits empty output", () => {
    expect(formatNewErrorsMarkdown({ consoleErrors: [], pageErrors: [], failedRequests: [] })).toBe(
      "",
    );

    const formatted = formatNewErrorsMarkdown({
      consoleErrors: Array.from({ length: 12 }, (_, i) => `err-${i}`),
      pageErrors: ["ReferenceError: boom"],
      failedRequests: ["[GET] http://127.0.0.1/api => [500] Internal Server Error"],
    });

    expect(formatted).toContain("### New errors");
    expect(formatted).toContain("- Console errors:");
    expect(formatted.match(/  - err-\d+/g)).toHaveLength(10);
    expect(formatted).toContain("  - (+2 more)");
    expect(formatted).toContain("- Uncaught page errors:\n  - ReferenceError: boom");
    expect(formatted).toContain(
      "- Failed requests:\n  - [GET] http://127.0.0.1/api => [500] Internal Server Error",
    );
  });
});
