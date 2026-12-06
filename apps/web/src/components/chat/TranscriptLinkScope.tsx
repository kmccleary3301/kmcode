import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext, type ComponentPropsWithoutRef } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { useThreadPinnedLinks } from "../../hooks/useThreadPinnedLinks";
import { readLocalApi } from "../../localApi";
import { normalizePinnedThreadLinkTitle, normalizePinnedThreadUrl } from "../../pinnedThreadLinks";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  showExternalLinkContextMenu,
  type ExternalLinkContextMenuFailureOperation,
} from "./externalLinkContextMenu";

export const TranscriptLinkThread = createContext<ScopedThreadRef | null>(null);

export function reportTranscriptPinFailure(
  operation: ExternalLinkContextMenuFailureOperation,
  cause: unknown,
) {
  if (operation !== "pin-link" && operation !== "unpin-link") return;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: operation === "pin-link" ? "Could not pin link" : "Could not unpin link",
      description: cause instanceof Error ? cause.message : "Unable to update pinned links.",
    }),
  );
}

/** Markdown owns its richer menu. Plain anchors (search sources, tool answers, etc.)
 * bubble here so alternate transcript presentations don't need separate pin actions. */
export function TranscriptLinkScope({
  threadRef,
  ...props
}: ComponentPropsWithoutRef<"div"> & {
  threadRef: ScopedThreadRef | null;
}) {
  const { links, canPersistToServer, pinLink, unpinLink } = useThreadPinnedLinks(threadRef);
  return (
    <TranscriptLinkThread value={threadRef}>
      <div
        {...props}
        onContextMenu={(event) => {
          if (!threadRef || event.defaultPrevented || !(event.target instanceof Element)) return;
          const anchor = event.target.closest("a[href]");
          if (!anchor || !event.currentTarget.contains(anchor)) return;
          const href = normalizePinnedThreadUrl(anchor.getAttribute("href"));
          if (!href) return;
          const api = readLocalApi();
          if (!api) return;
          event.preventDefault();
          event.stopPropagation();
          const existing = links.find((entry) => entry.url === href);
          const pinAction = existing
            ? existing.storage === "local" || canPersistToServer
              ? "unpin-link"
              : null
            : "pin-link";
          const pinTitle = normalizePinnedThreadLinkTitle(anchor.textContent);
          void showExternalLinkContextMenu({
            href,
            threadRef,
            pinAction,
            pinTitle,
            position: { x: event.clientX, y: event.clientY },
            showContextMenu: (items, position) => api.contextMenu.show(items, position),
            openExternal: (url) => api.shell.openExternal(url),
            copyLink: (url) => writeTextToClipboard(url, "link"),
            updatePinnedLink: async (url, pinned, title) => {
              if (pinned) await pinLink(url, title);
              else await unpinLink(url);
            },
            reportFailure: (operation, cause) => {
              console.error("[transcript-link]", operation, cause);
              reportTranscriptPinFailure(operation, cause);
            },
          });
        }}
      />
    </TranscriptLinkThread>
  );
}
