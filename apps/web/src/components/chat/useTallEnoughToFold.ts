import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { CLOSE_MS, DISCLOSURE_EASING, OPEN_MS, prefersReducedMotion } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";

// The folds clip with `max-h-44`, which is 11rem.
export const FOLDED_HEIGHT_REM = 11;

/**
 * Put `ref` on the unclipped content inside a fold. `tallEnough` is true when that content is at
 * least twice the folded height, so opening a fold always at least doubles what was on screen.
 */
export function useTallEnoughToFold(enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  const [tallEnough, setTallEnough] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered height, which only the DOM knows
  useLayoutEffect(() => {
    const content = ref.current;
    if (!enabled || !content) return;
    // The observer reports after the browser's own layout and flushes before paint, so the first
    // frame is already folded. Measuring here instead would force a layout mid-commit.
    return observeResize(content, (entries) => {
      const height = entries.at(-1)?.borderBoxSize[0]?.blockSize ?? content.offsetHeight;
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setTallEnough(height >= FOLDED_HEIGHT_REM * 2 * remPx);
    });
  }, [enabled]);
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
