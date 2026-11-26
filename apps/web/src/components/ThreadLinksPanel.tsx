import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { ExternalLink, Link2, PinOff } from "lucide-react";
import { useState } from "react";

import { openUrlInPreview, type OpenPreviewMutation } from "~/browser/openFileInPreview";
import { ensureLocalApi } from "~/localApi";
import { unpinThreadLink, usePinnedThreadLinks } from "~/pinnedThreadLinks";
import { readThreadPreviewState, setActivePreviewTab } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { Button } from "./ui/button";

interface ThreadLinksPanelProps {
  threadRef: ScopedThreadRef;
  browserAvailable: boolean;
  openPreview: OpenPreviewMutation;
}

function PinnedLinkRow({
  threadRef,
  browserAvailable,
  openPreview,
  url,
}: ThreadLinksPanelProps & { url: string }) {
  const [opening, setOpening] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [externalFailed, setExternalFailed] = useState(false);
  const [unpinFailed, setUnpinFailed] = useState(false);
  const external = !browserAvailable || previewFailed;
  const label = `${external ? "Open in external browser" : "Open in panel"}: ${url}`;

  async function open() {
    if (external) {
      try {
        await ensureLocalApi().shell.openExternal(url);
        setExternalFailed(false);
      } catch {
        setExternalFailed(true);
      }
      return;
    }

    // Only visible panel tabs are candidates: never reveal a background agent browser.
    const panels = useRightPanelStore.getState();
    const { sessions } = readThreadPreviewState(threadRef);
    for (const surface of selectThreadRightPanelState(panels.byThreadKey, threadRef).surfaces) {
      if (surface.kind !== "preview" || !surface.resourceId) continue;
      const nav = sessions[surface.resourceId]?.navStatus;
      if (nav && nav._tag !== "Idle" && nav.url === url) {
        panels.activateSurface(threadRef, surface.id);
        setActivePreviewTab(threadRef, surface.resourceId);
        return;
      }
    }

    setOpening(true);
    try {
      const result = await openUrlInPreview({ threadRef, openPreview, url });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) setPreviewFailed(true);
    } catch {
      setPreviewFailed(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <li className="border-b border-border/60 py-1">
      <div className="flex min-w-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 flex-1 justify-start"
          title={label}
          aria-label={label}
          disabled={opening}
          onClick={() => void open()}
        >
          {external ? <ExternalLink /> : <Link2 />}
          <span dir="ltr" className="truncate">
            {url}
          </span>
        </Button>
        <Button
          variant="ghost-muted"
          size="icon-sm"
          title="Unpin link"
          aria-label={`Unpin ${url}`}
          onClick={() => {
            try {
              unpinThreadLink(threadRef, url);
            } catch {
              setUnpinFailed(true);
            }
          }}
        >
          <PinOff />
        </Button>
      </div>
      {previewFailed && (
        <p role="status" className="px-2 text-xs text-muted-foreground">
          Preview could not open. Select the link to open it in your external browser.
        </p>
      )}
      {externalFailed && (
        <p role="alert" className="px-2 text-xs text-destructive">
          Could not open the external browser.
        </p>
      )}
      {unpinFailed && (
        <p role="alert" className="px-2 text-xs text-destructive">
          Could not save this change. The link is still pinned.
        </p>
      )}
    </li>
  );
}

export function ThreadLinksPanel(props: ThreadLinksPanelProps) {
  const links = usePinnedThreadLinks(props.threadRef);
  return (
    <section aria-label="Pinned links" className="min-h-0 flex-1 overflow-y-auto p-3">
      <h2 className="mb-2 text-sm font-medium">Pinned links</h2>
      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No pinned links yet. Open a web link’s context menu in this thread to pin it here.
        </p>
      ) : (
        <>
          {!props.browserAvailable && (
            <p className="mb-2 text-xs text-muted-foreground">
              Preview is unavailable. Links open in your external browser.
            </p>
          )}
          <ul>
            {links.map((url) => (
              <PinnedLinkRow key={url} {...props} url={url} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
