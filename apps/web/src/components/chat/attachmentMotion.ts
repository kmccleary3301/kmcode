import { SEND_ADJUST_MS, SEND_TIMING } from "./rowGlide";
import {
  ADJUST_MS,
  DISCLOSURE_EASING,
  FEEDBACK_MS,
  MOVE_EASING,
  carryFrom,
  motionPreference,
} from "~/lib/motion";

const PART_MS = 90;
/** A picture no agent has yet, as in motion.css. */
const SENT_FILTER = "grayscale(1) brightness(0.72)";
/** Pictures that change rows and columns at once fade over instead of crossing. */
const REGROUP_MS = 160;

/**
 * Ref for a list of attachments. The one just removed fades where it was while the others close
 * the gap. The draft drops it at once, so a message sent mid-fade goes without it.
 */
export function attachRemovalMotion(list: HTMLElement | null) {
  if (!list) return;
  let before: ReadonlyMap<Element, DOMRect> | null = null;
  // Read at the click: typing and the composer's own growth move these without a word.
  const remember = () => {
    before = new Map(Array.from(list.children, (tile) => [tile, tile.getBoundingClientRect()]));
    window.setTimeout(() => {
      before = null;
    });
  };
  const removals = new MutationObserver(() => {
    const seen = before;
    before = null;
    const mode = motionPreference(list);
    if (!seen || !list.isConnected || mode === "off") return;
    if (mode === "full") {
      for (const tile of list.children) {
        const from = seen.get(tile);
        if (!from) continue;
        const to = tile.getBoundingClientRect();
        const x = from.left - to.left;
        const y = from.top - to.top;
        if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
        carryFrom(
          tile,
          { translate: `${x}px ${y}px` },
          { translate: "0px 0px" },
          { duration: ADJUST_MS, easing: DISCLOSURE_EASING },
        );
      }
    }
    const origin = list.getBoundingClientRect();
    for (const [tile, from] of seen) {
      if (tile.isConnected || !(tile instanceof HTMLElement)) continue;
      tile.inert = true;
      tile.setAttribute("aria-hidden", "true");
      Object.assign(tile.style, {
        position: "absolute",
        left: `${from.left - origin.left + list.scrollLeft}px`,
        top: `${from.top - origin.top + list.scrollTop}px`,
        width: `${from.width}px`,
        height: `${from.height}px`,
      });
      list.append(tile);
      const drop = () => tile.remove();
      tile
        .animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: FEEDBACK_MS,
          easing: DISCLOSURE_EASING,
          fill: "forwards",
        })
        .finished.then(drop, drop);
    }
  });
  list.addEventListener("click", remember, { capture: true });
  removals.observe(list, { childList: true });
  return () => {
    list.removeEventListener("click", remember, { capture: true });
    removals.disconnect();
  };
}

interface PromptImage {
  readonly node: HTMLDivElement;
  readonly bitmap: HTMLCanvasElement;
  source: DOMRect;
  readonly radius: number;
  readonly attachmentId: string | undefined;
  readonly index: number;
}

const inTransit = new Map<string, PromptImage[]>();

export function promptImageAspect(id: string, index: number) {
  const image = inTransit.get(id)?.find((photo) => photo.index === index)?.bitmap;
  return image ? image.width / image.height : undefined;
}

export function releasePromptImages(id: string, images: PromptImage[]) {
  if (inTransit.get(id) === images) inTransit.delete(id);
}

const HELD = "[data-prompt-image] canvas[data-held-picture]";

function decodedSize(image: HTMLImageElement | HTMLCanvasElement) {
  if (image.tagName === "CANVAS") return image;
  const { complete, naturalWidth, naturalHeight } = image as HTMLImageElement;
  return complete ? { width: naturalWidth, height: naturalHeight } : { width: 0, height: 0 };
}

/** Copy the decoded pixels once, before the editor revokes its object URL. In particular
 * cloning an img with a blob src can lose a race with the very commit clearing the draft. */
