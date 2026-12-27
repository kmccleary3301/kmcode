import type { AnyRouter } from "@tanstack/react-router";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { subscribeThemeCss } from "../themeCss";
import { cancelPageEffect, motionPreference, pageEffectRunning, settlePage } from "./motion";
import { onNavigationBlocked } from "./navigationBlockers";
import { isElementOfAnyWindow } from "./ownerWindow";
import "./pageTransitions.css";

const ROW = '[data-thread-item] [data-sidebar-row], [data-thread-key] [data-testid^="thread-row-"]';
const ACTIVE = '[data-thread-item] [aria-current="page"], [data-thread-key] [data-active="true"]';

function threadOffset(row: Element | null, current: Element | null) {
  return row && current && row.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING
    ? -8
    : 8;
}

type Intent = {
  pathname: string;
  key: string | undefined;
  offset: number;
  started: number;
  interrupted: boolean;
  abort: AbortController;
};

const requests = new WeakMap<Document, Intent>();

export function pageRequest(doc: Document, pathname: string, key: string | undefined) {
  const intent = requests.get(doc);
  return intent?.pathname === pathname && intent.key === key ? intent : null;
}

// Only a pointer activation in the dispatch that started navigation can authorize motion.
// Bind it to the router's destination before any lazy import or thread load.
export function installPageTransitions(doc: Document, router: AnyRouter, smooth: boolean) {
  const root = doc.documentElement;
  const media = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)");
  let click: { offset: number; started: number } | undefined;
  let openingSettings = false;
  const allowed = () => !!media && smooth && motionPreference(root) === "full";
  let enabled = allowed();
  let pressed: Element | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const clearPress = () => {
    pressed?.removeAttribute("data-page-pressed");
    pressed = null;
  };
  const clearClick = () => {
    clearTimeout(expiry);
    click = undefined;
  };
  const cancel = () => {
    clearClick();
    clearPress();
    openingSettings = false;
    requests.get(doc)?.abort.abort();
    requests.delete(doc);
    cancelPageEffect(doc);
    root.removeAttribute("data-page-motion");
  };
  const refresh = () => {
    enabled = allowed();
    if (!enabled) cancel();
  };
  const pointer = (event: PointerEvent) => {
    clearPress();
    if (event.button !== 0) return;
    root.toggleAttribute("data-page-motion", enabled);
    if (!isElementOfAnyWindow(event.target) || event.metaKey || event.ctrlKey || event.shiftKey)
      return;
    pressed = event.target.closest(ROW);
    pressed?.setAttribute("data-page-pressed", "");
  };
  const activate = (event: MouseEvent) => {
    clearClick();
    if (!event.detail || !enabled) return;
    const row = isElementOfAnyWindow(event.target) ? event.target.closest(ROW) : null;
    if (row) {
      pressed = row;
      pressed.setAttribute("data-page-pressed", "");
    }
    click = {
      offset: threadOffset(row, row && doc.querySelector(ACTIVE)),
      started: performance.now(),
    };
    expiry = setTimeout(() => {
      clearClick();
      clearPress();
    }, 0);
  };
  const keyboard = (event: KeyboardEvent) => {
    if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) cancel();
  };
  const unsubscribe = router.subscribe(
    "onBeforeLoad",
    ({ fromLocation, toLocation, pathChanged }) => {
      const projectChanged =
        toLocation.pathname === "/settings/projects" &&
        new URLSearchParams(fromLocation?.searchStr).get("project") !==
          new URLSearchParams(toLocation.searchStr).get("project");
      if (!pathChanged && !projectChanged) return;
      const activation = click;
      clearClick();
      const interrupted = requests.has(doc) || pageEffectRunning(doc);
      requests.get(doc)?.abort.abort();
      requests.delete(doc);
      const pathname = toLocation.pathname;
      const fromModal = !!fromLocation && isAppModalPage(fromLocation.pathname);
      const toModal = isAppModalPage(pathname);
      // The sidebar opens /settings, whose only job is to select the General page.
      const general = openingSettings && pathname === "/settings/general";
      openingSettings = !!activation && !fromModal && pathname === "/settings";
      root.toggleAttribute("data-page-motion", general || (!!activation && !fromModal));
      if (!activation) {
        // Keys choose a thread away from its row. The page can take a moment, the row cannot.
        clearPress();
        const key = pathname.split("/").slice(1).map(decodeURIComponent).join(":");
        pressed = doc.querySelector(
          `[data-thread-item="${CSS.escape(key)}"] [data-sidebar-row], [data-thread-key="${CSS.escape(key)}"] [data-testid^="thread-row-"]`,
        );
        pressed?.setAttribute("data-page-pressed", "");
      }
      if (!activation || !fromLocation || (fromModal && !toModal) || (toModal && !fromModal)) {
        cancelPageEffect(doc);
        return;
      }
      requests.set(doc, {
        ...activation,
        pathname,
        key: toLocation.state.__TSR_key,
        interrupted,
        abort: new AbortController(),
      });
    },
  );
  const unpress = router.subscribe("onResolved", clearPress);
  const unblock = onNavigationBlocked(router.history, cancel);
  const unsubscribeTheme = subscribeThemeCss(refresh);
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  doc.addEventListener("pointerdown", pointer, options);
  doc.addEventListener("pointerup", clearPress, options);
  doc.addEventListener("pointercancel", clearPress, options);
  doc.addEventListener("click", activate, options);
  doc.addEventListener("keydown", keyboard, options);
  doc.addEventListener("visibilitychange", refresh, options);
  media?.addEventListener("change", refresh, options);
  return () => {
    events.abort();
    unsubscribe();
    unsubscribeTheme();
    unpress();
    unblock();
    cancel();
  };
}

