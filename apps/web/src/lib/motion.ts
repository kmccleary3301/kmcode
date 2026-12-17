import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "./observeResize";

/**
 * One length for transcript motion: opening, closing, glides, swaps, rolls.
 * Mirrors `--motion-duration` in index.css for motion that JS drives.
 */
export const MOTION_MS = 250;

// Critically damped: no overshoot, ~99% settled at MOTION_MS (e^-6.5 * 7.5).
const SPRING_OMEGA = 6.5 / (MOTION_MS / 1000);
const SETTLE_DISTANCE_PX = 0.5;
const SETTLE_VELOCITY_PX_S = 20;
const MAX_FRAME_S = 0.064;

export interface SpringChase {
  readonly running: boolean;
  readonly value: number;
  /** Chase `target`; an idle chase starts from `from`, already moving. */
  readonly to: (from: number, target: number) => void;
  /** Move a running chase's position and target together, keeping its velocity. */
  readonly shift: (by: number) => void;
  readonly stop: () => void;
}

/**
 * Retargeting preserves velocity. An idle start launches at ω·distance for an
 * immediate critically damped glide.
 */
export function createSpringChase(
  write: (value: number) => void,
  onSettle: () => void,
): SpringChase {
  let value = 0;
  let velocity = 0;
  let target = 0;
  let last = 0;
  let frame: number | null = null;
  const step = (now: number) => {
    const dt = Math.min(MAX_FRAME_S, Math.max(0, (now - last) / 1000));
    last = now;
    const offset = value - target;
    const decay = Math.exp(-SPRING_OMEGA * dt);
    const pull = velocity + SPRING_OMEGA * offset;
    const nextOffset = (offset + pull * dt) * decay;
    velocity = (velocity - SPRING_OMEGA * pull * dt) * decay;
    value = target + nextOffset;
    if (Math.abs(nextOffset) < SETTLE_DISTANCE_PX && Math.abs(velocity) < SETTLE_VELOCITY_PX_S) {
      value = target;
      velocity = 0;
      frame = null;
      write(value);
      onSettle();
      return;
    }
    write(value);
    frame = requestAnimationFrame(step);
  };
  return {
    get running() {
      return frame !== null;
    },
    get value() {
      return value;
    },
    to(from, nextTarget) {
      target = nextTarget;
      if (frame !== null) return;
      value = from;
      velocity = SPRING_OMEGA * (nextTarget - from);
      last = performance.now();
      frame = requestAnimationFrame(step);
    },
    shift(by) {
      value += by;
      target += by;
    },
    stop() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      velocity = 0;
    },
  };
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Holds the outer height before ResizeObserver delivery so virtualized rows
 * never measure a gap. Callback refs attach content that mounts later.
 */
