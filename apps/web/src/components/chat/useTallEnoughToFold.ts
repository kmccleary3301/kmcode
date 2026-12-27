import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { CLOSE_MS, DISCLOSURE_EASING, OPEN_MS, prefersReducedMotion } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";

// The folds clip with `max-h-44`, which is 11rem.
export const FOLDED_HEIGHT_REM = 11;

// The texts last seen tall, and how many of them to keep.
const tallTexts = new Set<string>();
const TALL_TEXTS = 200;

/** Whether `text` was tall when it last stood on screen, or has far too many lines not to be. */
function startsTall(text: string) {
  if (tallTexts.has(text)) return true;
  let lines = 0;
  for (let from = 0, to = 0; to !== -1 && lines < 20; from = to + 1) {
    to = text.indexOf("\n", from);
    lines += Math.max(1, Math.ceil(((to === -1 ? text.length : to) - from) / 80));
  }
  return lines >= 20;
}

/**
 * Put `ref` on the unclipped content inside a fold. `tallEnough` is true when that content is at
 * least twice the folded height, so opening a fold always at least doubles what was on screen.
 * The list reads a row's height as soon as it mounts, so `text` tells what to start with. A row
 * that scrolls back in and only then folds would drag the page along.
 */
export function useTallEnoughToFold(text: string, enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  const [tallEnough, setTallEnough] = useState(() => startsTall(text));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered height, which only the DOM knows
  useLayoutEffect(() => {
    const content = ref.current;
    if (!enabled || !content) return;
    // The observer reports after the browser's own layout and flushes before paint, so the first
    // frame is already folded. Measuring here instead would force a layout mid-commit.
    return observeResize(content, (entries) => {
      const height = entries.at(-1)?.borderBoxSize[0]?.blockSize ?? content.offsetHeight;
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const tall = height >= FOLDED_HEIGHT_REM * 2 * remPx;
      tallTexts.delete(text);
      if (tall && text) {
        tallTexts.add(text);
        if (tallTexts.size > TALL_TEXTS) tallTexts.delete(tallTexts.values().next().value!);
      }
      setTallEnough(tall);
    });
  }, [enabled, text]);
  return { ref, tallEnough: enabled && tallEnough };
}

/**
 * Moves the edge of the clip around `contentRef` over the disclosure clock when a press changes its
 * height. Call the returned function from that press, before the state changes.
 */
export function usePressedFold(contentRef: RefObject<HTMLElement | null>) {
  const pressed = useRef<{ from: number; run: Animation | null }>({ from: -1, run: null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates from the painted height once the new one is laid out
  useLayoutEffect(() => {
    const { from, run: previous } = pressed.current;
    if (from < 0) return;
    pressed.current = { from: -1, run: null };
    previous?.cancel();
    const clip = contentRef.current?.parentElement;
    if (!clip) return;
    clip.removeAttribute("data-glide");
    const to = clip.getBoundingClientRect().height;
    if (Math.abs(to - from) < 1) return;
    const kept = { maxHeight: "none", overflow: "clip" };
    const run = clip.animate(
      [
        { height: `${from}px`, ...kept },
        { height: `${to}px`, ...kept },
      ],
      { duration: to > from ? OPEN_MS : CLOSE_MS, easing: DISCLOSURE_EASING },
    );
    pressed.current.run = run;
    // The rows below follow this box while it moves.
    clip.setAttribute("data-glide", to > from ? "grow" : "shrink");
    run.onfinish = run.oncancel = () => {
      if (pressed.current.run !== run) return;
      pressed.current.run = null;
      clip.removeAttribute("data-glide");
    };
  });
  return (event: { readonly detail: number }) => {
    const clip = contentRef.current?.parentElement;
    if (!clip) return;
    if (event.detail === 0 || prefersReducedMotion()) {
      pressed.current.run?.cancel();
      return;
    }
    pressed.current.from = clip.getBoundingClientRect().height;
  };
}
