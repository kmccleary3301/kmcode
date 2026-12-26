import type { LegendListRef } from "@legendapp/list/react";
import { useRef, useState, type RefObject } from "react";
import { advanceReplayScroll } from "../chat/rowGlide";
import { navigationReleasesFollow, type TimelineViewport } from "../chat/timelineViewport";

// Legend's animated end pins queue behind each other when several rows arrive per frame.
// Follow the latest measured edge instead, with one interruptible animation per viewport.
export function useReplayViewport(listRef: RefObject<LegendListRef | null>) {
  const [detached, setDetached] = useState(false);
  const jump = useRef<(() => void) | null>(null);

  const attach = (viewport: TimelineViewport) => {
    const list = listRef.current;
    if (!list) return () => {};
    const node = viewport.scrollNode;
    let following = true;
    let frame: number | null = null;
    let last = 0;
    let velocity = 0;
    let seeking = false;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const gap = () => node.scrollHeight - node.clientHeight - node.scrollTop;
    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      velocity = 0;
      last = 0;
      seeking = false;
    };
    const advance = (now: number) => {
      frame = null;
      const distance = gap();
      if (distance <= 1 || seeking || reducedMotion.matches) {
        if (distance > 0) advanceReplayScroll(node, distance);
        stop();
        return;
      }
      const dt = last ? Math.min(32, now - last) : 16;
      last = now;
      // Ease toward the moving target, not a stale scrollHeight. Keep some of each
      // viewport in common even when a whole table or a terminal block lands at once.
      // Normally take at least 230ms per page. Narrow panes wrap more lines;
      // above a page of backlog, increase the cap instead of trailing by seconds.
      const limit = Math.max(node.clientHeight / 230, distance / 280);
      const target = Math.min(limit, distance / 128);
      velocity += (target - velocity) * (1 - Math.exp(-dt / 56));
      advanceReplayScroll(node, Math.min(distance, Math.max(1, velocity * dt)));
      frame = requestAnimationFrame(advance);
    };
    const schedule = () => {
      if (following && frame === null) frame = requestAnimationFrame(advance);
    };
    let previousTop = node.scrollTop;
    const release = () => {
      if (!following) return;
      following = false;
      previousTop = node.scrollTop;
      stop();
      list.cancelScroll();
      viewport.followReleased();
      setDetached(true);
    };
    const resume = () => {
      following = true;
      setDetached(false);
    };
    const onScroll = () => {
      if (following) return;
      const top = node.scrollTop;
      // A clamp after a fold or resize isn't a request to resume.
      if (top > previousTop && gap() <= 1) resume();
      previousTop = top;
    };
    const unsubscribe = viewport.subscribe((navigation) => {
      // A tap while catching up is not a scroll. A drag, including a text
      // selection, must interrupt before the next scheduled frame can write.
      if (navigation.source === "touch" || navigation.source === "selection-drag") {
        if (node.scrollTop > 0 && (navigation.source === "touch" || navigation.active)) release();
        return;
      }
      if (
        navigationReleasesFollow(navigation, {
          contentScrollsUp: () => node.scrollHeight > node.clientHeight,
          awayFromEnd: () => frame === null && gap() > 1,
        })
      )
        release();
    });
    jump.current = () => {
      list.cancelScroll();
      resume();
      seeking = true;
      schedule();
    };
    const unlisten = list.getState().listen("totalSize", schedule);
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      stop();
      jump.current = null;
      unsubscribe();
      unlisten();
      node.removeEventListener("scroll", onScroll);
    };
  };
  return { attach, detached, jumpToEnd: () => jump.current?.() };
}
