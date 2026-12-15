import type { ContextMenuItem } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";

type ExternalLinkContextMenuAction =
  | "open-in-preview"
  | "open-external"
  | "copy-link"
  | "pin-link"
  | "unpin-link"
  | "link-to-thread"
  | "unlink-from-thread";

export function threadLinkContextMenuAction(input: {
  readonly canOperateHost: boolean;
  readonly isLinked: boolean;
  readonly canLink: boolean;
}): "link-to-thread" | "unlink-from-thread" | undefined {
  if (!input.canOperateHost) return undefined;
  if (input.isLinked) return "unlink-from-thread";
  return input.canLink ? "link-to-thread" : undefined;
}

export async function updateThreadLinkIfAuthorized(
  isAuthorized: () => boolean,
  update: () => Promise<void>,
): Promise<boolean> {
  if (!isAuthorized()) return false;
  await update();
  return true;
}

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
  { id: "open-in-preview", label: msg("Open in integrated browser") },
  { id: "open-external", label: msg("Open in system browser") },
  { id: "copy-link", label: msg("Copy Link") },
] as const satisfies readonly ContextMenuItem<ExternalLinkContextMenuAction>[];

export function externalLinkContextMenuItems(options: {
  readonly canOpenInPreview: boolean;
  readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  readonly pinAction?: "pin-link" | "unpin-link" | null | undefined;
}): readonly ContextMenuItem<ExternalLinkContextMenuAction>[] {
  const items: ContextMenuItem<ExternalLinkContextMenuAction>[] = (
    options.canOpenInPreview
      ? EXTERNAL_LINK_CONTEXT_MENU_ITEMS
      : EXTERNAL_LINK_CONTEXT_MENU_ITEMS.filter((item) => item.id !== "open-in-preview")
  ).map((item) => ({ id: item.id, label: m(item.label) }));
  if (options.pinAction === "pin-link") {
    items.push({ id: "pin-link", label: m(msg("Pin to thread links")) });
  } else if (options.pinAction === "unpin-link") {
    items.push({ id: "unpin-link", label: m(msg("Unpin from thread links")) });
  }
  if (options.threadLinkAction === undefined) return items;
  return [
    {
      id: options.threadLinkAction,
      label:
        options.threadLinkAction === "link-to-thread"
          ? m(msg("Link to thread"))
          : m(msg("Unlink from thread")),
    },
    ...items,
  ];
}
interface ShowExternalLinkContextMenuOptions {
  readonly href: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly canOpenInPreview?: boolean;
  readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  readonly pinAction?: "pin-link" | "unpin-link" | null | undefined;
  readonly pinTitle?: string | null | undefined;
  readonly showContextMenu: (
    items: readonly ContextMenuItem<ExternalLinkContextMenuAction>[],
    position: { readonly x: number; readonly y: number },
  ) => Promise<ExternalLinkContextMenuAction | null>;
  readonly openInPreview?: ((href: string) => Promise<void>) | undefined;
  readonly openExternal: (href: string) => Promise<void>;
  readonly copyLink: (href: string) => Promise<unknown>;
  readonly updatePinnedLink?: (
    href: string,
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
  position,
  canOpenInPreview = true,
  threadLinkAction,
  pinAction,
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
  try {
    action = await showContextMenu(
      externalLinkContextMenuItems({ canOpenInPreview, threadLinkAction, pinAction }),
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
    } else if (action === "pin-link" || action === "unpin-link") {
      await updatePinnedLink?.(href, action === "pin-link", pinTitle);
    } else if (action === "link-to-thread" || action === "unlink-from-thread") {
      await updateThreadLink?.(href, action === "link-to-thread");
    }
  } catch (cause) {
    if (action) reportFailure(FAILURE_OPERATION_BY_ACTION[action], cause);
  }
}
