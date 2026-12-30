import { flushSync } from "react-dom";
import { CLOSE_MS, FEEDBACK_MS, GLIDE_EASING, glideAt, motionPreference, OPEN_MS } from "./motion";

const FOLD_ID = "fold-rows";
const STEPS = 48;
/** The part of the way's time after which it is `share` done. */
const partAt = (share: number) => {
  let step = 0;
  while (step < STEPS && glideAt(step / STEPS) < share) step++;
  return step / STEPS;
};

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
 * what leaves or make room for what comes, so one list reads like a tree of panels. What comes
 * shows as the next row clears it, and what leaves goes before that row gets there. The list has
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
  // Rows that end up out of view go as far as the first of them needs to, so they keep their
  // distance from each other on the way, however far beyond the edge they land.
  let up = 0;
  let down = 0;
  for (const [row, old] of before) {
    const now = after.get(row);
    if (!now || !seen(old) || seen(now)) continue;
    if (now.top > old.top) down ||= bottom - old.top;
    else up = top - old.bottom;
  }
  const wayOf = (old: number, now: number) =>
    Math.sign(old - now) * Math.min(Math.abs(old - now), height);
  const endOf = (places: ReadonlyMap<HTMLElement, Place>) =>
    [...places.values()].at(-1)?.bottom ?? top;
  /** When the edge that goes from `from` to `to` passes `place`. */
  const passing = (place: Place, from: number, to: number) =>
    from === to ? 0 : partAt((place.bottom - from) / (to - from)) * timing.duration;
  // The top of the next row that stays, or the end of the list: where it comes from and goes to.
  let edge = { from: endOf(before), to: endOf(after) };
  edge.from = edge.to + wayOf(edge.from, edge.to);
  for (const [row, now] of [...after].toReversed()) {
    const old = before.get(row);
    if (!old) {
      if (seen(now))
        row.animate([{ opacity: 0 }, { opacity: 1 }], {
          id: FOLD_ID,
          delay: passing(now, edge.from, edge.to),
          duration: FEEDBACK_MS,
          fill: "backwards",
        });
      continue;
    }
    const from = seen(old) ? old.top - now.top : wayOf(old.top, now.top);
    const to = seen(now) || !seen(old) ? 0 : from + (now.top > old.top ? down : up);
    edge = { from: now.top + from, to: now.top + to };
    if (Math.abs(from) < 0.5 || (!seen(now) && !seen(old))) continue;
    row.dataset.foldOver = "";
    const move = row.animate(
      [{ translate: `0px ${from}px` }, { translate: `0px ${to}px` }],
      timing,
    );
    move.onfinish = () => delete row.dataset.foldOver;
  }
  const left: [HTMLElement, Place, number][] = [];
  edge = { from: endOf(before), to: endOf(after) };
  for (const [row, place] of [...before].toReversed()) {
    const now = after.get(row);
    if (now) edge = { from: place.top, to: now.top };
    else if (seen(place)) left.push([row, place, passing(place, edge.from, edge.to)]);
  }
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
  const fades = left.map(([row, , passed]) =>
    row.animate([{ opacity: 1 }, { opacity: 0 }], {
      delay: Math.max(0, passed - FEEDBACK_MS / 2),
      duration: FEEDBACK_MS,
      fill: "forwards",
    }),
  );
  void Promise.allSettled(fades.map((fade) => fade.finished)).then(() => leaving.remove());
}
