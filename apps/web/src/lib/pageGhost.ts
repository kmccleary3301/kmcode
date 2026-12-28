/**
 * A still copy of what a page showed, to put over the page that replaces it. It holds only what
 * was in view, so a long thread costs no more than a short one.
 */

/** Past this many elements a copy would cost a frame. */
const MOST_NODES = 6000;
/** These load again, or start over, in a copy. */
const LIVE = "iframe, webview, video, audio, object, embed";

function copyInto(source: Element, copy: Element) {
  if (!source.namespaceURI?.endsWith("svg")) copy.removeAttribute("id");
  if (source instanceof HTMLCanvasElement) {
    if (source.width && source.height)
      (copy as HTMLCanvasElement).getContext("2d")?.drawImage(source, 0, 0);
  } else if (source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement) {
    (copy as HTMLInputElement).value = source.value;
  }
  if (source.shadowRoot && !copy.shadowRoot) {
    const root = copy.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = source.shadowRoot.adoptedStyleSheets;
    for (const child of source.shadowRoot.childNodes) root.append(child.cloneNode(true));
  }
}

/**
 * Copies `source` as painted. `scrolled` receives what has to be scrolled once it is attached, and
 * what is `moving` stays as bright as it was, since a copy plays no animation.
 */
function copyOf(
  source: HTMLElement,
  scrolled: Map<Element, Element>,
  moving: ReadonlySet<Element | null | undefined>,
) {
  const copy = source.cloneNode(true) as HTMLElement;
  const from = [source, ...source.querySelectorAll("*")];
  const to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((element, index) => {
    const twin = to[index]!;
    copyInto(element, twin);
    if (moving.has(element) && twin instanceof HTMLElement)
      twin.style.opacity = getComputedStyle(element).opacity;
    if (element.scrollTop || element.scrollLeft) scrolled.set(twin, element);
    if (!element.matches(LIVE)) return;
    const { width, height } = element.getBoundingClientRect();
    const box = element.ownerDocument.createElement("div");
    box.className = element.className;
    Object.assign(box.style, { width: `${width}px`, height: `${height}px` });
    twin.replaceWith(box);
  });
  return copy;
}

export interface PageGhost {
  readonly node: HTMLElement;
  /** Puts the copy back where it was seen, right above `neighbour`. */
  readonly cover: (neighbour: HTMLElement) => void;
}

/** Copies the parts of `region` that are in `view`. `null` when there is nothing to keep. */
export function captureGhost(
  region: HTMLElement,
  parts: readonly HTMLElement[],
  opacity = "1",
  view: DOMRectReadOnly = region.getBoundingClientRect(),
): PageGhost | null {
  const doc = region.ownerDocument;
  const seen = parts.filter((part) => {
    const box = part.getBoundingClientRect();
    return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
  });
  if (!seen.length) return null;
  if (seen.reduce((sum, part) => sum + part.getElementsByTagName("*").length, 0) > MOST_NODES)
    return null;
  const node = doc.createElement("div");
  node.dataset.pageGhost = "";
  node.ariaHidden = "true";
  node.inert = true;
  // The rows are styled through their ancestors, so those come along without a box of their own.
  let inner: HTMLElement = node;
  const chain: HTMLElement[] = [];
  for (let up = seen[0]!.parentElement; up && up !== region.parentElement; up = up.parentElement)
    chain.unshift(up);
  for (const ancestor of chain) {
    const shell = ancestor.cloneNode(false) as HTMLElement;
    shell.removeAttribute("id");
    shell.style.cssText = "display: contents";
    inner.append(shell);
    inner = shell;
  }
  const scrolled = new Map<Element, Element>();
  const moving = new Set(
    region
      .getAnimations({ subtree: true })
      .map(({ effect }) => (effect instanceof KeyframeEffect ? effect.target : null)),
  );
  const offsets = new Map<Element, readonly [number, number]>();
  for (const part of seen) {
    const box = part.getBoundingClientRect();
    const copy = copyOf(part, scrolled, moving);
    Object.assign(copy.style, {
      position: "absolute",
      top: `${box.top - view.top}px`,
      left: `${box.left - view.left}px`,
      right: "auto",
      bottom: "auto",
      width: `${box.width}px`,
      height: `${box.height}px`,
      margin: "0",
      translate: "none",
      transform: "none",
      opacity,
    });
    inner.append(copy);
  }
  for (const [twin, { scrollLeft, scrollTop }] of scrolled)
    offsets.set(twin, [scrollLeft, scrollTop]);
  return {
    node,
    cover(target) {
      Object.assign(node.style, {
        top: "0",
        left: "0",
        width: `${view.width}px`,
        height: `${view.height}px`,
      });
      target.after(node);
      const origin = node.getBoundingClientRect();
      node.style.top = `${view.top - origin.top}px`;
      node.style.left = `${view.left - origin.left}px`;
      for (const [twin, [left, top]] of offsets) twin.scrollTo(left, top);
    },
  };
}
