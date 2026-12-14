import {
  AuthPreviewOperateScope,
  MAX_THREAD_PINNED_LINKS,
  normalizePinnedThreadUrl,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { Bot, Check, Copy, ExternalLink, Globe2, Link2, PinOff, Plus } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { msg } from "gt-react";

import { openUrlInPreview, type OpenPreviewMutation } from "~/browser/openFileInPreview";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useThreadPinnedLinks } from "~/hooks/useThreadPinnedLinks";
import { faviconUrlForOrigin } from "~/lib/favicon";
import { ensureLocalApi } from "~/localApi";
import { formatPinnedLinkDisplay, type ResolvedPinnedThreadLink } from "~/pinnedThreadLinks";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import {
  useThreadPreviewState,
  readThreadPreviewState,
  setActivePreviewTab,
} from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { FaviconImage } from "./preview/PreviewFaviconIcon";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";

function coerceSubmittedUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(trimmed) ? trimmed : `https://${trimmed}`;
  return normalizePinnedThreadUrl(candidate);
}

function AddPinnedLinkForm(props: {
  disabled: boolean;
  onSubmit: (url: string, title?: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [urlInput, setUrlInput] = useState("");
  const [titleInput, setTitleInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    urlRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || props.disabled) return;
    const normalized = coerceSubmittedUrl(urlInput);
    if (normalized === null) {
      setError("Enter a valid HTTP or HTTPS URL without credentials.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await props.onSubmit(normalized, titleInput.trim() || undefined);
      setUrlInput("");
      setTitleInput("");
      props.onCancel();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not pin this link.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.onCancel();
        }
      }}
      className="flex flex-col gap-1.5 border-b border-border/60 bg-muted/20 p-2.5"
    >
      <Input
        ref={urlRef}
        size="sm"
        font="mono"
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        aria-label="Link URL"
        placeholder="https://example.com/docs"
        value={urlInput}
        disabled={submitting || props.disabled}
        onChange={(event) => {
          setUrlInput(event.currentTarget.value);
          if (error !== null) setError(null);
        }}
      />
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            type="text"
            autoComplete="off"
            aria-label="Link label"
            placeholder="Label (optional)"
            value={titleInput}
            disabled={submitting || props.disabled}
            onChange={(event) => setTitleInput(event.currentTarget.value)}
          />
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={submitting}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="xs"
          variant="default"
          disabled={submitting || props.disabled || urlInput.trim().length === 0}
        >
          Pin
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-2xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function PinnedLinkRow(props: {
  threadRef: ScopedThreadRef;
  link: ResolvedPinnedThreadLink;
  browserAvailable: boolean;
  openPreview: OpenPreviewMutation;
  isOpenInTab: boolean;
  canUnpin: boolean;
  onUnpin: (url: string) => Promise<void>;
}) {
  const { link, threadRef } = props;
  const [opening, setOpening] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [externalFailed, setExternalFailed] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [unpinFailed, setUnpinFailed] = useState(false);
  const [unpinning, setUnpinning] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const display = formatPinnedLinkDisplay(link.url, link.title);
  const capturedFavicon = useFaviconForThreadUrl(threadRef, link.url);
  const external = !props.browserAvailable || previewFailed;
  const secondaryLabel = display.hasExplicitTitle
    ? display.secondary
    : display.primary !== display.host
      ? display.host
      : props.isOpenInTab
        ? "Open in browser tab"
        : link.source === "agent"
          ? "Pinned by agent"
          : "Pinned link";

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  async function openExternally() {
    try {
      await ensureLocalApi().shell.openExternal(link.url);
      setExternalFailed(false);
    } catch {
      setExternalFailed(true);
    }
  }

  async function open() {
    if (external) {
      await openExternally();
      return;
    }
    const panels = useRightPanelStore.getState();
    const sessions = readThreadPreviewState(threadRef).sessions;
    const visibleSurfaces = selectThreadRightPanelState(panels.byThreadKey, threadRef).surfaces;
    for (const surface of visibleSurfaces) {
      if (surface.kind !== "preview" || surface.resourceId === null) continue;
      const navigation = sessions[surface.resourceId]?.navStatus;
      if (
        navigation !== undefined &&
        navigation._tag !== "Idle" &&
        normalizePinnedThreadUrl(navigation.url) === link.url
      ) {
        panels.activateSurface(threadRef, surface.id);
        setActivePreviewTab(threadRef, surface.resourceId);
        return;
      }
    }

    setOpening(true);
    try {
      const result = await openUrlInPreview({
        threadRef,
        openPreview: props.openPreview,
        url: link.url,
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) setPreviewFailed(true);
    } catch {
      setPreviewFailed(true);
    } finally {
      setOpening(false);
    }
  }

  async function copy() {
    try {
      await writeTextToClipboard(link.url, {
        target: "link",
        unavailableMessage: msg("Clipboard API is unavailable while copying link."),
        failureMessage: msg("Failed to copy the link to the clipboard."),
      });
      setCopied(true);
      setCopyFailed(false);
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopyFailed(true);
    }
  }

  async function unpin() {
    setUnpinning(true);
    setUnpinFailed(false);
    try {
      await props.onUnpin(link.url);
    } catch {
      setUnpinFailed(true);
    } finally {
      setUnpinning(false);
    }
  }

  return (
    <li className="group/link-row relative rounded-md hover:bg-accent/60 focus-within:bg-accent/60">
      <div className="flex min-w-0 items-center gap-2 px-2 py-1.5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-label={`${external ? "Open in external browser" : "Open in panel"}: ${link.url}`}
          disabled={opening}
          onClick={() => void open()}
        >
          <FaviconImage
            sources={[capturedFavicon, faviconUrlForOrigin(link.url, 32)]}
            fallback={<Globe2 className="size-4 shrink-0 text-muted-foreground" />}
            className="size-4 shrink-0 rounded-sm object-contain"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium leading-tight">
              <span className="min-w-0 truncate">{display.primary}</span>
              {link.source === "agent" ? (
                <Bot
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-label="Pinned by agent"
                />
              ) : null}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-2xs leading-tight text-muted-foreground">
              <span dir="ltr" className="min-w-0 truncate font-mono">
                {secondaryLabel}
              </span>
              {props.isOpenInTab && display.primary !== display.host ? (
                <span className="shrink-0 text-success-foreground">· Open</span>
              ) : null}
              {link.pinnedAt !== null ? (
                <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">
                  {formatRelativeTimeLabel(link.pinnedAt)}
                </span>
              ) : link.storage === "local" ? (
                <span className="ml-auto shrink-0 whitespace-nowrap">Local</span>
              ) : null}
            </span>
          </span>
        </button>
        <Button
          variant="ghost-muted"
          size="icon-micro"
          aria-label={`Copy ${link.url}`}
          onClick={() => void copy()}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
        {props.browserAvailable ? (
          <Button
            variant="ghost-muted"
            size="icon-micro"
            aria-label={`Open externally ${link.url}`}
            onClick={() => void openExternally()}
          >
            <ExternalLink className="size-3.5" />
          </Button>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-micro"
          aria-label={`Unpin ${link.url}`}
          disabled={!props.canUnpin || unpinning}
          onClick={() => void unpin()}
        >
          <PinOff className="size-3.5" />
        </Button>
      </div>
      {previewFailed ? (
        <p role="status" className="px-2.5 pb-1 text-2xs text-muted-foreground">
          Preview could not open. Select the link to open it in your external browser.
        </p>
      ) : null}
      {externalFailed ? (
        <p role="alert" className="px-2.5 pb-1 text-2xs text-destructive">
          Could not open the external browser.
        </p>
      ) : null}
      {copyFailed ? (
        <p role="alert" className="px-2.5 pb-1 text-2xs text-destructive">
          Could not copy this link.
        </p>
      ) : null}
      {unpinFailed ? (
        <p role="alert" className="px-2.5 pb-1 text-2xs text-destructive">
          Could not save this change. The link is still pinned.
        </p>
      ) : null}
    </li>
  );
}

export function ThreadLinksPanel(props: { threadRef: ScopedThreadRef }) {
  const { links, canPersistToServer, canEdit, pinLink, unpinLink } = useThreadPinnedLinks(
    props.threadRef,
  );
  const [adding, setAdding] = useState(false);
  const byThreadKey = useRightPanelStore((state) => state.byThreadKey);
  const previewState = useThreadPreviewState(props.threadRef);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const canOperatePreview = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthPreviewOperateScope,
  );
  const browserAvailable =
    canOperatePreview && isPreviewAvailableFor(props.threadRef.environmentId);
  const surfaces = selectThreadRightPanelState(byThreadKey, props.threadRef).surfaces;
  const openTabUrls = new Set<string>();
  for (const surface of surfaces) {
    if (surface.kind !== "preview" || surface.resourceId === null) continue;
    const navigation = previewState.sessions[surface.resourceId]?.navStatus;
    if (navigation !== undefined && navigation._tag !== "Idle") {
      const normalized = normalizePinnedThreadUrl(navigation.url);
      if (normalized !== null) openTabUrls.add(normalized);
    }
  }
  const atLimit = links.length >= MAX_THREAD_PINNED_LINKS;
  const agentCount = links.filter((link) => link.source === "agent").length;
  const openCount = links.filter((link) => openTabUrls.has(link.url)).length;

  if (links.length === 0 && !adding) {
    return (
      <section
        aria-label="Pinned links"
        className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
      >
        <Link2 aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium text-foreground">No pinned links yet</p>
        <p className="max-w-60 text-xs text-muted-foreground">
          Links pinned by you or the agent in this thread stay here for quick access.
        </p>
        <Button size="sm" variant="outline" disabled={!canEdit} onClick={() => setAdding(true)}>
          <Plus className="size-3.5" />
          Pin link
        </Button>
      </section>
    );
  }

  return (
    <section aria-label="Pinned links" className="flex h-full min-h-0 flex-1 flex-col">
      {adding ? (
        <AddPinnedLinkForm
          disabled={atLimit || !canEdit}
          onSubmit={pinLink}
          onCancel={() => setAdding(false)}
        />
      ) : null}
      {!browserAvailable && links.length > 0 ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
          <ExternalLink aria-hidden className="size-3 shrink-0" />
          <span>Preview is unavailable. Links open in your external browser.</span>
        </div>
      ) : null}
      <ScrollArea className="min-h-0 flex-1">
        {links.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1 p-6 text-center text-xs text-muted-foreground">
            <p>Paste a URL above to pin it to this thread.</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-0.5 p-1.5">
            {links.map((link) => (
              <PinnedLinkRow
                key={link.url}
                threadRef={props.threadRef}
                link={link}
                browserAvailable={browserAvailable}
                openPreview={openPreview}
                isOpenInTab={openTabUrls.has(link.url)}
                canUnpin={link.storage === "local" || canPersistToServer}
                onUnpin={unpinLink}
              />
            ))}
          </ul>
        )}
      </ScrollArea>
      {links.length > 0 ? (
        <footer className="flex shrink-0 items-center justify-between border-t border-border/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
          <span className="truncate tabular-nums">
            {links.length} {links.length === 1 ? "link" : "links"}
            {agentCount > 0 ? ` · ${agentCount} by agent` : ""}
            {openCount > 0 ? ` · ${openCount} open` : ""}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={atLimit || !canEdit}
            onClick={() => setAdding((current) => !current)}
          >
            <Plus className="size-3.5" />
            Pin link
          </Button>
        </footer>
      ) : null}
    </section>
  );
}
