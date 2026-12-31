import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "./observeResize";

/**
 * Mirrors the motion tokens in index.css. New content resolves on the arrival curve, what the
 * reader opens or moves rides the house spring, and reflow eases both ways on the move curve.
 */
export const ARRIVE_MS = 280;
export const ROW_STAGGER_MS = 45;
export const MAX_ROW_DELAY_MS = ROW_STAGGER_MS * 4;
export const ARRIVE_EASING = "cubic-bezier(0.33, 1, 0.68, 1)";
/**
 * One view for another in the same place. The old one is all but gone before the new one shows, so
 * no two texts are read over each other.
 */
export const FADE_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";
export const FADE_IN_MS = 180;
export const FADE_OUT_MS = 120;
export const FADE_WAIT_MS = 40;
export const FADES_IN = [{ opacity: 0 }, { opacity: 1 }];
export const FADES_OUT = [{ opacity: 1 }, { opacity: 0 }];
export const MOTION_MS = 280;
/** What a press unfolds and folds: the panel, the rows around it and its chevron share a clock. */
export const OPEN_MS = 400;
export const CLOSE_MS = 300;
export const ADJUST_MS = 220;
export const FEEDBACK_MS = 140;
export const MOVE_MS = 280;
export const MOVE_EASING = "cubic-bezier(0.65, 0, 0.35, 1)";
/** How far along the move curve is, from 0 to 1, that part of its time in. */
export function moveAt(part: number) {
  if (part <= 0) return 0;
  if (part >= 1) return 1;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 16; step++) {
    const at = (low + high) / 2;
    const x = 3 * 0.65 * at * (1 - at) ** 2 + 3 * 0.35 * at ** 2 * (1 - at) + at ** 3;
    if (x < part) low = at;
    else high = at;
  }
  const at = (low + high) / 2;
  return at * at * (3 - 2 * at);
}

/**
 * The house spring, shared with the phone app: critically damped, at rest after GLIDE_MS. Shorter
 * moves run the same curve faster. As an easing it runs on the compositor.
 */
export const GLIDE_MS = 480;
export const GLIDE_OMEGA = 17;
const GLIDE_RATE = GLIDE_OMEGA * (GLIDE_MS / 1000);
const springAt = (part: number) => 1 - (1 + GLIDE_RATE * part) * Math.exp(-GLIDE_RATE * part);
/** How far along the house spring is, from 0 to 1, that part of its time in. */
export const glideAt = (part: number) => springAt(Math.min(1, Math.max(0, part))) / springAt(1);
/** Where it is at its fastest. */
export const GLIDE_PEAK = glideAt(1 / GLIDE_RATE);
export const GLIDE_EASING = `linear(${Array.from({ length: 49 }, (_, index) =>
  glideAt(index / 48).toFixed(4),
).join(", ")})`;
export const DISCLOSURE_EASING = GLIDE_EASING;

const carried = new WeakMap<Element, Animation>();

/**
 * Carries an element from where it was seen to where layout has put it. A second change adds to
 * the first and bends it. One alone runs on the compositor. What is added to something runs on
 * the page, and stalls whenever the page is busy.
 */
export function carryFrom(
  element: Element,
  from: Keyframe,
  to: Keyframe,
  timing: KeyframeAnimationOptions,
) {
  const bends = carried.get(element)?.playState === "running";
  const carry = element.animate([from, to], { ...timing, composite: bends ? "add" : "replace" });
  carried.set(element, carry);
  return carry;
}

export function motionPreference(element: HTMLElement) {
  const view = element.ownerDocument.defaultView;
  if (!view || element.ownerDocument.hidden || !element.animate) return "off";
  const style = view.getComputedStyle(element.ownerDocument.documentElement);
  if (style.getPropertyValue("--t3-motion-enabled").trim() === "0") return "off";
  return style.getPropertyValue("--t3-reduced-motion").trim() === "always-reduce" ||
    view.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "fade"
    : "full";
}

