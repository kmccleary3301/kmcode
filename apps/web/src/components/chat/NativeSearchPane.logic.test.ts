import { expect, it } from "vite-plus/test";

import { readSearchText } from "./NativeSearchPane.logic";

it("reads a plain list of numbered sources", () => {
  const read = readSearchText(
    [
      "[1] Pad 2 readies for launch - NASASpaceFlight.com (7mo ago)",
      "    https://www.nasaspaceflight.com/2026/05/pad-2",
      "    **Flame Trench**",
      "",
      "Pad 2 is new. See [2] for more.",
      "[2] https://example.org/a_(b)",
      "    A page without a title.",
    ].join("\n"),
  );

  expect(read).toMatchObject({
    sources: [
      {
        title: "Pad 2 readies for launch - NASASpaceFlight.com",
        domain: "nasaspaceflight.com",
        ageText: "7mo ago",
        snippet: "**Flame Trench**\n\nPad 2 is new. See [2] for more.",
      },
      { title: "https://example.org/a_(b)", url: "https://example.org/a_(b)" },
    ],
  });
  expect(read).not.toHaveProperty("answer");
});

it("keeps the notes, the answer and its sources apart", () => {
  expect(
    readSearchText(
      [
        "Note: answered by OpenAI after Parallel failed",
        "**Yes.** It is supported.",
        "",
        "## Sources",
        "1 source",
        "[1] ROCm docs",
        "    https://rocm.docs.amd.com/verl",
      ].join("\n"),
    ),
  ).toMatchObject({
    notes: ["answered by OpenAI after Parallel failed"],
    answer: "**Yes.** It is supported.",
    sources: [{ title: "ROCm docs", url: "https://rocm.docs.amd.com/verl" }],
  });
});

it.each(["5 results", "", "[1] is a citation in prose", "No results matched the query."])(
  "leaves %j as text",
  (text) => {
    expect(readSearchText(text)).toBeNull();
  },
);
