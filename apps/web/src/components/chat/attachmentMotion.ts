import { ADJUST_MS, DISCLOSURE_EASING, FEEDBACK_MS, motionPreference } from "~/lib/motion";

/**
 * Ref for a list of attachments. The one just removed fades where it was while the others close
 * the gap. The draft drops it at once, so a message sent mid-fade goes without it.
 */
export function attachRemovalMotion(list: HTMLElement | null) {
  if (!list) return;
  let before: ReadonlyMap<Element, DOMRect> | null = null;
  // Read at the click: typing and the composer's own growth move these without a word.
  const remember = () => {
    before = new Map(Array.from(list.children, (tile) => [tile, tile.getBoundingClientRect()]));
    window.setTimeout(() => {
      before = null;
    });
  };
  const removals = new MutationObserver(() => {
    const seen = before;
    before = null;
    const mode = motionPreference(list);
    if (!seen || !list.isConnected || mode === "off") return;
    if (mode === "full") {
      for (const tile of list.children) {
        const from = seen.get(tile);
        if (!from) continue;
        const to = tile.getBoundingClientRect();
        const x = from.left - to.left;
        const y = from.top - to.top;
        if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
        tile.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
          duration: ADJUST_MS,
          easing: DISCLOSURE_EASING,
          composite: "add",
        });
      }
    }
    const origin = list.getBoundingClientRect();
    for (const [tile, from] of seen) {
      if (tile.isConnected || !(tile instanceof HTMLElement)) continue;
      tile.inert = true;
      tile.setAttribute("aria-hidden", "true");
      Object.assign(tile.style, {
        position: "absolute",
        left: `${from.left - origin.left + list.scrollLeft}px`,
        top: `${from.top - origin.top + list.scrollTop}px`,
        width: `${from.width}px`,
        height: `${from.height}px`,
      });
      list.append(tile);
      const drop = () => tile.remove();
      tile
        .animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: FEEDBACK_MS,
          easing: DISCLOSURE_EASING,
          fill: "forwards",
        })
        .finished.then(drop, drop);
    }
  });
  list.addEventListener("click", remember, { capture: true });
  removals.observe(list, { childList: true });
  return () => {
    list.removeEventListener("click", remember, { capture: true });
    removals.disconnect();
  };
}
