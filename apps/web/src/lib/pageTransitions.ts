import type { AnyRouter } from "@tanstack/react-router";
import { isAppModalPage, isSidebarUtilityPage } from "../components/sidebar/mainAppLocation";
import { subscribeThemeCss } from "../themeCss";
import {
  ARRIVE_EASING,
  FADES_IN,
  FADES_OUT,
  FADE_EASING,
  GLIDE_EASING,
  GLIDE_MS,
  MOTION_MS,
  motionPreference,
  OPEN_MS,
} from "./motion";
import { onNavigationBlocked } from "./navigationBlockers";
import { captureGhost, type PageGhost } from "./pageGhost";
import { glideHighlight, rowList } from "./rowHighlight";
import "./pageTransitions.css";

/** How long the page before stays while the next one loads. After that the reader sees it load. */
const HOLD_MS = 600;
/**
 * One page for another in the same place, at normal speed. The old one is mostly gone before the
 * new one can be read. The phone app has the same times.
 */
const LEAVE_MS = 220;
/** A headline is large, and would stand over the first lines of the thread for that long. */
const HEADLINE_LEAVE_MS = 80;
const HISTORY_ENTER_MS = 120;
const LEAVE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const WAIT_MS = 80;
const ENTER_MS = 360;
const LENGTH = "--page-length";

/** `speed` in percent of the normal one. The dialogs that are pages read it in the stylesheet. */
export function setPageSpeed(doc: Document, speed: number) {
  doc.documentElement.style.setProperty(LENGTH, String(100 / speed));
}

const lengthIn = (doc: Document) => Number(doc.documentElement.style.getPropertyValue(LENGTH)) || 1;

const rowOf = (key: string) =>
  `[data-thread-item="${key}"] [data-sidebar-row], [data-thread-key="${key}"] [data-testid^="thread-row-"]`;
const ACTIVE =
  '[data-thread-item] [data-sidebar-row][aria-current="page"], [data-thread-key] [data-active="true"]';
const SETTINGS_ACTIVE = '[data-settings-section][aria-current="page"]';

type Trip = {
  readonly pathname: string;
  readonly key: string | undefined;
  readonly started: number;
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
    if (row) root.dataset.pageChoosing = rowList(row);
    else delete root.dataset.pageChoosing;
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

/** What fades in with a page, once it is ready to be seen. Never the scroll viewport. */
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
  '[data-slot="composer-context-strip"]',
] as const;
const COMPOSER = "[data-chat-composer-stack]";
/** The box in it. What else is stacked there differs between a draft and a thread. */
const COMPOSER_BOX = `${COMPOSER} [data-chat-composer-main-surface]`;
/** Stands in the same place on every thread, at the height of what it lists. */
const CARD = "[data-thread-details-panel='inline']";
const CARD_FACE = "[data-thread-details-card]";
const EFFECT = "page-change";

interface LeftPage {
  readonly ghost: PageGhost | null;
  /** The copy is of the page with its header and composer, not only of what it showed in them. */
  readonly whole: boolean;
  readonly labels: readonly (PageGhost | null)[];
  readonly card: PageGhost | null;
  readonly composer: DOMRect | undefined;
}

/** The copy that still stands in for a page that never got to show. */
let standing: { readonly ghost: PageGhost; readonly leave: () => void } | null = null;

/** Call before the next page is committed: takes what this one shows. */
export function leavePage(
  doc: Document,
  from: string,
  to: string,
  key: string | undefined,
): LeftPage | null {
  if (!pageRequest(doc, to, key)) return null;
  const main = mainOf(doc);
  // Pages that do not share a layout have nothing that could stand still.
  if (
    main &&
    !isAppModalPage(from) &&
    !isAppModalPage(to) &&
    (isSidebarUtilityPage(from) || isSidebarUtilityPage(to))
  ) {
    const ghost = captureGhost(main, Array.from(main.children) as HTMLElement[]);
    standing?.leave();
    return { ghost, whole: true, labels: [], card: null, composer: undefined };
  }
  const region = regionOf(doc, from);
  const body = readyBody(doc, from);
  const card = main?.querySelector<HTMLElement>(CARD);
  return {
    ghost:
      region && body && !standing
        ? captureGhost(region, partsOf(region), getComputedStyle(body).opacity)
        : null,
    whole: false,
    labels: LABELS.map((selector) => {
      const label = main?.querySelector<HTMLElement>(selector);
      return label ? captureGhost(label, [label]) : null;
    }),
    card: card ? captureGhost(card, [card]) : null,
    composer: main?.querySelector(COMPOSER_BOX)?.getBoundingClientRect(),
  };
}

const leave = (node: HTMLElement, duration = LEAVE_MS, easing = LEAVE_EASING) =>
  node.animate(FADES_OUT, {
    id: EFFECT,
    duration: duration * lengthIn(node.ownerDocument),
    easing,
    fill: "forwards",
  });

function fadeOut({ node }: PageGhost, duration?: number, easing?: string) {
  const fade = leave(node, duration, easing);
  fade.onfinish = fade.oncancel = () => node.remove();
  return fade;
}

/** `after` something that fades out in the same place, `gone` ms into it. */
function fadeIn(node: HTMLElement, after = false, gone = 0, duration = ENTER_MS) {
  const length = lengthIn(node.ownerDocument);
  for (const effect of node.getAnimations()) if (effect.id === EFFECT) effect.cancel();
  node.animate(FADES_IN, {
    id: EFFECT,
    duration: duration * length,
    delay: after ? Math.max(0, WAIT_MS * length - gone) : 0,
    easing: ARRIVE_EASING,
    fill: "backwards",
  });
}