export function capturePromptImages(root: HTMLElement, id: string) {
  const nodes = root.querySelectorAll<HTMLImageElement | HTMLCanvasElement>(
    `[data-chat-composer-expanded-image] img, [data-chat-composer-resting-images] img, [data-prompt-image] img, ${HELD}`,
  );
  const photos: PromptImage[] = [];
  // A queued picture can still wait for its upload under the pixels the draft left there.
  const slots = new Set<Element>();
  const taken = new Set<Element>();
  for (const image of nodes) {
    if (image.closest("[inert]")) continue;
    const source = image.getBoundingClientRect();
    if (!source.width || !source.height || getComputedStyle(image).visibility === "hidden")
      continue;
    const slot = image.closest("[data-prompt-image]") ?? image;
    slots.add(slot);
    if (taken.has(slot)) continue;
    const { width, height } = decodedSize(image);
    if (!width) continue;
    taken.add(slot);
    const occurrence = [...slots].indexOf(slot);
    const bitmap = root.ownerDocument.createElement("canvas");
    const scale = Math.min(1, 1024 / Math.max(width, height));
    bitmap.width = Math.max(1, Math.round(width * scale));
    bitmap.height = Math.max(1, Math.round(height * scale));
    const context = bitmap.getContext("2d");
    if (!context) continue;
    context.drawImage(image, 0, 0, bitmap.width, bitmap.height);
    const owner = image.closest<HTMLElement>(
      "[data-prompt-image], [data-chat-composer-expanded-image], button",
    );
    const radius = (owner && parseFloat(getComputedStyle(owner).borderTopLeftRadius)) || 8;
    const node = root.ownerDocument.createElement("div");
    node.dataset.flightImage = String(occurrence);
    Object.assign(node.style, {
      position: "absolute",
      left: `${source.left}px`,
      top: `${source.top}px`,
      width: `${source.width}px`,
      height: `${source.height}px`,
      borderRadius: `${radius}px`,
      overflow: "hidden",
    });
    Object.assign(bitmap.style, { width: "100%", height: "100%", objectFit: "cover" });
    node.append(bitmap);
    photos.push({
      node,
      bitmap,
      source,
      radius,
      attachmentId: owner?.dataset.promptImage,
      index: occurrence,
    });
  }
  if (photos.length) inTransit.set(id, photos);
  return photos;
}

/** The card that held the pictures moved between the press and its departure. */
export function movedPromptImages(photos: PromptImage[], x: number, y: number) {
  for (const photo of photos) {
    const { left, top, width, height } = photo.source;
    photo.source = new DOMRect(left + x, top + y, width, height);
    photo.node.style.left = `${left + x}px`;
    photo.node.style.top = `${top + y}px`;
  }
}

function targets(photos: PromptImage[], destination: HTMLElement) {
  const slots = [...destination.querySelectorAll<HTMLElement>("[data-prompt-image]")];
  return photos.flatMap((photo) => {
    // An upload can change all resource IDs. The draft, queue and user message preserve
    // selection order, including two selections of the same file.
    const slot =
      (photo.attachmentId &&
        slots.find((node) => node.dataset.promptImage === photo.attachmentId)) ||
      slots[photo.index];
    if (!slot) return [];
    const image = slot.querySelector("img");
    const box =
      slot.dataset.imageFit === "contain"
        ? slot.getBoundingClientRect()
        : image?.getBoundingClientRect();
    return [{ photo, slot, image, box: box?.width ? box : slot.getBoundingClientRect() }];
  });
}

function pictureIn(bitmap: HTMLCanvasElement, box: DOMRect, radius: number, contain: boolean) {
  const { width, height } = bitmap;
  const scale = (contain ? Math.min : Math.max)(box.width / width, box.height / height);
  return {
    scale,
    width: Math.min(box.width, width * scale),
    height: Math.min(box.height, height * scale),
    radius,
  };
}

/** The crop is in the picture's own pixels, so scale and crop together only move the visible
 * edges evenly when each step works the crop out again. */
function reshape(
  bitmap: HTMLCanvasElement,
  start: ReturnType<typeof pictureIn>,
  end: ReturnType<typeof pictureIn>,
) {
  return Array.from({ length: 9 }, (_, step) => {
    const at = (key: keyof typeof start) => start[key] + ((end[key] - start[key]) * step) / 8;
    const scale = at("scale");
    const x = (bitmap.width - at("width") / scale) / 2;
    const y = (bitmap.height - at("height") / scale) / 2;
    return {
      transform: `scale(${scale})`,
      clipPath: `inset(${Math.max(0, y)}px ${Math.max(0, x)}px round ${at("radius") / scale}px)`,
    };
  });
}

const centre = (rect: DOMRect) => ({
  x: rect.left + rect.width / 2,
  y: rect.top + rect.height / 2,
});

/** Whether two of them share a row in `rows` and not in `others`. */
const splits = (rows: readonly number[], others: readonly number[]) =>
  rows.some((row, index) =>
    rows.some(
      (other, at) => Math.abs(row - other) < 2 && Math.abs(others[index]! - others[at]!) > 2,
    ),
  );

/** One uniform bitmap scale and a rounded mask. The crop changes without ever stretching
 * the picture. Its centre has the same two independent clocks as the words. A strip that
 * lands as several rows parts into those rows before its pictures cross columns. */
