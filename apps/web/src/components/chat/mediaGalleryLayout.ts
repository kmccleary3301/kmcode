const GALLERY_GAP = 8;
export const GALLERY_TILE_CLASS_NAME =
  "@container absolute flex overflow-hidden rounded-lg bg-muted/60 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:outline after:-outline-offset-1 after:outline-black/10 dark:after:outline-white/10";
/** Past this the last tile counts the rest until it is opened. */
export const GALLERY_TILES = 30;
/** A gallery that would grow past this lowers its rows instead, down to the last of these. */
const GALLERY_HEIGHT = 400;
const ROW_HEIGHTS = [300, 220, 160, 116, 84];
/** A strip or a full-page capture is cropped past these, so it cannot take the gallery over. */
const LEAST_RATIO = 0.42;
export const MOST_RATIO = 3.2;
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

/** Fills rows from the left. The image that overflows a row closes it, and the row shrinks to fit. */
function place(width: number, ratios: ReadonlyArray<number>, rowHeight: number) {
  const boxes: GalleryBox[] = [];
  let row: number[] = [];
  let ratioSum = 0;
  let top = 0;
  let openHeight = rowHeight;
  // The tallest it has been on the way here. Judging by that keeps rows from ever growing back.
  let reached = 0;
  const placeRow = (height: number, full: boolean) => {
    let left = 0;
    for (const [index, ratio] of row.entries()) {
      const tileWidth =
        full && index === row.length - 1 ? width - left : Math.round(ratio * height);
      boxes.push({ left, top, width: tileWidth, height });
      left += tileWidth + GALLERY_GAP;
    }
  };
  for (const value of ratios) {
    const ratio = Math.min(MOST_RATIO, Math.max(LEAST_RATIO, value));
    row.push(ratio);
    ratioSum += ratio;
    const room = width - GALLERY_GAP * (row.length - 1);
    if (ratioSum * rowHeight < room) {
      reached = Math.max(reached, top + openHeight);
      continue;
    }
    const height = Math.max(1, Math.floor(room / ratioSum));
    placeRow(height, true);
    reached = Math.max(reached, top + height);
    top += height + GALLERY_GAP;
    // A short last row matches the one above it.
    openHeight = Math.min(rowHeight, height);
    row = [];
    ratioSum = 0;
  }
  placeRow(openHeight, false);
  const last = boxes.at(-1);
  return { boxes, height: last ? last.top + last.height : 0, reached };
}

/**
 * Rows of equal height. An image that joins leaves every full row where it is, until the gallery
 * would be too tall and all rows get lower.
 */
export function layoutGallery(width: number, ratios: ReadonlyArray<number>) {
  let layout = place(width, ratios, ROW_HEIGHTS[0]!);
  for (const rowHeight of ROW_HEIGHTS.slice(1)) {
    if (layout.reached <= GALLERY_HEIGHT) break;
    layout = place(width, ratios, rowHeight);
  }
  return layout;
}
