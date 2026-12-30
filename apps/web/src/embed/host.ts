/**
 * The elements of a page that shows this app inside itself. The page owns the window; the app draws
 * its thread list, its main view and its settings into elements the page can move, and its popups,
 * dialogs and toasts into `popups`. Set before the app's modules load, since some paint as they load.
 */
export interface EmbedElements {
  /** Stands in for the document root: carries the theme's classes, attributes and variables. */
  readonly root: HTMLElement;
  readonly popups: HTMLElement;
  readonly sidebar: HTMLElement;
  readonly main: HTMLElement;
  readonly settings: HTMLElement;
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

export function createEmbedHost(elements: EmbedElements): EmbedHost {
  type Gate = (this: unknown, event: Event) => void;
  const gates = new WeakMap<object, Gate>();
  const gateFor = (listener: EventListenerOrEventListenerObject): Gate => {
    let gate = gates.get(listener);
    if (gate === undefined) {
      gate = function (event) {
        if (!ownsKey(event)) return;
        if (typeof listener === "function") listener.call(this as EventTarget, event);
        else listener.handleEvent(event);
      };
      gates.set(listener, gate);
    }
    return gate;
  };

  // The page listens on the window too, and got there first. These run when the page asks, or else
  // in their turn, so the app has a key before the page while a popup still has it before both.
  const onWindow: Array<{ readonly type: string; readonly gate: Gate }> = [];
  const handled = new WeakSet<Event>();
  const handleKey = (event: Event) => {
    if (handled.has(event)) return;
    handled.add(event);
    const heard = onWindow.filter(({ type }) => type === event.type);
    for (const { gate } of heard) gate.call(window, event);
  };
  const heardTypes = new Set<string>();
  const waitsForPage = (target: EventTarget, options?: boolean | AddEventListenerOptions) =>
    target === window && !(typeof options === "object" ? options.capture : options);

  const unlisten: EmbedHost["listen"] = (target, type, listener, options) => {
    const gate = gates.get(listener);
    if (!target || gate === undefined) return;
    if (!waitsForPage(target, options)) return target.removeEventListener(type, gate, options);
    const index = onWindow.findIndex((entry) => entry.type === type && entry.gate === gate);
    if (index !== -1) onWindow.splice(index, 1);
  };
  const listen: EmbedHost["listen"] = (target, type, listener, options) => {
    if (!target) return;
    const gate = gateFor(listener);
    if (!waitsForPage(target, options)) return target.addEventListener(type, gate, options);
    if (!heardTypes.has(type)) {
      heardTypes.add(type);
      window.addEventListener(type, handleKey);
    }
    onWindow.push({ type, gate });
    if (typeof options === "object") {
      options.signal?.addEventListener("abort", () => unlisten(target, type, listener, options));
    }
  };

  const note = ({ target }: Event) => {
    if (target instanceof Node) lastPlace = placeOf(elements, target);
  };
  window.addEventListener("pointerdown", note, true);
  window.addEventListener("focusin", note, true);

  return {
    ...elements,
    listen,
    unlisten,
    handleKey,
    rootOf: (doc) => (doc === document ? elements.root : doc.documentElement),
  };
}