export function movePromptImages(
  photos: PromptImage[],
  destination: HTMLElement,
  layer: HTMLElement,
  straight: boolean,
) {
  let travel: Animation | undefined;
  const found = targets(photos, destination).filter(({ box }) => box.width && box.height);
  const paths = found.map(({ photo, box }) => ({ from: centre(photo.source), to: centre(box) }));
  const left = paths.map(({ from }) => from.y);
  const landed = paths.map(({ to }) => to.y);
  const regroups = splits(landed, left);
  const parts = !regroups && splits(left, landed);
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const across = mean(paths.map(({ from, to }) => from.x - to.x));
  const up = mean(paths.map(({ from, to }) => from.y - to.y));
  const lowest = Math.max(...landed);
  for (const [index, { photo, slot, image, box }] of found.entries()) {
    const { source, node, bitmap, radius } = photo;
    const style = getComputedStyle(slot);
    const contain =
      slot.dataset.imageFit === "contain" ||
      (image && getComputedStyle(image).objectFit === "contain");
    const toRadius = parseFloat(style.borderTopLeftRadius) || 0;
    const { width, height } = bitmap;
    const shapes = reshape(
      bitmap,
      pictureIn(bitmap, source, radius, false),
      pictureIn(bitmap, box, toRadius, !!contain),
    );
    const { from, to } = paths[index]!;
    const dx = parts || regroups ? across : from.x - to.x;
    const dy = regroups ? up : parts ? from.y - lowest : from.y - to.y;
    Object.assign(node.style, {
      left: `${box.left + box.width / 2}px`,
      top: `${box.top + box.height / 2}px`,
      width: "0px",
      height: "0px",
      overflow: "visible",
      borderRadius: "0",
    });
    Object.assign(bitmap.style, {
      position: "absolute",
      left: `${-width / 2}px`,
      top: `${-height / 2}px`,
      width: `${width}px`,
      height: `${height}px`,
      maxWidth: "none",
      maxHeight: "none",
    });
    layer.append(node);
    if (slot.closest('[data-sent="waiting"]'))
      node.animate([{ filter: "grayscale(0) brightness(1)" }, { filter: SENT_FILTER }], {
        ...SEND_TIMING,
        fill: "forwards",
      });
    node.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], {
      ...SEND_TIMING,
      duration: straight ? SEND_TIMING.duration : SEND_ADJUST_MS,
    });
    travel = node.animate([{ translate: `0px ${dy}px` }, { translate: "0px 0px" }], SEND_TIMING);
    if (!parts && !regroups) {
      bitmap.animate(shapes, { ...SEND_TIMING, fill: "both" });
      continue;
    }
    const cell = node.ownerDocument.createElement("div");
    cell.append(bitmap);
    node.append(cell);
    if (regroups) {
      const old = { translate: `${from.x - to.x - dx}px ${from.y - to.y - dy}px` };
      const place = { translate: "0px 0px" };
      cell.animate(
        [
          { ...old, opacity: 1, easing: "ease-out" },
          { ...old, opacity: 0, offset: 0.45 },
          { ...place, opacity: 0, offset: 0.45, easing: "ease-out" },
          { ...place, opacity: 1 },
        ],
        REGROUP_MS,
      );
      const [first, last] = [shapes[0]!, shapes.at(-1)!];
      bitmap.animate([first, { ...first, offset: 0.45 }, { ...last, offset: 0.45 }, last], {
        duration: REGROUP_MS,
        fill: "both",
      });
      continue;
    }
    cell.animate([{ translate: `0px ${lowest - to.y}px` }, { translate: "0px 0px" }], {
      duration: PART_MS,
      easing: MOVE_EASING,
    });
    const close = {
      delay: PART_MS,
      duration: SEND_TIMING.duration - PART_MS,
      easing: MOVE_EASING,
      fill: "both",
    } as const;
    cell.animate(
      [{ transform: `translateX(${from.x - to.x - across}px)` }, { transform: "none" }],
      close,
    );
    bitmap.animate(shapes, close);
  }
  return travel;
}

/** Keep a pending replacement covered by its own decoded source in document coordinates.
 * This also covers a keyboard transfer which never had a travelling layer. */
export function handOffImages(photos: PromptImage[], destination: HTMLElement) {
  for (const { photo, slot } of targets(photos, destination)) {
    const bitmap = photo.bitmap;
    // Detached elements report no animations. Reattach before cancelling the
    // filled crop and scale or the slot would apply that scale a second time.
    slot.append(bitmap);
    for (const animation of bitmap.getAnimations()) animation.cancel();
    bitmap.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
    bitmap.style.objectFit = slot.dataset.imageFit ?? "cover";
    bitmap.ariaHidden = "true";
    bitmap.dataset.heldPicture = "";
    const release = () => {
      const next = slot.querySelector("img");
      // The composer's own copy goes away once the uploaded one has a URL.
      if (!next?.complete || !next.naturalWidth || next.currentSrc.startsWith("blob:")) return;
      // A completed request can still have a pending asynchronous decode, especially
      // while its row has been fully transparent. Keep the old pixels for one paint.
      const src = next.currentSrc;
      void next.decode().then(
        () => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (slot.querySelector("img") !== next || next.currentSrc !== src || !next.complete)
                return;
              slot.removeEventListener("load", release, true);
              bitmap.remove();
            }),
          );
        },
        () => {
          /* Keep the decoded preview until the replacement loads. */
        },
      );
    };
    slot.addEventListener("load", release, true);
    release();
  }
}
