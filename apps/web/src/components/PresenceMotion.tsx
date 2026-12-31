import { Component, type RefObject } from "react";
import { ARRIVE_EASING, CLOSE_MS, GLIDE_EASING, motionPreference } from "~/lib/motion";
import { captureGhost, type PageGhost } from "~/lib/pageGhost";

interface PresenceMotionProps {
  readonly shown: boolean;
  /** The element that is there while `shown`. */
  readonly target: RefObject<HTMLElement | null>;
}

const LEAVE_MS = 160;
const REACH = "12px 0px";
const SHADOW = 48;

/**
 * How long a panel beside the chat takes to pass over the card, or off it. The card stands still
 * under it then. The panel starts in the same commit, so ask before the paint and not sooner.
 */
const panelPassing = (card: HTMLElement) => {
  const shell = card.closest<HTMLElement>("[data-pane-gliding]");
  return shell
    ? Number.parseFloat(getComputedStyle(shell).getPropertyValue("--panel-animation-duration"))
    : 0;
};

/**
 * Brings a card in from its edge and takes it out the same way. React removes the element at once,
 * so what leaves is a still copy and nothing in the app has to wait for it.
 */
export class PresenceMotion extends Component<PresenceMotionProps> {
  override shouldComponentUpdate(next: PresenceMotionProps) {
    return next.shown !== this.props.shown;
  }
  override getSnapshotBeforeUpdate(previous: PresenceMotionProps) {
    const element = previous.target.current;
    const home = element?.parentElement;
    if (this.props.shown || !home || motionPreference(element) !== "full") return null;
    // The home can have its next size by now, so the view is the card and its shadow.
    const { x, y, width, height } = element.getBoundingClientRect();
    const view = new DOMRect(x - SHADOW, y - SHADOW, width + 2 * SHADOW, height + 2 * SHADOW);
    const ghost = captureGhost(home, [element], "1", view);
    return ghost && { ghost, home };
  }
  override componentDidUpdate(
    _previous: PresenceMotionProps,
    _state: unknown,
    left: { readonly ghost: PageGhost; readonly home: HTMLElement } | null,
  ) {
    const element = this.props.target.current;
    if (this.props.shown && element && motionPreference(element) === "full") {
      queueMicrotask(() => {
        if (panelPassing(element)) return;
        element.animate(
          [
            { opacity: 0, translate: REACH },
            { opacity: 1, translate: "0px 0px" },
          ],
          {
            duration: CLOSE_MS,
            easing: GLIDE_EASING,
          },
        );
      });
      return;
    }
    if (!left?.home.isConnected) return;
    const { node, cover } = left.ghost;
    cover(left.home);
    queueMicrotask(() => {
      const passing = panelPassing(node);
      const leave = node.animate(
        passing ? [] : [{ opacity: 1 }, { opacity: 0, translate: REACH }],
        { duration: passing || LEAVE_MS, easing: ARRIVE_EASING, fill: "forwards" },
      );
      leave.onfinish = leave.oncancel = () => node.remove();
    });
  }
  override render() {
    return null;
  }
}
