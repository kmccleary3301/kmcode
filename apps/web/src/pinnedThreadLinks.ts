import type { ScopedThreadRef } from "@t3tools/contracts";
import { useMemo, useSyncExternalStore } from "react";

const MAX_LINKS = 32;
const MAX_URL_LENGTH = 2048;
const EMPTY: readonly string[] = [];

/** Don't turn relative paths into links or save passwords from URL userinfo. */
export function normalizePinnedThreadUrl(raw: unknown): string | null {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_URL_LENGTH ||
    !/^https?:\/\/[^/?#\\]/iu.test(raw)
  ) {
    return null;
  }
  if (/[\p{Cc}\\]/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.href.length > MAX_URL_LENGTH) return null;
    return url.href;
  } catch {
    return null;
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
  if (typeof window !== "undefined") window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    if (typeof window !== "undefined") window.removeEventListener("storage", notify);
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
