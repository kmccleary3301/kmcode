export type PdfPageAppearance = "auto" | "original" | "dark";

export type PdfZoomMode = "fit-width" | "fit-page" | "custom";

export interface PdfPageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface PdfTextMatch {
  readonly pageNumber: number;
  readonly matchIndexInPage: number;
  readonly start: number;
  readonly end: number;
}

export interface PdfVisiblePage {
  readonly pageNumber: number;
  readonly top: number;
  readonly height: number;
}

export const PDF_MIN_ZOOM = 0.25;
export const PDF_MAX_ZOOM = 5;

export const PDF_ZOOM_PRESETS: ReadonlyArray<number> = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5];

const PDF_ZOOM_STEPS: ReadonlyArray<number> = [
  0.25, 0.333, 0.417, 0.5, 0.667, 0.75, 1, 1.25, 1.5, 1.667, 2, 2.5, 3, 4, 5,
];

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, value));
}

export function stepZoom(value: number, direction: "in" | "out"): number {
  const current = clampZoom(value);
  if (direction === "in") {
    return PDF_ZOOM_STEPS.find((zoom) => zoom > current) ?? PDF_MAX_ZOOM;
  }
  for (let index = PDF_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    const zoom = PDF_ZOOM_STEPS[index];
    if (zoom !== undefined && zoom < current) return zoom;
  }
  return PDF_MIN_ZOOM;
}

export function computeFitWidthScale(
  pageWidth: number,
  containerWidth: number,
  horizontalPadding = 48,
): number {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || !Number.isFinite(containerWidth)) return 1;
  const availableWidth = Math.max(0, containerWidth - Math.max(0, horizontalPadding));
  return clampZoom(availableWidth / pageWidth);
}

export function computeFitPageScale(
  page: PdfPageDimensions,
  container: PdfPageDimensions,
  horizontalPadding = 48,
  verticalPadding = 96,
): number {
  if (
    !Number.isFinite(page.width) ||
    !Number.isFinite(page.height) ||
    page.width <= 0 ||
    page.height <= 0
  ) {
    return 1;
  }
  const availableWidth = Math.max(0, container.width - Math.max(0, horizontalPadding));
  const availableHeight = Math.max(0, container.height - Math.max(0, verticalPadding));
  return clampZoom(Math.min(availableWidth / page.width, availableHeight / page.height));
}

export function resolveEffectiveScale(input: {
  readonly mode: PdfZoomMode;
  readonly customScale: number;
  readonly referencePage: PdfPageDimensions | null;
  readonly container: PdfPageDimensions;
  readonly rotation: number;
}): number {
  if (input.mode === "custom") return clampZoom(input.customScale);
  if (input.referencePage === null) return 1;

  const page = rotatedDimensions(input.referencePage, input.rotation);
  if (input.mode === "fit-width") {
    return computeFitWidthScale(page.width, input.container.width);
  }
  return computeFitPageScale(page, input.container);
}

export function resolvePdfDarkPages(
  appearance: PdfPageAppearance,
  appAppearance: "light" | "dark",
): boolean {
  if (appearance === "dark") return true;
  if (appearance === "original") return false;
  return appAppearance === "dark";
}

export function togglePdfDarkPages(
  appearance: PdfPageAppearance,
  appAppearance: "light" | "dark",
): PdfPageAppearance {
  if (appearance === "auto") return appAppearance === "dark" ? "original" : "dark";
  return "auto";
}

export function pdfSourceIdentity(src: string): string {
  try {
    const url = new URL(src);
    url.searchParams.delete("workspace-revision");
    url.hash = "";
    return url.href;
  } catch {
    return src;
  }
}

export function isSafePdfExternalUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

export function findPdfTextMatches(
  pageTexts: ReadonlyMap<number, string>,
  query: string,
): ReadonlyArray<PdfTextMatch> {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length === 0) return [];

  const escapedQuery = normalizedQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(escapedQuery, "giu");
  const matches: PdfTextMatch[] = [];
  const orderedPages = [...pageTexts].sort(([left], [right]) => left - right);

  for (const [pageNumber, text] of orderedPages) {
    matcher.lastIndex = 0;
    let matchIndexInPage = 0;
    for (const match of text.matchAll(matcher)) {
      const start = match.index ?? 0;
      matches.push({
        pageNumber,
        matchIndexInPage,
        start,
        end: start + match[0].length,
      });
      matchIndexInPage += 1;
    }
  }

  return matches;
}

export function stepSearchMatchIndex(
  currentIndex: number,
  matchCount: number,
  direction: "next" | "prev",
): number {
  if (!Number.isFinite(matchCount) || matchCount <= 0) return -1;
  const count = Math.floor(matchCount);
  if (count <= 0) return -1;
  if (!Number.isFinite(currentIndex) || currentIndex < 0) {
    return direction === "next" ? 0 : count - 1;
  }
  const current = Math.floor(currentIndex) % count;
  return direction === "next" ? (current + 1) % count : (current - 1 + count) % count;
}

export function clampPageNumber(pageNumber: number, pageCount: number): number {
  if (!Number.isFinite(pageNumber) || !Number.isFinite(pageCount) || pageCount < 1) return 1;
  const lastPage = Math.max(1, Math.floor(pageCount));
  return Math.min(lastPage, Math.max(1, Math.trunc(pageNumber)));
}

export function computeReadingProgress(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  const safeScrollTop = Number.isFinite(scrollTop) ? scrollTop : 0;
  const safeScrollHeight = Number.isFinite(scrollHeight) ? scrollHeight : 0;
  const safeClientHeight = Number.isFinite(clientHeight) ? clientHeight : 0;
  const maxScroll = Math.max(0, safeScrollHeight - safeClientHeight);
  if (maxScroll === 0) return 1;
  return Math.min(1, Math.max(0, safeScrollTop / maxScroll));
}

export function computeVisiblePageNumber(
  pages: ReadonlyArray<PdfVisiblePage>,
  scrollTop: number,
  viewportHeight: number,
): number {
  if (pages.length === 0) return 1;
  const safeScrollTop = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const safeViewportHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const viewportCenter = safeScrollTop + safeViewportHeight / 2;
  let nearestPage = pages[0];
  if (nearestPage === undefined) return 1;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const page of pages) {
    if (
      !Number.isFinite(page.pageNumber) ||
      !Number.isFinite(page.top) ||
      !Number.isFinite(page.height) ||
      page.height < 0
    ) {
      continue;
    }
    const pageEnd = page.top + page.height;
    if (viewportCenter >= page.top && viewportCenter <= pageEnd) return page.pageNumber;
    const distance =
      viewportCenter < page.top ? page.top - viewportCenter : viewportCenter - pageEnd;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestPage = page;
    }
  }

  return nearestPage.pageNumber;
}

export function normalizeRotation(rotation: number): 0 | 90 | 180 | 270 {
  if (!Number.isFinite(rotation)) return 0;
  const quarterTurns = ((Math.round(rotation / 90) % 4) + 4) % 4;
  switch (quarterTurns) {
    case 1:
      return 90;
    case 2:
      return 180;
    case 3:
      return 270;
    default:
      return 0;
  }
}

export function rotatedDimensions(
  dimensions: PdfPageDimensions,
  rotation: number,
): PdfPageDimensions {
  const normalizedRotation = normalizeRotation(rotation);
  if (normalizedRotation === 90 || normalizedRotation === 270) {
    return { width: dimensions.height, height: dimensions.width };
  }
  return dimensions;
}
