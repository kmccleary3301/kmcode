import { describe, expect, it } from "vite-plus/test";

import {
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  clampPageNumber,
  clampZoom,
  computeFitPageScale,
  computeFitWidthScale,
  computeReadingProgress,
  computeVisiblePageNumber,
  findPdfTextMatches,
  isSafePdfExternalUrl,
  normalizeRotation,
  pdfSourceIdentity,
  resolveEffectiveScale,
  resolvePdfDarkPages,
  rotatedDimensions,
  stepSearchMatchIndex,
  stepZoom,
  togglePdfDarkPages,
} from "./pdfViewerState";

describe("pdfViewerState", () => {
  it("clamps and steps zoom through presets cleanly", () => {
    expect(clampZoom(0.1)).toBe(PDF_MIN_ZOOM);
    expect(clampZoom(10)).toBe(PDF_MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);

    expect(stepZoom(1, "in")).toBe(1.25);
    expect(stepZoom(1.25, "in")).toBe(1.5);
    expect(stepZoom(1, "out")).toBe(0.75);
    expect(stepZoom(0.5, "out")).toBeCloseTo(0.417, 2);
  });

  it("computes fit-width and fit-page scales respecting rotation", () => {
    const letter = { width: 612, height: 792 };
    expect(computeFitWidthScale(letter.width, 660, 48)).toBe(1);
    expect(computeFitPageScale(letter, { width: 800, height: 888 }, 48, 96)).toBe(1);

    expect(rotatedDimensions(letter, 90)).toEqual({ width: 792, height: 612 });
    expect(rotatedDimensions(letter, 180)).toEqual(letter);
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);

    const rotatedScale = resolveEffectiveScale({
      mode: "fit-width",
      customScale: 1,
      referencePage: letter,
      container: { width: 840, height: 900 },
      rotation: 90,
    });
    expect(rotatedScale).toBe(1);
  });

  it("follows app dark mode by default and toggles cleanly between dark ink and original paper", () => {
    expect(resolvePdfDarkPages("auto", "dark")).toBe(true);
    expect(resolvePdfDarkPages("auto", "light")).toBe(false);
    expect(resolvePdfDarkPages("original", "dark")).toBe(false);
    expect(resolvePdfDarkPages("dark", "light")).toBe(true);

    // In dark mode: auto (dark) -> original -> auto (dark)
    expect(togglePdfDarkPages("auto", "dark")).toBe("original");
    expect(togglePdfDarkPages("original", "dark")).toBe("auto");

    // In light mode: auto (light) -> dark -> auto (light)
    expect(togglePdfDarkPages("auto", "light")).toBe("dark");
    expect(togglePdfDarkPages("dark", "light")).toBe("auto");
  });

  it("preserves document identity across workspace-revision query updates", () => {
    const rev1 = "https://env.test/assets/file?token=abc&workspace-revision=1";
    const rev2 = "https://env.test/assets/file?token=abc&workspace-revision=2#page=3";
    const other = "https://env.test/assets/other?token=abc&workspace-revision=1";

    expect(pdfSourceIdentity(rev1)).toBe(pdfSourceIdentity(rev2));
    expect(pdfSourceIdentity(rev1)).not.toBe(pdfSourceIdentity(other));
  });

  it("allows only safe external link protocols", () => {
    expect(isSafePdfExternalUrl("https://example.com/paper")).toBe(true);
    expect(isSafePdfExternalUrl("http://localhost:3000/docs")).toBe(true);
    expect(isSafePdfExternalUrl("mailto:author@example.com")).toBe(true);
    expect(isSafePdfExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafePdfExternalUrl("file:///etc/passwd")).toBe(false);
  });

  it("finds case-insensitive text matches across pages and wraps match stepping", () => {
    const texts = new Map<number, string>([
      [2, "Transformer attention and Attention heads"],
      [1, "Abstract on ATTENTION mechanisms"],
    ]);
    const matches = findPdfTextMatches(texts, "attention");
    expect(matches).toEqual([
      { pageNumber: 1, matchIndexInPage: 0, start: 12, end: 21 },
      { pageNumber: 2, matchIndexInPage: 0, start: 12, end: 21 },
      { pageNumber: 2, matchIndexInPage: 1, start: 26, end: 35 },
    ]);

    expect(stepSearchMatchIndex(0, 3, "next")).toBe(1);
    expect(stepSearchMatchIndex(2, 3, "next")).toBe(0);
    expect(stepSearchMatchIndex(0, 3, "prev")).toBe(2);
    expect(stepSearchMatchIndex(0, 0, "next")).toBe(-1);
  });

  it("tracks visible page, clamped page numbers, and reading progress", () => {
    expect(clampPageNumber(0, 10)).toBe(1);
    expect(clampPageNumber(99, 10)).toBe(10);
    expect(computeReadingProgress(500, 1500, 500)).toBe(0.5);
    expect(computeReadingProgress(0, 400, 600)).toBe(1);

    const pages = [
      { pageNumber: 1, top: 24, height: 800 },
      { pageNumber: 2, top: 844, height: 800 },
      { pageNumber: 3, top: 1664, height: 800 },
    ];
    expect(computeVisiblePageNumber(pages, 0, 700)).toBe(1);
    expect(computeVisiblePageNumber(pages, 900, 700)).toBe(2);
    expect(computeVisiblePageNumber(pages, 1600, 700)).toBe(3);
  });
});
