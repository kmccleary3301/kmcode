import { useLayoutEffect } from "react";

import {
  carryFrom,
  FADE_EASING,
  FADE_IN_MS,
  FADE_WAIT_MS,
  FADES_IN,
  GLIDE_EASING,
  motionPreference,
  OPEN_MS,
} from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";

const FRAME = "[data-thread-details-card]";
/** Lineage and side chats share a block, and come at different times. */
const SECTIONS =
  "[data-thread-details-block-id], [data-thread-relationships-panel], [data-thread-side-chats-panel]";

/** Where each section that shows something begins, without what is still carrying it there. */
function placesOf(content: HTMLElement) {
  const { top } = content.getBoundingClientRect();
  const places = new Map<HTMLElement, number>();
  for (const section of content.querySelectorAll<HTMLElement>(SECTIONS)) {
    const box = section.getBoundingClientRect();
    if (box.height === 0) continue;
    let shift = 0;
    for (let at: HTMLElement | null = section; at && at !== content; at = at.parentElement) {
      const { transform } = getComputedStyle(at);
      if (transform !== "none") shift += new DOMMatrixReadOnly(transform).m42;
    }
    places.set(section, box.top - top - shift);
  }
  return places;
}

/**
 * Makes room for a section whose data comes after the card: it fades in, while the ones below it
 * and the card's own edge glide. A section that opens or closes by hand moves on its own.
 */
export function useLateSections(content: HTMLElement | null) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the card's content through ResizeObserver, before paint
  useLayoutEffect(() => {
    const frame = content?.closest<HTMLElement>(FRAME);
    if (!content || !frame) return;
    // Not what the frame shows, which can be on its way from the thread before.
    const restingHeight = () =>
      Math.min(
        content.offsetHeight + frame.offsetHeight - frame.clientHeight,
        parseFloat(frame.style.maxHeight) || Infinity,
      );
    let places = placesOf(content);
    let height = restingHeight();
    return observeResize(content, () => {
      const before = places;
      places = placesOf(content);
      const drawn = frame.getAnimations().length ? frame.offsetHeight : height;
      height = restingHeight();
      const come = [...places.keys()].filter((section) => !before.has(section));
      const changed = come.length > 0 || [...before.keys()].some((section) => !places.has(section));
      if (!changed || motionPreference(frame) !== "full") return;
      const timing = { duration: OPEN_MS, easing: GLIDE_EASING };
      if (Math.abs(drawn - height) >= 1)
        frame.animate([{ height: `${drawn}px` }, { height: `${height}px` }], timing);
      const by = (section: HTMLElement) =>
        (before.get(section) ?? places.get(section)!) - places.get(section)!;
      for (const section of places.keys()) {
        if (!before.has(section)) {
          section.animate(FADES_IN, {
            duration: FADE_IN_MS,
            delay: FADE_WAIT_MS,
            easing: FADE_EASING,
            fill: "backwards",
          });
          continue;
        }
        const block = section.parentElement?.closest<HTMLElement>(SECTIONS);
        const own = by(section) - (block && places.has(block) ? by(block) : 0);
        if (Math.abs(own) >= 1)
          carryFrom(
            section,
            { transform: `translateY(${own}px)` },
            { transform: "translateY(0)" },
            timing,
          );
      }
    });
  }, [content]);
}
