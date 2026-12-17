import { useEffect, useLayoutEffect, useRef } from "react";
import { createSpringChase, prefersReducedMotion } from "./motion";
import { observeResize } from "./observeResize";

/** Holds slack briefly so nearby end growth can refill it without a visible gap. */
const END_SLACK_HOLD_MS = 200;
const END_SLACK_RELEASE_MS = 400;
/** The slack never takes more than this share of the viewport. */
const END_SLACK_MAX_SHARE = 0.5;
/** A scroll this soon after the reader's own input is theirs. */
const READER_INTENT_MS = 1000;
/** Small end growth glides; large loads and switches land at once. */
const END_GLIDE_MAX_SHARE = 0.5;

/**
 * Pins the live transcript after LegendList commits; reader input detaches it.
 * Slack absorbs end shrink; anchor compensation preserves rows above the viewport.
 */
export function useEndFollow({
  scroller,
  footer,
  follows,
  live,
}: {
  readonly scroller: HTMLElement | null;
  readonly footer: HTMLElement | null;
  readonly follows: boolean;
  /** The turn is running, so freed space at the end may be refilled. */
  readonly live: boolean;
}) {
  const followsRef = useRef(follows);
  const liveRef = useRef(live);
  const attachedRef = useRef(true);
  const scheduleRef = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs follow/live props with the mounted scroll observer.
  useLayoutEffect(() => {
    followsRef.current = follows;
    liveRef.current = live;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the resize observer and input listeners attached to the scroller and footer.
  useEffect(() => {
    const content = scroller?.firstElementChild;
    const footerBox = footer?.parentElement ?? null;
    if (!scroller || !(content instanceof HTMLElement) || typeof ResizeObserver === "undefined") {
      return;
    }
    let previousTop = scroller.scrollTop;
    let intentAt = Number.NEGATIVE_INFINITY;
    let pointerHeld = false;
    let rowsEnd: number | undefined;
    let releaseTimer: number | undefined;
    let queued = false;
    let anchor: { readonly row: Element; readonly offset: number } | undefined;
    const contentOffset = (row: Element) =>
      row.getBoundingClientRect().top - content.getBoundingClientRect().top;
    const markAnchor = () => {
      const box = scroller.getBoundingClientRect();
      let row = scroller.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + 1);
      // LegendList positions each row as a child of the box inside `content`.
      while (row !== null && row.parentElement?.parentElement !== content) row = row.parentElement;
      anchor = row === null ? undefined : { row, offset: contentOffset(row) };
    };
    const following = () => attachedRef.current && followsRef.current;
    const chase = createSpringChase(
      (value) => {
        scroller.scrollTop = value;
        previousTop = scroller.scrollTop;
      },
      () => pin(),
    );
    const pin = () => {
      if (!following()) return;
      const end = scroller.scrollHeight - scroller.clientHeight;
      const from = scroller.scrollTop;
      if (end - from <= 0.5 && !chase.running) return;
      // Only the end growing under the offset this hook last wrote glides; an
      // offset something else moved (a clamp, a list correction) snaps back.
      const grew = Math.abs(from - previousTop) <= 1;
      if (
        grew &&
        (chase.running ||
          ((liveRef.current || end - from <= scroller.clientHeight * END_GLIDE_MAX_SHARE) &&
            !prefersReducedMotion()))
      ) {
        chase.to(from, end);
        return;
      }
      chase.stop();
      scroller.scrollTop = end;
      previousTop = scroller.scrollTop;
    };
    const setSlack = (height: number, release: boolean) => {
      if (!footerBox) return;
      footerBox.style.transition = release
        ? `margin-top ${END_SLACK_RELEASE_MS}ms var(--ease-disclosure)`
        : "";
      footerBox.style.marginTop = height > 0 ? `${height}px` : "";
    };
    const absorb = () => {
      if (!footerBox) return;
      // The computed margin is the live value mid-release.
      const slack = Number.parseFloat(getComputedStyle(footerBox).marginTop) || 0;
      const end =
        footerBox.getBoundingClientRect().top - content.getBoundingClientRect().top - slack;
      const delta = rowsEnd === undefined ? 0 : end - rowsEnd;
      rowsEnd = end;
      // Once the turn ends nothing arrives to refill freed space: the end
      // takes the shrink and leftover slack glides shut now.
      if (!liveRef.current) {
        if (slack > 0) {
          window.clearTimeout(releaseTimer);
          setSlack(0, !prefersReducedMotion());
        }
        return;
      }
      if (!following()) return;
      const above =
        anchor !== undefined && anchor.row.isConnected
          ? contentOffset(anchor.row) - anchor.offset
          : 0;
      const endDelta = delta - above;
      if (Math.abs(endDelta) >= 0.5) {
        const next = Math.min(
          Math.max(0, slack - endDelta),
          scroller.clientHeight * END_SLACK_MAX_SHARE,
        );
        setSlack(next, false);
        window.clearTimeout(releaseTimer);
        if (next > 0) {
          releaseTimer = window.setTimeout(
            () => setSlack(0, !prefersReducedMotion()),
            END_SLACK_HOLD_MS,
          );
        }
      }
      if (Math.abs(above) >= 0.5) {
        // `previousTop` is the offset before this commit; a shrink above may
        // already have clamped the live one.
        if (chase.running) chase.shift(above);
        scroller.scrollTop = previousTop + above;
        previousTop = scroller.scrollTop;
      }
    };
    const settle = () => {
      absorb();
      pin();
      markAnchor();
    };
    // LegendList commits row measurements in a microtask; wait two hops before settling.
    const schedule = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() =>
        queueMicrotask(() => {
          queued = false;
          settle();
        }),
      );
    };
    const onIntent = () => {
      intentAt = performance.now();
      chase.stop();
    };
    const onPointerDown = () => {
      pointerHeld = true;
      onIntent();
    };
    const onPointerUp = () => {
      if (!pointerHeld) return;
      pointerHeld = false;
      onIntent();
    };
    const onKeyIntent = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      if (
        target === scroller.ownerDocument.body ||
        (target instanceof Node && scroller.contains(target))
      ) {
        onIntent();
      }
    };
    // A scroll is the reader's when it follows their input (a scrollbar drag
    // holds intent until release); any other scroll is the list's own.
    const onScroll = () => {
      const top = scroller.scrollTop;
      if (scroller.scrollHeight - scroller.clientHeight - top <= 2) {
        attachedRef.current = true;
      } else if (pointerHeld || performance.now() - intentAt < READER_INTENT_MS) {
        if (top < previousTop - 1) attachedRef.current = false;
      } else {
        pin();
      }
      previousTop = scroller.scrollTop;
      markAnchor();
    };
    // The viewport and the footer (composer inset, status line) resize
    // outside LegendList's measurement; neither is written to here.
    const stopObserving = observeResize(footer === null ? scroller : [scroller, footer], settle);
    const doc = scroller.ownerDocument;
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", onIntent, { passive: true });
    scroller.addEventListener("touchmove", onIntent, { passive: true });
    scroller.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    doc.addEventListener("keydown", onKeyIntent);
    scheduleRef.current = schedule;
    return () => {
      scheduleRef.current = null;
      stopObserving();
      window.clearTimeout(releaseTimer);
      chase.stop();
      setSlack(0, false);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onIntent);
      scroller.removeEventListener("touchmove", onIntent);
      scroller.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      doc.removeEventListener("keydown", onKeyIntent);
    };
  }, [scroller, footer]);
  /** Re-measure and re-pin once the list has committed its next layout. */
  const settle = () => scheduleRef.current?.();
  return { attachedRef, settle };
}
