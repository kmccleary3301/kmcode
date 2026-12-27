import type { LegendListRef } from "@legendapp/list/react-native";

export const THREAD_FEED_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: { dataChange: true, itemLayout: true, layout: true },
} as const;

// Native content, viewport and inset measurements round separately. On a long
// thread they can disagree by more than LegendList's one-point edge epsilon.
export const THREAD_FEED_LANDING_TOLERANCE = 2;

// When an animated request hits the old content limit, LegendList only reissues
// non-animated targets. Leave normal, overlapping motion to its animator.
export function shouldCatchUpThreadFeed(
  state: {
    readonly distanceFromEnd: number;
    readonly scrollLength: number;
    readonly isFollowingEnd: boolean;
  },
  isDragging: boolean,
) {
  return (
    state.isFollowingEnd &&
    !isDragging &&
    state.scrollLength > 0 &&
    state.distanceFromEnd >= state.scrollLength
  );
}

// LegendList takes a viewport fraction. Keep the same small physical slop on a
// tablet as on a phone; a real drag away must not re-arm following.
export function threadFeedEndThreshold(viewportHeight: number) {
  return viewportHeight > 0 ? THREAD_FEED_LANDING_TOLERANCE / viewportHeight : 0;
}

const LANDING_STILL_FRAMES = 3;
const LANDING_LIMIT_MS = 700;
const LATE_ROWS_MS = 1_500;
// Longer than an animated follow of a streamed line, which must keep its own motion.
const LATE_ROWS_GAP = 48;
const SCROLL_REPORT_MS = 48;

/**
 * Rows and the card over the composer are still being measured when a thread opens, and the list
 * catches up on them a second later. This keeps it at its end through that, and reports when it has
 * come to rest there. Dragging the feed ends it.
 */
export function landAtThreadFeedEnd(input: {
  readonly list: () => LegendListRef | null;
  readonly isDragging: () => boolean;
  /** Whether the list already keeps clear of the card over the composer. */
  readonly clearsCard: () => boolean;
  readonly viewport?: () => { top: number; bottom: number } | undefined;
  readonly onLanded: () => void;
}): () => void {
  const startedAt = performance.now();
  let frame = 0;
  let stillFrames = 0;
  let landed = false;
  let contentLength = 0;
  let scrolledAt = -SCROLL_REPORT_MS;
  let previousTail: number | undefined;
  let previousBottom: number | undefined;
  const step = () => {
    const list = input.list();
    const elapsed = performance.now() - startedAt;
    const state = list?.getState();
    if (!list || !state) return;
    // A cold Android list can report detached before its first scroll. Wait for
    // the measured tail itself. Native owns subsequent changes, even with the IME up.
    if (input.viewport) {
      // A snapshot with no presented rows has no tail to measure. Reveal its
      // empty or working state and let native follow the first visible row.
      if (state.data.length === 0) {
        input.onLanded();
        return;
      }
      const clip = input.viewport();
      const tail = state.elementAtIndex(state.data.length - 1)?.getBoundingClientRect();
      const still =
        clip &&
        tail &&
        tail.height > 0 &&
        tail.width > 0 &&
        tail.bottom > clip.top &&
        tail.top < clip.bottom &&
        // A streaming row can grow every frame while its painted end stays still.
        tail.bottom === previousTail &&
        clip.bottom === previousBottom &&
        input.clearsCard() &&
        state.distanceFromEnd <= THREAD_FEED_LANDING_TOLERANCE;
      stillFrames = still ? stillFrames + 1 : 0;
      previousTail = tail?.bottom;
      previousBottom = clip?.bottom;
      if (input.isDragging() || stillFrames >= LANDING_STILL_FRAMES) input.onLanded();
      else frame = requestAnimationFrame(step);
      return;
    }
    const following = state.isFollowingEnd && !input.isDragging();
    if (!landed) {
      const still =
        state.distanceFromEnd <= THREAD_FEED_LANDING_TOLERANCE &&
        state.contentLength === contentLength &&
        input.clearsCard();
      stillFrames = still ? stillFrames + 1 : 0;
      contentLength = state.contentLength;
      if (!following || stillFrames >= LANDING_STILL_FRAMES || elapsed > LANDING_LIMIT_MS) {
        landed = true;
        input.onLanded();
      }
    }
    if (!following || elapsed > LATE_ROWS_MS) return;
    const gap = landed ? LATE_ROWS_GAP : THREAD_FEED_LANDING_TOLERANCE;
    if (state.distanceFromEnd > gap && elapsed - scrolledAt >= SCROLL_REPORT_MS) {
      scrolledAt = elapsed;
      void list.scrollToEnd({ animated: false });
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