/** One page for another where both are there: the small ones in settings. */
export function swapPages(from: HTMLElement, to: HTMLElement) {
  const fade = leave(from);
  // It stays in the page, so it may not stay faded once its own style hides it.
  fade.onfinish = () => fade.cancel();
  fadeIn(to, true);
}

function swapCards(left: PageGhost, card: HTMLElement) {
  if (card.textContent === left.node.textContent) return;
  left.cover(card);
  left.node.style.zIndex = getComputedStyle(card).zIndex;
  fadeOut(left);
  // Both cards keep one edge while the old one goes, or what only one of them lists hangs out.
  const edges = [left.node, card].flatMap(
    (home) => home.querySelector<HTMLElement>(CARD_FACE) ?? [],
  );
  const [before, now] = edges.map((edge) => edge.offsetHeight);
  if (before && now && before !== now)
    for (const edge of edges)
      edge.animate([{ height: `${before}px` }, { height: `${now}px` }], {
        id: EFFECT,
        duration: OPEN_MS,
        easing: GLIDE_EASING,
      });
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
  const main = mainOf(doc);
  const region = regionOf(doc, pathname);
  let covered = false;
  let headline: Animation | null = null;
  for (const [index, selector] of LABELS.entries()) {
    const old = left?.labels[index];
    const label = main?.querySelector<HTMLElement>(selector);
    const footer = selector === '[data-slot="composer-context-strip"]';
    const neighbour =
      label ?? (footer ? main?.querySelector<HTMLElement>('[data-slot="composer-host"]') : region);
    if (!old || !neighbour || label?.textContent === old.node.textContent) continue;
    old.cover(neighbour);
    if (footer && !label) old.node.style.top = `${neighbour.offsetTop + neighbour.offsetHeight}px`;
    if (label) {
      fadeOut(old);
      fadeIn(label, true);
      continue;
    }
    if (selector === "[data-draft-hero-headline]") {
      headline = fadeOut(old, HEADLINE_LEAVE_MS, FADE_EASING);
    } else {
      fadeOut(old, 90, FADE_EASING);
    }
  }
  const leftCard = left?.card;
  if (leftCard && main) {
    const card = main.querySelector<HTMLElement>(CARD);
    if (card) swapCards(leftCard, card);
    else {
      // A page that is new to the window measures itself before it knows where the card goes.
      const arrival = new MutationObserver(() => {
        const late = main.querySelector<HTMLElement>(CARD);
        if (!late) return;
        arrival.disconnect();
        swapCards(leftCard, late);
      });
      arrival.observe(main, { childList: true, subtree: true });
      const stop = () => arrival.disconnect();
      setTimeout(stop, HOLD_MS);
      trip.abort.signal.addEventListener("abort", stop, { once: true });
    }
  }
  // The composer is the same one on every thread. A new draft holds it in the middle.
  const composer = main?.querySelector<HTMLElement>(COMPOSER);
  if (composer && left?.composer) {
    const now = (main?.querySelector(COMPOSER_BOX) ?? composer).getBoundingClientRect();
    const x = left.composer.left - now.left;
    const y = left.composer.top - now.top;
    if (now.width && (Math.abs(x) >= 1 || Math.abs(y) >= 1)) {
      const ride = composer.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
        id: EFFECT,
        duration: headline ? MOTION_MS : GLIDE_MS,
        easing: GLIDE_EASING,
      });
      if (headline) {
        composer.dataset.composerArriving = "";
        ride.onfinish = ride.oncancel = () => delete composer.dataset.composerArriving;
      }
    }
  }

  const place = left?.whole ? main : region;
  if (left?.ghost && place) {
    const { ghost } = left;
    covered = true;
    ghost.node.dataset.covers = left.whole ? "page" : "";
    ghost.cover(place);
    const timer = setTimeout(() => standing?.ghost === ghost && standing.leave(), HOLD_MS);
    standing = {
      ghost,
      leave() {
        clearTimeout(timer);
        standing = null;
        fadeOut(ghost);
        if (left.whole)
          for (const part of place.children)
            if (part !== ghost.node) fadeIn(part as HTMLElement, true);
      },
    };
    // A list draws its own placeholder, so nobody waits for it.
    if (isSidebarUtilityPage(pathname)) standing.leave();
  }
  const show = () => {
    if (trip.abort.signal.aborted) return true;
    const body = readyBody(doc, pathname);
    if (!body) return false;
    trips.delete(doc);
    const after = covered || standing !== null;
    standing?.leave();
    // A whole page brings its body in with it.
    if (headline) {
      const gone = Number(headline.currentTime ?? 0);
      fadeIn(
        body.closest<HTMLElement>("[data-assistant-citation-viewport]") ?? body,
        true,
        gone,
        HISTORY_ENTER_MS,
      );
      const error = main?.querySelector<HTMLElement>("[data-thread-error-banner]");
      if (error) fadeIn(error, true, gone, HISTORY_ENTER_MS);
    } else if (!after || !left?.whole) fadeIn(body, after);
    return true;
  };
  if (show()) return;
  covered = false;
  const scope = isAppModalPage(pathname) ? doc.querySelector("[data-app-modal]") : main;
  if (!scope || scope.hasAttribute("data-page-error")) {
    trips.delete(doc);
    standing?.leave();
    return;
  }
  const observer = new MutationObserver(() => {
    if (scope.hasAttribute("data-page-error")) {
      trips.delete(doc);
      standing?.leave();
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
