import { Component, type RefObject } from "react";
import { ARRIVE_EASING, CLOSE_MS, FEEDBACK_MS, motionPreference } from "~/lib/motion";
import { captureGhost, type PageGhost } from "~/lib/pageGhost";

interface CrossfadeMotionProps {
  /** Names what the target shows. Another name is another thing in the same place. */
  readonly shows: string;
  readonly target: RefObject<HTMLElement | null>;
}

/**
 * Lets what stood in for something fade into it where the two trade places at once. Goes after its
 * target, whose ref is only set by then.
 */
export class CrossfadeMotion extends Component<CrossfadeMotionProps> {
  override shouldComponentUpdate(next: CrossfadeMotionProps) {
    return next.shows !== this.props.shows;
  }
  override getSnapshotBeforeUpdate(previous: CrossfadeMotionProps) {
    const element = previous.target.current;
    const home = element?.parentElement;
    if (!home || motionPreference(element) === "off") return null;
    const ghost = captureGhost(home, [element], getComputedStyle(element).opacity);
    return ghost && { ghost, home };
  }
  override componentDidUpdate(
    _previous: CrossfadeMotionProps,
    _state: unknown,
    left: { readonly ghost: PageGhost; readonly home: HTMLElement } | null,
  ) {
    if (!left?.home.isConnected) return;
    const { node, cover } = left.ghost;
    cover(left.home);
    const leave = node.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: FEEDBACK_MS,
      easing: "linear",
      fill: "forwards",
    });
    leave.onfinish = leave.oncancel = () => node.remove();
    this.props.target.current?.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: CLOSE_MS,
      delay: FEEDBACK_MS / 2,
      easing: ARRIVE_EASING,
      fill: "backwards",
    });
  }
  override render() {
    return null;
  }
}
