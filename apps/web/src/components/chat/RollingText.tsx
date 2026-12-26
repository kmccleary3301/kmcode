import type { ComponentProps } from "react";
import { use, useLayoutEffect, useRef, useState } from "react";

import {
  DISCLOSURE_EASING,
  MOTION_MS,
  MOVE_EASING,
  MOVE_MS,
  prefersReducedMotion,
} from "~/lib/motion";
import { TranscriptStyleCtx } from "./transcriptStyle";

export interface RollSplit {
  readonly prefix: string;
  readonly from: string;
  readonly to: string;
  readonly suffix: string;
  readonly numeric: boolean;
}

const isDigit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";
const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);
const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/** The changed run between two texts: whole digit runs when both sides are numbers, else whole words. */
export function splitRoll(previous: string, next: string): RollSplit {
  const shared = Math.min(previous.length, next.length);
  let start = 0;
  while (start < shared && previous[start] === next[start]) start += 1;
  let end = 0;
  while (
    end < shared - start &&
    previous[previous.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end += 1;
  }
  let numberStart = start;
  let numberEnd = end;
  while (numberStart > 0 && isDigit(next[numberStart - 1])) numberStart -= 1;
  while (numberEnd > 0 && isDigit(next[next.length - numberEnd])) numberEnd -= 1;
  const fromNumber = previous.slice(numberStart, previous.length - numberEnd);
  const toNumber = next.slice(numberStart, next.length - numberEnd);
  if (/^\d+$/.test(fromNumber) && /^\d+$/.test(toNumber)) {
    return {
      prefix: next.slice(0, numberStart),
      from: fromNumber,
      to: toNumber,
      suffix: next.slice(next.length - numberEnd),
      numeric: true,
    };
  }
  // A cut inside a word rolls the whole word; a cut at punctuation ("files" →
  // "files, 1 search") rolls only what changed.
  let wordStart = start;
  let wordEnd = end;
  if (isWordChar(next[start - 1]) && (isWordChar(next[start]) || isWordChar(previous[start]))) {
    while (wordStart > 0 && !isSpace(next[wordStart - 1])) wordStart -= 1;
  }
  if (
    isWordChar(next[next.length - end]) &&
    (isWordChar(next[next.length - end - 1]) || isWordChar(previous[previous.length - end - 1]))
  ) {
    while (wordEnd > 0 && !isSpace(next[next.length - wordEnd])) wordEnd -= 1;
  }
  return {
    prefix: next.slice(0, wordStart),
    from: previous.slice(wordStart, previous.length - wordEnd),
    to: next.slice(wordStart, next.length - wordEnd),
    suffix: next.slice(next.length - wordEnd),
    numeric: false,
  };
}

/**
 * Transforms only, added onto any glide in flight. Text closes a gap on the move curve; text that
 * longer words push away leaves fast, so the two are never read on top of each other.
 */
function glide(element: Element, fromX: number) {
  element.animate([{ transform: `translateX(${fromX}px)` }, { transform: "translateX(0)" }], {
    ...(fromX > 0
      ? { duration: MOVE_MS, easing: MOVE_EASING }
      : { duration: MOTION_MS, easing: DISCLOSURE_EASING }),
    composite: "add",
  });
}

/**
 * Where the text itself sits: a block root is as wide as its line, not its
 * words, so the text ends where its last part (suffix, slot, or digits) ends.
 */
function measureText(element: Element): { readonly left: number; readonly width: number } {
  const range = document.createRange();
  range.selectNodeContents(element);
  const box = range.getBoundingClientRect();
  const right = element.lastElementChild?.getBoundingClientRect().right ?? box.right;
  return { left: box.left, width: right - box.left };
}

/** Where the line is cut off: its own box's right edge, or its nearest clipping ancestor's. */
function clipRight(element: Element): number {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).overflowX !== "visible") return node.getBoundingClientRect().right;
  }
  return Number.POSITIVE_INFINITY;
}

interface RollState {
  readonly text: string;
  readonly split: RollSplit | null;
  readonly version: number;
  /** Where the text sat and how wide it was before the change. */
  readonly fromLeft: number;
  readonly fromWidth: number;
}

