import { describe, expect, it } from "vite-plus/test";

import { galleryRatios, layoutGallery, type GalleryBox } from "./mediaGalleryLayout";

describe("layoutGallery", () => {
  const desks = Array.from({ length: 30 }, () => 1.6);
  const mixed = desks.map((_, index) => [1.6, 0.46, 1, 1.78, 0.7, 8][index % 6]!);
  const fullRows = (boxes: ReadonlyArray<GalleryBox>, width: number) =>
    boxes.filter(({ top }) =>
      boxes.some((box) => box.top === top && box.left + box.width === width),
    );

  it("leaves full rows where they are as images join, but for a few times it lowers them all", () => {
    for (const ratios of [desks, mixed]) {
      for (const width of [320, 736]) {
        let moves = 0;
        for (let count = 1; count < ratios.length; count += 1) {
          const before = fullRows(layoutGallery(width, ratios.slice(0, count)).boxes, width);
          const { boxes } = layoutGallery(width, ratios.slice(0, count + 1));
          if (before.some((box, index) => box.top !== boxes[index]!.top)) {
            moves += 1;
          } else if (before.some((box, index) => box.left !== boxes[index]!.left)) {
            moves += 1;
          }
        }
        expect(moves).toBeLessThanOrEqual(4);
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
