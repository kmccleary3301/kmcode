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

  it("holds a code span until it closes, and lets a stray backtick through", () => {
    expect(holdIncompleteMarkdownTail("See `ThreadFe", true)).toBe("See ");
    expect(holdIncompleteMarkdownTail("See `ThreadFeed.tsx` first", true)).toBe(
      "See `ThreadFeed.tsx` first",
    );
    expect(holdIncompleteMarkdownTail("See ``a `b", true)).toBe("See ");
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
