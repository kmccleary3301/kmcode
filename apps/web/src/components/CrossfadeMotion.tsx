import { Component, type RefObject } from "react";
import {
  FADES_IN,
  FADES_OUT,
  FADE_EASING,
  FADE_IN_MS,
  FADE_OUT_MS,
  FADE_WAIT_MS,
  motionPreference,
} from "~/lib/motion";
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
    const leave = node.animate(FADES_OUT, {
      duration: FADE_OUT_MS,
      easing: FADE_EASING,
      fill: "forwards",
    });
    leave.onfinish = leave.oncancel = () => node.remove();
    this.props.target.current?.animate(FADES_IN, {
      duration: FADE_IN_MS,
      delay: FADE_WAIT_MS,
      easing: FADE_EASING,
      fill: "backwards",
    });
  }
  override render() {
    return null;
  }
}
