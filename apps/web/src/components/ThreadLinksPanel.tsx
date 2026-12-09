import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  MAX_THREAD_PINNED_LINKS,
  normalizePinnedThreadUrl,
  type ContextMenuItem,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Bot, Check, Copy, ExternalLink, Globe2, Link2, PinOff, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";

import { openUrlInPreview, type OpenPreviewMutation } from "~/browser/openFileInPreview";
import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useThreadPinnedLinks } from "~/hooks/useThreadPinnedLinks";
import { faviconUrlForOrigin } from "~/lib/favicon";
import { cn } from "~/lib/utils";
import { ensureLocalApi, readLocalApi } from "~/localApi";
import { formatPinnedLinkDisplay, type ResolvedPinnedThreadLink } from "~/pinnedThreadLinks";
import {
  readThreadPreviewState,
  setActivePreviewTab,
  useThreadPreviewState,
} from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { FaviconImage } from "./preview/PreviewFaviconIcon";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

interface ThreadLinksPanelProps {
  threadRef: ScopedThreadRef;
  browserAvailable: boolean;
  openPreview: OpenPreviewMutation;
}

type LinkRowContextAction = "open-panel" | "open-external" | "copy" | "unpin";

function coerceSubmittedUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  return normalizePinnedThreadUrl(candidate);
}

