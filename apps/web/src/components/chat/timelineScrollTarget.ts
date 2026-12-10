import { isElementOfAnyWindow } from "../../lib/ownerWindow";
export function isHorizontalWheel(
  deltaY: number,
  wheel?: Pick<WheelEvent, "deltaX" | "shiftKey">,
): boolean {
  // Shift-wheel scrolls sideways; trackpads can add vertical noise to a horizontal swipe.
  return Boolean(wheel?.shiftKey || Math.abs(wheel?.deltaX ?? 0) > Math.abs(deltaY));
}

// A gesture inside the timeline may belong to a nested tool result or code
// block. Only treat it as timeline navigation if it can chain to the outer list.
export function isTimelineScrollTarget(
  target: EventTarget | null,
  timeline: HTMLElement,
  deltaY: number,
  wheel?: Pick<WheelEvent, "deltaX" | "shiftKey">,
): boolean {
  if (!isElementOfAnyWindow(target) || !timeline.contains(target) || deltaY === 0) return false;
  if (isHorizontalWheel(deltaY, wheel)) return false;

  for (
    let element: Element | null = target;
    element && element !== timeline;
    element = element.parentElement
  ) {
    const style = timeline.ownerDocument.defaultView?.getComputedStyle(element);
    if (!style || (style.overflowY !== "auto" && style.overflowY !== "scroll")) continue;

    const canScroll =
      deltaY < 0
        ? element.scrollTop > 0
        : element.scrollTop < element.scrollHeight - element.clientHeight;
    if (
      canScroll ||
      style.overscrollBehaviorY === "contain" ||
      style.overscrollBehaviorY === "none"
    ) {
      return false;
    }
  }
  return true;
}
