import {
  makeApertureEmbedHost,
  type ApertureEmbedHost,
  type ApertureEmbedHostFetchResult,
  type ApertureEmbedHostOptions,
} from "@t3tools/client-runtime/aperture/host";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ApertureFetchError, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type {
  ApertureEmbedMode,
  ApertureEmbedReference,
  ApertureEmbedTheme,
} from "@t3tools/shared/apertureEmbed";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { useAssetUrlRefresh, useFrameAssetSrc } from "~/assets/assetUrls";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useTheme } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import { apertureEnvironment } from "~/state/aperture";
import { useAtomCommand } from "~/state/use-atom-command";
import { getThemeDefinition, resolveThemeHalf } from "~/themePalette";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  acquireApertureRequestSlot,
  registerApertureLiveFrame,
  type ApertureLiveFrameRegistration,
} from "./apertureEmbedSlots";
import { apertureEmbedTheme } from "./apertureEmbedTheme";

const isApertureFetchError = Schema.is(ApertureFetchError);

/** The tallest frame a reply may hold; the reference's height is clamped to the same range. */
const MAX_FRAME_HEIGHT = 2000;
/** A runtime that has not announced itself by then failed to load: a frame cannot report that. */
const READY_TIMEOUT_MS = 20_000;

type EmbedIssue =
  | { readonly kind: "offline" | "unauthorized" | "unavailable"; readonly message: string }
  | { readonly kind: "embed"; readonly message: string; readonly detail?: string };

const pinnedTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** The reply-time label; an unparseable stamp shows as sent rather than as "Invalid Date". */
export function apertureAsOfLabel(asOf: string): string {
  const time = Date.parse(asOf);
  return Number.isNaN(time) ? asOf : pinnedTimeFormat.format(time);
}

/** Aperture's twin of the active KM theme (or its palette), unless the agent chose a theme. */
function useApertureEmbedTheme(override: string | undefined): ApertureEmbedTheme {
  const theme = useHtmlRenderTheme();
  const { theme: preference, themeHalves } = useTheme();
  const themeId =
    getThemeDefinition(resolveThemeHalf(preference, themeHalves, theme.appearance))?.id ?? null;
  return apertureEmbedTheme({
    appearance: theme.appearance,
    variables: theme.variables,
    themeId,
    override,
  });
}

function fetchIssue(
  error: { readonly code: string; readonly message: string },
  messages: {
    readonly offline: string;
    readonly unauthorized: string;
    readonly invalidReference: string;
  },
): EmbedIssue | null {
  switch (error.code) {
    case "unreachable":
      return { kind: "offline", message: messages.offline };
    case "unauthorized":
    case "forbidden":
      return { kind: "unauthorized", message: messages.unauthorized };
    case "invalid_ref":
      return { kind: "unauthorized", message: messages.invalidReference };
    default:
      return null;
  }
}

/**
 * An Aperture figure or widget inline in the thread. Aperture's embed runtime
 * runs in a sandboxed, opaque-origin frame; every request is bridged through
 * KM Code's server, which holds the key and keeps pinned embeds at reply time.
 */
