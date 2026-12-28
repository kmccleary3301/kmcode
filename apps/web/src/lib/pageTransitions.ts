import type { AnyRouter } from "@tanstack/react-router";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { subscribeThemeCss } from "../themeCss";
import {
  ARRIVE_EASING,
  ARRIVE_MS,
  GLIDE_EASING,
  GLIDE_MS,
  motionPreference,
  OPEN_MS,
} from "./motion";
import { onNavigationBlocked } from "./navigationBlockers";
import { captureGhost, type PageGhost } from "./pageGhost";
import { glideHighlight } from "./rowHighlight";
import "./pageTransitions.css";

/** How far a thread travels. The one that leaves goes half of it, so the two never collide. */
const THREAD_TRAVEL = 28;
const PAGE_TRAVEL = 14;
/** How long the page before stays while the next one loads. After that the reader sees it load. */
const HOLD_MS = 600;
const LABEL_TRAVEL = 6;
/** The page before covers the next one while it goes, so the text never drops to the bare page. */
const LEAVE_MS = 160;
const LEAVE_FROM = { opacity: 1, filter: "blur(0px)" };
const LEAVE_TO = { opacity: 0, filter: "blur(4px)" };

const rowOf = (key: string) =>
  `[data-thread-item="${key}"] [data-sidebar-row], [data-thread-key="${key}"] [data-testid^="thread-row-"]`;
const ACTIVE =
  '[data-thread-item] [data-sidebar-row][aria-current="page"], [data-thread-key] [data-active="true"]';
const SETTINGS_ACTIVE = '[data-settings-section][aria-current="page"]';

type Trip = {
  readonly pathname: string;
  readonly key: string | undefined;
  readonly started: number;
  /** 1 when the next page stands below this one in its list, -1 above. */
  readonly way: 1 | -1;
  readonly abort: AbortController;
};

const trips = new WeakMap<Document, Trip>();

export function pageRequest(doc: Document, pathname: string, key: string | undefined) {
  const trip = trips.get(doc);
  return trip?.pathname === pathname && trip.key === key ? trip : null;
}

function rowsOf(doc: Document, pathname: string) {
  if (pathname.startsWith("/settings/"))
    return {
      from: doc.querySelector<HTMLElement>(SETTINGS_ACTIVE),
      to: doc.querySelector<HTMLElement>(`[data-settings-section="${CSS.escape(pathname)}"]`),
    };
  const key = CSS.escape(pathname.split("/").slice(1).map(decodeURIComponent).join(":"));
  return {
    from: doc.querySelector<HTMLElement>(ACTIVE),
    to: doc.querySelector<HTMLElement>(rowOf(key)),
  };
}

/** Follows the router from the choice of a page to its first frame. */
export function installPageTransitions(doc: Document, router: AnyRouter, smooth: boolean) {
  const root = doc.documentElement;
  const media = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)");
  let enabled = false;
  let chosen: HTMLElement | null = null;
  const choose = (row: HTMLElement | null) => {
    chosen?.removeAttribute("data-page-chosen");
    chosen = row;
    row?.setAttribute("data-page-chosen", "");
    root.toggleAttribute("data-page-choosing", row !== null);
  };
  const cancel = () => {
    choose(null);
    trips.get(doc)?.abort.abort();
    trips.delete(doc);
  };
  const refresh = () => {
    enabled = !!media && smooth && motionPreference(root) === "full";
    root.toggleAttribute("data-page-motion", enabled);
    if (!enabled) cancel();
  };
  refresh();
  const unsubscribe = router.subscribe(
    "onBeforeLoad",
    ({ fromLocation, toLocation, pathChanged }) => {
      const projectOf = (search: string | undefined) => new URLSearchParams(search).get("project");
      const { pathname } = toLocation;
      const projectChanged =
        pathname === "/settings/projects" &&
        projectOf(fromLocation?.searchStr) !== projectOf(toLocation.searchStr);
      if (!pathChanged && !projectChanged) return;
      cancel();
      // A modal has its own way in and out, over a page that stays where it is.
      if (!fromLocation || isAppModalPage(fromLocation.pathname) !== isAppModalPage(pathname))
        return;
      const { from, to } = rowsOf(doc, pathname);
      if (to && to !== from) {
        if (enabled) glideHighlight(from, to);
        choose(to);
      }
      if (!enabled) return;
      trips.set(doc, {
        pathname,
        key: toLocation.state.__TSR_key,
        started: performance.now(),
        way:
          from && to && from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_PRECEDING
            ? -1
            : 1,
        abort: new AbortController(),
      });
    },
  );
  // The committed page marks its own row from here on.
  const unchoose = router.subscribe("onResolved", () => choose(null));
  const unblock = onNavigationBlocked(router.history, cancel);
  const unsubscribeTheme = subscribeThemeCss(refresh);
  const events = new AbortController();
  doc.addEventListener("visibilitychange", refresh, { signal: events.signal });
  media?.addEventListener("change", refresh, { signal: events.signal });
  return () => {
    events.abort();
    unsubscribe();
    unsubscribeTheme();
    unchoose();
    unblock();
    cancel();
    root.removeAttribute("data-page-motion");
  };
}