function readyBody(doc: Document, pathname: string): HTMLElement | null {
  if (pathname.startsWith("/settings/"))
    return doc.querySelector('[data-t3-surface="settings-panel"]');
  if (pathname === "/usage")
    return doc.querySelector("[data-app-modal] [data-slot=scroll-area-viewport] .max-w-5xl");
  const main = doc.querySelector('[data-slot="sidebar-inset"]:not([inert])');
  if (!main) return null;
  if (pathname === "/issues" || pathname === "/pull-requests") {
    const list = main.querySelector<HTMLElement>(".topbar-scroll-fade > div > :last-child");
    return list?.matches('[role="status"]') || list?.querySelector(':scope > [role="status"]')
      ? null
      : list;
  }
  if (pathname === "/workflows") return main.querySelector('header + :not([role="status"])');
  if (pathname.startsWith("/draft/")) return main.querySelector("[data-draft-hero-headline]");
  const column = main.querySelector(
    pathname.startsWith("/linked/") ? "[data-chat-canvas]" : "[data-chat-column]",
  );
  if (!column || column.querySelector("[data-timeline-loading]")) return null;
  const viewport = column.querySelector("[data-assistant-citation-viewport]");
  if (!viewport) return column.querySelector('[data-t3-surface="timeline-status"]');
  // LegendList keeps the row plane transparent until measured. Its siblings include
  // the header and scroll padding. Only this plane moves, never the scroll viewport.
  const plane = viewport.querySelector<HTMLElement>(
    '.messages-timeline-scroll:not(.invisible) > div > [style*="opacity"]',
  );
  return plane && plane.style.opacity !== "0" && plane.querySelector("[data-timeline-row-id]")
    ? plane
    : null;
}

export function commitPage(doc: Document, pathname: string, key: string | undefined) {
  const intent = pageRequest(doc, pathname, key);
  if (!intent) return;
  const resolve = () => {
    if (intent.abort.signal.aborted) return true;
    if (intent.interrupted && !pageEffectRunning(doc)) {
      requests.delete(doc);
      return true;
    }
    const node = readyBody(doc, pathname);
    if (!node) return false;
    requests.delete(doc);
    settlePage(
      node,
      node.closest("[data-chat-canvas]") || node.closest("[data-thread-page=server]")
        ? intent.offset
        : 6,
    );
    return true;
  };
  if (resolve()) return;
  const scope = isAppModalPage(pathname)
    ? doc.querySelector("[data-app-modal]")
    : doc.querySelector('[data-slot="sidebar-inset"]:not([inert])');
  if (!scope || scope.hasAttribute("data-page-error")) {
    requests.delete(doc);
    return;
  }
  const observer = new MutationObserver(() => {
    if (scope.hasAttribute("data-page-error")) {
      requests.delete(doc);
      observer.disconnect();
    } else if (resolve()) observer.disconnect();
  });
  const disconnect = () => observer.disconnect();
  intent.abort.signal.addEventListener("abort", disconnect, { once: true });
  observer.observe(scope, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "class", "data-timeline-loading", "data-page-error"],
  });
  return disconnect;
}
