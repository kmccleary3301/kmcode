const GALLERY_GAP = 8;
export const GALLERY_TILE_CLASS_NAME =
  "@container absolute flex overflow-hidden rounded-lg bg-muted/60 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:outline after:-outline-offset-1 after:outline-black/10 dark:after:outline-white/10";
/** Past this the last tile counts the rest until it is opened. */
export const GALLERY_TILES = 30;
/** A gallery that would grow past this lowers its rows instead, down to the last of these. */
const GALLERY_HEIGHT = 400;
const ROW_HEIGHTS = [300, 220, 160, 116, 84];
/** How many rows at the end may change places so that it ends flush. */
const TIDY_ROWS = 3;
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

/** An image whose size is not known yet borrows its neighbour's: agents open like with like. */
export function galleryRatios(known: ReadonlyArray<number | null>): number[] {
  let last = known.find((ratio) => ratio !== null) ?? UNKNOWN_RATIO;
  return known.map((ratio) => (last = ratio ?? last));
}

interface GalleryRow {
  readonly ratios: ReadonlyArray<number>;
  readonly height: number;
  readonly full: boolean;
}

function fullRow(width: number, ratios: ReadonlyArray<number>): GalleryRow {
  const sum = ratios.reduce((total, ratio) => total + ratio, 0);
  const room = width - GALLERY_GAP * (ratios.length - 1);
  return { ratios, height: Math.max(1, Math.floor(room / sum)), full: true };
}

/** Fills rows from the left. The image that overflows a row closes it, and the row shrinks to fit. */
function fillRows(width: number, ratios: ReadonlyArray<number>, rowHeight: number) {
  const rows: GalleryRow[] = [];
  let open: number[] = [];
  let top = 0;
  // The tallest it has been on the way here. Judging by that keeps rows from ever growing back.
  let reached = 0;
  for (const value of ratios) {
    open.push(Math.min(MOST_RATIO, Math.max(LEAST_RATIO, value)));
    const row = fullRow(width, open);
    reached = Math.max(reached, top + Math.min(rowHeight, row.height));
    if (row.height > rowHeight) continue;
    rows.push(row);
    top += row.height + GALLERY_GAP;
    open = [];
  }
  if (open.length > 0) rows.push({ ratios: open, height: rowHeight, full: false });
  return { rows, reached };
}

/**
 * Shares the images of the last rows out again so that their heights are close and the gallery ends
 * flush. Only a few images that cannot fill the width keep an open end.
 */
function tidyEnd(width: number, rows: ReadonlyArray<GalleryRow>, rowHeight: number) {
  const kept = rows.slice(0, -TIDY_ROWS);
  const ratios = rows.slice(-TIDY_ROWS).flatMap((row) => row.ratios);
  let best = rows;
  let leastUneven = Infinity;
  const share = (placed: ReadonlyArray<GalleryRow>, from: number, top: number, uneven: number) => {
    if (from === ratios.length) {
      if (uneven < leastUneven) [best, leastUneven] = [[...kept, ...placed], uneven];
      return;
    }
    if (placed.length === TIDY_ROWS) return;
    for (let to = from + 1; to <= ratios.length; to += 1) {
      const row = fullRow(width, ratios.slice(from, to));
      if (row.height > ROW_HEIGHTS[0]! || top + row.height > GALLERY_HEIGHT) continue;
      const off = Math.log(row.height / rowHeight) ** 2;
      share([...placed, row], to, top + row.height + GALLERY_GAP, uneven + off);
    }
  };
  share(
    [],
    0,
    kept.reduce((top, row) => top + row.height + GALLERY_GAP, 0),
    0,
  );
  return best;
}

/**
 * Rows that fill the width. An image that joins leaves all but the last few where they are, until
 * the gallery would be too tall and all rows get lower.
 */
export function layoutGallery(width: number, ratios: ReadonlyArray<number>) {
  let rowHeight = ROW_HEIGHTS[0]!;
  let filled = fillRows(width, ratios, rowHeight);
  for (const lower of ROW_HEIGHTS.slice(1)) {
    if (filled.reached <= GALLERY_HEIGHT) break;
    rowHeight = lower;
    filled = fillRows(width, ratios, rowHeight);
  }
  const boxes: GalleryBox[] = [];
  let top = 0;
  for (const { ratios: row, height, full } of tidyEnd(width, filled.rows, rowHeight)) {
    let left = 0;
    for (const [index, ratio] of row.entries()) {
      const tileWidth =
        full && index === row.length - 1 ? width - left : Math.round(ratio * height);
      boxes.push({ left, top, width: tileWidth, height });
      left += tileWidth + GALLERY_GAP;
    }
    top += height + GALLERY_GAP;
  }
  return { boxes, height: Math.max(0, top - GALLERY_GAP) };
}
