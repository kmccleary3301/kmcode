import { useLayoutEffect, useRef, useState } from "react";

import { ARRIVE_EASING, MOTION_MS, carryFrom, motionPreference } from "~/lib/motion";
import { splitRoll } from "../chat/RollingText";

/**
 * A duration beside a status word, at the edge of sight. It is only ever as wide as its text. Its
 * end stays put when that changes, and what stands before it in its `data-packed-line` slides off
 * the new digit. Digits crossfade in place rather than roll: a value that has stood still for a
 * minute must not call the eye.
 */
export function PackedDuration({
  text,
  still,
}: {
  readonly text: string;
  /** Seconds change too often to fade; each just replaces the last. */
  readonly still: boolean;
}) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const widthRef = useRef<number>(undefined);
  const [shown, setShown] = useState<{ readonly text: string; readonly from: string | null }>({
    text,
    from: null,
  });
  // A new digit takes a moment to get its room. A plain swap would read as "0s" until then.
  if (shown.text !== text)
    setShown({ text, from: still && text.length === shown.text.length ? null : shown.text });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the new text before paint, to slide what stands before it
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const { width } = root.getBoundingClientRect();
    const by = width - (widthRef.current ?? width);
    widthRef.current = width;
    if (Math.abs(by) < 0.5 || motionPreference(root) !== "full") return;
    const line = root.closest("[data-packed-line]");
    for (let node: Element | null = root; node && node !== line; node = node.parentElement)
      for (let prior = node.previousElementSibling; prior; prior = prior.previousElementSibling)
        carryFrom(
          prior,
          { transform: `translateX(${by}px)` },
          { transform: "translateX(0)" },
          { duration: MOTION_MS, easing: ARRIVE_EASING },
        );
  });
  const split = shown.from === null ? null : splitRoll(shown.from, shown.text);
  return (
    <span
      ref={rootRef}
      data-rolling-text
      className="inline-block align-top whitespace-nowrap tabular-nums"
    >
      {split === null ? (
        shown.text
      ) : (
        <>
          {split.prefix}
          <span key={shown.text} data-digits="" className="roll-word relative">
            <span aria-hidden="true" className="roll-out" data-at="end" data-from={split.from} />
            <span className="roll-word minimal-word-in">{split.to}</span>
          </span>
          {split.suffix}
        </>
      )}
    </span>
  );
}
