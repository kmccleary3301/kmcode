import { fileDisplayName } from "./path.ts";

const GALLERY_GAP = 8;
/** Past this the last tile counts the rest until it is opened. */
export const GALLERY_TILES = 30;
/** How tall rows aim to be: a good look at the first images, then enough to tell many apart. */
const FIRST_ROW = 240;
const NEXT_ROW = 110;
const LATE_ROW = 60;
const LATE_FROM = 300;
/** The narrowest tile that is still easy to tap. */
const LEAST_WIDTH = 44;
/** How far a row may grow or shrink to end flush. Past this it keeps an open end. */
const FLUSH = 1.35;
/** Only a full-page capture or a one-line strip is past these, and it is cropped to fit. */
const LEAST_RATIO = 0.42;
const MOST_RATIO = 10;
const UNKNOWN_RATIO = 1.6;

export interface GalleryBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The files a gallery can show: one still opening holds back those after it, or they would move. */
export function openedFiles<File extends { readonly pending: boolean }>(
  files: ReadonlyArray<File>,
): ReadonlyArray<File> {
  const opening = files.findIndex(({ pending }) => pending);
  return opening === -1 ? files : files.slice(0, opening);
}

/** An image whose size is not known yet borrows its neighbour's: agents open like with like. */
export function galleryRatios(known: ReadonlyArray<number | null>): number[] {
  let last = known.find((ratio) => ratio !== null) ?? UNKNOWN_RATIO;
  return known.map((ratio) => (last = ratio ?? last));
}

/** The height at which images like this one fill the row, nearest to what the row aims for. */
function rowHeight(width: number, ratio: number, target: number) {
  let taller = Infinity;
  for (let count = 1; ; count += 1) {
    // A hair less, so that rounding never leaves out the last image a row was made for.
    const height = (0.999 * (width - GALLERY_GAP * (count - 1))) / (count * ratio);
    if (height <= target)
      return height * ratio >= LEAST_WIDTH && target / height < taller / target ? height : taller;
    taller = height;
  }
}

/**
 * Rows from the top down, decided by the images so far and never by the ones to come. An image that
 * joins leaves the full rows as they are, and the gallery never gets lower.
 */
export function layoutGallery(width: number, ratios: ReadonlyArray<number>) {
  const boxes: GalleryBox[] = [];
  let top = 0;
  let height = 0;
  let row: number[] = [];
  let rowHigh = 0;
  const flushHeight = (some: ReadonlyArray<number>) =>
    (width - GALLERY_GAP * (some.length - 1)) / some.reduce((sum, ratio) => sum + ratio, 0);
  const endRow = (high: number, flush: boolean) => {
    const tall = Math.max(1, Math.round(high));
    // Edges are rounded and not widths, or the last tiles of a long row would drift.
    let start = 0;
    for (const [index, ratio] of row.entries()) {
      const left = Math.round(start);
      const last = flush && index === row.length - 1;
      const right = last ? width : Math.min(width, Math.round(start + ratio * high));
      boxes.push({ left, top, width: right - left, height: tall });
      start += ratio * high + GALLERY_GAP;
    }
    top += tall + GALLERY_GAP;
    row = [];
  };
  for (const value of ratios) {
    const ratio = Math.min(MOST_RATIO, Math.max(LEAST_RATIO, value));
    if (row.length > 0) {
      const joined = [...row, Math.max(ratio, LEAST_WIDTH / rowHigh)];
      const without = flushHeight(row);
      const withIt = flushHeight(joined);
      if (withIt >= rowHigh || (without > rowHigh * FLUSH && withIt * FLUSH >= rowHigh)) {
        row = joined;
      } else {
        const flush = without <= rowHigh * FLUSH;
        endRow(flush ? without : rowHigh, flush);
      }
    }
    if (row.length === 0) {
      const target = top === 0 ? FIRST_ROW : top < LATE_FROM ? NEXT_ROW : LATE_ROW;
      rowHigh = rowHeight(width, ratio, Math.max(target, LEAST_WIDTH / ratio));
      row = [ratio];
    }
    height = Math.max(height, top + Math.round(rowHigh));
    // Not even the narrowest image fits any more, so the row ends flush and waits for none.
    if (flushHeight([...row, LEAST_WIDTH / rowHigh]) < rowHigh) {
      endRow(flushHeight(row), true);
      height = Math.max(height, top - GALLERY_GAP);
    }
  }
  if (row.length > 0) endRow(rowHigh, false);
  return { boxes, height: Math.max(height, top - GALLERY_GAP) };
}

const OPENED_MEDIA_NAMES = 4;
const OPENED_MEDIA_NAMES_LENGTH = 64;
const OPENED_MEDIA_NAME_LENGTH = 24;
const LONE_MEDIA_NAME_LENGTH = 48;

/** Cuts a long name in its middle: the start says what it is, the end tells it from its siblings. */
function shortenedFileName(name: string, length: number): string {
  const characters = Array.from(name);
  if (characters.length <= length) return name;
  const extension = /\.[a-z0-9]{1,5}$/iu.exec(name)?.[0] ?? "";
  const tail = Math.floor(length / 4);
  const end = characters.length - extension.length;
  return `${characters.slice(0, length - extension.length - tail - 1).join("")}…${characters
    .slice(end - tail, end)
    .join("")}${extension}`;
}

/** What a gallery calls its files: their names, or null when only a count reads well. */
export function openedMediaNames(
  media: ReadonlyArray<{ readonly path: string }>,
  longest = OPENED_MEDIA_NAMES_LENGTH,
): string | null {
  if (media.length > OPENED_MEDIA_NAMES) return null;
  const names = media.map(({ path }) =>
    shortenedFileName(
      fileDisplayName(path),
      media.length === 1 ? LONE_MEDIA_NAME_LENGTH : OPENED_MEDIA_NAME_LENGTH,
    ),
  );
  const list = names.join(", ");
  return new Set(names).size < names.length ||
    (names.length > 1 && Array.from(list).length > longest)
    ? null
    : list;
}
