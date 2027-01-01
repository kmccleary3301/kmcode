import {
  ChevronDownIcon,
  ChevronRightIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { createContext, useContext, useRef, useState } from "react";
import { audioMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { mediaTime, useMediaPreview } from "../media/useMediaPreview";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { AudioRail } from "./AudioRail";

export const AudioPreviewUnmountContext = createContext<((audio: HTMLAudioElement) => void) | null>(
  null,
);

/**
 * Chromium has no AIFF demuxer, so a known audio extension does not make a file playable.
 * A declared alias the browser does not recognize (`audio/wave`) falls back to the extension.
 */
export function browserCanPlayAudio(file: { readonly name: string; readonly mimeType?: string }) {
  const mime = file.mimeType?.split(";", 1)[0]?.trim().toLowerCase();
  const audio = document.createElement("audio");
  if (mime?.startsWith("audio/") && audio.canPlayType(mime) !== "") return true;
  const type = audioMimeTypeFromExtension(file.name.slice(file.name.lastIndexOf(".")));
  return type === null ? !mime?.startsWith("audio/") : audio.canPlayType(type) !== "";
}

type AudioPreviewProps = {
  readonly src: string;
  readonly name: string;
  readonly revision?: string | null;
  readonly compact?: boolean;
  readonly voice?:
    | { duration: number; peaks: number[] | undefined; remove: (() => void) | undefined }
    | undefined;
  readonly variant?: "chip" | "bubble";
  readonly failed?: boolean;
  readonly onOpen?: (() => void) | undefined;
  readonly onRetry?: (() => Promise<string | null>) | undefined;
};

export function AudioPreview(props: AudioPreviewProps) {
  const [playingSource, setPlayingSource] = useState<{ src: string; revision: string } | null>(
    null,
  );
  const revision = props.src.startsWith("blob:") ? props.src : (props.revision ?? props.src);
  const player = (
    <AudioTransport
      key={playingSource?.revision ?? revision}
      {...props}
      src={playingSource?.src ?? props.src}
      onPlayingChange={(playing) => setPlayingSource(playing ? { src: props.src, revision } : null)}
    />
  );
  return props.compact ? (
    player
  ) : (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">{player}</div>
  );
}

// Removing an audio element pauses it but leaves its download open.
// React can reattach the ref in the same commit, so check once the commit has finished.
function cancelDetachedAudio(audio: HTMLAudioElement) {
  queueMicrotask(() => {
    if (audio.isConnected) return;
    audio.removeAttribute("src");
    audio.load();
  });
}

function AudioTransport(
  props: AudioPreviewProps & { onPlayingChange: (playing: boolean) => void },
) {
  const gt = useGT();
  const audio = useRef<HTMLAudioElement | null>(null);
  const onUnmount = useContext(AudioPreviewUnmountContext);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [rate, setRate] = useState(1);
  const [detail, setDetail] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const preview = useMediaPreview(props.voice?.peaks?.length ? null : props.src, "audio");
  const total = duration || preview?.duration || props.voice?.duration || 0;
  const peaks = props.voice?.peaks?.length ? props.voice.peaks : preview?.peaks;
  const canZoom = !!peaks?.length && total > 0;
  const zoomed = canZoom && detail;
  const ZoomIcon = zoomed ? ZoomOutIcon : ZoomInIcon;
  const zoomLabel = zoomed ? gt`Zoom out` : gt`Zoom in`;
  const position = total ? Math.min(total, elapsed) : elapsed;
  const failed = error || (props.failed && !playing && !waiting);
  const loading = !failed && ((!props.src && !playing) || waiting);
  const remove = props.voice?.remove;
  const bubble = props.variant === "bubble";

  const audioRef = useStableCallback((element: HTMLAudioElement | null) => {
    audio.current = element;
    if (element)
      return () => {
        element.pause();
        onUnmount?.(element);
        cancelDetachedAudio(element);
        audio.current = null;
      };
  });
  const stop = () => {
    setPlaying(false);
    setWaiting(false);
    props.onPlayingChange(false);
  };
  const fail = () => {
    audio.current?.pause();
    stop();
    setError(true);
  };
  const toggle = async () => {
    const element = audio.current;
    if (!element) return;
    if (!element.paused && !failed) {
      element.pause();
      return;
    }
    setWaiting(true);
    setError(false);
    let src = props.src;
    if (failed && props.onRetry) {
      const refreshed = await props.onRetry().catch(() => null);
      if (element !== audio.current) return;
      if (!refreshed) return fail();
      src = refreshed;
    }
    if (!src) return fail();
    // Assigning a URL even with preload="none" can start a request in some browsers.
    if (!element.hasAttribute("src") || failed) {
      element.src = src;
      element.defaultPlaybackRate = rate;
      element.playbackRate = rate;
      if (position > 0) element.currentTime = position;
    }
    void element.play().catch((cause: unknown) => {
      if (
        element === audio.current &&
        !(cause instanceof DOMException && cause.name === "AbortError")
      ) {
        fail();
      }
    });
  };

  const actionLabel = failed
    ? gt`Audio unavailable. Retry ${{ name: props.name }}`
    : playing
      ? props.voice
        ? gt`Pause recording`
        : gt`Pause ${{ name: props.name }}`
      : loading
        ? gt`Loading ${{ name: props.name }}`
        : props.voice
          ? gt`Play recording`
          : gt`Play ${{ name: props.name }}`;
  const showControls = !props.compact || expanded;
  const remaining = total ? mediaTime(total - Math.floor(position)) : null;
  const time =
    remaining === null ? mediaTime(position) : position > 0 ? `−${remaining}` : remaining;
  const Icon = failed ? RotateCwIcon : playing ? PauseIcon : PlayIcon;
  return (
    <span
      dir="ltr"
      onMouseDown={remove ? (event) => event.stopPropagation() : undefined}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-3 rounded-2xl px-3.5 py-2.5 align-middle text-xs leading-none font-medium tabular-nums select-none",
        props.compact ? "w-80" : "w-full max-w-lg gap-4 rounded-3xl p-5",
        bubble
          ? "bg-message text-message-foreground"
          : "bg-muted/60 text-foreground ring-1 ring-border/50 ring-inset",
        remove && "mx-1 w-64 gap-2 rounded-xl py-1 pr-1 pl-1.5",
      )}
    >
      <audio
        ref={audioRef}
        hidden
        preload="none"
        aria-label={props.name}
        onVolumeChange={({ currentTarget }) => {
          setVolume(currentTarget.volume);
          setMuted(currentTarget.muted);
        }}
        onDurationChange={(event) => {
          const value = event.currentTarget.duration;
          setDuration(Number.isFinite(value) && value > 0 ? value : 0);
        }}
        onTimeUpdate={(event) =>
          setElapsed(event.currentTarget.ended ? 0 : event.currentTarget.currentTime)
        }
        onPlay={() => {
          setPlaying(true);
          props.onPlayingChange(true);
        }}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onPause={stop}
        onEnded={() => {
          stop();
          setElapsed(0);
        }}
        onError={fail}
      />
      <button
        type="button"
        aria-label={actionLabel}
        aria-busy={loading}
        disabled={!playing && loading}
        onClick={() => void toggle()}
        className={cn(
          "flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-sm motion-press hover:bg-message-action-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-message-action-foreground disabled:cursor-default",
          props.compact ? "size-10" : "size-11",
          remove && "size-8",
        )}
      >
        {loading ? (
          <Spinner size="md" aria-hidden />
        ) : (
          <Icon
            aria-hidden
            className={cn("size-4", !failed && "fill-current", !playing && !failed && "ml-0.5")}
          />
        )}
      </button>
      <span className="@container flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-2">
          {failed ? (
            <span
              role="alert"
              className="min-w-0 flex-1 truncate text-xs"
            >{gt`Audio unavailable`}</span>
          ) : (
            <AudioRail
              compact={!!props.compact}
              position={position}
              duration={total}
              peaks={peaks}
              audio={audio}
              running={playing && !loading && !failed}
              zoomed={zoomed}
              onSeek={(seconds) => {
                const element = audio.current;
                if (element?.hasAttribute("src")) element.currentTime = seconds;
                setElapsed(seconds);
              }}
            />
          )}
        </span>
        {showControls && !failed && (
          <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-1 text-2xs leading-4 text-current/75">
            <span>{mediaTime(position)}</span>
            <span className="flex items-center gap-1">
              {canZoom && (
                <SharedTooltipTrigger
                  label={zoomed ? zoomLabel : `${zoomLabel} · 3×`}
                  render={
                    <button
                      type="button"
                      aria-label={zoomLabel}
                      onClick={() => setDetail(!detail)}
                      className={cn(
                        "motion-press grid size-7 cursor-pointer place-items-center rounded-full transition-colors hover:bg-current/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current",
                        zoomed && "bg-message-action/10 text-message-action",
                      )}
                    />
                  }
                >
                  <ZoomIcon className="size-4" />
                </SharedTooltipTrigger>
              )}
              <span
                data-thread-find-ignore
                className="relative flex h-6 w-11 shrink-0 items-center justify-center rounded-full bg-current/8 px-1 text-2xs font-semibold hover:bg-current/15 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-current"
              >
                {rate}×
                <select
                  aria-label={gt`Playback speed`}
                  value={rate}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    setRate(value);
                    if (audio.current) audio.current.playbackRate = value;
                  }}
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((value) => (
                    <option key={value} value={value}>
                      {value}×
                    </option>
                  ))}
                </select>
              </span>
              {!props.compact && (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <button
                    type="button"
                    className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-current/10"
                    aria-label={muted || volume === 0 ? gt`Unmute` : gt`Mute`}
                    onClick={() => {
                      const element = audio.current;
                      if (!element) return;
                      element.muted = !(muted || volume === 0);
                      if (volume === 0) element.volume = 1;
                    }}
                  >
                    {muted || volume === 0 ? (
                      <VolumeXIcon className="size-4" />
                    ) : (
                      <Volume2Icon className="size-4" />
                    )}
                  </button>
                  <span className="group relative flex h-7 w-12 min-w-0 items-center rounded-full px-1 has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring @min-[21rem]:w-20">
                    <span aria-hidden className="relative h-1 w-full rounded-full bg-current/15">
                      <span
                        className="absolute inset-0 origin-left rounded-full bg-current"
                        style={{ transform: `scaleX(${muted ? 0 : volume})` }}
                      />
                      <span
                        className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current transition-transform ease-disclosure group-hover:scale-125 group-active:scale-110"
                        style={{ left: `${(muted ? 0 : volume) * 100}%` }}
                      />
                    </span>
                    <input
                      type="range"
                      aria-label={gt`Volume`}
                      className="absolute inset-0 m-0 size-full cursor-pointer opacity-0"
                      min="0"
                      max="1"
                      step="0.01"
                      value={muted ? 0 : volume}
                      onChange={(event) => {
                        const element = audio.current;
                        if (!element) return;
                        element.volume = event.currentTarget.valueAsNumber;
                        element.muted = false;
                      }}
                    />
                  </span>
                </span>
              )}
            </span>
            <span>{remaining ? `−${remaining}` : "–:––"}</span>
          </span>
        )}
      </span>
      {props.compact && (
        <span className="flex shrink-0 items-center gap-1">
          {!showControls && !failed && (
            <span
              className="text-right whitespace-nowrap text-2xs text-current/75"
              style={{ minWidth: `${mediaTime(total || position).length + 1}ch` }}
            >
              {time}
            </span>
          )}
          {(props.onOpen || !failed) && (
            <button
              type="button"
              aria-label={
                props.onOpen && !props.voice
                  ? gt`Preview ${{ name: props.name }}`
                  : gt`Audio preview`
              }
              aria-expanded={props.onOpen ? undefined : expanded}
              onClick={() => {
                if (props.onOpen) {
                  audio.current?.pause();
                  props.onOpen();
                } else {
                  setExpanded(!expanded);
                }
              }}
              className="motion-press grid size-7 cursor-pointer place-items-center rounded-full text-current/60 hover:bg-current/10 hover:text-current focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current"
            >
              {props.onOpen ? (
                <ChevronRightIcon aria-hidden className="size-4" />
              ) : (
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    "size-4 motion-safe:transition-transform ease-disclosure",
                    expanded && "rotate-180",
                  )}
                />
              )}
            </button>
          )}
        </span>
      )}
      {remove && (
        <button
          type="button"
          aria-label={gt`Discard recording`}
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-current"
          onClick={remove}
        >
          <XIcon aria-hidden className="size-4" />
        </button>
      )}
    </span>
  );
}
