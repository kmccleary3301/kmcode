/**
 * The elements of a page that shows this app inside itself. The page owns the window; the app draws
 * its thread list, its main view and its settings into elements the page can move, and its popups,
 * dialogs and toasts into `popups`. Set before the app's modules load, since some paint as they load.
 */
export interface EmbedHost {
  /** Stands in for the document root: carries the theme's classes, attributes and variables. */
  readonly root: HTMLElement;
  readonly popups: HTMLElement;
  readonly sidebar: HTMLElement;
  readonly main: HTMLElement;
  readonly settings: HTMLElement;
}

declare global {
  var __T3_EMBED__: EmbedHost | undefined;
}

export function embedHost(): EmbedHost | undefined {
  return globalThis.__T3_EMBED__;
}

const isInside = (host: EmbedHost, node: Node): boolean =>
  [host.root, host.sidebar, host.main, host.settings].some((element) => element.contains(node));

let lastPressInside = false;

/** Notes where the user last pressed, for keys that arrive while nothing has focus. */
export function trackEmbedPresses(host: EmbedHost): void {
  window.addEventListener(
    "pointerdown",
    (event) => {
      lastPressInside = event.target instanceof Node && isInside(host, event.target);
    },
    true,
  );
}

/** Whether a key belongs to the app. The page around it has shortcuts of its own. */
export function ownsKey({ target }: { readonly target?: EventTarget | null }): boolean {
  const host = embedHost();
  if (host === undefined) return true;
  if (!(target instanceof Node) || target === document.body) return lastPressInside;
  return isInside(host, target);
}
