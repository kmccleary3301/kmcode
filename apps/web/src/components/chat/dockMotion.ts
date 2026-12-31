import {
  ADJUST_MS,
  DISCLOSURE_EASING,
  FEEDBACK_MS,
  landGrowingHeights,
  ARRIVE_MS,
  ARRIVE_EASING,
  MOTION_MS,
  MOVE_EASING,
  MOVE_MS,
  motionPreference,
} from "~/lib/motion";

import { carryTranscript } from "./rowGlide";

export type DockTiming = Pick<KeyframeAnimationOptions, "duration" | "easing">;

/** The app put a card there, so everything above it eases into its new place. */
const ARRIVE: DockTiming = { duration: MOVE_MS, easing: MOVE_EASING };
/** The reader answered or dismissed it, so the space closes at once. */
const LEAVE: DockTiming = { duration: ADJUST_MS, easing: DISCLOSURE_EASING };
/** A shift not picked up by the frame that caused it belongs to nothing on screen. */
const SHIFT_LIFETIME_MS = 100;

interface Placed {
  /** Distance from the composer's top edge up to the node's. */
  readonly rise: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

interface Dock {
  readonly column: HTMLElement;
  readonly width: number;
  readonly placed: ReadonlyMap<HTMLElement, Placed>;
}

/** Layout position, without the transforms still running on the node. */
function offsetFrom(node: HTMLElement, origin: Element) {
  let top = 0;
  let left = 0;
  for (
    let step: HTMLElement | null = node;
    step && step !== origin;
    step = step.offsetParent as HTMLElement | null
  ) {
    top += step.offsetTop;
    left += step.offsetLeft;
  }
  return { top, left };
}

/**
 * Carries a node from where it was seen to where layout has put it. Shifts add up, so a second
 * change bends the first instead of restarting it.
 */
function carry(node: Element, by: number, timing: DockTiming) {
  node.animate([{ translate: `0px ${by}px` }, { translate: "0px 0px" }], {
    ...timing,
    composite: "add",
  });
}

/**
 * Everything in the transcript but the space under its last row, which holds still: moving that
 * too would stretch the scroll range for as long as a glide runs.
 */
function timelineParts(scrollNode: HTMLElement, space: Element) {
  const parts: Element[] = [];
  for (let part: Element | null = space; part && part !== scrollNode; part = part.parentElement)
    for (let above = part.previousElementSibling; above; above = above.previousElementSibling)
      parts.push(above);
  return parts;
}

export interface TimelineGlide {
  /** Call after scrolling, before paint. */
  readonly follow: () => void;
  readonly stop: () => void;
}

/**
 * Call before a dock change reaches the transcript. Every jump the text makes while the dock
 * moves becomes part of one glide: the list measures the rows that came with a card a frame or
 * two after the card, and each correction would otherwise land as its own step. `seenTop` is the
 * scroll position last painted; rows that came or went with the card may have changed it since.
 */
export function glideTimeline(
  scrollNode: HTMLElement,
  seenTop: number,
  timing: DockTiming,
  isFollowing: () => boolean,
): TimelineGlide | null {
  if (scrollNode.dataset.promptScroll !== undefined) return null;
  const space = scrollNode.querySelector("[data-timeline-end-space]");
  if (!space) return null;
  const parts = timelineParts(scrollNode, space);
  // The first row in view: what changes at the tail does not move it, only scrolling does.
  const viewTop = scrollNode.getBoundingClientRect().top;
  let row: Element | null = null;
  let rowTop = Number.POSITIVE_INFINITY;
  for (const candidate of scrollNode.querySelectorAll("[data-timeline-root]")) {
    const rect = candidate.getBoundingClientRect();
    if (rect.bottom <= viewTop || rect.top >= rowTop) continue;
    row = candidate;
    rowTop = rect.top;
  }
  const moved = parts.find((part) => part.contains(row));
  if (!row || !moved) return null;
  const anchor = row;
  const place = () =>
    anchor.getBoundingClientRect().top -
    (Number.parseFloat(getComputedStyle(moved).translate.split(" ")[1] ?? "0") || 0);
  let top = place() + scrollNode.scrollTop - seenTop;
  const until = performance.now() + Number(timing.duration);
  carryTranscript(scrollNode, until);
  const follow = () => {
    if (!anchor.isConnected || !isFollowing() || performance.now() > until) return stop();
    const next = place();
    const by = top - next;
    if (Math.abs(by) < 1) return;
    top = next;
    for (const part of parts) carry(part, by, timing);
  };
  // The list corrects its sizes and scroll position inside a frame's resize callbacks. This hears
  // of it before that frame paints; another resize observer would hear a frame late. A row that
  // came with the change lands at once: growing on a clock of its own would nudge moving text.
  const layout = new MutationObserver(() => {
    landGrowingHeights(scrollNode);
    follow();
  });
  const stop = () => layout.disconnect();
  layout.observe(scrollNode, {
    attributes: true,
    attributeFilter: ["style"],
    childList: true,
    subtree: true,
  });
  landGrowingHeights(scrollNode);
  return { follow, stop };
}

export interface DockMotion {
  /** Call before paint when the overlay resizes. Returns how the transcript should follow. */
  readonly update: () => DockTiming | null;
  /** What shows next was already there: another thread, or one that finished loading. */
  readonly reset: () => void;
  readonly dispose: () => void;
}

/**
 * Moves the cards docked on the composer, the tabs above them and the transcript as one surface.
 * Layout changes once, in the commit; the rest is transforms on the compositor. A card rises from
 * behind the composer and sinks back behind it.
 */
export function createDockMotion(overlay: HTMLElement): DockMotion {
  let dock: Dock | null = null;
  let shift: { readonly timing: DockTiming; readonly at: number } | null = null;
  const leaving = new Set<HTMLElement>();

  const read = (): Dock | null => {
    const column = overlay.querySelector<HTMLElement>("[data-composer-banner-column]");
    const composer = overlay.querySelector<HTMLElement>("[data-chat-composer-main-surface]");
    if (!column || !composer) return null;
    const floor = offsetFrom(composer, overlay).top;
    const placed = new Map<HTMLElement, Placed>();
    for (const node of [
      ...overlay.querySelectorAll<HTMLElement>("[data-composer-status-bumps]"),
      ...(column.children as HTMLCollectionOf<HTMLElement>),
    ]) {
      if (node.offsetHeight === 0) continue;
      const { top, left } = offsetFrom(node, overlay);
      placed.set(node, {
        rise: floor - top,
        left,
        width: node.offsetWidth,
        height: node.offsetHeight,
      });
    }
    return { column, width: overlay.clientWidth, placed };
  };

  /** How much of a card shows above the one below it, or above the composer. */
  const visibleHeight = (placed: Dock["placed"], node: HTMLElement) => {
    const { rise, height } = placed.get(node)!;
    let below = 0;
    for (const other of placed.values())
      if (other.rise < rise && other.rise > below) below = other.rise;
    return Math.min(rise - below, height);
  };

  const sink = (node: HTMLElement, before: Dock, travel: number) => {
    const host = before.column.closest("form")?.parentElement;
    const composer = overlay.querySelector<HTMLElement>("[data-chat-composer-main-surface]");
    if (!host || !composer) return;
    const place = before.placed.get(node)!;
    const origin = offsetFrom(host, overlay);
    // `data-composer-banner-surface` stays: it keeps the composer's fill in front of the card.
    for (const element of [node, ...node.querySelectorAll("*")])
      for (const name of ["id", "data-testid", "data-chat-composer-top-drawer"])
        if (element.namespaceURI !== "http://www.w3.org/2000/svg") element.removeAttribute(name);
    node.inert = true;
    node.setAttribute("aria-hidden", "true");
    Object.assign(node.style, {
      position: "absolute",
      top: `${offsetFrom(composer, overlay).top - place.rise - origin.top}px`,
      left: `${place.left - origin.left}px`,
      width: `${place.width}px`,
      height: `${place.height}px`,
      margin: "0",
      pointerEvents: "none",
    });
    leaving.add(node);
    // Before the form, so the composer paints over it.
    host.prepend(node);
    const drop = () => {
      leaving.delete(node);
      node.remove();
    };
    if (travel > 0)
      node.animate([{ translate: "0px 0px" }, { translate: `0px ${travel}px` }], {
        ...LEAVE,
        composite: "add",
      });
    node
      .animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: FEEDBACK_MS,
        easing: DISCLOSURE_EASING,
        fill: "forwards",
      })
      .finished.then(drop, drop);
  };

  /** Takes in what is docked now without moving any of it. */
  const settle = () => {
    const before = dock;
    dock = read();
    if (dock?.column === before?.column) return;
    cards.disconnect();
    if (dock) cards.observe(dock.column, { childList: true });
  };

  const update = () => {
    const before = dock;
    settle();
    const next = dock;
    if (next?.column !== before?.column) return;
    // A resized window lands; its cards rewrap without anything arriving or leaving.
    if (!before || !next || before.width !== next.width) return;
    const inColumn = (node: HTMLElement) => node.parentElement === next.column;
    const arrived = [...next.placed.keys()].filter(
      (node) => inColumn(node) && !before.placed.has(node),
    );
    const left = [...before.placed.keys()].filter((node) => !node.isConnected);
    // The next question or approval takes over the card in place. Other cards resize themselves.
    const asked = [...next.placed.keys()].find(
      (node) =>
        inColumn(node) &&
        before.placed.has(node) &&
        node.querySelector("[data-chat-composer-top-drawer]") !== null &&
        // Its request is opening or closing on a clock of its own.
        node.querySelector("[data-dock-resizing]") === null &&
        Math.abs(before.placed.get(node)!.height - next.placed.get(node)!.height) >= 1,
    );
    if (arrived.length === 0 && left.length === 0 && !asked) return;
    const mode = motionPreference(overlay);
    if (mode === "off") return;
    const moves = mode === "full";
    for (const node of left) sink(node, before, moves ? visibleHeight(before.placed, node) : 0);
    for (const node of arrived)
      node.animate([moves ? { opacity: 0, filter: "blur(2px)" } : { opacity: 0 }, { opacity: 1 }], {
        duration: moves ? ARRIVE_MS : FEEDBACK_MS,
        easing: ARRIVE_EASING,
      });
    if (!moves) return;
    const timing = arrived.length > 0 ? ARRIVE : LEAVE;
    shift = { timing, at: performance.now() };
    for (const node of arrived) carry(node, visibleHeight(next.placed, node), timing);
    for (const [node, place] of next.placed) {
      const from = before.placed.get(node);
      if (!from) continue;
      const by = place.rise - from.rise;
      // A card that shrank keeps its foot on the composer; sliding it down would open a gap.
      if (Math.abs(by) >= 1 && !(node === asked && by < 0)) carry(node, by, timing);
    }
  };
  // Also hears one card replacing another of the same height, which resizes nothing.
  const cards = new MutationObserver(update);

  return {
    update() {
      update();
      const current = shift;
      shift = null;
      if (current && performance.now() - current.at < SHIFT_LIFETIME_MS) return current.timing;
      return overlay.querySelector("[data-chat-composer-main-surface][data-composer-gliding]")
        ? { duration: MOTION_MS, easing: DISCLOSURE_EASING }
        : null;
    },
    reset() {
      settle();
      shift = null;
    },
    dispose() {
      cards.disconnect();
      for (const node of leaving) node.remove();
      leaving.clear();
    },
  };
}
