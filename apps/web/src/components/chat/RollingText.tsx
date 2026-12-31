import type { ComponentProps } from "react";
import { use, useLayoutEffect, useRef, useState } from "react";

import { ARRIVE_EASING, MOTION_MS, carryFrom, prefersReducedMotion } from "~/lib/motion";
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

/** For this long after its first paint a new row is too faint for a change in it to be seen. */
const ENTERING_MS = 80;

/** The words that leave are read until here. Mirrors --motion-swap-lead. */
const SWAP_WAIT_MS = 60;

/**
 * Closes a gap by transform, added onto any glide in flight. Text that longer words push away is in
 * its new place at once, or the two would be read on top of each other.
 */
function glide(element: Element, fromX: number, delay = 0) {
  if (fromX <= 0) return;
  carryFrom(
    element,
    { transform: `translateX(${fromX}px)` },
    { transform: "translateX(0)" },
    { duration: MOTION_MS, delay, easing: ARRIVE_EASING, fill: "backwards" },
  );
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

/** What the rest of the line holds, wherever the changed text is nested. */
function* afterText(root: Element) {
  const line = root.closest("[data-roll-line]") ?? root.parentElement;
  for (let node: Element | null = root; node && node !== line; node = node.parentElement)
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) yield next;
}

/** As wide as a digit, and empty. */
const NO_DIGIT = "\u2007";

/** Gives a number that gains a digit a column for it to roll in. */
function withColumns(split: RollSplit): RollSplit {
  return split.numeric ? { ...split, from: split.from.padStart(split.to.length, NO_DIGIT) } : split;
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
  from = text,
  className,
  ...props
}: {
  readonly text: string;
  /** What the line this one takes over from said. */
  readonly from?: string | undefined;
} & Omit<ComponentProps<"span">, "children" | "ref">) {
  const enabled = use(TranscriptStyleCtx) !== "terminal";
  const rootRef = useRef<HTMLSpanElement>(null);
  const suffixRef = useRef<HTMLSpanElement>(null);
  const mountedAt = useRef<number>(undefined);
  const [roll, setRoll] = useState<RollState>({
    text: from,
    split: null,
    version: 0,
    fromLeft: 0,
    fromWidth: 0,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the old text before replacement, then coordinates the rendered text with its animation and overflow behavior.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    const now = performance.now();
    mountedAt.current ??= now;
    if (roll.text !== text) {
      // A row that is still coming in just says the new words.
      const row = root.closest<HTMLElement>(".step-row-enter");
      const entering =
        row !== null &&
        now - mountedAt.current < ENTERING_MS + (Number.parseFloat(row.style.animationDelay) || 0);
      const split =
        enabled && !entering && !prefersReducedMotion()
          ? withColumns(splitRoll(roll.text, text))
          : null;
      // Digits roll in place, so where the text was does not matter to them.
      const before = split && !split.numeric ? measureText(root) : undefined;
      setRoll({
        text,
        // A count that loses a digit has no column to roll it in.
        split: split?.numeric && split.from.length !== split.to.length ? null : split,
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
    // Asked before anything below moves, while the page is still laid out.
    const plays = root
      .getAnimations({ subtree: true })
      .some((each) => each instanceof CSSAnimation);
    // A new digit rolls in at the front, and pushes what follows it over.
    if (roll.split.numeric && roll.split.from.startsWith(NO_DIGIT)) {
      const columns = [...root.querySelectorAll(".digit-roll")];
      const added = roll.split.from.lastIndexOf(NO_DIGIT) + 1;
      const by = -added * (columns[0]?.getBoundingClientRect().width ?? 0);
      for (const element of [...columns.slice(added), suffixRef.current, ...afterText(root)])
        if (element && by)
          carryFrom(
            element,
            { transform: `translateX(${by}px)` },
            { transform: "translateX(0)" },
            { duration: MOTION_MS, easing: ARRIVE_EASING },
          );
    }
    const widthDelta = roll.fromWidth - after.width;
    // Digit rolls include an offscreen accessible copy in the range. Its negative
    // margin must never shift the timer or the text beside it.
    if (!roll.split.numeric && Math.abs(widthDelta) >= 0.5) {
      // The right edge of a shorter verb travels with its object.
      const incoming = root.querySelector(".minimal-word-in");
      if (incoming && root.hasAttribute("data-tool-verb"))
        glide(incoming, widthDelta, SWAP_WAIT_MS);
      if (suffixRef.current) glide(suffixRef.current, widthDelta, SWAP_WAIT_MS);
      for (const next of afterText(root)) glide(next, widthDelta, SWAP_WAIT_MS);
    }
    // The line itself moved (its status glyph left as it settled): glide it home.
    const leftDelta = roll.fromLeft - after.left;
    if (!roll.split.numeric && Math.abs(leftDelta) >= 0.5 && root.parentElement)
      glide(root.parentElement, leftDelta);
    // Nothing plays here, so no end of it would come: the line is plain text at once.
    if (!plays)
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
        <span key={roll.version} className="roll-word relative">
          <span aria-hidden="true" className="roll-out" data-from={split.from} />
          <span className="roll-word minimal-word-in">{split.to}</span>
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
  return (
    <>
      <span className="sr-only">{to}</span>
      <span aria-hidden="true">
        {Array.from(to, (digit, index) => {
          const previous = from[index];
          if (previous === digit && !from.startsWith(NO_DIGIT)) return digit;
          if (previous === digit)
            return (
              <span key={index} className="digit-roll">
                {digit}
              </span>
            );
          return (
            <span key={index} className="digit-roll" data-direction={direction}>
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