export function ApertureEmbedFrame(props: {
  readonly environmentId: EnvironmentId;
  /** The thread the reference's token is bound to. */
  readonly threadId: ThreadId;
  readonly reference: ApertureEmbedReference;
}) {
  const { environmentId, threadId, reference } = props;
  const gt = useGT();
  const threadKey = `${environmentId}:${threadId}`;
  const [mode, setMode] = useState<ApertureEmbedMode>(() =>
    reference.mode === "live" ? { kind: "live" } : { kind: "pinned", asOf: reference.asOf },
  );
  const [issue, setIssue] = useState<EmbedIssue | null>(null);
  const [linkOnly, setLinkOnly] = useState(false);
  const [ready, setReady] = useState(false);
  const [contentHeight, setContentHeight] = useState<number>();
  const height = Math.min(MAX_FRAME_HEIGHT, Math.max(80, contentHeight ?? reference.height));

  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the embed box and tracks visibility through DOM observers so live requests pause off-screen
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    setWidth(box.clientWidth);
    const stopObservingResize = observeResize(box, ([entry]) => {
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
    const intersection = new IntersectionObserver(([entry]) => {
      if (entry !== undefined) setVisible(entry.isIntersecting);
    });
    intersection.observe(box);
    return () => {
      stopObservingResize();
      intersection.disconnect();
    };
  }, []);

  const frameId = useId();
  const [streaming, setStreaming] = useState(false);
  const live = mode.kind === "live";
  const liveFrame = useRef<ApertureLiveFrameRegistration | null>(null);
  const liveState = useRef({ live, visible });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this frame with the shared request scheduler for its mounted lifetime
  useEffect(() => {
    const handle = registerApertureLiveFrame(threadKey, frameId, setStreaming);
    liveFrame.current = handle;
    handle.update(liveState.current);
    return () => {
      handle.dispose();
      liveFrame.current = null;
    };
  }, [frameId, threadKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scheduler's live and visible state in sync so hidden frames pause streaming
  useEffect(() => {
    liveState.current = { live, visible };
    liveFrame.current?.update({ live, visible });
  }, [live, visible]);
  const paused = live && visible && !streaming;

  const runtime = useFrameAssetSrc(environmentId, {
    _tag: "aperture-runtime",
    version: reference.runtime.version,
  });
  const [reload, setReload] = useState<{ readonly key: number; readonly src: string | null }>({
    key: 0,
    src: null,
  });
  const src = reload.src ?? runtime.src;

  const widgetId = reference.widget?.id ?? null;
  const widgetVersion = reference.widget?.version ?? null;
  const widgetResource =
    widgetId === null || widgetVersion === null
      ? null
      : {
          _tag: "aperture-widget" as const,
          id: widgetId,
          version: widgetVersion,
        };
  const mintWidgetUrl = useAssetUrlRefresh(environmentId, widgetResource);
  const mintWidgetUrlRef = useRef(mintWidgetUrl);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the async widget loader on the latest URL mint callback without restarting it
  useLayoutEffect(() => {
    mintWidgetUrlRef.current = mintWidgetUrl;
  }, [mintWidgetUrl]);
  const [widgetCode, setWidgetCode] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the selected widget module and surfaces its load state while the frame is mounted
  useEffect(() => {
    if (environmentId === null || widgetId === null || widgetVersion === null) return;
    let cancelled = false;
    void (async () => {
      const url = await mintWidgetUrlRef.current();
      if (url === null) throw new Error(gt`No connection to the environment.`);
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok)
        throw new Error(gt`The widget's code returned ${{ status: response.status }}.`);
      return response.text();
    })().then(
      (code) => {
        if (!cancelled) setWidgetCode(code);
      },
      () => {
        if (!cancelled)
          setIssue({ kind: "unavailable", message: gt`The widget's code could not be loaded.` });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, gt, widgetId, widgetVersion]);

  const contentBase = {
    kind: reference.kind,
    entity: reference.entity,
    project: reference.project,
  };
  const content: ApertureEmbedHostOptions["content"] | null =
    reference.kind === "figure"
      ? reference.spec === undefined
        ? contentBase
        : { ...contentBase, spec: reference.spec }
      : reference.widget === undefined || widgetCode === null
        ? null
        : { ...contentBase, widget: { ...reference.widget, code: widgetCode } };

  const runFetch = useAtomCommand(apertureEnvironment.fetch, { reportFailure: false });
  const bridge: ApertureEmbedHostOptions["fetch"] = async (request, onEvent, signal) => {
    const release = await acquireApertureRequestSlot(threadKey, signal);
    if (release === null) {
      return { _tag: "error", code: "aborted", message: gt`The embed cancelled the request.` };
    }
    const result = await runFetch({
      environmentId,
      input: {
        request: {
          threadId,
          embedToken: reference.embedToken,
          mode: request.mode,
          method: request.method,
          path: request.path,
          body: request.body,
          accept: request.accept,
        },
        onEvent: (event) => {
          if (event.type === "head") {
            setIssue((current) =>
              current?.kind === "offline" || current?.kind === "unauthorized" ? null : current,
            );
          }
          onEvent(event);
        },
        signal,
      },
    }).then(
      (commandResult) => commandResult,
      () => null,
    );
    release();
    if (result === null) {
      return {
        _tag: "error",
        code: "unreachable",
        message: gt`KM Code could not reach its server.`,
      };
    }
    if (result._tag === "Success") return { _tag: "end" };
    if (isAtomCommandInterrupted(result)) {
      return { _tag: "error", code: "aborted", message: gt`The embed cancelled the request.` };
    }
    const failure = squashAtomCommandFailure(result);
    const error: Extract<ApertureEmbedHostFetchResult, { readonly _tag: "error" }> =
      isApertureFetchError(failure)
        ? { _tag: "error", code: failure.code, message: failure.message }
        : {
            _tag: "error",
            code: "unreachable",
            message: gt`KM Code could not reach its server.`,
          };
    const nextIssue = fetchIssue(error, {
      offline: gt`Aperture is unreachable from KM Code.`,
      unauthorized: gt`Aperture refused KM Code's API key.`,
      invalidReference: gt`This embed's signature is no longer valid.`,
    });
    if (nextIssue !== null) setIssue(nextIssue);
    return error;
  };

  const theme = useApertureEmbedTheme(reference.vizTheme);
  const refresh = async () => {
    setIssue(null);
    setReady(false);
    const url = await runtime.refresh().catch(() => null);
    setReload((current) => ({ key: current.key + 1, src: url ?? current.src }));
  };
  const runtimeFailed = runtime.failed && src === null;
  const shownIssue: EmbedIssue | null =
    issue ??
    (runtimeFailed
      ? { kind: "unavailable", message: gt`The Aperture runtime could not be loaded.` }
      : null);

  const header = (
    <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
      <span className="min-w-0 truncate font-medium text-foreground/85">{reference.title}</span>
      {linkOnly ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                aria-pressed={live}
                onClick={() => {
                  liveFrame.current?.update({ live: !live, visible });
                  setMode(live ? { kind: "pinned", asOf: reference.asOf } : { kind: "live" });
                }}
              />
            }
          >
            {live ? (
              <span className="flex items-center gap-1">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    paused ? "bg-muted-foreground/60" : "bg-success",
                  )}
                />
                {paused ? gt`Live · paused` : gt`Live`}
              </span>
            ) : (
              gt`Pinned · ${{ time: apertureAsOfLabel(reference.asOf) }}`
            )}
          </TooltipTrigger>
          <TooltipPopup side="top">
            {live
              ? paused
                ? gt`Paused while newer live figures stream. Click to pin to the reply's time.`
                : gt`Click to pin to the reply's time.`
              : gt`Shows Aperture as of the reply. Click to follow it live.`}
          </TooltipPopup>
        </Tooltip>
      )}
      <span className="flex-1" />
      {linkOnly ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Reload figure`}
                onClick={() => void refresh()}
              />
            }
          >
            <RotateCwIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="top">{gt`Reload`}</TooltipPopup>
        </Tooltip>
      )}
      {reference.webUrl === undefined ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <a
                href={reference.webUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={gt`Open in Aperture`}
                className="inline-flex size-6 items-center justify-center rounded-md hover:bg-accent hover:text-foreground"
              />
            }
          >
            <ExternalLinkIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="top">{gt`Open in Aperture`}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );

  if (linkOnly) {
    return (
      <div className="flex flex-col gap-1">
        {header}
        <p className="text-muted-foreground text-xs">
          <T>
            This <Var>{reference.kind}</Var> needs a newer KM Code to show here.
          </T>
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      {header}
      {shownIssue === null ? null : (
        <div
          role="alert"
          className={cn(
            "rounded-md border px-2 py-1 text-xs",
            shownIssue.kind === "embed" || shownIssue.kind === "unauthorized"
              ? "border-destructive/30 text-destructive-foreground"
              : "border-border text-muted-foreground",
          )}
        >
          <span>{shownIssue.message}</span>
          {shownIssue.kind === "embed" && shownIssue.detail !== undefined ? (
            <details className="mt-1">
              <summary className="cursor-pointer select-none">{gt`Details`}</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-2xs">
                {shownIssue.detail}
              </pre>
            </details>
          ) : null}
        </div>
      )}
      <div ref={boxRef} className="relative" style={{ height }}>
        {ready ? null : (
          <p className="absolute inset-0 flex items-center justify-center text-muted-foreground text-xs">
            {shownIssue === null ? gt`Loading ${{ title: reference.title }}…` : null}
          </p>
        )}
        {src !== null && content !== null && width > 0 ? (
          <ApertureEmbedDocument
            key={`${reload.key}:${reference.refId}:${reference.runtime.version}`}
            src={src}
            title={reference.title}
            content={content}
            width={width}
            theme={theme}
            mode={mode}
            visible={visible && (!live || streaming)}
            ready={ready}
            fetch={bridge}
            onReady={() => setReady(true)}
            onStartFailed={() =>
              setIssue({ kind: "unavailable", message: gt`The Aperture runtime did not start.` })
            }
            onProtocolMismatch={() => setLinkOnly(true)}
            onSize={setContentHeight}
            onError={(error) =>
              setIssue({
                kind: "embed",
                message: error.message,
                ...(error.detail === undefined ? {} : { detail: error.detail }),
              })
            }
          />
        ) : null}
      </div>
    </div>
  );
}

/** The runtime frame and its host. The opaque-origin message must be from our frame. */
function ApertureEmbedDocument(props: {
  readonly src: string;
  readonly title: string;
  readonly content: ApertureEmbedHostOptions["content"];
  readonly width: number;
  readonly theme: ApertureEmbedTheme;
  readonly mode: ApertureEmbedMode;
  readonly visible: boolean;
  readonly ready: boolean;
  readonly fetch: ApertureEmbedHostOptions["fetch"];
  readonly onReady: () => void;
  readonly onStartFailed: () => void;
  readonly onProtocolMismatch: () => void;
  readonly onSize: (height: number) => void;
  readonly onError: ApertureEmbedHostOptions["onError"];
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps sandbox callbacks pointed at current props while preserving host identity
  useLayoutEffect(() => {
    latest.current = props;
  });
  const hostRef = useRef<ApertureEmbedHost | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the sandbox host and message listener for this iframe's lifetime
  useLayoutEffect(() => {
    const initial = latest.current;
    const host = makeApertureEmbedHost({
      post: (message, transfer) =>
        frameRef.current?.contentWindow?.postMessage(message, "*", transfer),
      content: initial.content,
      size: { width: Math.round(initial.width), maxHeight: MAX_FRAME_HEIGHT },
      theme: initial.theme,
      mode: initial.mode,
      visible: initial.visible,
      fetch: (request, onEvent, signal) => latest.current.fetch(request, onEvent, signal),
      onReady: () => latest.current.onReady(),
      onProtocolMismatch: () => latest.current.onProtocolMismatch(),
      onSize: (height) => latest.current.onSize(height),
      onError: (error) => latest.current.onError(error),
    });
    hostRef.current = host;
    const receive = (event: MessageEvent) => {
      if (event.origin !== "null" || event.source !== frameRef.current?.contentWindow) return;
      host.receive(event.data);
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      host.dispose();
      hostRef.current = null;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards theme changes to the imperative sandbox host
  useEffect(() => hostRef.current?.setTheme(props.theme), [props.theme]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards live or pinned mode changes to the imperative sandbox host
  useEffect(() => hostRef.current?.setMode(props.mode), [props.mode]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps sandbox visibility aligned with the frame intersection state
  useEffect(() => hostRef.current?.setVisible(props.visible), [props.visible]);
  const { ready } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times out runtime startup because the sandbox cannot report a failed launch before responding
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => latest.current.onStartFailed(), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  const [loaded, setLoaded] = useState(false);
  return (
    <iframe
      ref={frameRef}
      src={props.src}
      title={props.title}
      sandbox="allow-scripts"
      onLoad={() => setLoaded(true)}
      className={cn(
        "absolute inset-0 block size-full border-0 scheme-light transition-opacity duration-150",
        ready ? "opacity-100" : "opacity-0",
      )}
      style={loaded ? { colorScheme: props.theme.appearance } : undefined}
    />
  );
}
