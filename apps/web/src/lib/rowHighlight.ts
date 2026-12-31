import { GLIDE_EASING, motionPreference, OPEN_MS } from "./motion";

let flight: { readonly node: HTMLElement; readonly move: Animation; readonly fill: string } | null =
  null;

/** Where rows and the highlight share a scroll position, so it scrolls with them on its way. */
const planeOf = (row: HTMLElement) =>
  row.closest<HTMLElement>('[data-slot="scroll-area-viewport"], [data-row-plane]');

/** Which list a row is in. A page over the app has its own, and the one under it stands still. */
export const rowList = (row: HTMLElement) =>
  row.dataset.settingsSection === undefined ? "threads" : "settings";

/**
 * Carries the selected row's fill to the row chosen next. Both rows are bare on the way, and the
 * chosen one takes over its own fill when it lands. See `data-page-choosing` in the styles.
 */
export function glideHighlight(from: HTMLElement | null, to: HTMLElement) {
  const plane = planeOf(to);
  const underway = flight?.node.isConnected ? flight.node.getBoundingClientRect() : null;
  // The rows have no fill of their own while one is on its way.
  const fill = underway ? flight!.fill : from ? getComputedStyle(from).backgroundColor : "";
  flight?.move.cancel();
  if (!plane || motionPreference(to) !== "full") return;
  const view = plane.getBoundingClientRect();
  const start = underway ?? (from && planeOf(from) === plane ? from.getBoundingClientRect() : null);
  const end = to.getBoundingClientRect();
  if (end.bottom <= view.top || end.top >= view.bottom) return;
  const node = to.ownerDocument.createElement("div");
  node.dataset.rowHighlight = "";
  node.ariaHidden = "true";
  node.style.borderRadius = getComputedStyle(to).borderRadius;
  node.style.backgroundColor = fill;
  // It comes from the edge when the row it leaves is out of sight.
  const top = start ? Math.max(view.top - start.height, Math.min(view.bottom, start.top)) : end.top;
  const place = (box: { left: number; top: number; width: number; height: number }) => ({
    top: `${box.top - view.top + plane.scrollTop}px`,
    left: `${box.left - view.left + plane.scrollLeft}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  Object.assign(node.style, place(end));
  plane.prepend(node);
  const root = to.ownerDocument.documentElement;
  root.dataset.rowGliding = rowList(to);
  to.dataset.rowAwaits = "";
  const origin = start ?? end;
  const move = node.animate(
    [
      {
        translate: `${origin.left - end.left}px ${top - end.top}px`,
        width: `${origin.width}px`,
        height: `${origin.height}px`,
        ...(start ? {} : { opacity: 0 }),
      },
      { translate: "0px 0px" },
    ],
    { duration: OPEN_MS, easing: GLIDE_EASING },
  );
  flight = { node, move, fill };
  move.onfinish = move.oncancel = () => {
    node.remove();
    delete to.dataset.rowAwaits;
    if (flight?.node !== node) return;
    flight = null;
    // The row takes over in the same frame, so its own fade must not run.
    root.toggleAttribute("data-row-landing", true);
    root.removeAttribute("data-row-gliding");
    void getComputedStyle(to).backgroundColor;
    root.removeAttribute("data-row-landing");
  };
}
