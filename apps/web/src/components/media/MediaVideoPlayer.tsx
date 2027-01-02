import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { PlayIcon, RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState, type CSSProperties } from "react";

import { observeIntersection } from "../../lib/observeIntersection";
import { cn } from "../../lib/utils";
import { mediaTime, useMediaPreview } from "./useMediaPreview";
import { Spinner } from "../ui/spinner";
import { Button } from "../ui/button";
import { OpenMediaLink } from "./OpenMediaLink";
import { MediaActions, type MediaActionSource } from "./MediaActions";

interface MediaVideoPlayerProps {
  readonly src: string | null;
  readonly label: string;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly revision?: string | null | undefined;
  readonly autoPlay?: boolean | undefined;
  readonly onOpen?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly videoClassName?: string | undefined;
  readonly stateClassName?: string | undefined;
  readonly style?: CSSProperties | undefined;
  /** A CSS length. Set, the player takes the video's own shape, up to this height. */
  readonly maxHeight?: string | undefined;
  readonly copyMarkdown?: string | undefined;
  readonly onRetry?: (() => Promise<unknown>) | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
}

export function MediaVideoPlayer({
  src: latestSrc,
  label,
  sourceFailed = false,
  unavailableDetail,
  originalUrl,
  revision = null,
  autoPlay = false,
  onOpen,
  className,
  videoClassName,
  stateClassName,
  style,
  maxHeight,
  copyMarkdown,
  onRetry,
  actionsSource,
}: MediaVideoPlayerProps) {
  const gt = useGT();
  const [playbackSource, setPlaybackSource] = useState<{
    src: string;
    revision: string | null;
  } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const [waiting, setWaiting] = useState(false);
  const src = playbackSource?.src ?? latestSrc;
  const failed = src !== null ? failedSrc === src : sourceFailed;
  const started = !onOpen && (playbackSource !== null || autoPlay);
  const preview = useMediaPreview(visible && !failed && !autoPlay ? src : null, "video");
  // Kept while a renewed URL loads its preview again, so the player holds its size and picture.
  const [cover, setCover] = useState<{ poster: string | null; shape: number | null }>({
    poster: null,
    shape: null,
  });
  if (preview?.poster && preview.poster !== cover.poster) {
    setCover({ poster: preview.poster, shape: preview.shape });
  }
  const tallest = style?.maxHeight ?? maxHeight;
  const shaped =
    cover.shape !== null && tallest !== undefined && !style?.aspectRatio && !autoPlay && !failed;
  const shapedStyle = shaped
    ? {
        ...style,
        aspectRatio: cover.shape!,
        width: `min(100%, calc(${tallest} * ${cover.shape}))`,
        height: "auto",
      }
    : style;
  const shapedClassName = shaped && "aspect-auto size-full max-h-none max-w-none";

  // Re-signing must not reload a loaded source. A changed file returns to its cover once paused.
  if (
    playbackSource !== null &&
    playbackSource.revision !== revision &&
    (latestSrc !== null || sourceFailed) &&
    !playing
  ) {
    setPlaybackSource(null);
  }

  // Retry and failure remount the element, so its listeners live and die with it.
  const attachVideo = (video: HTMLVideoElement) => {
    const document = video.ownerDocument;
    if (!autoPlay) video.focus({ preventScroll: true });
    const pauseWhenHidden = () => {
      // Native fullscreen can hide the inline page while this video is still visible.
      const fullscreen =
        document.fullscreenElement?.contains(video) ||
        ("webkitDisplayingFullscreen" in video && video.webkitDisplayingFullscreen === true);
      if (document.hidden && !fullscreen) video.pause();
    };
    document.addEventListener("visibilitychange", pauseWhenHidden);
    document.addEventListener("fullscreenchange", pauseWhenHidden);
    video.addEventListener("webkitendfullscreen", pauseWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", pauseWhenHidden);
      document.removeEventListener("fullscreenchange", pauseWhenHidden);
      video.removeEventListener("webkitendfullscreen", pauseWhenHidden);
      video.pause();
      // Pausing leaves the download open. React can reattach the ref in the same commit.
      queueMicrotask(() => {
        if (video.isConnected) return;
        video.removeAttribute("src");
        video.load();
      });
      // A detached element's pause event never reaches onPause.
      setPlaying(false);
    };
  };

  const observeCover = (player: HTMLSpanElement) => {
    if (visible || started || !src) return;
    return observeIntersection(
      player,
      (entry) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { rootMargin: "200px" },
    );
  };

  const start = (url: string) => {
    setPlaybackSource({ src: url, revision });
    setWaiting(true);
    setFailedSrc(null);
  };

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    const result = await settlePromise(async () => onRetry?.());
    if (AsyncResult.isSuccess(result)) {
      const fresh = result.value;
      const fragment = latestSrc?.match(/#.*$/)?.[0] ?? "";
      if (typeof fresh === "string") start(fresh + fragment);
      else if (latestSrc) start(latestSrc);
    }
    setRetrying(false);
  };

  const player = (
    <span
      ref={observeCover}
      className={cn("relative inline-block align-middle", className)}
      style={shapedStyle}
      data-markdown-copy={copyMarkdown}
    >
      {failed && !onOpen ? (
        <span
          role="alert"
          className={cn(
            "flex aspect-video max-h-full w-full flex-col items-center justify-center gap-3 rounded-lg border border-border/40 bg-muted/40 p-4 text-center text-sm text-muted-foreground",
            stateClassName,
          )}
        >
          <span data-thread-find-ignore className="inline-flex items-center gap-1.5">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            {[gt`Video unavailable`, label, unavailableDetail].filter(Boolean).join(" · ")}
          </span>
          <span className="flex flex-wrap items-center justify-center gap-2">
            {latestSrc !== null || onRetry ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={retrying}
                onClick={() => void retry()}
              >
                <RotateCwIcon />
                {retrying ? gt`Retrying…` : gt`Retry video`}
              </Button>
            ) : null}
            <OpenMediaLink originalUrl={originalUrl} src={latestSrc ?? src} fileName={label} />
          </span>
        </span>
      ) : started && src ? (
        <video
          ref={attachVideo}
          src={src}
          poster={cover.poster ?? undefined}
          aria-label={label || gt`Video preview`}
          autoPlay
          controls
          playsInline
          className={cn(
            "block aspect-video max-h-full w-full",
            shaped ? "object-cover" : "bg-black object-contain",
            videoClassName,
            shapedClassName,
          )}
          style={shaped ? undefined : style}
          onLoadedMetadata={({ currentTarget: { videoWidth, videoHeight } }) => {
            // A cover without a picture learns the shape here.
            if (videoWidth > 0 && videoHeight > 0) {
              setCover((current) => ({ ...current, shape: videoWidth / videoHeight }));
            }
          }}
          onPlay={() => {
            setPlaying(true);
            if (!playbackSource) setPlaybackSource({ src, revision });
          }}
          onWaiting={() => setWaiting(true)}
          onCanPlay={() => setWaiting(false)}
          onPlaying={() => setWaiting(false)}
          onPause={() => {
            setPlaying(false);
            setWaiting(false);
          }}
          onEnded={() => setPlaying(false)}
          onError={() => {
            setPlaying(false);
            setWaiting(false);
            if (playbackSource && playbackSource.revision !== revision) {
              setPlaybackSource(null);
            } else if (latestSrc && src !== latestSrc) start(latestSrc);
            else {
              setPlaybackSource(null);
              setFailedSrc(src);
            }
          }}
        />
      ) : (
        <button
          type="button"
          aria-label={
            !src && !onOpen
              ? gt`Loading video`
              : label
                ? gt`Play ${{ name: label }}`
                : gt`Play video`
          }
          disabled={!src && !onOpen}
          onClick={() => {
            if (onOpen) onOpen();
            else if (src) start(src);
          }}
          className={cn(
            "group/video @container/video relative grid aspect-video max-h-full w-full cursor-pointer place-items-center overflow-hidden rounded-lg bg-muted text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default",
            videoClassName,
            onOpen ? "size-full" : "aspect-video w-full",
            stateClassName,
            shapedClassName,
          )}
          style={shaped ? undefined : style}
        >
          <video
            aria-label={label || gt`Video preview`}
            aria-hidden
            poster={cover.poster ?? undefined}
            playsInline
            preload="none"
            className="pointer-events-none absolute inset-0 size-full object-cover"
          />
          <span
            className={cn(
              "relative flex size-11 @max-[7rem]/video:size-7 items-center justify-center rounded-full shadow-md ring-1 transition-transform ease-disclosure motion-safe:group-hover/video:scale-105 motion-safe:group-active/video:scale-95 motion-reduce:transition-none",
              cover.poster
                ? "bg-black/55 text-white ring-white/35"
                : "bg-message-action text-message-action-foreground ring-border/40",
            )}
          >
            {!src && !onOpen ? (
              <Spinner size="md" aria-hidden />
            ) : (
              <PlayIcon
                aria-hidden
                className="ml-0.5 size-5 fill-current @max-[7rem]/video:ml-px @max-[7rem]/video:size-3.5"
              />
            )}
          </span>
          {preview && preview.duration > 0 && (
            <span
              dir="ltr"
              className="absolute right-2 bottom-2 @max-[7rem]/video:right-1 @max-[7rem]/video:bottom-1 @max-[3.5rem]/video:hidden rounded-md bg-black/70 px-1.5 py-0.5 text-2xs leading-4 font-semibold text-white tabular-nums"
            >
              {mediaTime(preview.duration)}
            </span>
          )}
        </button>
      )}
      {started && waiting && !failed && (
        <span className="pointer-events-none absolute top-1/2 left-1/2 flex size-10 -translate-1/2 items-center justify-center rounded-full bg-black/60 text-white">
          <Spinner size="lg" />
        </span>
      )}
    </span>
  );
  return actionsSource ? <MediaActions source={actionsSource}>{player}</MediaActions> : player;
}
