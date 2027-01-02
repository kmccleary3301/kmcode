import { describe, expect, it } from "vite-plus/test";

import { galleryRatios, layoutGallery, openedFiles, openedMediaNames } from "./mediaGallery.ts";

describe("layoutGallery", () => {
  const desks = Array.from({ length: 30 }, () => 1.6);
  const mixed = desks.map((_, index) => [1.6, 0.46, 1, 1.78, 0.7, 8][index % 6]!);

  it("never gets lower and leaves full rows alone as images join", () => {
    for (const ratios of [desks, mixed, desks.map(() => 0.46), desks.map(() => 1.3)]) {
      for (const width of [320, 736]) {
        for (let count = 1; count < ratios.length; count += 1) {
          const before = layoutGallery(width, ratios.slice(0, count));
          const after = layoutGallery(width, ratios.slice(0, count + 1));
          expect(after.height).toBeGreaterThanOrEqual(before.height);
          const lastRow = before.boxes.at(-1)!.top;
          const full = before.boxes.filter(({ top }) => top < lastRow);
          expect(after.boxes.slice(0, full.length)).toEqual(full);
        }
      }
    }
  });

  it("moves no image at all while they share a shape", () => {
    for (const ratio of [0.46, 0.75, 1, 1.3, 16 / 9, 2.4]) {
      for (const width of [320, 736]) {
        const { boxes } = layoutGallery(width, Array(30).fill(ratio));
        for (let count = 1; count < 30; count += 1) {
          for (const [index, box] of layoutGallery(width, Array(count).fill(ratio)).boxes.entries())
            for (const key of ["left", "top", "width", "height"] as const)
              expect(Math.abs(box[key] - boxes[index]![key])).toBeLessThanOrEqual(2);
        }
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

  it("shows one image large, and many without running on", () => {
    for (const ratio of [0.1, 0.46, 1.6, 8]) {
      expect(layoutGallery(736, [ratio]).height).toBeLessThanOrEqual(300);
    }
    expect(layoutGallery(320, [16 / 9]).boxes[0]!.width).toBe(320);
    for (const ratios of [desks, mixed]) {
      expect(layoutGallery(736, ratios).height).toBeLessThanOrEqual(800);
    }
    expect(layoutGallery(736, []).height).toBe(0);
  });

  it("keeps images of many files big enough to tap in a narrow place", () => {
    for (const ratios of [
      desks,
      [1.55, 0.7, 1, 2.4].flatMap((ratio) => [ratio, 1.55, 0.7, 1, 2.4, 1]),
    ]) {
      for (let count = 1; count <= ratios.length; count += 1) {
        const { boxes } = layoutGallery(360, ratios.slice(0, count));
        expect(Math.min(...boxes.map(({ height }) => height))).toBeGreaterThan(44);
      }
    }
  });
});

it("holds files back behind one that is still opening", () => {
  const [a, b, c] = [{ pending: false }, { pending: true }, { pending: false }];
  expect(openedFiles([a!, b!, c!])).toEqual([a]);
  expect(openedFiles([b!])).toEqual([]);
  expect(openedFiles([a!, c!])).toEqual([a, c]);
});

describe("galleryRatios", () => {
  it("lends an image that is still opening its neighbour's shape", () => {
    expect(galleryRatios([null, 0.5, null, 2, null])).toEqual([0.5, 0.5, 0.5, 2, 2]);
    expect(galleryRatios([null])).toEqual([1.6]);
  });
});

it("names a few images and counts the rest", () => {
  const names = (...files: string[]) => openedMediaNames(files.map((path) => ({ path })));
  expect(names("/a/1.png", "/a/2.png", "~/b/3.png", "/a/4.png")).toBe("1.png, 2.png, 3.png, 4.png");
  expect(names("/a/1.png", "/a/2.png", "/a/3.png", "/a/4.png", "/a/5.png")).toBeNull();
  // The same name twice says nothing about which is which.
  expect(names("/before/home.png", "/after/home.png")).toBeNull();
  expect(names("/a/native-omp-01a2a9db-a3fb-73cb-settings-light.png", "/a/2.png")).toBe(
    "native-omp-01…-light.png, 2.png",
  );
  expect(
    names(
      "/a/settings-panel-wide-light-1.png",
      "/a/settings-panel-wide-light-2.png",
      "/a/settings-panel-wide-light-3.png",
    ),
  ).toBeNull();
  expect(names(`/a/${"🎞️".repeat(40)}.png`)).toMatch(/^[^\uFFFD]+….+\.png$/u);
});
