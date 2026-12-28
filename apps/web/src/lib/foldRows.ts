import { flushSync } from "react-dom";
import { CLOSE_MS, GLIDE_EASING, motionPreference, OPEN_MS } from "./motion";

const FOLD_ID = "fold-rows";

interface Place {
  readonly top: number;
  readonly bottom: number;
}

const placesOf = (list: HTMLElement) =>
  new Map<HTMLElement, Place>(
    [...list.children].flatMap((row) =>
      row instanceof HTMLElement && !row.ariaHidden ? [[row, row.getBoundingClientRect()]] : [],
    ),
  );

/**
 * Folds part of a flat list. `change` adds or removes rows, and the rows below them close over
 * what leaves or make room for what comes, so one list reads like a tree of panels. The list has
 * to be positioned, and hides from assistive tech what is not a row.
 */
export function foldRows(list: HTMLElement | null, view: HTMLElement | null, change: () => void) {
  if (!list || !view || motionPreference(list) !== "full") return change();
  const { top, bottom, height } = view.getBoundingClientRect();
  const before = placesOf(list);
  for (const old of list.querySelectorAll("[data-rows-leave]")) old.remove();
  flushSync(change);
  for (const row of list.children)
    for (const animation of row.getAnimations()) if (animation.id === FOLD_ID) animation.cancel();
  const after = placesOf(list);
  const seen = (place: Place) => place.bottom > top && place.top < bottom;
  const timing = {
    id: FOLD_ID,
    duration: after.size < before.size ? CLOSE_MS : OPEN_MS,
    easing: GLIDE_EASING,
  };
  for (const [row, now] of after) {
    const old = before.get(row);
    if (!old) {
      if (seen(now)) row.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      continue;
    }
    const way = old.top - now.top;
    if (Math.abs(way) < 0.5 || (!seen(now) && !seen(old))) continue;
    const from = Math.sign(way) * Math.min(Math.abs(way), height);
    row.dataset.foldOver = "";
    const move = row.animate([{ translate: `0px ${from}px` }, { translate: "0px 0px" }], timing);
    move.onfinish = () => delete row.dataset.foldOver;
  }
  const left = [...before].filter(([row, place]) => !after.has(row) && seen(place));
  if (!left.length) return;
  const origin = list.getBoundingClientRect().top;
  const leaving = list.ownerDocument.createElement("div");
  leaving.dataset.rowsLeave = "";
  leaving.ariaHidden = "true";
  leaving.inert = true;
  for (const [row, place] of left) {
    Object.assign(row.style, {
      position: "absolute",
      insetInline: "0",
      top: `${place.top - origin}px`,
    });
    leaving.append(row);
  }
  list.append(leaving);
  const leave = leaving.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: "forwards" });
  leave.onfinish = () => leaving.remove();
}
