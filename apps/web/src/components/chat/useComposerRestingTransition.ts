import { useLayoutEffect, useRef } from "react";

import { DISCLOSURE_EASING, MOTION_MS, motionPreference } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { glideTimeline, type TimelineGlide } from "./dockMotion";
import { FOLLOW_PROMPT, scrollEnd } from "./rowGlide";

export function composerCollapsedAtDistance(distance: number, collapsed: boolean) {
  return distance > (collapsed ? 16 : 32);
}

const dockTiming = { duration: MOTION_MS, easing: DISCLOSURE_EASING };
const timing = { ...dockTiming, fill: "both" } as const;

/**
 * Layout always has the destination size. Only the top of the glass, the draft and the dock
 * travel. The bottom corners and the entire footer stay where the browser put them.
 */
export function useComposerRestingTransition(
  draftKey: string,
  onOverlayHeightChange: (height: number) => void,
  animationsActive: boolean,
  getTimelineScrollableNode: (() => HTMLElement | null) | null,
) {
  const elementRef = useRef<HTMLDivElement>(null);

  const returning = useRef<{ node: HTMLElement; top: number } | null>(null);

  // The list can mount after the composer and replace its viewport. Capture only its own
  // scroll events so nested panes, horizontal gestures and unconsumed wheel deltas do nothing.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A collapsed editor belongs to this thread only while the draft fits one line.
  useLayoutEffect(() => {
    const surface = elementRef.current?.querySelector<HTMLElement>("[data-chat-composer-surface]");
    if (!surface) return;
    surface.removeAttribute("data-scroll-collapsed");
    returning.current = null;
    if (!getTimelineScrollableNode) return;
    const onScroll = (event: Event) => {
      const node = getTimelineScrollableNode();
      if (!node || event.target !== node) return;
      // A fold moves the list while the reader stays put. Resizing the composer would move the pressed control.
      if (node.hasAttribute("data-fold-anchored") || surface.closest("[data-composer-arriving]"))
        return;
      const gap = scrollEnd(node) - node.scrollTop;
      const collapsed = surface.hasAttribute("data-scroll-collapsed");
      // It opens as a ride to the end sets off, or the page would come to rest twice.
      const riding = node.hasAttribute("data-scrolling-to-end");
      const next = !riding && composerCollapsedAtDistance(gap, collapsed);
      if (next === collapsed) return;
      // Hiding the scroll-to-end pill can commit the new inset before ResizeObserver runs.
      // Save the reader's offset before touching the editor, so we can undo just that step.
      returning.current = next || riding ? null : { node, top: node.scrollTop };
      surface.toggleAttribute("data-scroll-collapsed", next);
    };
    const doc = surface.ownerDocument;
    doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => doc.removeEventListener("scroll", onScroll, true);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The same viewport can serve the next thread.
  }, [draftKey, getTimelineScrollableNode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure committed editor sizes, including wraps and attachments outside React renders.
  useLayoutEffect(() => {
    const element = elementRef.current;
    const overlay = element?.closest<HTMLElement>("[data-chat-composer-overlay]");
    const surface = element?.querySelector<HTMLElement>("[data-chat-composer-surface]");
    const frame = element?.querySelector<HTMLElement>("[data-composer-edge]");
    if (!element || !overlay || !surface || !frame || overlay.hasAttribute("data-chat-draft-hero"))
      return;

    const edge = frame.firstElementChild;
    if (!edge) return;
    const input = surface.querySelector<HTMLElement>("[data-chat-composer-body]");
    const prompt = surface.querySelector<HTMLElement>('[data-t3-part="prompt-editor"]');
    const doc = element.ownerDocument;
    let following: TimelineGlide | null = null;
    let collapsed = false;
    let promptInset = 0;
    let travel = 0;
    let draftTravel = 0;
    let previous: ResizeObserverSize | undefined;
    let running: Animation[] = [];
    let instantUntil = 0;

    const stopFollowing = () => {
      following?.stop();
      following = null;
    };
    const settle = () => {
      stopFollowing();
      for (const animation of running) animation.cancel();
      running = [];
      delete element.dataset.composerGliding;
      delete element.dataset.composerResizing;
      frame.style.removeProperty("top");
    };

    // Typing must never chase the caret. A new pointer gesture gets its own response.
    const land = () => {
      instantUntil = performance.now() + 500;
      if (running.length) settle();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) land();
    };
    const pointer = () => {
      stopFollowing();
      instantUntil = 0;
    };
    const events = new AbortController();
    const options = { capture: true, passive: true, signal: events.signal };
    doc.addEventListener("keydown", keyboard, options);
    surface.addEventListener(
      "beforeinput",
      (event) => {
        if (event.inputType === "insertText" || event.isComposing) land();
      },
      options,
    );
    // A message sent without a flight puts the reader at the end, where the field stands open. It
    // opens before the list goes there, or the rows would come up a second time.
    doc.addEventListener(
      FOLLOW_PROMPT,
      (event) => {
        if (!(event as CustomEvent<{ instant: boolean }>).detail.instant) return;
        surface.removeAttribute("data-scroll-collapsed");
        land();
      },
      options,
    );
    doc.addEventListener("pointerdown", pointer, options);
    doc.addEventListener("wheel", pointer, options);

    const detach = observeResize(element, ([entry]) => {
      const last = previous;
      const next = entry?.borderBoxSize[0];
      previous = next;
      const anchor = returning.current;
      returning.current = null;
      const wasCollapsed = collapsed;
      collapsed = surface.hasAttribute("data-scroll-collapsed");
      const oldInset = promptInset;
      promptInset = prompt?.offsetTop ?? 0;
      if (!next || !last) return;
      if (
        !last.blockSize ||
        !next.blockSize ||
        last.inlineSize !== next.inlineSize ||
        !animationsActive ||
        performance.now() < instantUntil ||
        surface.hasAttribute("data-prompt-lift") ||
        motionPreference(element) !== "full"
      ) {
        settle();
        return;
      }
      if (next.blockSize === last.blockSize) return;

      // Like rowGlide, add only the unfinished portion of the last move. WAAPI supplies
      // the eased progress so reversing never requires a layout read of a moving element.
      const remaining = 1 - (running[0]?.effect?.getComputedTiming().progress ?? 1);
      const delta = next.blockSize - last.blockSize;
      const shift = delta + travel * remaining;
      travel = shift;
      draftTravel = delta - (promptInset - oldInset) + draftTravel * remaining;
      settle();
      if (Math.abs(shift) < 0.5) return;

      const dock = element
        .closest("form")
        ?.querySelectorAll(
          ":scope > [data-composer-status-bumps], :scope > [data-slot=composer-banner-attachment]",
        );
      const pill = overlay.parentElement?.querySelector("[data-scroll-to-end]");
      // Scroll is direct. On return only the extra room for the field travels with it.
      // Other resizes use the ordinary dock anchor, including a card arriving with the draft.
      if (anchor) {
        const { node, top } = anchor;
        following = glideTimeline(node, top, dockTiming, () => node.scrollTop >= top);
        following?.follow();
      } else if (wasCollapsed === collapsed) {
        element.dataset.composerGliding = "";
        onOverlayHeightChange(overlay.getBoundingClientRect().height);
      }
      element.dataset.composerResizing = "";
      // Give the upper pane room for the larger endpoint. The lower pane clips its excess.
      const extra = Math.max(0, -shift);
      frame.style.top = `${-extra}px`;
      const glide = (node: Element, by: number, to = 0) => {
        const animation = node.animate(
          [{ transform: `translateY(${by}px)` }, { transform: `translateY(${to}px)` }],
          timing,
        );
        running.push(animation);
        return animation;
      };
      const glass = glide(edge, shift + extra, extra);
      // Attachments open above the first line. Reveal them behind the moving edge without
      // pulling the caret off that line. A growing draft instead uncovers lines at the foot.
      if (input) {
        const top = Math.max(0, shift - draftTravel);
        const bottom = Math.max(0, draftTravel);
        running.push(
          input.animate(
            [
              {
                transform: `translateY(${draftTravel}px)`,
                clipPath: `inset(${top}px 0 ${bottom}px)`,
              },
              { transform: "translateY(0)", clipPath: "inset(0px 0 0px)" },
            ],
            timing,
          ),
        );
      }
      for (const node of dock ?? []) glide(node, shift);
      if (pill) glide(pill, shift);
      glass.onfinish = () => {
        if (running[0] === glass) settle();
      };
    });

    return () => {
      events.abort();
      detach();
      settle();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A restored draft starts at its own height.
  }, [draftKey, animationsActive, onOverlayHeightChange]);

  return elementRef;
}
