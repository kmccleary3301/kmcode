import { describe, expect, it } from "vite-plus/test";

import { readSearchQueryHistory, rememberSearchQuery } from "./searchQueryHistory.ts";

describe("searchQueryHistory", () => {
  it("deduplicates, trims, moves repeats to the front, and caps at 10 entries", () => {
    let history: ReadonlyArray<string> = [];
    for (let i = 1; i <= 12; i++) {
      history = rememberSearchQuery(history, `  query-${i}  `);
    }
    expect(history).toHaveLength(10);
    expect(history[0]).toBe("query-12");
    expect(history[9]).toBe("query-3");

    const promoted = rememberSearchQuery(history, "query-5");
    expect(promoted[0]).toBe("query-5");
    expect(promoted).toHaveLength(10);
    expect(rememberSearchQuery(promoted, "   ")).toBe(promoted);
  });

  it("sanitizes unknown persisted values into unique trimmed strings capped at 10", () => {
    expect(readSearchQueryHistory(null)).toEqual([]);
    expect(readSearchQueryHistory("not-an-array")).toEqual([]);
    expect(
      readSearchQueryHistory([
        "  alpha  ",
        42,
        "",
        "   ",
        "alpha",
        "beta",
        null,
        ...Array.from({ length: 12 }, (_, i) => `item-${i}`),
      ]),
    ).toEqual([
      "alpha",
      "beta",
      "item-0",
      "item-1",
      "item-2",
      "item-3",
      "item-4",
      "item-5",
      "item-6",
      "item-7",
    ]);
  });
});
