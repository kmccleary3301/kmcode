import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const MAX_THREAD_PINNED_LINKS = 32;
export const MAX_THREAD_PINNED_LINK_URL_LENGTH = 2048;
export const MAX_THREAD_PINNED_LINK_TITLE_LENGTH = 200;

/** Reject non-web URLs, credentials and control characters before persisting a link. */
export function normalizePinnedThreadUrl(raw: unknown): string | null {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_THREAD_PINNED_LINK_URL_LENGTH ||
    !/^https?:\/\/[^/?#\\]/iu.test(raw) ||
    /[\p{Cc}\\]/u.test(raw)
  ) {
    return null;
  }
  try {
    const url = new URL(raw);
    if (
      url.username ||
      url.password ||
      url.href.length > MAX_THREAD_PINNED_LINK_URL_LENGTH
    ) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

/** Collapse whitespace/control characters and cap the display title by Unicode code point. */
export function normalizePinnedThreadLinkTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw.replace(/[\p{Cc}\s]+/gu, " ").trim();
  if (!collapsed) return null;
  const chars = Array.from(collapsed);
  const capped =
    chars.length <= MAX_THREAD_PINNED_LINK_TITLE_LENGTH
      ? collapsed
      : chars.slice(0, MAX_THREAD_PINNED_LINK_TITLE_LENGTH).join("").trim();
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
