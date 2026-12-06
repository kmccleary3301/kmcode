import {
  MAX_THREAD_PINNED_LINKS,
  MAX_THREAD_PINNED_LINK_URL_LENGTH,
  normalizePinnedThreadLinkTitle,
  normalizePinnedThreadUrl,
  type ScopedThreadRef,
  type ThreadPinnedLink,
} from "@t3tools/contracts";
import { useMemo, useSyncExternalStore } from "react";

export { normalizePinnedThreadLinkTitle, normalizePinnedThreadUrl };

const MAX_LINKS = MAX_THREAD_PINNED_LINKS;
const MAX_URL_LENGTH = MAX_THREAD_PINNED_LINK_URL_LENGTH;
const EMPTY: readonly string[] = [];

export interface ResolvedPinnedThreadLink {
  readonly url: string;
  readonly title: string | null;
  readonly source: "user" | "agent" | "local";
  readonly pinnedAt: string | null;
  readonly storage: "server" | "local";
}

export interface PinnedLinkDisplay {
  readonly primary: string;
  readonly secondary: string;
  readonly host: string;
  readonly hasExplicitTitle: boolean;
}

/** Merge server-persisted thread links with legacy/read-only browser-local links. */
export function mergePinnedThreadLinks(
  serverLinks: readonly ThreadPinnedLink[] | undefined,
  localUrls: readonly string[],
): readonly ResolvedPinnedThreadLink[] {
  const seen = new Set<string>();
  const merged: ResolvedPinnedThreadLink[] = [];
  for (const entry of serverLinks ?? []) {
    const url = normalizePinnedThreadUrl(entry.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    merged.push({
      url,
      title: normalizePinnedThreadLinkTitle(entry.title),
      source: entry.source,
      pinnedAt: entry.pinnedAt,
      storage: "server",
    });
  }
  for (const raw of localUrls) {
    const url = normalizePinnedThreadUrl(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    merged.push({
      url,
      title: null,
      source: "local",
      pinnedAt: null,
      storage: "local",
    });
  }
  return merged;
}

/** Format a pinned link into a clean primary title and compact secondary URL line. */
export function formatPinnedLinkDisplay(
  url: string,
  explicitTitle: string | null | undefined,
): PinnedLinkDisplay {
  const cleanTitle = normalizePinnedThreadLinkTitle(explicitTitle);
  try {
    const parsed = new URL(url);
    const host = parsed.host || url;
    const trimmedPath = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
    const pathAndQuery = `${trimmedPath}${parsed.search}${parsed.hash}`;
    const compactUrl =
      parsed.protocol === "http:" ? `http://${host}${pathAndQuery}` : `${host}${pathAndQuery}`;
    const titleDiffers =
      cleanTitle !== null &&
      cleanTitle !== url &&
      cleanTitle !== compactUrl &&
      cleanTitle !== url.replace(/\/+$/, "");
    if (titleDiffers) {
      return {
        primary: cleanTitle,
        secondary: compactUrl,
        host,
        hasExplicitTitle: true,
      };
    }
    return {
      primary: compactUrl,
      secondary: host,
      host,
      hasExplicitTitle: false,
    };
  } catch {
    return {
      primary: cleanTitle ?? url,
      secondary: url,
      host: url,
      hasExplicitTitle: cleanTitle !== null && cleanTitle !== url,
    };
  }
}

function storageKey(ref: ScopedThreadRef | null | undefined): string | null {
  if (
    !ref ||
    !ref.environmentId ||
    !ref.threadId ||
    ref.environmentId.length > 512 ||
    ref.threadId.length > 512
  )
    return null;
  return `t3code:pinned-thread-links:v1:${JSON.stringify([ref.environmentId, ref.threadId])}`;
}

/** Limit work before parsing, and validate again before handing any URL to the preview. */
function decode(raw: string | null): readonly string[] {
  if (raw === null) return EMPTY;
  if (raw.length > MAX_LINKS * (2 * MAX_URL_LENGTH + 4) + 2) {
    throw new Error("The saved thread links exceed the storage limit.");
  }
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    throw new Error("The saved thread links could not be read.");
  }
  if (!Array.isArray(values) || values.length > MAX_LINKS) {
    throw new Error("The saved thread links are invalid.");
  }
  const urls = new Set<string>();
  for (const value of values) {
    const url = normalizePinnedThreadUrl(value);
    if (url) urls.add(url);
  }
  return [...urls];
}

const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", notify);
  }
  return () => {
    listeners.delete(notify);
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("storage", notify);
    }
  };
}

function readSnapshot(key: string | null): string | null {
  try {
    return key && typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeDecode(raw: string | null): readonly string[] {
  try {
    return decode(raw);
  } catch {
    return EMPTY;
  }
}

export function usePinnedThreadLinks(ref: ScopedThreadRef | null | undefined): readonly string[] {
  const key = storageKey(ref);
  const raw = useSyncExternalStore(
    subscribe,
    () => readSnapshot(key),
    () => null,
  );
  return useMemo(() => safeDecode(raw), [raw]);
}

export function getPinnedThreadLinks(ref: ScopedThreadRef): readonly string[] {
  return safeDecode(readSnapshot(storageKey(ref)));
}

function update(ref: ScopedThreadRef, raw: string, pin: boolean): void {
  const url = normalizePinnedThreadUrl(raw);
  if (!url) return;
  const key = storageKey(ref);
  if (!key) throw new Error("Cannot save links for this thread.");
  // Read the latest persisted value, not the possibly stale snapshot from the menu's window.
  const storage = window.localStorage;
  const urls = decode(storage.getItem(key));
  if (urls.includes(url) === pin) return;
  if (pin && urls.length >= MAX_LINKS) {
    throw new Error(`This thread already has ${MAX_LINKS} pinned links. Unpin one to add another.`);
  }
  try {
    if (!pin && urls.length === 1) storage.removeItem(key);
    else
      storage.setItem(
        key,
        JSON.stringify(pin ? [url, ...urls] : urls.filter((item) => item !== url)),
      );
  } catch (cause) {
    throw new Error("Could not save thread links. Local storage may be full or unavailable.", {
      cause,
    });
  }
  for (const notify of listeners) notify();
}

export function pinThreadLink(ref: ScopedThreadRef, url: string): void {
  update(ref, url, true);
}

export function unpinThreadLink(ref: ScopedThreadRef, url: string): void {
  update(ref, url, false);
}
