import { Component } from "react";
import { GLIDE_EASING, carryFrom, motionPreference } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { captureGhost } from "~/lib/pageGhost";
import type { ChatCanvasPreview } from "./chat/chatCanvasLayout";

/** What a chat holds that finds a new place when a panel beside or under it opens or closes. */
const PARTS = [
  ".messages-timeline-scroll",
  "[data-chat-composer-stack]",
  "[data-chat-header] nav",
  "[data-scroll-to-end]",
  "[data-thread-details-panel='inline']",
  // Another copy of it stands in the header while the panel is open.
  "[data-thread-panel-toggle]",
];
/** A panel that has to load first takes its room this much later at most. */
const LATE_MS = 2_000;

/** The transcript fills its pane, so a row in view tells where the text is. */
function landmark(part: HTMLElement) {
  if (!part.matches(".messages-timeline-scroll")) return part;
  const { top, bottom } = part.getBoundingClientRect();
  for (const row of part.querySelectorAll<HTMLElement>("[data-timeline-root]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom > top && box.top < bottom) return row;
  }
  return part;
}

const underneath = (part: HTMLElement) => part.scrollHeight - part.clientHeight - part.scrollTop;
/** A panel moves with everything in it. */
const find = (shell: HTMLElement, selector: string) =>
  Array.from(shell.querySelectorAll<HTMLElement>(selector)).find(
    (part) => !part.closest("[data-panel-slide]"),
  );

/**
 * A list that got shorter from below keeps its end, and its first rows are above it now. They were
 * on screen, so a copy of them leaves with the rest.
 */
function copyRowsAbove(list: HTMLElement, y: number) {
  const [, late = "0"] = getComputedStyle(list).translate.split(" ");
  const height = y + (Number.parseFloat(late) || 0);
  if (height < 1) return null;
  const { left, top, width } = list.getBoundingClientRect();
  const band = new DOMRect(left, top - height, width, height);
  const copy = captureGhost(
    list,
    Array.from(list.querySelectorAll<HTMLElement>("[data-timeline-root]")),
    "1",
    band,
  );
  copy?.cover(list);
  return copy && { node: copy.node, height };
}

/** One clock for everything that travels with a panel. */
const glideTiming = (shell: HTMLElement): KeyframeAnimationOptions => ({
  id: "pane-glide",
  duration: Number.parseFloat(
    getComputedStyle(shell).getPropertyValue("--panel-animation-duration"),
  ),
  easing: GLIDE_EASING,
});

/** Carries what the user let go of to where the layout put it, in step with the chat beside it. */
export function glideFrom(part: HTMLElement, x: number, y: number) {
  if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
  const shell = part.closest<HTMLElement>('[data-panel-animations="true"]');
  if (!shell || motionPreference(shell) !== "full") return;
  carryFrom(part, { translate: `${x}px ${y}px` }, { translate: "0px 0px" }, glideTiming(shell));
}

let stopWaiting: (() => void) | undefined;
let latest: symbol | undefined;
let rowsAbove: HTMLElement | undefined;

/** Call `play` once the new layout is there: every part travels from where it was painted. */
function captureParts(doc: Document) {
  stopWaiting?.();
  const shell = doc.querySelector<HTMLElement>('[data-panel-animations="true"]');
  const pane = shell && find(shell, "[data-chat-canvas]");
  if (!shell || !pane || motionPreference(shell) !== "full") return null;
  const parts = PARTS.flatMap((selector) => {
    const part = find(shell, selector);
    if (!part) return [];
    const mark = landmark(part);
    const { left, top } = mark.getBoundingClientRect();
    return [{ selector, part, mark, left, top, ended: underneath(part) < 2 }];
  });
  const play = () => {
    const moves = parts.flatMap(({ selector, mark, left, top, ended, ...old }) => {
      const part = old.part.isConnected ? old.part : find(shell, selector);
      const seen = mark.isConnected ? mark : part;
      if (!part || !seen) return [];
      // The list holds on to its end too, but only after this layout was painted.
      if (ended && underneath(part) >= 2) part.scrollTop = part.scrollHeight;
      const now = seen.getBoundingClientRect();
      // A part that is not shown has no place to come from.
      if (now.width === 0) return [];
      const x = left - now.left;
      const y = top - now.top;
      return Math.abs(x) >= 1 || Math.abs(y) >= 1 ? [{ part, x, y }] : [];
    });
    if (!moves.length) return;
    rowsAbove?.remove();
    const list = moves.find(({ part }) => part.matches(".messages-timeline-scroll"));
    const above = list && copyRowsAbove(list.part, list.y);
    rowsAbove = above?.node;
    const timing = glideTiming(shell);
    const run = Symbol("pane-glide");
    latest = run;
    shell.dataset.paneGliding = "";
    const done = () => {
      above?.node.remove();
      if (latest === run) delete shell.dataset.paneGliding;
    };
    if (above) moves.push({ part: above.node, x: list?.x ?? 0, y: above.height });
    const travels = moves.map(({ part, x, y }) =>
      carryFrom(part, { translate: `${x}px ${y}px` }, { translate: "0px 0px" }, timing),
    );
    void Promise.allSettled(travels.map((travel) => travel.finished)).then(done);
  };
  return { pane, play };
}

/** Plays as soon as the pane has changed size, which a panel that loads first does later. */
function capturePane(doc: Document) {
  const captured = captureParts(doc);
  if (!captured) return null;
  const { pane, play } = captured;
  const before = pane.getBoundingClientRect();
  const changed = () => {
    const now = pane.getBoundingClientRect();
    return (["left", "top", "width", "height"] as const).some(
      (side) => Math.abs(now[side] - before[side]) >= 1,
    );
  };
  return () => {
    if (changed()) return play();
    const timer = setTimeout(() => stopWaiting?.(), LATE_MS);
    const stop = observeResize(pane, () => {
      if (!changed()) return;
      stopWaiting?.();
      play();
    });
    stopWaiting = () => {
      clearTimeout(timer);
      stop();
      stopWaiting = undefined;
    };
  };
}

interface PaneGlideProps {
  /** Changes whenever a panel opens, closes or grows. */
  readonly layout: string;
  /** The window that shows the chat. */
  readonly view?: Document;
}

/**
 * Layout gives a pane its new size once. This moves what the pane holds there together with the
 * panel that made or took the room, instead of a frame ahead of it.
 */
export class PaneGlide extends Component<PaneGlideProps> {
  override shouldComponentUpdate(next: PaneGlideProps) {
    return next.layout !== this.props.layout;
  }
  override getSnapshotBeforeUpdate() {
    return capturePane(this.props.view ?? document);
  }
  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    play: ReturnType<typeof capturePane>,
  ) {
    play?.();
  }
  override componentWillUnmount() {
    stopWaiting?.();
  }
  override render() {
    return null;
  }
}

interface LaneGlideProps {
  readonly view: Document;
  readonly thread: string | null;
  /** The preview that floats over the chat and where the user put it. */
  readonly preview: ChatCanvasPreview | null;
}

/** Moves the chat to its new lane once, when the user lets go of the preview beside it. */
export class LaneGlide extends Component<LaneGlideProps> {
  override getSnapshotBeforeUpdate({ thread, preview: before }: LaneGlideProps) {
    const { preview, view } = this.props;
    const dropped =
      thread === this.props.thread &&
      before !== null &&
      before.key === preview?.key &&
      (before.width !== preview.width ||
        before.position?.x !== preview.position?.x ||
        before.position?.y !== preview.position?.y);
    return dropped ? captureParts(view) : null;
  }
  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    captured: ReturnType<typeof captureParts>,
  ) {
    captured?.play();
  }
  override render() {
    return null;
  }
}
