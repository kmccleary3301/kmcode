import {
  normalizePinnedThreadLinkTitle,
  normalizePinnedThreadUrl,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { createContext, type ComponentPropsWithoutRef } from "react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useThreadPinnedLinks } from "~/hooks/useThreadPinnedLinks";
import { readLocalApi } from "~/localApi";

import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  showExternalLinkContextMenu,
  type ExternalLinkContextMenuFailureOperation,
} from "./externalLinkContextMenu";
import { m } from "~/i18n/messages";
import { transcriptPinAction, type TranscriptLinkPermissions } from "./TranscriptLinkScope.logic";

export { transcriptPinAction };

interface TranscriptLinkContextValue extends TranscriptLinkPermissions {
  readonly threadRef: ScopedThreadRef;
  readonly pinLink: (url: string, title?: string | null) => Promise<void>;
  readonly unpinLink: (url: string) => Promise<void>;
}

export const TranscriptLinkContext = createContext<TranscriptLinkContextValue | null>(null);

export function reportTranscriptPinFailure(
  operation: ExternalLinkContextMenuFailureOperation,
  cause: unknown,
) {
  if (operation !== "pin-link" && operation !== "unpin-link") return;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title:
        operation === "pin-link" ? m(msg("Could not pin link")) : m(msg("Could not unpin link")),
      description:
        cause instanceof Error ? cause.message : m(msg("Unable to update pinned links.")),
    }),
  );
}

/** Plain transcript anchors bubble here; Markdown links use the same pinning context directly. */
export function TranscriptLinkScope({
  threadRef,
  ...props
}: ComponentPropsWithoutRef<"div"> & {
  readonly threadRef: ScopedThreadRef | null;
}) {
  const pinned = useThreadPinnedLinks(threadRef);
  const context: TranscriptLinkContextValue | null =
    threadRef === null ? null : { threadRef, ...pinned };

  return (
    <TranscriptLinkContext value={context}>
      <div
        {...props}
        onContextMenu={(event) => {
          if (context === null || event.defaultPrevented || !(event.target instanceof Element)) {
            return;
          }
          const anchor = event.target.closest("a[href]");
          if (!anchor || !event.currentTarget.contains(anchor)) return;
          const href = normalizePinnedThreadUrl(anchor.getAttribute("href"));
          if (href === null) return;
          const api = readLocalApi();
          if (!api) return;
          event.preventDefault();
          event.stopPropagation();
          void showExternalLinkContextMenu({
            href,
            canOpenInPreview: false,
            pinAction: transcriptPinAction(context, href),
            pinTitle: normalizePinnedThreadLinkTitle(anchor.textContent),
            position: { x: event.clientX, y: event.clientY },
            showContextMenu: (items, position) => api.contextMenu.show(items, position),
            openExternal: (url) => api.shell.openExternal(url),
            copyLink: (url) =>
              writeTextToClipboard(url, {
                target: "link",
                unavailableMessage: msg("Clipboard API is unavailable while copying link."),
                failureMessage: msg("Failed to copy link to the clipboard."),
              }),
            updatePinnedLink: async (url, pinnedLink, title) => {
              if (pinnedLink) await context.pinLink(url, title);
              else await context.unpinLink(url);
            },
            reportFailure: (operation, cause) => {
              console.error("[transcript-link] action failed", operation, cause);
              reportTranscriptPinFailure(operation, cause);
            },
          });
        }}
      />
    </TranscriptLinkContext>
  );
}
