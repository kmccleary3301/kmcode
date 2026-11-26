import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext, type ComponentPropsWithoutRef } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { readLocalApi } from "../../localApi";
import { normalizePinnedThreadUrl } from "../../pinnedThreadLinks";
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
      description: cause instanceof Error ? cause.message : "Local storage is unavailable.",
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
          void showExternalLinkContextMenu({
            href,
            threadRef,
            position: { x: event.clientX, y: event.clientY },
            showContextMenu: (items, position) => api.contextMenu.show(items, position),
            openExternal: (url) => api.shell.openExternal(url),
            copyLink: (url) => writeTextToClipboard(url, "link"),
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
