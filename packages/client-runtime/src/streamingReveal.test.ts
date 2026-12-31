import { describe, expect, it } from "vite-plus/test";

import {
  createStreamingRevealController,
  holdIncompleteMarkdownTail,
  REVEAL_INTERVAL_MS,
  streamingPrefix,
} from "./streamingReveal.ts";

describe("streaming reveal", () => {
  it("reveals whole words including emoji, marks and punctuation", () => {
    const controller = createStreamingRevealController();
    const words = ["A👩‍💻", "e\u0301", "\u0600A", "together."];
    controller.updateTarget(words.join(" "));
    const frames = new Set<string>();
    while (!controller.snapshot.complete) frames.add(controller.tick().text);
    frames.delete("");
    expect([...frames]).toEqual(words.map((_, i) => words.slice(0, i + 1).join(" ")));
  });

  it.each([1, 4, 16])("drains a finished paragraph in reading order at %dx", (speed) => {
    const controller = createStreamingRevealController();
    const paragraph = "Words arrive together. ".repeat(100);
    controller.updateTarget(paragraph, false, speed);
    const first = controller.tick().text;
    expect(first.length).toBeGreaterThan(0);
    expect(controller.updateTarget(paragraph, true, speed).text).toBe(first);
    expect(controller.tick().complete).toBe(false);
    for (let elapsed = REVEAL_INTERVAL_MS; elapsed < 500; elapsed += REVEAL_INTERVAL_MS) {
      const previous = controller.snapshot.text;
      const current = controller.tick().text;
      expect(current.startsWith(previous)).toBe(true);
      expect(paragraph.startsWith(current)).toBe(true);
    }
    expect(controller.snapshot.text).toBe(paragraph);
  });

  it("waits for a boundary across transport chunks", () => {
    expect(streamingPrefix("Keep this wor")).toBe("Keep this ");
    expect(streamingPrefix("Keep this word ")).toBe("Keep this word ");
    expect(streamingPrefix("Keep **this word")).toBe("Keep ");
  });

  it("holds the visible prefix including trailing space while the next block arrives", () => {
    const controller = createStreamingRevealController();
    const shown = "A list:\n\n- One\n- Two\n\n";
    controller.seed(shown);
    controller.updateTarget(shown + "| Step |\n| --- |\n");
    expect(controller.tick().text.startsWith(shown)).toBe(true);
  });

  it("reconciles replacements at the last common whole word", () => {
    const controller = createStreamingRevealController();
    controller.seed("Keep aa");
    expect(controller.updateTarget("Keep ab").text).toBe("Keep");
    expect(controller.tick(100).text).toBe("Keep ab");
    expect(controller.seed("Keep ac").text).toBe("Keep ac");
  });

  it.each([
    ["dash", "-"],
    ["asterisk", "*"],
    ["number", "1."],
    ["nested", "  - "],
    ["task checkbox", "- [ ] "],
    ["bold", "- **"],
    ["code", "- `"],
  ])("holds an empty %s list marker", (_kind, marker) => {
    expect(holdIncompleteMarkdownTail(`Before\n${marker}`, true)).toBe("Before\n");
  });

  it("holds a possible table header until its separator arrives", () => {
    const header = "Before\n| Step | Result |";

    expect(holdIncompleteMarkdownTail(header, true)).toBe("Before\n");
    expect(holdIncompleteMarkdownTail(`${header}\n| --- |`, true)).toBe("Before\n");
    expect(holdIncompleteMarkdownTail(`${header}\n| --- | --- |\n`, true)).toBe(
      `${header}\n| --- | --- |\n`,
    );
  });

  it("keeps partial bold phrases and table cells out of the visible text", () => {
    expect(holdIncompleteMarkdownTail("One **two three ", true)).toBe("One ");
    const head = "| File | Result |\n| --- | --- |\n";
    expect(holdIncompleteMarkdownTail(head + "| Read | pend", true)).toBe(head);
  });

  it("releases a pipe line once the next line rules out a table", () => {
    const text = "Before\n| this is prose |\nThis is not a separator.";

    expect(holdIncompleteMarkdownTail(text, true)).toBe(text);
  });

  it("does not hold pipes inside a fenced code block", () => {
    const text = "```md\n| Step | Result |\n- ";

    expect(holdIncompleteMarkdownTail(text, true)).toBe(text);
  });

  it.each([
    ["- **Measure once.** Keep it.", "- **Measure once.**"],
    ["2. ***second*** pass over it", "2. ***second***"],
    ["> ~~old~~ note", "> ~~old~~"],
    ["- _chat_ route", "- _chat_"],
    ["- [ ] Rotate screen", "- [ ] Rotate"],
    ["1. [x] Done today", "1. [x] Done"],
    ["- https://example.com/docs/layout for it", "- https://example.com/docs/layout"],
    ["| A | B |\n| --- | --- |\n| 1 | 2 |\n\nAfter", "| A | B |\n| --- | --- |"],
    ["**Cause:** it measures", "**Cause:**"],
    ["- ~200 ms to 300 ms", "- ~200"],
    ["- 2 * 3 * 4", "- 2"],
    ["- _chat.tsx moved", "- _chat.tsx"],
  ])("types %j up to %j first", (text, shown) => {
    const controller = createStreamingRevealController();
    controller.updateTarget(text);
    expect(controller.tick(100).text).toBe(shown);
  });

  it("draws a link or a code span whole, without waiting for what is not shown", () => {
    const link = "[Row.tsx:42](/Users/someone/a/long/way/down/src/list/Row.tsx:42)";
    for (const name of [link, `!${link}`, "`src/list/ThreadFeed.tsx`", "[a](/b/(group)/c.tsx)"]) {
      const controller = createStreamingRevealController();
      controller.updateTarget(`- ${name} keeps the height.`);
      expect(controller.tick(100).text).toBe(`- ${name}`);
      expect(controller.tick().text).toBe(`- ${name} keeps`);
    }
    const code = "```ts\nconst a = `${b}/${c}/${d}`;";
    const controller = createStreamingRevealController();
    controller.updateTarget(code);
    expect(controller.tick(100).text).toBe("```ts");
    expect(controller.tick(100).text).toBe(code);
  });

  it.each([
    ["See [Row", "See "],
    ["See [Row.tsx]", "See "],
    ["See [Row.tsx](/Users/some", "See "],
    ["See [Row.tsx](/Users/(group)/some", "See "],
    ["See ![shot](/tmp/a", "See "],
    ["Before\n- [Row.tsx](/Users/some", "Before\n"],
  ])("holds the unfinished link in %j", (text, shown) => {
    expect(holdIncompleteMarkdownTail(text, true)).toBe(shown);
  });

  it.each([
    "See [Row.tsx](/src/Row.tsx)",
    "See [Row.tsx](/src/Row.tsx).",
    "As shown in [1] and",
    "- [ ] Measure",
    "See [1](which is a note",
    "Escaped \\[Row",
    `An open [ in ${"words ".repeat(20)}`,
    "```ts\nlist[index",
  ])("shows %j as it is", (text) => {
    expect(holdIncompleteMarkdownTail(text, true)).toBe(text);
  });

  it("holds a code span until it closes, and lets a stray backtick through", () => {
    expect(holdIncompleteMarkdownTail("See `ThreadFe", true)).toBe("See ");
    expect(holdIncompleteMarkdownTail("See `ThreadFeed.tsx` first", true)).toBe(
      "See `ThreadFeed.tsx` first",
    );
    expect(holdIncompleteMarkdownTail("See ``a `b", true)).toBe("See ");
    expect(holdIncompleteMarkdownTail("Before\n- `ThreadFe", true)).toBe("Before\n");
    expect(holdIncompleteMarkdownTail("Before\n1. **`ThreadFe", true)).toBe("Before\n");
    const stray = `A lone \` in ${"words ".repeat(20)}`;
    expect(holdIncompleteMarkdownTail(stray, true)).toBe(stray);
    const fenced = "```md\nSee `ThreadFe";
    expect(holdIncompleteMarkdownTail(fenced, true)).toBe(fenced);
  });

  it("returns finished text unchanged", () => {
    const text = "Before\n- \n| Step | Result |";

    expect(holdIncompleteMarkdownTail(text, false)).toBe(text);
  });
});
