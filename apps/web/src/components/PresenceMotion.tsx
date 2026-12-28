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
    const ghost = captureGhost(home, [element]);
    return ghost && { ghost, home };
  }
  override componentDidUpdate(
    _previous: PresenceMotionProps,
    _state: unknown,
    left: { readonly ghost: PageGhost; readonly home: HTMLElement } | null,
  ) {
    const element = this.props.target.current;
    if (this.props.shown && element && motionPreference(element) === "full") {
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
      return;
    }
    if (!left?.home.isConnected) return;
    const { node, cover } = left.ghost;
    cover(left.home);
    const leave = node.animate([{ opacity: 1 }, { opacity: 0, translate: REACH }], {
      duration: LEAVE_MS,
      easing: ARRIVE_EASING,
      fill: "forwards",
    });
    leave.onfinish = leave.oncancel = () => node.remove();
  }
  override render() {
    return null;
  }
}
