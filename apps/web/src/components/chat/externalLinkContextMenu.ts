import type { ContextMenuItem, ScopedThreadRef } from "@t3tools/contracts";
import {
  getPinnedThreadLinks,
  normalizePinnedThreadUrl,
  pinThreadLink,
  unpinThreadLink,
} from "../../pinnedThreadLinks";

export type ExternalLinkContextMenuAction =
  | "open-in-preview"
  | "open-external"
  | "copy-link"
  | "pin-link"
  | "unpin-link"
  | "link-to-thread"
  | "unlink-from-thread";

export type ExternalLinkContextMenuFailureOperation =
  | "show-link-context-menu"
  | "open-link-in-preview"
  | "open-link-external"
  | "copy-link"
  | "pin-link"
  | "unpin-link"
  | "link-pull-request-to-thread"
  | "unlink-pull-request-from-thread";

const FAILURE_OPERATION_BY_ACTION = {
  "open-in-preview": "open-link-in-preview",
  "open-external": "open-link-external",
  "copy-link": "copy-link",
  "pin-link": "pin-link",
  "unpin-link": "unpin-link",
  "link-to-thread": "link-pull-request-to-thread",
  "unlink-from-thread": "unlink-pull-request-from-thread",
} as const satisfies Record<ExternalLinkContextMenuAction, ExternalLinkContextMenuFailureOperation>;

const EXTERNAL_LINK_CONTEXT_MENU_ITEMS = [
  { id: "open-in-preview", label: "Open in integrated browser" },
  { id: "open-external", label: "Open in system browser" },
  { id: "copy-link", label: "Copy Link" },
] as const satisfies readonly ContextMenuItem<ExternalLinkContextMenuAction>[];

/**
 * The integrated browser is not always there to offer — it needs a thread to open beside and a
 * runtime that can show it — but the other two answers hold wherever a link does. Dropping the
 * whole menu with the one item that cannot be honoured is what left a right-click on a link
 * showing the platform's cut-and-paste menu instead of a way to copy the link.
 */
function externalLinkContextMenuItems(options: {
  readonly canOpenInPreview: boolean;
  readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  readonly pinAction: "pin-link" | "unpin-link" | null;
}): readonly ContextMenuItem<ExternalLinkContextMenuAction>[] {
  const items: ContextMenuItem<ExternalLinkContextMenuAction>[] =
    EXTERNAL_LINK_CONTEXT_MENU_ITEMS.filter(
      (item) => options.canOpenInPreview || item.id !== "open-in-preview",
    );
  if (options.pinAction) {
    items.push({
      id: options.pinAction,
      label: options.pinAction === "pin-link" ? "Pin to thread links" : "Unpin from thread links",
    });
  }
  if (options.threadLinkAction === undefined) return items;
  return [
    {
      id: options.threadLinkAction,
      label:
        options.threadLinkAction === "link-to-thread" ? "Link to thread" : "Unlink from thread",
    },
    ...items,
  ];
}

interface ShowExternalLinkContextMenuOptions {
  readonly href: string;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly position: { readonly x: number; readonly y: number };
  /** Absent means yes, which is what every caller before the browser could be missing meant. */
  readonly canOpenInPreview?: boolean;
  readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  /** Override whether to offer pin/unpin (e.g. when server-persisted links are in use). */
  readonly pinAction?: "pin-link" | "unpin-link" | null | undefined;
  /** Optional display label captured from the anchor text when pinning. */
  readonly pinTitle?: string | null | undefined;
  readonly showContextMenu: (
    items: readonly ContextMenuItem<ExternalLinkContextMenuAction>[],
    position: { readonly x: number; readonly y: number },
  ) => Promise<ExternalLinkContextMenuAction | null>;
  readonly openInPreview?: (href: string) => Promise<void>;
  readonly openExternal: (href: string) => Promise<void>;
  readonly copyLink: (href: string) => Promise<unknown>;
  readonly updatePinnedLink?: (
    url: string,
    pinned: boolean,
    title?: string | null,
  ) => Promise<void>;
  readonly updateThreadLink?: (href: string, linked: boolean) => Promise<void>;
  readonly reportFailure: (
    operation: ExternalLinkContextMenuFailureOperation,
    cause: unknown,
  ) => void;
}

function resolveExternalWebLink(href: string | null | undefined): URL | null {
  if (!href) return null;
  try {
    const url = new URL(href.startsWith("//") ? `https:${href}` : href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

export function resolveExternalWebLinkHref(href: string | null | undefined): string | null {
  return resolveExternalWebLink(href)?.href ?? null;
}

export function resolveExternalWebLinkHost(href: string | undefined): string | null {
  return resolveExternalWebLink(href)?.hostname || null;
}

export async function showExternalLinkContextMenu({
  href,
  threadRef,
  position,
  canOpenInPreview = true,
  threadLinkAction,
  pinAction: pinActionOverride,
  pinTitle,
  showContextMenu,
  openInPreview,
  openExternal,
  copyLink,
  updatePinnedLink,
  updateThreadLink,
  reportFailure,
}: ShowExternalLinkContextMenuOptions): Promise<void> {
  let action: ExternalLinkContextMenuAction | null;
  const pinUrl = threadRef ? normalizePinnedThreadUrl(href) : null;
  const pinAction =
    pinActionOverride !== undefined
      ? pinActionOverride
      : threadRef && pinUrl
        ? getPinnedThreadLinks(threadRef).includes(pinUrl)
          ? "unpin-link"
          : "pin-link"
        : null;
  try {
    action = await showContextMenu(
      externalLinkContextMenuItems({
        canOpenInPreview: canOpenInPreview && !!openInPreview,
        threadLinkAction,
        pinAction,
      }),
      position,
    );
  } catch (cause) {
    reportFailure("show-link-context-menu", cause);
    return;
  }

  try {
    if (action === "open-in-preview") {
      await openInPreview?.(href);
    } else if (action === "open-external") {
      await openExternal(href);
    } else if (action === "copy-link") {
      await copyLink(href);
    } else if (threadRef && pinUrl && action === pinAction && action !== null) {
      if (updatePinnedLink) {
        await updatePinnedLink(pinUrl, action === "pin-link", pinTitle);
      } else if (action === "pin-link") {
        pinThreadLink(threadRef, pinUrl);
      } else {
        unpinThreadLink(threadRef, pinUrl);
      }
    } else if (action === "link-to-thread" || action === "unlink-from-thread") {
      await updateThreadLink?.(href, action === "link-to-thread");
    }
  } catch (cause) {
    if (action) reportFailure(FAILURE_OPERATION_BY_ACTION[action], cause);
  }
}
