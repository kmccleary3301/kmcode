import { expect, it } from "vite-plus/test";
import { deriveThreadWorkLogSizing } from "../../lib/layout";
import { foldFillsViewport, resolveThreadFeedFixedItemSize } from "./thread-feed-item-size";

it("leaves newly visible steps readable when a long turn displaces the whole answer", () => {
  const before = new Map([
    ["prompt", -56],
    ["time", 0],
    ["answer", 44],
  ]);
  const rows = [
    { id: "prompt" },
    { id: "time" },
    { id: "a" },
    { id: "b" },
    { id: "c" },
    { id: "answer" },
  ];
  expect(foldFillsViewport(rows, 1, before, 96, 32)).toBe(true);
  expect(foldFillsViewport(rows, 1, before, 97, 32)).toBe(false);
  expect(foldFillsViewport(rows.slice(0, 3), 1, before, 96, 32)).toBe(false);
  expect(foldFillsViewport(rows, 1, before, 0, 32)).toBe(false);
});

it("uses 32 dp for individual steps and measures large text without fixing a row height", () => {
  const size = (fontScale: number) =>
    deriveThreadWorkLogSizing({ baseFontSize: 16, fontScale, minimal: true });
  expect(size(1)).toMatchObject({ estimatedRowHeight: 32, fixedRowHeight: 32 });
  expect(size(1.3)).toMatchObject({ large: true, fixedRowHeight: undefined });
  expect(size(2)).toMatchObject({ stack: true, fixedRowHeight: undefined });
  // A group of steps is one line among the steps.
  expect(resolveThreadFeedFixedItemSize("work-toggle", true)).toBe(size(1).fixedRowHeight);
  expect(resolveThreadFeedFixedItemSize("run-fold", true)).toBe(44);
  expect(resolveThreadFeedFixedItemSize("work-toggle")).toBe(38);
});