export function useSmoothHeight<Outer extends HTMLElement, Content extends HTMLElement>(
  disabled: boolean,
  { collapsed = false }: { collapsed?: boolean } = {},
) {
  // Ref objects avoid commit-phase re-renders from setter refs when virtualized rows mount.
  const outerRef = useRef<Outer | null>(null);
  const contentRef = useRef<Content | null>(null);
  const attachedRef = useRef<{
    readonly outer: Outer;
    readonly content: Content;
    readonly detach: () => void;
  } | null>(null);
  const disabledRef = useRef(disabled);
  const collapsedRef = useRef(collapsed);
  const glideRef = useRef<(() => void) | null>(null);
  const restRef = useRef<(() => void) | null>(null);
  // Layout effect: the resize that a render causes is observed before paint,
  // and must already see that render's gate. Enabling pins the box at the
  // height it showed before this render, so the change glides from there.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs the disabled prop with the mounted height controller.
  useLayoutEffect(() => {
    disabledRef.current = disabled;
    restRef.current?.();
  });

  // Runs after every commit and reattaches only when either element changed.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the ResizeObserver and attached height styles in sync with mounted nodes.
  useEffect(() => {
    const outer = outerRef.current;
    const content = contentRef.current;
    const attached = attachedRef.current;
    if (attached !== null && attached.outer === outer && attached.content === content) return;
    attached?.detach();
    attachedRef.current = null;
    if (outer === null || content === null || typeof ResizeObserver === "undefined") {
      outer?.removeAttribute("data-arriving");
      return;
    }
    const style = getComputedStyle(outer);
    const chrome =
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth);
    // The observer passes the content's exact border-box height; elsewhere
    // offsetHeight (rounded) stands in, outside any observer callback.
    const naturalHeight = (contentHeight?: number) => {
      if (collapsedRef.current) return 0;
      const max = parseFloat(getComputedStyle(outer).maxHeight);
      const height = (contentHeight ?? content.offsetHeight) + chrome;
      return Number.isFinite(max) ? Math.min(height, max) : height;
    };
    const still = () => disabledRef.current || document.hidden || prefersReducedMotion();
    const followingDescendant = () =>
      content.querySelector('[data-glide="grow"], [data-glide="shrink"]') !== null;
    let settleTimer: number | undefined;
    let settledHeight = naturalHeight();
    const release = () => {
      window.clearTimeout(settleTimer);
      outer.style.height = "";
      delete outer.dataset.glide;
    };
    // Resting: pinned at the settled height when gliding is allowed, unpinned
    // (following layout) when still or while a descendant glides.
    const rest = () => {
      if (chase.running || collapsedRef.current) return;
      outer.style.height = still() || followingDescendant() ? "" : `${settledHeight}px`;
    };
    // Landed: the edge fade eases out so the last line settles to full
    // contrast instead of popping. A collapsed box holds 0 until its owner
    // unmounts it.
    const settle = () => {
      if (collapsedRef.current) return;
      rest();
      outer.dataset.glide = "settle";
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        delete outer.dataset.glide;
      }, MOTION_MS);
    };
    const chase = createSpringChase((height) => {
      outer.style.height = `${height}px`;
    }, settle);
    const glideTo = (fromHeight: number, nextHeight: number) => {
      window.clearTimeout(settleTimer);
      // Resting ancestors stop holding and follow this glide live. They hold
      // the same height they show, so unpinning them resizes nothing.
      for (
        let ancestor = outer.parentElement?.closest<HTMLElement>("[data-smooth-height]");
        ancestor;
        ancestor = ancestor.parentElement?.closest<HTMLElement>("[data-smooth-height]")
      ) {
        if (ancestor.dataset.glide !== "grow" && ancestor.dataset.glide !== "shrink") {
          ancestor.style.height = "";
        }
      }
      outer.dataset.glide = nextHeight > fromHeight ? "grow" : "shrink";
      outer.style.height = `${fromHeight}px`;
      chase.to(fromHeight, nextHeight);
    };
    outer.dataset.smoothHeight = "";
    if (outer.hasAttribute("data-arriving")) {
      outer.removeAttribute("data-arriving");
      if (!still()) glideTo(0, settledHeight);
    }
    rest();

    // Runs inside the ResizeObserver callback, so it must not change the box's
    // size: a held box glides from the height it already shows, and an
    // unpinned box already shows the change, so it adopts it and rests there.
    const glide = (entries?: readonly ResizeObserverEntry[]) => {
      const nextHeight = naturalHeight(entries?.at(-1)?.borderBoxSize[0]?.blockSize);
      if (Math.abs(nextHeight - settledHeight) < 1) return;
      const fromHeight = chase.running ? chase.value : settledHeight;
      settledHeight = nextHeight;
      // Collapsing comes from a layout effect, not the observer, so an
      // unpinned box may still glide to 0.
      const holding = chase.running || outer.style.height !== "" || collapsedRef.current;
      const followDescendant = !collapsedRef.current && !chase.running && followingDescendant();
      if (!holding || followDescendant || still()) {
        chase.stop();
        release();
        rest();
        return;
      }
      glideTo(fromHeight, nextHeight);
    };
    glideRef.current = glide;
    restRef.current = rest;
    const stopObserving = observeResize(content, glide);
    attachedRef.current = {
      outer,
      content,
      detach: () => {
        glideRef.current = null;
        restRef.current = null;
        stopObserving();
        chase.stop();
        release();
        delete outer.dataset.smoothHeight;
      },
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Detaches the observer and spring and removes their mounted DOM styles on unmount.
  useEffect(
    () => () => {
      attachedRef.current?.detach();
      attachedRef.current = null;
    },
    [],
  );

  // Collapsing changes the target, not the content, so no resize reports it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates the smooth-height DOM target when collapsed changes.
  useLayoutEffect(() => {
    collapsedRef.current = collapsed;
    glideRef.current?.();
  }, [collapsed]);

  return { outerRef, contentRef };
}

/** Remains true after a live value transition, not on initial or restored mounts. */
export function useChangedSinceMount<T>(value: T): boolean {
  const [seen, setSeen] = useState({ value, changed: false });
  if (!Object.is(seen.value, value)) {
    setSeen({ value, changed: true });
    return true;
  }
  return seen.changed;
}

/** Delays entrance by one frame and keeps an exiting element mounted through its glide. */
export function usePresence(open: boolean): { readonly mounted: boolean; readonly shown: boolean } {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!open && shown) setShown(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Animation timing advances presence.
  useEffect(() => {
    if (open && !shown) {
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }
    if (!open && mounted) {
      let timer: number | undefined;
      const frame = requestAnimationFrame(() => {
        timer = window.setTimeout(() => setMounted(false), MOTION_MS);
      });
      return () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
      };
    }
    return undefined;
  }, [open, shown, mounted]);
  return { mounted, shown };
}

export interface PresentItem<T> {
  readonly item: T;
  readonly key: string;
  /** Removed from the source list; render it collapsing until it drops. */
  readonly exiting: boolean;
}

/** Retains removed items for one motion interval so they can collapse in place. */
export function usePresentList<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  animate = true,
): readonly PresentItem<T>[] {
  const [previous, setPrevious] = useState(items);
  const [exiting, setExiting] = useState<ReadonlyMap<string, { item: T; index: number }>>(
    () => new Map(),
  );
  if (previous !== items) {
    setPrevious(items);
    if (animate) {
      const live = new Set(items.map(keyOf));
      const next = new Map(exiting);
      for (const key of live) next.delete(key);
      previous.forEach((item, index) => {
        const key = keyOf(item);
        if (!live.has(key)) next.set(key, { item, index });
      });
      if (next.size > 0 || exiting.size > 0) setExiting(next);
    }
  }
  if (!animate && exiting.size > 0) setExiting(new Map());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Timer completion drops collapsed exits.
  useEffect(() => {
    if (exiting.size === 0) return;
    const timer = window.setTimeout(() => setExiting(new Map()), MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [exiting]);

  const present: PresentItem<T>[] = items.map((item) => ({
    item,
    key: keyOf(item),
    exiting: false,
  }));
  for (const entry of exiting) {
    const [key, { item, index }] = entry;
    present.splice(Math.min(index, present.length), 0, { item, key, exiting: true });
  }
  return present;
}
