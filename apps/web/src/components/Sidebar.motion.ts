import {
  allowsInteractionMotion,
  DISCLOSURE_EASING,
  FEEDBACK_MS,
  MOTION_MS,
  MOVE_EASING,
} from "~/lib/motion";

const motionTiming = { duration: 200, easing: MOVE_EASING };
const exitTiming = { duration: FEEDBACK_MS, easing: DISCLOSURE_EASING };
const rowTravel = (height: number) => Math.min(height, 4);
const MAX_MOVING_ROWS = 8;

type RowPosition = {
  top: number;
  left: number;
  width: number;
  height: number;
};

function progress(animation: Animation) {
  return animation.playState === "finished"
    ? 1
    : (animation.effect?.getComputedTiming().progress ?? 0);
}

/** Position the list so all direct children's offsetTop share an origin. */
export function createSidebarListMotion(parent: HTMLUListElement | HTMLOListElement) {
  let positions: Map<HTMLElement, RowPosition> | null = null;
  let disposed = false;
  const running = new Map<HTMLElement, { animation: Animation; offset: number }>();
  const entering = new Map<HTMLElement, { animation: Animation; travel: number }>();
  const exiting = new Map<HTMLElement, Animation>();
  let released: { tops: Map<HTMLElement, number>; scrollTop: number } | null = null;
  const scroller =
    typeof parent.closest === "function"
      ? parent.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
      : null;
  const originalPaddingBottom = parent.style.paddingBottom;
  let releasePadding = 0;
  let scrollTop = scroller?.scrollTop ?? 0;
  const setReleasePadding = (padding: number) => {
    releasePadding = padding;
    parent.style.paddingBottom = padding > 0 ? `${padding}px` : originalPaddingBottom;
  };
  const trimReleasePadding = () => {
    if (!scroller || releasePadding === 0) return;
    const top = scroller.scrollTop;
    const kept = releasePadding - (scroller.scrollHeight - scroller.clientHeight - top);
    // A short list fills the viewport, so padding shrinks its free space before it adds scroll
    // range and leaves no spare to measure. Keep it only while the position still needs it.
    setReleasePadding(0);
    if (top > scroller.scrollHeight - scroller.clientHeight) {
      setReleasePadding(kept);
      scroller.scrollTop = top;
    }
  };
  const trackScroll = () => {
    const nextTop = scroller?.scrollTop ?? 0;
    if (nextTop < scrollTop) trimReleasePadding();
    scrollTop = nextTop;
  };
  scroller?.addEventListener("scroll", trackScroll, { passive: true });

  const remainingOffset = (node: HTMLElement) => {
    const current = running.get(node);
    const run = current ? current.offset * (1 - progress(current.animation)) : 0;
    const entry = entering.get(node);
    const enter = entry ? entry.travel * (1 - progress(entry.animation)) : 0;
    return run + enter;
  };
  const clearFades = () => {
    for (const entry of entering.values()) entry.animation.cancel();
    for (const animation of exiting.values()) animation.cancel();
    for (const node of exiting.keys()) node.remove();
    entering.clear();
    exiting.clear();
  };
  const fadeOut = (node: HTMLElement, position: RowPosition, travel: number, shift: number) => {
    if (position.height === 0) return;
    const clone = node.cloneNode(true) as HTMLElement;
    for (const element of [clone, ...clone.querySelectorAll("*")]) {
      for (const attribute of Array.from(element.attributes)) {
        if (
          (attribute.name === "id" && element.namespaceURI !== "http://www.w3.org/2000/svg") ||
          attribute.name === "data-queued-message-id" ||
          attribute.name === "data-thread-item" ||
          attribute.name === "data-thread-selection-safe" ||
          attribute.name === "data-testid"
        ) {
          element.removeAttribute(attribute.name);
        }
      }
    }
    clone.setAttribute("aria-hidden", "true");
    clone.inert = true;
    Object.assign(clone.style, {
      position: "absolute",
      top: `${position.top + remainingOffset(node) + shift}px`,
      left: `${position.left}px`,
      width: `${position.width}px`,
      height: `${position.height}px`,
      margin: "0",
      boxSizing: "border-box",
      contentVisibility: "visible",
      transform: "none",
      transition: "none",
      pointerEvents: "none",
    });
    parent.append(clone);
    const entry = entering.get(node);
    const entryProgress = entry ? progress(entry.animation) : 1;
    const animation = clone.animate(
      [
        { opacity: entryProgress, transform: "translateY(0px)" },
        { opacity: 0, transform: `translateY(${travel}px)` },
      ],
      exitTiming,
    );
    exiting.set(clone, animation);
    animation.addEventListener(
      "finish",
      () => {
        clone.remove();
        exiting.delete(clone);
      },
      { once: true },
    );
  };

  const cancel = (node: HTMLElement) => {
    running.get(node)?.animation.cancel();
    running.delete(node);
    delete node.dataset.sidebarCarried;
  };
  const suspend = () => {
    for (const node of running.keys()) cancel(node);
    clearFades();
    positions = null;
    released = null;
  };
  const move = (node: HTMLElement, offset: number) => {
    cancel(node);
    const entry = entering.get(node);
    if (entry) entry.travel = 0;
    if (offset === 0 && !entry) return;
    // The lower-priority queued message passes behind the promoted one. Its text
    // and controls must disappear before their baselines cross.
    const yieldSpace = offset < 0 && node.hasAttribute("data-queued-message-id");
    const animation = node.animate(
      yieldSpace
        ? [
            { transform: `translateY(${offset}px)`, opacity: 1 },
            { opacity: 0, offset: 0.2 },
            { opacity: 0, offset: 0.8 },
            { transform: "none", opacity: 1 },
          ]
        : [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0px)" }],
      motionTiming,
    );
    running.set(node, { animation, offset });
    animation.addEventListener(
      "finish",
      () => {
        if (running.get(node)?.animation !== animation) return;
        running.delete(node);
        delete node.dataset.sidebarCarried;
      },
      { once: true },
    );
  };
  /** Rows that pass each other would print over one another. The one that goes furthest is
   * carried over the rest. */
  const carry = (moved: ReadonlyMap<HTMLElement, number>) => {
    const ways = [...moved.values()];
    if (!ways.some((way) => way > 0) || !ways.some((way) => way < 0)) return;
    const furthest = Math.max(...ways.map(Math.abs));
    const carried = [...moved].find(([, way]) => Math.abs(way) === furthest)?.[0];
    if (carried && !carried.hasAttribute("data-queued-message-id"))
      carried.dataset.sidebarCarried = "";
  };

  return {
    update(animate: boolean) {
      if (disposed) return;
      // A hidden list (the closed narrow sheet stays mounted) reports zero
      // offsets, which would make the first pass after it opens animate every row.
      if (parent.getClientRects().length === 0) {
        suspend();
        return;
      }
      if (released !== null && scroller !== null) {
        // Removing drag-only overflow can clamp the viewport. Keep only the space the release
        // position needs; scrolling back up removes it without moving any visible row.
        const missing = released.scrollTop - (scroller.scrollHeight - scroller.clientHeight);
        if (missing > 0) setReleasePadding(releasePadding + missing);
        scroller.scrollTop = released.scrollTop;
      }
      trimReleasePadding();
      const next = new Map(
        Array.from(parent.children)
          .filter((node): node is HTMLElement => node instanceof HTMLElement && !exiting.has(node))
          .map((node) => [
            node,
            {
              top: node.offsetTop,
              left: node.offsetLeft,
              width: node.offsetWidth,
              height: node.offsetHeight,
            },
          ]),
      );
      const enabled = (animate || released !== null) && allowsInteractionMotion(parent);
      // A removal near the bottom shrinks the list and the browser clamps scrollTop, moving
      // every row on screen; offsets include that shift so those rows slide instead of jump.
      let shift = 0;
      if (scroller !== null) {
        const max = scroller.scrollHeight - scroller.clientHeight;
        if (scrollTop > max && scroller.scrollTop >= max - 1)
          shift = scroller.scrollTop - scrollTop;
      }
      const movedDelta = new Map<HTMLElement, number>();
      const nextOrder = [...next.keys()];
      const oldOrder = positions === null ? [] : [...positions.keys()];
      const ridingDelta = (
        order: readonly HTMLElement[],
        index: number,
        retained: (node: HTMLElement) => boolean,
      ) => {
        for (let cursor = index - 1; cursor >= 0; cursor--) {
          const node = order[cursor]!;
          const delta = movedDelta.get(node);
          if (delta !== undefined) return delta;
          if (retained(node)) return remainingOffset(node);
        }
        return undefined;
      };
      let shouldAnimate = enabled && animate && positions !== null;
      if (shouldAnimate || (enabled && released)) {
        const origin = parent.getBoundingClientRect().top;
        const viewport = scroller?.getBoundingClientRect();
        const top = (viewport?.top ?? 0) - origin;
        const bottom =
          (viewport?.bottom ?? parent.ownerDocument.documentElement.clientHeight) - origin;
        const visible = (y: number, height: number) => y < bottom && y + height > top;
        // Count the whole move before starting any of it, including a drag release.
        let changes = 0;
        for (const [node, position] of next) {
          const previous = positions?.get(node);
          const previousTop = released ? released.tops.get(node) : previous && previous.top + shift;
          if (previousTop === position.top || (released && previousTop === undefined)) continue;
          const from = previousTop === undefined ? undefined : previousTop + remainingOffset(node);
          if (
            ++changes > MAX_MOVING_ROWS ||
            (from !== undefined && !visible(from, previous?.height ?? position.height)) ||
            !visible(position.top, position.height)
          ) {
            shouldAnimate = false;
            movedDelta.clear();
            break;
          }
          if (from !== undefined) movedDelta.set(node, from - position.top);
        }
        if (shouldAnimate && positions) {
          for (const [node, previous] of positions) {
            if (next.has(node)) continue;
            if (++changes > MAX_MOVING_ROWS || !visible(previous.top + shift, previous.height)) {
              shouldAnimate = false;
              break;
            }
          }
        }
      }
      if (!shouldAnimate) clearFades();
      else {
        for (const [node, position] of positions!) {
          if (next.has(node)) continue;
          const delta = ridingDelta(oldOrder, oldOrder.indexOf(node), (n) => next.has(n));
          fadeOut(node, position, delta === undefined ? rowTravel(position.height) : -delta, shift);
        }
      }
      for (const [node, entry] of entering) {
        if (!next.has(node)) {
          entry.animation.cancel();
          entering.delete(node);
        }
      }
      for (const node of running.keys()) {
        if (!shouldAnimate || !next.has(node)) cancel(node);
      }
      if (shouldAnimate) {
        for (const [index, node] of nextOrder.entries()) {
          const position = next.get(node)!;
          const previousTop = positions!.get(node)?.top;
          if (previousTop === undefined) {
            if (position.height > 0) {
              const delta = ridingDelta(nextOrder, index, (n) => positions!.has(n));
              const travel = delta === undefined ? -rowTravel(position.height) : delta;
              const animation = node.animate(
                [
                  {
                    opacity: 0,
                    transform: `translateY(${travel}px)`,
                  },
                  { opacity: 1, transform: "translateY(0px)" },
                ],
                { duration: MOTION_MS, easing: DISCLOSURE_EASING },
              );
              entering.set(node, { animation, travel });
              animation.addEventListener(
                "finish",
                () => {
                  if (entering.get(node)?.animation === animation) entering.delete(node);
                },
                { once: true },
              );
            }
            continue;
          }
          const delta = movedDelta.get(node);
          // Computed progress includes easing; carry forward only our translation, never dnd-kit's
          // transforms.
          if (delta !== undefined) move(node, delta);
        }
        carry(movedDelta);
      }
      if (released !== null) {
        for (const [node, delta] of movedDelta) move(node, delta);
        carry(movedDelta);
        released = null;
      }
      positions = next;
      if (scroller !== null) scrollTop = scroller.scrollTop;
    },
    release(labelHeight: number) {
      suspend();
      const offset = Math.min(labelHeight, scroller?.scrollTop ?? 0);
      const origin = parent.getBoundingClientRect().top + offset;
      released = {
        tops: new Map(
          Array.from(parent.children)
            .filter(
              (node): node is HTMLElement => node instanceof HTMLElement && !exiting.has(node),
            )
            .map((node) => [node, node.getBoundingClientRect().top - origin]),
        ),
        scrollTop: (scroller?.scrollTop ?? 0) - offset,
      };
    },
    suspend,
    dispose() {
      suspend();
      scroller?.removeEventListener("scroll", trackScroll);
      parent.style.paddingBottom = originalPaddingBottom;
      disposed = true;
    },
  };
}
