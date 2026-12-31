import type { LegendListRef } from "@legendapp/list/react";
import { useRef, useState, type RefObject } from "react";
import { GLIDE_OMEGA, motionPreference } from "~/lib/motion";
import { advanceReplayScroll } from "../chat/rowGlide";
import { navigationReleasesFollow, type TimelineViewport } from "../chat/timelineViewport";

/** A critically damped follow. Limit the pull, so a distant target accelerates
 * smoothly up to cruising speed. Retargeting never resets the velocity. */
export function advanceFollow(gap: number, velocity: number, height: number, seconds: number) {
  const limit = height * 2.5;
  const distance = Math.min(gap, (2 * limit) / GLIDE_OMEGA);
  const pull = velocity - GLIDE_OMEGA * distance;
  const decay = Math.exp(-GLIDE_OMEGA * seconds);
  return {
    by: Math.min(gap, distance + (pull * seconds - distance) * decay),
    velocity: (velocity - GLIDE_OMEGA * pull * seconds) * decay,
  };
}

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
    let fraction = 0;
    const gap = () => node.scrollHeight - node.clientHeight - node.scrollTop;
    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      velocity = 0;
      fraction = 0;
      last = 0;
      seeking = false;
    };
    const advance = (now: number) => {
      frame = null;
      const distance = gap();
      if (distance <= 0.5 || seeking || motionPreference(node) !== "full") {
        if (distance > 0) advanceReplayScroll(node, distance);
        stop();
        return;
      }
      const dt = Math.min(32, Math.max(0, now - last)) / 1000;
      last = now;
      const next = advanceFollow(distance - fraction, velocity, node.clientHeight, dt);
      velocity = next.velocity;
      // scrollTop quantizes to device pixels. Carry the fraction through the slow tail.
      const from = node.scrollTop;
      const by = fraction + next.by;
      advanceReplayScroll(node, by);
      fraction = by - (node.scrollTop - from);
      frame = requestAnimationFrame(advance);
    };
    const schedule = () => {
      if (following && frame === null) {
        last = performance.now();
        frame = requestAnimationFrame(advance);
      }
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
