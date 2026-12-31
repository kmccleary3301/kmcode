import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { CLOSE_MS, DISCLOSURE_EASING, FEEDBACK_MS, motionPreference, OPEN_MS } from "~/lib/motion";

interface Point {
  readonly x: number;
  readonly y: number;
}

const HOME: Point = { x: 0, y: 0 };
const between = (from: DOMRect, to: DOMRect): Point => ({
  x: to.left - from.left,
  y: to.top - from.top,
});

// The one that goes waits for the one that comes, so the words never thin out between them.
const fade = (opacity: number, comes: boolean) =>
  comes
    ? [{ opacity }, { opacity: 1, offset: 0.6 }, { opacity: 1 }]
    : [{ opacity }, { opacity, offset: 0.4 }, { opacity: 0 }];
// The body's line runs on under the time in the header, where the header's own line stops short.
// So the body shows once it is below the time, and is gone before it is back beside it.
const CLEAR_MS = 60;
const fadeTiming = (open: boolean): KeyframeAnimationOptions =>
  open
    ? { delay: CLEAR_MS, duration: FEEDBACK_MS, fill: "both" }
    : { duration: CLEAR_MS, fill: "forwards" };

/** Where the first line of text in `node` is drawn. */
function firstLine(node: HTMLElement) {
  const texts = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    if (!texts.currentNode.textContent?.trim()) continue;
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(texts.currentNode);
    return range.getClientRects()[0];
  }
  return undefined;
}

/**
 * For a fold whose header shows how its body starts. On a press that line itself goes to its place
 * in the open body, and comes back. The two fade into each other while they lie on one another.
 *
 * The body stays mounted while it closes, and neither may be clipped on the way. Without `line` the
 * header says something else, and the body only fades.
 */
export function useLineTravel(open: boolean) {
  const line = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const shown = useRef(open);
  const moves = useRef<Animation[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves from the painted place once the body is laid out
  useLayoutEffect(() => {
    if (shown.current === open) return;
    shown.current = open;
    const [head, content] = [line.current, body.current];
    if (!content || motionPreference(content) !== "full") return;
    const underway = moves.current.some(({ playState }) => playState === "running");
    const seen = head && firstLine(head);
    const now = (node: HTMLElement, whenDone: boolean) =>
      underway ? Number(getComputedStyle(node).opacity) : whenDone ? 0 : 1;
    const [drawn, drawnHead] = [now(content, open), head ? now(head, !open) : 0];
    for (const move of moves.current) move.cancel();
    moves.current = [content.animate(fade(drawn, open), fadeTiming(open))];
    if (!head) return;
    moves.current.push(head.animate(fade(drawnHead, !open), fadeTiming(open)));
    const home = firstLine(head);
    const start = firstLine(content);
    // A long body can be scrolled past its start.
    if (!seen || !home || !start || start.top < content.getBoundingClientRect().top) return;
    const way = between(home, start);
    const from = underway ? between(home, seen) : open ? HOME : way;
    const to = open ? way : HOME;
    const easing = DISCLOSURE_EASING;
    const down = { duration: open ? OPEN_MS : CLOSE_MS, easing };
    // What stands before the line in the header is on its way across, so it goes round.
    const across: KeyframeAnimationOptions = open
      ? { delay: CLEAR_MS, duration: OPEN_MS - CLEAR_MS, easing, fill: "both" }
      : { duration: CLOSE_MS / 2, easing, fill: "both" };
    for (const [node, words, less] of [
      [head, head, HOME],
      // What stands under the words keeps its column.
      [content, content.firstElementChild ?? content, way],
    ] as const) {
      const y = (at: Point) => ({ translate: `0 ${at.y - less.y}px` });
      const x = (at: Point) => ({ transform: `translateX(${at.x - less.x}px)` });
      moves.current.push(
        node.animate([y(from), y(to)], down),
        words.animate([x(from), x(to)], across),
      );
    }
  }, [open]);
  return { line, body };
}

/** Whether to keep what a fold holds: while it is open, and until it has closed. */
export function useHeldOpen(open: boolean) {
  const [held, setHeld] = useState(open);
  if (open && !held) setHeld(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the body once its closing motion is over
  useEffect(() => {
    if (open || !held) return;
    const timer = setTimeout(() => setHeld(false), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, held]);
  return open || held;
}