// Keep the input state on the body. A pop-out mirrors the main root's attributes,
// but keyboard use in one window must not change motion in the other.
export function installInteractionMotion(doc: Document) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    doc.body.removeAttribute("data-keyboard-action");
  };
  const key = (event: KeyboardEvent) => {
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    clearTimeout(timer);
    doc.body.toggleAttribute("data-keyboard-action", true);
    timer = setTimeout(clear, 500);
  };
  doc.addEventListener("keydown", key, true);
  doc.addEventListener("pointerdown", clear, true);
  return () => {
    clear();
    doc.removeEventListener("keydown", key, true);
    doc.removeEventListener("pointerdown", clear, true);
  };
}

export function allowsInteractionMotion(node: HTMLElement) {
  return (
    !node.ownerDocument.body.hasAttribute("data-keyboard-action") &&
    motionPreference(node) === "full"
  );
}

export function resolveSurface(node: HTMLElement | null | undefined) {
  if (!node) return;
  const current = node.getAnimations().find((effect) => effect.id === "surface-change");
  if (!allowsInteractionMotion(node)) {
    current?.cancel();
    return;
  }
  const opacity = current ? getComputedStyle(node).opacity : "0.72";
  current?.cancel();
  node.animate([{ opacity }, { opacity: 1 }], {
    id: "surface-change",
    duration: FEEDBACK_MS,
    easing: DISCLOSURE_EASING,
  });
}

/**
 * Resolve a changed surface without remounting its controls, virtual list or webview. `continues`
 * tells when a new identity still names what is on screen.
 */
export function useSurfaceChange<T extends HTMLElement, Identity = unknown>(
  identity: Identity,
  selector?: string,
  continues?: (previous: Identity, next: Identity) => boolean,
) {
  const ref = useRef<T>(null);
  const last = useRef(identity);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resumes an interrupted opacity change from the visible frame.
  useLayoutEffect(() => {
    const previous = last.current;
    last.current = identity;
    if (Object.is(previous, identity) || continues?.(previous, identity)) return;
    const node = selector ? ref.current?.querySelector<HTMLElement>(selector) : ref.current;
    resolveSurface(node);
  }, [identity, selector, continues]);
  return ref;
}

// The house spring at the length of an open.
const SPRING_OMEGA = GLIDE_RATE / (OPEN_MS / 1000);
const SETTLE_DISTANCE_PX = 0.5;
const SETTLE_VELOCITY_PX_S = 20;
const MAX_FRAME_S = 0.064;

export interface SpringChase {
  readonly running: boolean;
  readonly value: number;
  /** Chase `target`; an idle chase starts from `from`, at rest. */
  readonly to: (from: number, target: number) => void;
  /** Move a running chase's position and target together, keeping its velocity. */
  readonly shift: (by: number) => void;
  readonly stop: () => void;
}

/** Retargeting preserves velocity, so a target that keeps moving is followed without steps. */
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
      velocity = 0;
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

const LAND_HEIGHT_EVENT = "land-height";

/** Puts every box growing under `root` at its full height, for a caller that moves them as one. */
export function landGrowingHeights(root: HTMLElement) {
  for (const box of root.querySelectorAll('[data-glide="grow"]')) {
    box.dispatchEvent(new Event(LAND_HEIGHT_EVENT));
  }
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
    if (outer === null || content === null || typeof ResizeObserver === "undefined") return;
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
    // What a key press opened takes its size at once, also when its content comes later.
    const still = () =>
      disabledRef.current ||
      document.hidden ||
      prefersReducedMotion() ||
      outer.closest(".activity-disclosure-panel[data-instant]") !== null;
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
    const land = () => {
      if (!chase.running || collapsedRef.current) return;
      chase.stop();
      settle();
    };
    outer.addEventListener(LAND_HEIGHT_EVENT, land);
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
        outer.removeEventListener(LAND_HEIGHT_EVENT, land);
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

/** Lets the closed state draw once before the entrance and keeps an exiting element mounted through its glide. */
export function usePresence(open: boolean): { readonly mounted: boolean; readonly shown: boolean } {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!open && shown) setShown(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Animation timing advances presence.
  useEffect(() => {
    if (open && !shown) {
      // A first callback can still run ahead of the frame that draws the closed state, and with
      // nothing drawn to start from the element would arrive in place.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setShown(true));
      });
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
