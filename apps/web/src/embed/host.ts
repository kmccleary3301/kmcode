/**
 * The elements of a page that shows this app inside itself. The page owns the window; the app draws
 * its thread list, its main view and its settings into elements the page can move, and its popups,
 * dialogs and toasts into `popups`. Set before the app's modules load, since some paint as they load.
 */
export interface EmbedPlaces {
  readonly sidebar: HTMLElement;
  readonly main: HTMLElement;
  readonly settings: HTMLElement;
}

export interface EmbedElements extends EmbedPlaces {
  /** Stands in for the document root: carries the theme's classes, attributes and variables. */
  readonly root: HTMLElement;
  readonly popups: HTMLElement;
}

export interface EmbedHost extends EmbedElements {
  /** Hears keys and pastes meant for the app. The build sends every such listener here: vite/embed.ts. */
  readonly listen: (
    target: EventTarget | null | undefined,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  readonly unlisten: EmbedHost["listen"];
  /** What stands in for a document's root: the embed root, or a pop-out window's own <html>. */
  readonly rootOf: (doc: Document) => HTMLElement;
  /** Gives the app's window listeners a key before the page's own. */
  readonly handleKey: (event: Event) => void;
  /** Gives the app its places, and returns what takes them back. Without them the page shows transcripts alone. */
  readonly settle: (places: EmbedPlaces) => () => void;
  readonly hasApp: () => boolean;
  /** Lets go of the page's window, for a start that failed. */
  readonly dispose: () => void;
}

declare global {
  var __T3_EMBED__: EmbedHost | undefined;
}

export function embedHost(): EmbedHost | undefined {
  return globalThis.__T3_EMBED__;
}

/** Where the user last pressed or moved focus to in the app, for keys that arrive with nothing focused. */
let lastPlace: HTMLElement | null = null;

function placeOf(host: EmbedElements, node: Node): HTMLElement | null {
  for (const place of [host.sidebar, host.main, host.settings]) {
    if (place.contains(node)) return place;
  }
  // A popup belongs to the view under it, which keeps the keys when it closes.
  return host.root.contains(node) ? (lastPlace ?? host.main) : null;
}

/** Whether a key belongs to the app. The page around it has keys of its own. */
function ownsKey({ target }: Event): boolean {
  const host = embedHost();
  if (host === undefined || !target || !("nodeType" in target)) return host === undefined;
  const node = target as Node;
  if (node === document || node === document.body || node === document.documentElement) {
    return lastPlace?.checkVisibility() === true;
  }
  // A thread's pop-out window is all the app's.
  return (node.ownerDocument ?? node) !== document || placeOf(host, node) !== null;
}

interface KeyListener {
  readonly type: string;
  readonly listener: EventListenerOrEventListenerObject;
  readonly capture: boolean;
  /** Passes on what is meant for the app. */
  readonly gate: (event: Event) => void;
}

const isCapture = (options?: boolean | AddEventListenerOptions) =>
  typeof options === "object" ? options.capture === true : options === true;

export function createEmbedHost(root: HTMLElement, popups: HTMLElement): EmbedHost {
  const nowhere = document.createElement("div");
  const unplaced: EmbedPlaces = { sidebar: nowhere, main: nowhere, settings: nowhere };
  const elements = { root, popups, ...unplaced };
  const heard = new WeakMap<EventTarget, KeyListener[]>();
  const life = new AbortController();
  const { signal } = life;

  // The page listens on the window too, and got there first. The app's window listeners run when the
  // page asks, or else in their turn, so the app has a key before the page while a popup still has
  // it before both.
  const waitsForPage = (target: EventTarget, capture: boolean) => target === window && !capture;
  const pageTypes = new Set<string>();
  const handled = new WeakSet<Event>();
  const handleKey = (event: Event) => {
    if (handled.has(event)) return;
    handled.add(event);
    for (const entry of heard.get(window) ?? []) {
      if (entry.type === event.type && !entry.capture) entry.gate(event);
    }
  };

  const find = (target: EventTarget, type: string, listener: unknown, capture: boolean) =>
    heard
      .get(target)
      ?.find(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );

  const unlisten: EmbedHost["unlisten"] = (target, type, listener, options) => {
    if (!target) return;
    const capture = isCapture(options);
    const entry = find(target, type, listener, capture);
    if (entry === undefined) return;
    heard.set(target, heard.get(target)?.filter((other) => other !== entry) ?? []);
    if (!waitsForPage(target, capture)) target.removeEventListener(type, entry.gate, capture);
  };

  const listen: EmbedHost["listen"] = (target, type, listener, options) => {
    if (!target) return;
    const capture = isCapture(options);
    const { once = false, signal: until } = typeof options === "object" ? options : {};
    if (until?.aborted || find(target, type, listener, capture)) return;
    const stop = () => unlisten(target, type, listener, capture);
    const gate = (event: Event) => {
      if (!ownsKey(event)) return;
      // Only a key of the app's uses up a listener that runs once.
      if (once) stop();
      if (typeof listener === "function") listener.call(target, event);
      else listener.handleEvent(event);
    };
    heard.set(target, [...(heard.get(target) ?? []), { type, listener, capture, gate }]);
    until?.addEventListener("abort", stop, { once: true });
    if (!waitsForPage(target, capture)) {
      return target.addEventListener(type, gate, { capture, signal });
    }
    if (pageTypes.has(type)) return;
    pageTypes.add(type);
    window.addEventListener(type, handleKey, { signal });
  };

  const note = ({ target }: Event) => {
    if (target instanceof Node) lastPlace = placeOf(elements, target);
  };
  window.addEventListener("pointerdown", note, { capture: true, signal });
  window.addEventListener("focusin", note, { capture: true, signal });

  return Object.assign(elements, {
    listen,
    unlisten,
    handleKey,
    rootOf: (doc: Document) => (doc === document ? root : doc.documentElement),
    settle: (places: EmbedPlaces) => {
      Object.assign(elements, places);
      return () => void Object.assign(elements, unplaced);
    },
    hasApp: () => elements.main !== nowhere,
    dispose: () => life.abort(),
  });
}
