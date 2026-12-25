import { observeResize } from "./observeResize";

// Match ScrollArea's 1.5rem ramp without invalidating styles on every scroll in the middle.
const FADE_PX = 24;

export function createScrollFade(viewport: HTMLElement) {
  let top = 0;
  let bottom = 0;
  return (overflow: number) => {
    // Fractional zoom can give a fitting viewport one extra pixel of scrollHeight.
    const max = overflow > 1 ? overflow : 0;
    const offset = Math.max(0, Math.min(max, viewport.scrollTop));
    const nextTop = Math.min(FADE_PX, offset);
    const nextBottom = Math.min(FADE_PX, max - offset);
    if (top === nextTop && bottom === nextBottom) return;
    viewport.toggleAttribute("data-stick-fade", max > 0);
    if (top !== nextTop) viewport.style.setProperty("--stick-fade-top", `${nextTop}px`);
    if (bottom !== nextBottom) viewport.style.setProperty("--stick-fade-bottom", `${nextBottom}px`);
    top = nextTop;
    bottom = nextBottom;
  };
}

/** Native transcript scrollers keep their own wheel, selection and scroll-position behavior. */
export function observeScrollFade(viewport: HTMLElement | null) {
  if (!viewport) return;
  const fade = createScrollFade(viewport);
  const update = () => fade(viewport.scrollHeight - viewport.clientHeight);
  const content = viewport.firstElementChild;
  const stop = observeResize(content ? [viewport, content] : viewport, update);
  viewport.addEventListener("scroll", update, { passive: true });
  return () => {
    viewport.removeEventListener("scroll", update);
    stop();
    fade(0);
  };
}