const mainOf = (doc: Document) =>
  doc.querySelector<HTMLElement>('[data-slot="sidebar-inset"]:not([inert])');

const isThread = (pathname: string) =>
  /^\/[^/]+\/[^/]+$/.test(pathname) && !/^\/(settings|projects|linked|draft)\//.test(pathname);

/** The box a page shows its content in, which stands still while the content changes. */
function regionOf(doc: Document, pathname: string) {
  if (pathname.startsWith("/settings/"))
    return doc.querySelector<HTMLElement>('[data-t3-surface="settings-panel"]');
  return mainOf(doc)?.querySelector<HTMLElement>('[data-workspace-area="conversation"]') ?? null;
}

function partsOf(region: HTMLElement) {
  if (region.matches('[data-t3-surface="settings-panel"]'))
    return [...region.querySelectorAll<HTMLElement>("[data-settings-page-scroll] > * > *")];
  const rows = Array.from(
    region.querySelectorAll<HTMLElement>(".messages-timeline-row-frame"),
    (frame) => frame.parentElement!,
  );
  return [...rows, ...region.querySelectorAll<HTMLElement>("[data-page-part]")];
}

/** What moves when a page comes in, once it is ready to be seen. Never the scroll viewport. */
function readyBody(doc: Document, pathname: string): HTMLElement | null {
  if (pathname.startsWith("/settings/"))
    return doc.querySelector('[data-t3-surface="settings-panel"]');
  if (pathname === "/usage")
    return doc.querySelector("[data-app-modal] [data-slot=scroll-area-viewport] .max-w-5xl");
  const main = mainOf(doc);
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
  // LegendList keeps the row plane transparent until it has measured and placed the rows.
  const plane = viewport.querySelector<HTMLElement>(
    '.messages-timeline-scroll:not(.invisible) > div > [style*="opacity"]',
  );
  return plane && plane.style.opacity !== "0" && plane.querySelector("[data-timeline-row-id]")
    ? plane
    : null;
}

/** What each thread names in its own words, in a place all of them share. */
const LABELS = [
  "[data-chat-header] nav",
  "[data-chat-provider-model-picker]",
  "[data-draft-hero-headline]",
] as const;
const COMPOSER = "[data-chat-composer-stack]";
/** Stands in the same place on every thread, at the height of what it lists. */
const CARD = "[data-thread-details-panel='inline']";
const EFFECT = { id: "page-change", easing: GLIDE_EASING } as const;

interface LeftPage {
  readonly ghost: PageGhost | null;
  readonly labels: readonly (PageGhost | null)[];
  readonly card: PageGhost | null;
  readonly composer: DOMRect | undefined;
}

/** The copy that still stands in for a page that never got to show. */
let standing: { readonly ghost: PageGhost; readonly leave: (way: number) => void } | null = null;

/** Call before the next page is committed: takes what this one shows. */
export function leavePage(doc: Document, from: string, to: string, key: string | undefined) {
  if (!pageRequest(doc, to, key)) return null;
  const main = mainOf(doc);
  const region = regionOf(doc, from);
  const body = readyBody(doc, from);
  const card = main?.querySelector<HTMLElement>(CARD);
  return {
    ghost:
      region && body && !standing
        ? captureGhost(region, partsOf(region), getComputedStyle(body).opacity)
        : null,
    labels: LABELS.map((selector) => {
      const label = main?.querySelector<HTMLElement>(selector);
      return label ? captureGhost(label, [label]) : null;
    }),
    card: card ? captureGhost(card, [card]) : null,
    composer: main?.querySelector(COMPOSER)?.getBoundingClientRect(),
  } satisfies LeftPage;
}