function AddPinnedLinkForm({
  disabled,
  onSubmit,
  onCancel,
}: {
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
    if (submitting || disabled) return;
    const normalized = coerceSubmittedUrl(urlInput);
    if (normalized === null) {
      setError("Enter a valid http or https URL without credentials.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(normalized, titleInput.trim() || undefined);
      setUrlInput("");
      setTitleInput("");
      onCancel();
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
          onCancel();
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
        disabled={submitting || disabled}
        onChange={(event) => {
          setUrlInput(event.currentTarget.value);
          if (error) setError(null);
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
            disabled={submitting || disabled}
            onChange={(event) => setTitleInput(event.currentTarget.value)}
          />
        </div>
        <Button type="button" size="xs" variant="ghost" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="xs"
          variant="default"
          disabled={submitting || disabled || urlInput.trim().length === 0}
        >
          Pin
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-2xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function PinnedLinkRow({
  threadRef,
  browserAvailable,
  openPreview,
  link,
  isOpenInTab,
  canUnpin,
  onUnpin,
}: ThreadLinksPanelProps & {
  link: ResolvedPinnedThreadLink;
  isOpenInTab: boolean;
  canUnpin: boolean;
  onUnpin: (url: string) => Promise<void>;
}) {
  const { url } = link;
  const [opening, setOpening] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [externalFailed, setExternalFailed] = useState(false);
  const [unpinFailed, setUnpinFailed] = useState(false);
  const [unpinning, setUnpinning] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const external = !browserAvailable || previewFailed;
  const label = `${external ? "Open in external browser" : "Open in panel"}: ${url}`;
  const display = useMemo(() => formatPinnedLinkDisplay(url, link.title), [url, link.title]);
  const capturedFavicon = useFaviconForThreadUrl(threadRef, url);
  const publicFavicon = useMemo(() => faviconUrlForOrigin(url, 32), [url]);

  const secondaryLabel = display.hasExplicitTitle
    ? display.secondary
    : display.primary !== display.host
      ? display.host
      : isOpenInTab
        ? "Open in browser tab"
        : link.source === "agent"
          ? "Pinned by agent"
          : "Pinned link";

  async function openExternally() {
    try {
      await ensureLocalApi().shell.openExternal(url);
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

    // Only visible panel tabs are candidates: never reveal a background agent browser.
    const panels = useRightPanelStore.getState();
    const { sessions } = readThreadPreviewState(threadRef);
    for (const surface of selectThreadRightPanelState(panels.byThreadKey, threadRef).surfaces) {
      if (surface.kind !== "preview" || !surface.resourceId) continue;
      const nav = sessions[surface.resourceId]?.navStatus;
      if (nav && nav._tag !== "Idle" && normalizePinnedThreadUrl(nav.url) === url) {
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

  async function handleCopy() {
    await writeTextToClipboard(url, "link");
    setCopied(true);
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = undefined;
    }, 1500);
  }

  async function handleUnpin() {
    if (!canUnpin || unpinning) return;
    setUnpinning(true);
    setUnpinFailed(false);
    try {
      await onUnpin(url);
    } catch {
      setUnpinFailed(true);
    } finally {
      setUnpinning(false);
    }
  }

  async function handleContextMenu(event: MouseEvent<HTMLLIElement>) {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();

    const items: ContextMenuItem<LinkRowContextAction>[] = [];
    if (!external) {
      items.push({ id: "open-panel", label: "Open in panel" });
    }
    items.push(
      { id: "open-external", label: "Open in external browser" },
      { id: "copy", label: "Copy link" },
    );
    if (canUnpin) {
      items.push({ id: "unpin", label: "Unpin link", destructive: true });
    }

    const action = await api.contextMenu.show(items, { x: event.clientX, y: event.clientY });
    switch (action) {
      case "open-panel":
        await open();
        break;
      case "open-external":
        await openExternally();
        break;
      case "copy":
        await handleCopy();
        break;
      case "unpin":
        await handleUnpin();
        break;
      case null:
        break;
    }
  }

  const originText =
    link.source === "agent"
      ? "Pinned by agent"
      : link.storage === "local"
        ? "Saved in this browser"
        : "Pinned by you";

  return (
    <li onContextMenu={(event) => void handleContextMenu(event)}>
      <div className="group/link-row relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/60">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-70"
                aria-label={label}
                disabled={opening}
                onClick={() => void open()}
              >
                <span className="relative flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-muted/40">
                  <FaviconImage
                    sources={[capturedFavicon, publicFavicon]}
                    fallback={
                      external ? (
                        <ExternalLink className="size-3.5 text-muted-foreground" />
                      ) : (
                        <Globe2 className="size-3.5 text-muted-foreground" />
                      )
                    }
                    className="size-4 rounded-xs object-contain"
                  />
                  {isOpenInTab ? (
                    <span
                      aria-hidden
                      className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-success ring-2 ring-background"
                    />
                  ) : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      dir={display.hasExplicitTitle ? "auto" : "ltr"}
                      className={cn(
                        "min-w-0 truncate text-sm leading-tight text-foreground",
                        display.hasExplicitTitle && "font-medium",
                      )}
                    >
                      {display.primary}
                    </span>
                    {link.source === "agent" ? (
                      <span className="inline-flex shrink-0 items-center text-muted-foreground">
                        <Bot className="size-3" aria-label="Pinned by agent" />
                      </span>
                    ) : null}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-2xs leading-tight text-muted-foreground">
                    <span dir="ltr" className="min-w-0 truncate font-mono">
                      {secondaryLabel}
                    </span>
                    {isOpenInTab && display.primary !== display.host ? (
                      <span className="shrink-0 text-success-foreground">· Open</span>
                    ) : null}
                    {link.pinnedAt ? (
                      <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">
                        {formatRelativeTimeLabel(link.pinnedAt)}
                      </span>
                    ) : link.storage === "local" ? (
                      <span className="ml-auto shrink-0 whitespace-nowrap">Local</span>
                    ) : null}
                  </span>
                </span>
              </button>
            }
          />
          <TooltipPopup side="top" className="max-w-72">
            <div className="flex flex-col gap-0.5">
              {display.hasExplicitTitle ? (
                <span className="font-medium break-words">{display.primary}</span>
              ) : null}
              <span dir="ltr" className="font-mono break-all text-muted-foreground">
                {url}
              </span>
              <span className="text-2xs text-muted-foreground">
                {originText}
                {link.pinnedAt ? ` · ${formatRelativeTimeLabel(link.pinnedAt)}` : ""}
              </span>
            </div>
          </TooltipPopup>
        </Tooltip>

        {/* Out of the row's flow so titles and URLs use the full width at rest, fading in on hover/focus. */}
        <span
          className={cn(
            "absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 rounded-r-md bg-background pr-0.5 pl-4",
            "[mask-image:linear-gradient(to_right,transparent,black_1rem)]",
            "pointer-events-none opacity-0 transition-opacity",
            "group-hover/link-row:pointer-events-auto group-hover/link-row:opacity-100",
            "group-focus-within/link-row:pointer-events-auto group-focus-within/link-row:opacity-100",
          )}
        >
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-r-md bg-accent/60"
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-micro"
                  className="relative"
                  aria-label={`Copy ${url}`}
                  onClick={() => void handleCopy()}
                >
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </Button>
              }
            />
            <TooltipPopup side="top">{copied ? "Copied" : "Copy link"}</TooltipPopup>
          </Tooltip>
          {!external ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-micro"
                    className="relative"
                    aria-label={`Pop out ${url}`}
                    onClick={() => void openExternally()}
                  >
                    <ExternalLink className="size-3.5" />
                  </Button>
                }
              />
              <TooltipPopup side="top">Open in external browser</TooltipPopup>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-micro"
                  className="relative"
                  aria-label={`Unpin ${url}`}
                  disabled={!canUnpin || unpinning}
                  onClick={() => void handleUnpin()}
                >
                  <PinOff className="size-3.5" />
                </Button>
              }
            />
            <TooltipPopup side="top">
              {canUnpin ? "Unpin link" : "Read-only environment"}
            </TooltipPopup>
          </Tooltip>
        </span>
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
      {unpinFailed ? (
        <p role="alert" className="px-2.5 pb-1 text-2xs text-destructive">
          Could not save this change. The link is still pinned.
        </p>
      ) : null}
    </li>
  );
}

export function ThreadLinksPanel(props: ThreadLinksPanelProps) {
  const { links, canPersistToServer, pinLink, unpinLink } = useThreadPinnedLinks(props.threadRef);
  const [adding, setAdding] = useState(false);

  const byThreadKey = useRightPanelStore((state) => state.byThreadKey);
  const previewState = useThreadPreviewState(props.threadRef);
  const openTabUrls = useMemo(() => {
    const urls = new Set<string>();
    const surfaces = selectThreadRightPanelState(byThreadKey, props.threadRef).surfaces;
    for (const surface of surfaces) {
      if (surface.kind !== "preview" || !surface.resourceId) continue;
      const nav = previewState.sessions[surface.resourceId]?.navStatus;
      if (nav && nav._tag !== "Idle") {
        const normalized = normalizePinnedThreadUrl(nav.url);
        if (normalized) urls.add(normalized);
      }
    }
    return urls;
  }, [byThreadKey, previewState.sessions, props.threadRef]);

  const atLimit = links.length >= MAX_THREAD_PINNED_LINKS;
  const agentCount = useMemo(() => links.filter((link) => link.source === "agent").length, [links]);
  const openCount = useMemo(
    () => links.filter((link) => openTabUrls.has(link.url)).length,
    [links, openTabUrls],
  );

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
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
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
          disabled={atLimit}
          onSubmit={pinLink}
          onCancel={() => setAdding(false)}
        />
      ) : null}
      {!props.browserAvailable && links.length > 0 ? (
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
                {...props}
                link={link}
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
            disabled={atLimit}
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
