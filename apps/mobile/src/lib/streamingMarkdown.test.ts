import { describe, expect, it } from "vite-plus/test";
import { createStreamingMarkdownProjector } from "./streamingMarkdown";

describe("native streaming Markdown projection", () => {
  it("anticipates inline formatting only while the source is live", () => {
    const project = createStreamingMarkdownProjector();
    const source = "Finished **canonical**\n\n*still writing";

    expect(project(source, true, true)).toBe("Finished **canonical**\n\n*still writing*");
    expect(project(source, false, true)).toBe(source);
  });

  it("keeps the scan bounded to a recent paragraph tail", () => {
    const project = createStreamingMarkdownProjector();
    const source = `${"old content ".repeat(60)}\n\n*live tail`;

    expect(project(source, true, false)).toBe(`${"old content ".repeat(60)}\n\n*live tail*`);
    expect(project(`${"long paragraph ".repeat(40)}*unfinished`, true, false)).toBe(
      `${"long paragraph ".repeat(40)}*unfinished`,
    );
  });

  it("does not anticipate inside an open fence but resumes after its close", () => {
    const project = createStreamingMarkdownProjector();
    const openFence = "```ts\n*literal";
    expect(project(openFence, true, true)).toBe(openFence);
    const fenceDelimiterInsideCode = "```ts\n- ```\n*still literal";
    expect(createStreamingMarkdownProjector()(fenceDelimiterInsideCode, true, true)).toBe(
      fenceDelimiterInsideCode,
    );
    const quotedFence = "> ```ts\n> *literal";
    expect(createStreamingMarkdownProjector()(quotedFence, true, true)).toBe(quotedFence);

    const resumed = openFence + "\n```\n\n*live prose";
    expect(project(resumed, true, true)).toBe(`${resumed}*`);
  });

  it("anticipates supported inline HTML without changing block wrappers", () => {
    const project = createStreamingMarkdownProjector();
    expect(project("Use <strong>live text", true, false)).toBe("Use <strong>live text**");

    const details = "<details>\n<summary>Thought</summary>\n\nUse <strong>live text";
    expect(project(details, true, false)).toBe(details);
    const after = `${details}</strong>\n</details>\n\n*next`;
    expect(project(after, true, false)).toBe(`${after}*`);
  });

  it("leaves incomplete links and autolinks literal", () => {
    const project = createStreamingMarkdownProjector();
    for (const source of [
      "See [unfinished *label",
      "See [label](https://example.test/path/*",
      "See <https://example.test/path/*",
    ]) {
      expect(project(source, true, true)).toBe(source);
    }
  });

  it("uses native math preference and keeps currency literal", () => {
    const project = createStreamingMarkdownProjector();
    expect(project("Value: $x", true, true)).toBe("Value: $x$");
    expect(project("Value: $x", true, false)).toBe("Value: $x");
    expect(project("Costs $5 and $10", true, true)).toBe("Costs $5 and $10");
  });
});
