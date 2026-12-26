import { SEND_TIMING } from "./rowGlide";
import { ADJUST_MS, DISCLOSURE_EASING, FEEDBACK_MS, motionPreference } from "~/lib/motion";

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
        tile.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
          duration: ADJUST_MS,
          easing: DISCLOSURE_EASING,
          composite: "add",
        });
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
  readonly source: DOMRect;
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

/** Copy the decoded pixels once, before the editor revokes its object URL. In particular
 * cloning an img with a blob src can lose a race with the very commit clearing the draft. */
export function capturePromptImages(root: HTMLElement, id: string) {
  const nodes = root.querySelectorAll<HTMLImageElement>(
    "[data-chat-composer-expanded-image] img, [data-chat-composer-resting-images] img, [data-prompt-image] img",
  );
  const photos: PromptImage[] = [];
  let index = 0;
  for (const image of nodes) {
    if (image.closest("[inert]")) continue;
    const source = image.getBoundingClientRect();
    if (!source.width || !source.height || getComputedStyle(image).visibility === "hidden")
      continue;
    const occurrence = index++;
    if (!image.complete || !image.naturalWidth) continue;
    const bitmap = root.ownerDocument.createElement("canvas");
    const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    bitmap.width = Math.max(1, Math.round(image.naturalWidth * scale));
    bitmap.height = Math.max(1, Math.round(image.naturalHeight * scale));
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

export function imageCrop(width: number, height: number, w: number, h: number, contain: boolean) {
  const scale = (contain ? Math.min : Math.max)(w / width, h / height);
  return {
    scale,
    x: Math.max(0, (width - w / scale) / 2),
    y: Math.max(0, (height - h / scale) / 2),
  };
}

/** One uniform bitmap scale and a rounded mask. The crop changes without ever stretching
 * the picture. Its centre has the same two independent clocks as the words. */
export function movePromptImages(
  photos: PromptImage[],
  destination: HTMLElement,
  layer: HTMLElement,
  straight: boolean,
) {
  let travel: Animation | undefined;
  for (const { photo, slot, image, box } of targets(photos, destination)) {
    if (!box.width || !box.height) continue;
    const { source, node, bitmap, radius } = photo;
    const style = getComputedStyle(slot);
    const contain =
      slot.dataset.imageFit === "contain" ||
      (image && getComputedStyle(image).objectFit === "contain");
    const toRadius = parseFloat(style.borderTopLeftRadius) || 0;
    const { width, height } = bitmap;
    const frame = (rect: DOMRect, corner: number, fits: boolean) => {
      const { scale, x, y } = imageCrop(width, height, rect.width, rect.height, fits);
      return {
        transform: `scale(${scale})`,
        clipPath: `inset(${y}px ${x}px round ${corner / scale}px)`,
      };
    };
    const start = frame(source, radius, false);
    const end = frame(box, toRadius, !!contain);
    const dx = source.left + source.width / 2 - box.left - box.width / 2;
    const dy = source.top + source.height / 2 - box.top - box.height / 2;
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
    node.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], {
      ...SEND_TIMING,
      duration: straight ? SEND_TIMING.duration : ADJUST_MS,
    });
    node.animate([{ translate: `0px ${dy}px` }, { translate: "0px 0px" }], SEND_TIMING);
    travel = bitmap.animate([start, end], { ...SEND_TIMING, fill: "both" });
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
    const release = () => {
      const next = slot.querySelector("img");
      if (!next?.complete || !next.naturalWidth) return;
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
