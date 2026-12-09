import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const MAX_THREAD_PINNED_LINKS = 32;
export const MAX_THREAD_PINNED_LINK_URL_LENGTH = 2048;
export const MAX_THREAD_PINNED_LINK_TITLE_LENGTH = 200;

/** Don't turn relative paths into links or save passwords from URL userinfo. */
export function normalizePinnedThreadUrl(raw: unknown): string | null {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_THREAD_PINNED_LINK_URL_LENGTH ||
    !/^https?:\/\/[^/?#\\]/iu.test(raw)
  ) {
    return null;
  }
  if (/[\p{Cc}\\]/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.href.length > MAX_THREAD_PINNED_LINK_URL_LENGTH) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

/** Collapse whitespace/control chars and cap length without splitting surrogate pairs. */
export function normalizePinnedThreadLinkTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw.replace(/[\p{Cc}\s]+/gu, " ").trim();
  if (!collapsed) return null;
  let codeUnitLength = 0;
  for (const char of collapsed) {
    if (codeUnitLength + char.length > MAX_THREAD_PINNED_LINK_TITLE_LENGTH) break;
    codeUnitLength += char.length;
  }
  const capped = collapsed.slice(0, codeUnitLength).trim();
  return capped.length > 0 ? capped : null;
}

export const ThreadPinnedLinkSource = Schema.Literals(["user", "agent"]);
export type ThreadPinnedLinkSource = typeof ThreadPinnedLinkSource.Type;

export const ThreadPinnedLinkUrl = TrimmedNonEmptyString.check(
  Schema.makeFilter((value) =>
    normalizePinnedThreadUrl(value) !== null
      ? true
      : "Pinned link URL must be a well-formed HTTP(S) URL without credentials.",
  ),
);
export type ThreadPinnedLinkUrl = typeof ThreadPinnedLinkUrl.Type;

export const ThreadPinnedLinkTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MAX_THREAD_PINNED_LINK_TITLE_LENGTH),
);
export type ThreadPinnedLinkTitle = typeof ThreadPinnedLinkTitle.Type;

export const ThreadPinnedLink = Schema.Struct({
  url: ThreadPinnedLinkUrl,
  title: Schema.optional(Schema.NullOr(ThreadPinnedLinkTitle)),
  source: ThreadPinnedLinkSource,
  pinnedAt: IsoDateTime,
});
export type ThreadPinnedLink = typeof ThreadPinnedLink.Type;