/** Changes words in place, rolls digits, and glides adjacent text when the line fits. */
export function RollingText({
  text,
  className,
  ...props
}: { readonly text: string } & Omit<ComponentProps<"span">, "children" | "ref">) {
  const enabled = use(TranscriptStyleCtx) !== "terminal";
  const rootRef = useRef<HTMLSpanElement>(null);
  const suffixRef = useRef<HTMLSpanElement>(null);
  const [roll, setRoll] = useState<RollState>({
    text,
    split: null,
    version: 0,
    fromLeft: 0,
    fromWidth: 0,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the old text before replacement, then coordinates the rendered text with its animation and overflow behavior.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    if (roll.text !== text) {
      const before = enabled && !prefersReducedMotion() ? measureText(root) : undefined;
      setRoll({
        text,
        split: before === undefined ? null : splitRoll(roll.text, text),
        version: roll.version + 1,
        fromLeft: before?.left ?? 0,
        fromWidth: before?.width ?? 0,
      });
      return;
    }
    if (!enabled || roll.split === null) return;
    const after = measureText(root);
    // A changed word is one block, which the ellipsis cannot cut: on a line too
    // long for its row it would draw past the ellipsis.
    // Such a line shows the change as plain text before it paints.
    if (after.left + after.width > clipRight(root) + 0.5) {
      setRoll((current) =>
        current.version === roll.version ? { ...current, split: null } : current,
      );
      return;
    }
    const widthDelta = roll.fromWidth - after.width;
    if (Math.abs(widthDelta) >= 0.5) {
      if (suffixRef.current) glide(suffixRef.current, widthDelta);
      // The rest of the line starts where the old words left it, wherever the
      // changed text is nested.
      const line = root.closest("[data-roll-line]") ?? root.parentElement;
      for (let node: Element | null = root; node && node !== line; node = node.parentElement) {
        for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
          glide(next, widthDelta);
        }
      }
    }
    // The line itself moved (its status glyph left as it settled): glide it home.
    const leftDelta = roll.fromLeft - after.left;
    if (Math.abs(leftDelta) >= 0.5 && root.parentElement) glide(root.parentElement, leftDelta);
    // Nothing plays here, so no end of it would come: the line is plain text at once.
    if (!root.getAnimations({ subtree: true }).some((each) => each instanceof CSSAnimation))
      setRoll((current) =>
        current.version === roll.version ? { ...current, split: null } : current,
      );
  }, [enabled, roll, text]);

  const split = enabled ? roll.split : null;
  if (split === null) {
    return (
      <span ref={rootRef} data-rolling-text className={className} {...props}>
        {roll.text}
      </span>
    );
  }
  return (
    // Once the new words are in, the line settles back to plain text,
    // so a line too long for its row ellipsizes by letter, not by rolled block.
    <span
      ref={rootRef}
      data-rolling-text
      className={className}
      onAnimationEnd={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (
          !target.classList.contains("minimal-word-in") &&
          !target.classList.contains("digit-roll-column")
        )
          return;
        setRoll((current) =>
          current.version === roll.version ? { ...current, split: null } : current,
        );
      }}
      {...props}
    >
      {split.prefix}
      {split.numeric ? (
        <DigitRoll key={roll.version} from={split.from} to={split.to} />
      ) : (
        <span key={roll.version} className="roll-word minimal-word-in">
          {split.to}
        </span>
      )}
      {split.suffix.length > 0 ? (
        <span ref={suffixRef} className="roll-suffix">
          {split.suffix}
        </span>
      ) : null}
    </span>
  );
}

/** Changed digits spin one place, up when the number grows; unchanged ones hold still. */
function DigitRoll({ from, to }: { readonly from: string; readonly to: string }) {
  const direction = Number(to) >= Number(from) ? "up" : "down";
  const offset = from.length - to.length;
  return (
    <>
      <span className="sr-only">{to}</span>
      <span aria-hidden="true">
        {Array.from(to, (digit, index) => {
          const previous = from[index + offset] ?? "\u00a0";
          if (previous === digit) return digit;
          return (
            // Positions count from the right, so a carry keeps its columns.
            <span key={to.length - index} className="digit-roll" data-direction={direction}>
              <span className="digit-roll-column">
                {direction === "up" ? (
                  <>
                    <span>{previous}</span>
                    <span>{digit}</span>
                  </>
                ) : (
                  <>
                    <span>{digit}</span>
                    <span>{previous}</span>
                  </>
                )}
              </span>
            </span>
          );
        })}
      </span>
    </>
  );
}
