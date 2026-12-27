import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { CLOSE_MS, DISCLOSURE_EASING, OPEN_MS, prefersReducedMotion } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";

// The folds clip with `max-h-44`, which is 11rem.
export const FOLDED_HEIGHT_REM = 11;

/** Whether `text` fills `lines` lines that hold `columns` characters each. */
function fills(text: string, lines: number, columns: number) {
  let left = lines;
  for (let from = 0, to = 0; to !== -1 && left > 0; from = to + 1) {
    to = text.indexOf("\n", from);
    left -= Math.max(1, Math.ceil(((to === -1 ? text.length : to) - from) / columns));
  }
  return left <= 0;
}

/**
 * Put `ref` on the unclipped content of a fold, inside a `data-fold` box with `data-tall={tallEnough}`.
 * Clip and button must follow `data-tall` in CSS: the list reads a new row before React renders
 * what is measured here, so the measurement writes it as well. `mayFold` mounts the button.
 */
export function useTallEnoughToFold(text: string, enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  const [tallEnough, setTallEnough] = useState(() => fills(text, 20, 80));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered height, which only the DOM knows
  useLayoutEffect(() => {
    const content = ref.current;
    if (!enabled || !content) return;
    const measure = (height: number) => {
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const tall = height >= FOLDED_HEIGHT_REM * 2 * remPx;
      setTallEnough(tall);
      return tall;
    };
    const tall = measure(content.offsetHeight);
    content.closest("[data-fold]")?.toggleAttribute("data-tall", tall);
    return observeResize(content, (entries) => {
      measure(entries.at(-1)?.borderBoxSize[0]?.blockSize ?? content.offsetHeight);
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Another text has another height.
  }, [enabled, text]);
  return {
    ref,
    tallEnough: enabled && tallEnough,
    mayFold: enabled && (tallEnough || fills(text, 8, 24)),
  };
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
