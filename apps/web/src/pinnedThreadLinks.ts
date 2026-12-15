import {
  MAX_THREAD_PINNED_LINKS,
  MAX_THREAD_PINNED_LINK_URL_LENGTH,
  normalizePinnedThreadLinkTitle,
  normalizePinnedThreadUrl,
  type ScopedThreadRef,
  type ThreadPinnedLink,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export { normalizePinnedThreadLinkTitle, normalizePinnedThreadUrl };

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

/** Merge server links first so a server title and pin time win over a local duplicate. */
export function mergePinnedThreadLinks(
  serverLinks: readonly ThreadPinnedLink[] | undefined,
  localUrls: readonly string[],
): readonly ResolvedPinnedThreadLink[] {
  const seen = new Set<string>();
  const merged: ResolvedPinnedThreadLink[] = [];
  for (const entry of serverLinks ?? []) {
    const url = normalizePinnedThreadUrl(entry.url);
    if (url === null || seen.has(url)) continue;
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
    if (url === null || seen.has(url)) continue;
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

/** Format a pinned URL into a compact display label without hiding its full address. */
export function formatPinnedLinkDisplay(
  url: string,
  explicitTitle: string | null | undefined,
): PinnedLinkDisplay {
  const cleanTitle = normalizePinnedThreadLinkTitle(explicitTitle);
  try {
    const parsed = new URL(url);
    const host = parsed.host || url;
    const trimmedPath = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "");
    const pathAndQuery = `${trimmedPath}${parsed.search}${parsed.hash}`;
    const compactUrl =
      parsed.protocol === "http:" ? `http://${host}${pathAndQuery}` : `${host}${pathAndQuery}`;
    const titleDiffers =
      cleanTitle !== null &&
      cleanTitle !== url &&
      cleanTitle !== compactUrl &&
      cleanTitle !== url.replace(/\/+$/u, "");
    if (titleDiffers) {
      return { primary: cleanTitle, secondary: compactUrl, host, hasExplicitTitle: true };
    }
    return { primary: compactUrl, secondary: host, host, hasExplicitTitle: false };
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
    ref === null ||
    ref === undefined ||
    ref.environmentId.length === 0 ||
    ref.threadId.length === 0 ||
    ref.environmentId.length > 512 ||
    ref.threadId.length > 512
  ) {
    return null;
  }
  return `t3code:pinned-thread-links:v1:${JSON.stringify([ref.environmentId, ref.threadId])}`;
}

function decode(raw: string | null): readonly string[] {
  if (raw === null) return EMPTY;
  if (raw.length > MAX_THREAD_PINNED_LINKS * (2 * MAX_THREAD_PINNED_LINK_URL_LENGTH + 4) + 2) {
    throw new Error("The saved thread links exceed the storage limit.");
  }
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    throw new Error("The saved thread links could not be read.");
  }
  if (!Array.isArray(values) || values.length > MAX_THREAD_PINNED_LINKS) {
    throw new Error("The saved thread links are invalid.");
  }
  const urls = new Set<string>();
  for (const value of values) {
    const url = normalizePinnedThreadUrl(value);
    if (url !== null) urls.add(url);
  }
  return [...urls];
}

const listeners = new Set<() => void>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (typeof window !== "undefined") window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    if (typeof window !== "undefined") window.removeEventListener("storage", notify);
  };
}

function readSnapshot(key: string | null): string | null {
  try {
    return key !== null && typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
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
  const raw = useSyncExternalStore(
    subscribe,
    () => readSnapshot(storageKey(ref)),
    () => null,
  );
  return safeDecode(raw);
}

export function getPinnedThreadLinks(ref: ScopedThreadRef): readonly string[] {
  return safeDecode(readSnapshot(storageKey(ref)));
}

function update(ref: ScopedThreadRef, raw: string, pin: boolean): void {
  const url = normalizePinnedThreadUrl(raw);
  if (url === null) return;
  const key = storageKey(ref);
  if (key === null) throw new Error("Cannot save links for this thread.");
  if (typeof window === "undefined") throw new Error("Local storage is unavailable.");

  const storage = window.localStorage;
  const urls = decode(storage.getItem(key));
  if (urls.includes(url) === pin) return;
  if (pin && urls.length >= MAX_THREAD_PINNED_LINKS) {
    throw new Error(
      `This thread already has ${MAX_THREAD_PINNED_LINKS} pinned links. Unpin one to add another.`,
    );
  }
  try {
    if (!pin && urls.length === 1) storage.removeItem(key);
    else {
      storage.setItem(
        key,
        JSON.stringify(pin ? [url, ...urls] : urls.filter((item) => item !== url)),
      );
    }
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
