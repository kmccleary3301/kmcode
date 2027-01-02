import { describe, expect, it } from "vite-plus/test";

import { galleryRatios, layoutGallery, type GalleryBox } from "./mediaGalleryLayout";

describe("layoutGallery", () => {
  const desks = Array.from({ length: 30 }, () => 1.6);
  const mixed = desks.map((_, index) => [1.6, 0.46, 1, 1.78, 0.7, 8][index % 6]!);
  const rowTops = (boxes: ReadonlyArray<GalleryBox>) => [...new Set(boxes.map(({ top }) => top))];

  it("moves only the last rows as images join, but for a few times it lowers them all", () => {
    for (const ratios of [desks, mixed]) {
      for (const width of [320, 736]) {
        let moves = 0;
        for (let count = 1; count < ratios.length; count += 1) {
          const before = layoutGallery(width, ratios.slice(0, count)).boxes;
          const { boxes } = layoutGallery(width, ratios.slice(0, count + 1));
          const settled = rowTops(before).slice(0, -3);
          const moved = before.some(
            (box, index) =>
              settled.includes(box.top) &&
              (box.top !== boxes[index]!.top || box.left !== boxes[index]!.left),
          );
          if (moved) moves += 1;
        }
        expect(moves).toBeLessThanOrEqual(4);
      }
    }
  });

  it("leaves no image alone at the end of more rows", () => {
    for (const ratio of [0.46, 0.77, 1, 1.6]) {
      for (let count = 2; count <= 20; count += 1) {
        const ratios = Array.from({ length: count }, () => ratio);
        const { boxes } = layoutGallery(736, ratios);
        const last = boxes.at(-1)!;
        if (rowTops(boxes).length > 1) expect(last.left + last.width).toBe(736);
      }
    }
  });

  it("keeps images apart and inside the gallery", () => {
    for (const width of [60, 320, 736, 1200]) {
      const { boxes, height } = layoutGallery(width, mixed);
      for (const [index, a] of boxes.entries()) {
        expect(a.width).toBeGreaterThan(0);
        expect(a.left + a.width).toBeLessThanOrEqual(width);
        expect(a.top + a.height).toBeLessThanOrEqual(height);
        const next = boxes[index + 1];
        if (next) expect(a.left + a.width < next.left || a.top + a.height < next.top).toBe(true);
      }
    }
  });

  it("stays a modest height whatever the images are", () => {
    for (const ratios of [[0.46], [0.1], [8], [1.6, 0.46, 1], desks]) {
      expect(layoutGallery(736, ratios).height).toBeLessThanOrEqual(400);
    }
    expect(layoutGallery(736, []).height).toBe(0);
  });
});

describe("galleryRatios", () => {
  it("lends an image that is still opening its neighbour's shape", () => {
    expect(galleryRatios([null, 0.5, null, 2, null])).toEqual([0.5, 0.5, 0.5, 2, 2]);
    expect(galleryRatios([null])).toEqual([1.6]);
  });
});
