import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import { isElectron } from "./env";
import { readAppliedAppearanceCss, subscribeAppearanceCss } from "./appearanceRuntime";

export interface ThreadPopout {
  readonly key: string;
  readonly name: string;
  readonly threadRef: ScopedThreadRef;
  readonly window: Window;
  readonly chat: HTMLElement;
  readonly popups: HTMLElement;
  readonly stopMirroringStyles: () => void;
}

/** Chats drawn into these windows continue to use this page's state and connections. */
export const useThreadPopoutStore = create<{ readonly popouts: ReadonlyArray<ThreadPopout> }>(
  () => ({ popouts: [] }),
);

export const threadPopoutsSupported =
  isElectron &&
  typeof window !== "undefined" &&
  window.desktopBridge?.allowThreadPopout !== undefined &&
  window.desktopBridge?.revealThreadPopout !== undefined;

let openedPopouts = 0;

function findThreadPopout(threadRef: ScopedThreadRef): ThreadPopout | undefined {
  const key = scopedThreadKey(threadRef);
  return useThreadPopoutStore.getState().popouts.find((popout) => popout.key === key);
}

export function useThreadPopout(threadRef: ScopedThreadRef | null): ThreadPopout | undefined {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useThreadPopoutStore((state) => state.popouts.find((popout) => popout.key === key));
}

export function isThreadPoppedOut(threadRef: ScopedThreadRef): boolean {
  return findThreadPopout(threadRef) !== undefined;
}

export function isThreadPopoutFocused(threadRef: ScopedThreadRef): boolean {
  return findThreadPopout(threadRef)?.window.document.hasFocus() ?? false;
}

export function focusedThreadPopoutWindow(): Window | null {
  return (
    useThreadPopoutStore
      .getState()
      .popouts.find((popout) => !popout.window.closed && popout.window.document.hasFocus())
      ?.window ?? null
  );
}

/** Uses the clipboard belonging to the window whose user gesture is active. */
export function focusedClipboard(): Clipboard {
  const focused = focusedThreadPopoutWindow();
  return (focused?.navigator ?? navigator).clipboard;
}

/** Raises a thread's native window and reports whether it exists. */
export function revealThreadPopout(threadRef: ScopedThreadRef): boolean {
  const popout = findThreadPopout(threadRef);
  if (popout) void window.desktopBridge?.revealThreadPopout?.(popout.name);
  return popout !== undefined;
}

function syncAttributes(source: Element, target: Element): void {
  for (const attribute of Array.from(target.attributes)) {
    if (!source.hasAttribute(attribute.name)) target.removeAttribute(attribute.name);
  }
  for (const attribute of Array.from(source.attributes)) {
    target.setAttribute(attribute.name, attribute.value);
  }
}

/** Mirrors renderer styles and appearance into the empty child document. */
function mirrorDocumentStyles(child: Document): () => void {
  const copies = new Map<Element, Element>();
  const syncHead = () => {
    const sources = document.head.querySelectorAll<Element>('style, link[rel="stylesheet"]');
    const live = new Set<Element>(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.remove();
      copies.delete(source);
    }
    for (const source of sources) {
      const previous = copies.get(source);
      if (previous && source.isEqualNode(previous)) continue;
      const copy = child.importNode(source, true);
      if (previous) previous.replaceWith(copy);
      else child.head.appendChild(copy);
      copies.set(source, copy);
    }
  };
  const syncRoot = () => {
    syncAttributes(document.documentElement, child.documentElement);
    if (document.body && child.body) syncAttributes(document.body, child.body);
  };
  syncHead();
  syncRoot();

  // The appearance runtime uses a constructed sheet that belongs to the source document.
  const view = child.defaultView;
  const appearanceSheet = view ? new view.CSSStyleSheet() : null;
  const syncAppearance = () => appearanceSheet?.replaceSync(readAppliedAppearanceCss());
  if (appearanceSheet) child.adoptedStyleSheets = [appearanceSheet];
  syncAppearance();
  const stopAppearance = subscribeAppearanceCss(syncAppearance);

  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  if (document.body) rootObserver.observe(document.body, { attributes: true });
  return () => {
    headObserver.disconnect();
    rootObserver.disconnect();
    stopAppearance();
  };
}

/** Makes React and DOM libraries use the source page's constructors for child-document nodes. */
function makeNodesWithThisDocument(child: Document): void {
  Object.defineProperties(child, {
    createElement: { value: document.createElement.bind(document) },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
}

function createPopoutContainer(child: Document): HTMLElement {
  const container = document.createElement("div");
  child.body.appendChild(container);
  return container;
}

function stylesLoaded(child: Document): Promise<unknown> {
  const pending = [
    ...child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => link.sheet === null);
  return Promise.all(
    pending.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

const opening = new Set<string>();
const cancelPendingOpens = new Set<() => void>();

export async function openThreadPopout(threadRef: ScopedThreadRef): Promise<void> {
  if (!threadPopoutsSupported || revealThreadPopout(threadRef)) return;
  const key = scopedThreadKey(threadRef);
  if (opening.has(key)) return;
  opening.add(key);
  let cancelled = false;
  let pendingWindow: Window | null = null;
  const cancel = () => {
    cancelled = true;
    pendingWindow?.close();
  };
  cancelPendingOpens.add(cancel);
  try {
    openedPopouts += 1;
    const name = `km-thread-popout:${openedPopouts}`;
    await window.desktopBridge?.allowThreadPopout?.(name);
    if (cancelled) return;
    const child = window.open("about:blank", name, "popup");
    if (child === null) return;
    pendingWindow = child;
    makeNodesWithThisDocument(child.document);
    const stopMirroringStyles = mirrorDocumentStyles(child.document);
    const closed = new Promise<"closed">((resolve) => {
      child.addEventListener("pagehide", () => resolve("closed"), { once: true });
    });
    const loaded = await Promise.race([stylesLoaded(child.document), closed]);
    if (loaded === "closed" || cancelled || child.closed) {
      stopMirroringStyles();
      return;
    }
    const popout: ThreadPopout = {
      key,
      name,
      threadRef,
      window: child,
      chat: createPopoutContainer(child.document),
      popups: createPopoutContainer(child.document),
      stopMirroringStyles,
    };
    child.addEventListener("pagehide", () => closeThreadPopout(threadRef), { once: true });
    useThreadPopoutStore.setState((state) => ({ popouts: [...state.popouts, popout] }));
  } finally {
    opening.delete(key);
    cancelPendingOpens.delete(cancel);
  }
}

export function closeAllThreadPopouts(): void {
  for (const cancel of cancelPendingOpens) cancel();
  for (const popout of useThreadPopoutStore.getState().popouts) {
    closeThreadPopout(popout.threadRef);
  }
}

export function closeThreadPopout(threadRef: ScopedThreadRef): void {
  const popout = findThreadPopout(threadRef);
  if (!popout) return;
  useThreadPopoutStore.setState((state) => ({
    popouts: state.popouts.filter((entry) => entry !== popout),
  }));
  popout.stopMirroringStyles();
  popout.window.close();
}