const away = (ghost: PageGhost, way: number, travel: number) => {
  ghost.node.animate([{ translate: "0px 0px" }, { translate: `0px ${way * travel * -0.5}px` }], {
    ...EFFECT,
    duration: OPEN_MS,
    fill: "forwards",
  });
  // Out of focus on its way, so what shows through it is the text to read.
  const fade = ghost.node.animate([LEAVE_FROM, LEAVE_TO], {
    duration: LEAVE_MS,
    easing: ARRIVE_EASING,
    fill: "forwards",
  });
  fade.onfinish = fade.oncancel = () => ghost.node.remove();
};

function arrive(
  node: HTMLElement,
  property: "translate" | "transform",
  [from, to]: readonly [string, string],
  fadeMs: number,
) {
  for (const effect of node.getAnimations()) if (effect.id === EFFECT.id) effect.cancel();
  node.animate([{ [property]: from }, { [property]: to }], { ...EFFECT, duration: OPEN_MS });
  if (fadeMs)
    node.animate([{ opacity: 0 }, { opacity: 1 }], {
      id: EFFECT.id,
      duration: fadeMs,
      easing: ARRIVE_EASING,
    });
}

/** Brings a page's content in from `from` pixels below its place. */
export function showBody(body: HTMLElement, from = PAGE_TRAVEL, covered = false) {
  const travel = [`translateY(${from}px)`, "translateY(0)"] as const;
  arrive(body, "transform", travel, covered ? 0 : ARRIVE_MS);
}

/** Call after the next page is committed, before its first frame. */
export function enterPage(
  doc: Document,
  pathname: string,
  key: string | undefined,
  left: LeftPage | null,
) {
  const trip = pageRequest(doc, pathname, key);
  if (!trip) return;
  const { way } = trip;
  const main = mainOf(doc);
  const travel = isThread(pathname) ? THREAD_TRAVEL : PAGE_TRAVEL;

  const region = regionOf(doc, pathname);
  for (const [index, selector] of LABELS.entries()) {
    const old = left?.labels[index];
    const label = main?.querySelector<HTMLElement>(selector);
    const neighbour = label ?? region;
    if (!old || !neighbour || label?.textContent === old.node.textContent) continue;
    old.cover(neighbour);
    away(old, way, LABEL_TRAVEL);
    if (label) arrive(label, "translate", [`0px ${way * LABEL_TRAVEL}px`, "0px 0px"], LEAVE_MS);
  }
  const card = main?.querySelector<HTMLElement>(CARD);
  if (card && left?.card && card.textContent !== left.card.node.textContent) {
    left.card.cover(card);
    left.card.node.style.zIndex = getComputedStyle(card).zIndex;
    away(left.card, way, 0);
  }
  // The composer is the same one on every thread. A new draft holds it in the middle.
  const composer = main?.querySelector<HTMLElement>(COMPOSER);
  if (composer && left?.composer) {
    const now = composer.getBoundingClientRect();
    const x = left.composer.left - now.left;
    const y = left.composer.top - now.top;
    if (now.width && (Math.abs(x) >= 1 || Math.abs(y) >= 1))
      composer.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
        ...EFFECT,
        duration: GLIDE_MS,
      });
  }

  if (left?.ghost && region) {
    const { ghost } = left;
    ghost.node.dataset.covers = "";
    ghost.cover(region);
    const timer = setTimeout(() => standing?.ghost === ghost && standing.leave(way), HOLD_MS);
    standing = {
      ghost,
      leave(direction) {
        clearTimeout(timer);
        standing = null;
        away(ghost, direction, travel);
      },
    };
  }
  const show = () => {
    if (trip.abort.signal.aborted) return true;
    const body = readyBody(doc, pathname);
    if (!body) return false;
    trips.delete(doc);
    const covered = standing !== null;
    standing?.leave(way);
    showBody(body, way * travel, covered);
    return true;
  };
  if (show()) return;
  const scope = isAppModalPage(pathname) ? doc.querySelector("[data-app-modal]") : main;
  if (!scope || scope.hasAttribute("data-page-error")) {
    trips.delete(doc);
    standing?.leave(way);
    return;
  }
  const observer = new MutationObserver(() => {
    if (scope.hasAttribute("data-page-error")) {
      trips.delete(doc);
      standing?.leave(way);
      observer.disconnect();
    } else if (show()) observer.disconnect();
  });
  trip.abort.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  observer.observe(scope, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "class", "data-timeline-loading", "data-page-error"],
  });
}
