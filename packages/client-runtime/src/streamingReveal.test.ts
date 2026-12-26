import { describe, expect, it } from "vite-plus/test";

import {
  createStreamingRevealController,
  holdIncompleteMarkdownTail,
  revealGraphemeCatchUp,
  revealGraphemePrefix,
} from "./streamingReveal.ts";

describe("streaming reveal", () => {
  it("reveals Unicode graphemes without splitting an emoji or combining mark", () => {
    const text = "A👩‍💻e\u0301";

    expect(revealGraphemePrefix(text, 1)).toBe("A");
    expect(revealGraphemePrefix(text, 2)).toBe("A👩‍💻");
    expect(revealGraphemePrefix(text, 3)).toBe(text);
  });

  it("catches up at a bounded grapheme rate", () => {
    expect(revealGraphemeCatchUp(0)).toBe(3);
    expect(revealGraphemeCatchUp(24)).toBe(3);
    expect(revealGraphemeCatchUp(25)).toBe(4);
  });

  it("reconciles authoritative replacements instead of appending deltas", () => {
    const controller = createStreamingRevealController();

    controller.updateTarget("alpha");
    expect(controller.tick()).toEqual({ text: "alp", complete: false });

    expect(controller.updateTarget("alX")).toEqual({ text: "al", complete: false });
    expect(controller.tick()).toEqual({ text: "alX", complete: true });
  });

  it("resets cleanly between identities and ignores a cancelled tick", () => {
    const controller = createStreamingRevealController();

    controller.updateTarget("first response");
    controller.tick();
    controller.cancel();
    expect(controller.tick().text).toBe("fir");

    controller.reset();
    expect(controller.updateTarget("second response")).toEqual({ text: "", complete: false });
    expect(controller.complete()).toEqual({ text: "second response", complete: true });
  });

  it("reconciles a same-length authoritative replacement at completion", () => {
    const controller = createStreamingRevealController();
    controller.complete("old");
    expect(controller.complete("new")).toEqual({ text: "new", complete: true });
  });

  it("resegments a trailing grapheme when its combining sequence grows", () => {
    const controller = createStreamingRevealController();
    controller.complete("A👩");
    expect(controller.updateTarget("A👩‍💻")).toEqual({ text: "A", complete: false });
    expect(controller.tick().text).toBe("A👩‍💻");
    controller.complete("e");
    expect(controller.updateTarget("e\u0301").text).toBe("");
    expect(controller.tick().text).toBe("e\u0301");
  });

  it("reveals Prepend characters with the following grapheme", () => {
    expect(revealGraphemePrefix("\u0600A", 1)).toBe("\u0600A");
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
    ["- https://example.com/docs/layout for it", "- https://example.com/docs/layout"],
    ["| A | B |\n| --- | --- |\n| 1 | 2 |\n\nAfter", "| A | B |\n| --- | --- |\n| 1 | 2 |"],
    ["**Cause:** it measures", "**C"],
    ["- ~200 ms to 300 ms", "- ~"],
    ["- 2 * 3 * 4", "- 2"],
    ["- _chat.tsx moved", "- _"],
  ])("types %j up to %j first", (text, shown) => {
    const controller = createStreamingRevealController();
    controller.updateTarget(text);
    expect(controller.tick().text).toBe(shown);
  });

  it("draws a link or a code span whole, without waiting for what is not shown", () => {
    const link = "[Row.tsx:42](/Users/someone/a/long/way/down/src/list/Row.tsx:42)";
    for (const name of [link, `!${link}`, "`src/list/ThreadFeed.tsx`", "[a](/b/(group)/c.tsx)"]) {
      const controller = createStreamingRevealController();
      controller.updateTarget(`- ${name} keeps the height.`);
      expect(controller.tick().text).toBe(`- ${name}`);
      expect(controller.tick().text.length).toBeLessThan(name.length + 8);
    }
    const code = "```ts\nconst a = `${b}/${c}/${d}`;";
    const controller = createStreamingRevealController();
    controller.updateTarget(code);
    while (!controller.snapshot.complete) {
      const before = controller.snapshot.text.length;
      expect(controller.tick().text.length - before).toBeLessThanOrEqual(
        revealGraphemeCatchUp(code.length),
      );
    }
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
