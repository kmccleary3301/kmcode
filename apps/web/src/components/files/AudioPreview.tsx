import { PauseIcon, PlayIcon, RotateCwIcon, Volume2Icon, VolumeXIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";
import { createContext, useContext, useRef, useState } from "react";
import { audioMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";

import { useStableCallback } from "~/hooks/useStableCallback";
import { middleTruncateAttachmentName } from "../composerInlineChip";
import { cn } from "~/lib/utils";
import { mediaTime, useMediaPreview } from "../media/useMediaPreview";
import { Spinner } from "../ui/spinner";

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

// A fixed number of display columns keeps a dense preview legible in a small chip.
function peakPath(peaks: readonly number[], columns: number) {
  const count = Math.min(columns, peaks.length);
  let path = "";
  for (let index = 0; index < count; index++) {
    const from = Math.floor((index * peaks.length) / count);
    const to = Math.floor(((index + 1) * peaks.length) / count);
    let peak = 0;
    for (let i = from; i < to; i++) peak = Math.max(peak, peaks[i]!);
    const height = 0.3 + peak * 11.7;
    path += `M${index * 4 + 2} ${14 - height}V${14 + height}`;
  }
  return { path, width: count * 4 };
}

function AudioRail(props: {
  readonly duration: number;
  readonly position: number;
  readonly peaks: readonly number[] | undefined;
  readonly compact: boolean;
  readonly onSeek: (seconds: number) => void;
}) {
  const gt = useGT();
  const { duration, position, peaks } = props;
  const progress = duration ? `${Math.min(100, (position / duration) * 100)}%` : "0%";
  const waveform = peaks?.length ? peakPath(peaks, props.compact ? 44 : 88) : null;
  return (
    <span className="relative flex h-7 min-w-0 flex-1 items-center rounded-sm has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-current">
      {waveform ? (
        <svg
          aria-hidden
          className="h-full w-full overflow-visible"
          viewBox={`0 0 ${waveform.width} 28`}
          preserveAspectRatio="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
        >
          <path d={waveform.path} opacity="0.4" />
          <path
            d={waveform.path}
            className="stroke-message-action"
            style={{ clipPath: `inset(0 calc(100% - ${progress}) 0 0)` }}
          />
        </svg>
      ) : (
        <span aria-hidden className="h-1 w-full rounded-full bg-current/20">
          <span
            className="block h-full rounded-full bg-message-action"
            style={{ width: progress }}
          />
        </span>
      )}
      {duration > 0 && (
        <span
          aria-hidden
          className={cn(
            "absolute -translate-x-1/2 rounded-full bg-message-action",
            waveform ? "h-full w-0.5" : "size-2.5 shadow-sm",
          )}
          style={{ left: progress }}
        />
      )}
      <input
        type="range"
        aria-label={gt`Audio playback position`}
        aria-valuetext={`${mediaTime(position)} / ${mediaTime(duration)}`}
        min={0}
        max={duration}
        step={0.01}
        value={position}
        disabled={!duration}
        className="absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
        onChange={(event) => props.onSeek(event.target.valueAsNumber)}
        onKeyDown={(event) => {
          const delta = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
          if (!delta) return;
          event.preventDefault();
          props.onSeek(Math.max(0, Math.min(duration, position + delta)));
        }}
      />
    </span>
  );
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
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const preview = useMediaPreview(props.voice?.peaks?.length ? null : props.src, "audio");
  const total = duration || preview?.duration || props.voice?.duration || 0;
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
  const title = props.voice ? gt`Voice` : middleTruncateAttachmentName(props.name);
  const Icon = failed ? RotateCwIcon : playing ? PauseIcon : PlayIcon;
  return (
    <span
      dir="ltr"
      onMouseDown={remove ? (event) => event.stopPropagation() : undefined}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-2.5 rounded-2xl px-3 py-2 align-middle text-xs leading-none font-medium tabular-nums select-none",
        props.compact ? "w-72" : "w-full max-w-lg gap-4 rounded-3xl p-5",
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
          props.compact ? "size-9" : "size-11",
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
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {!props.voice &&
          (props.onOpen ? (
            <button
              type="button"
              aria-label={gt`Preview ${{ name: props.name }}`}
              onClick={() => {
                audio.current?.pause();
                props.onOpen?.();
              }}
              className="max-w-full cursor-pointer self-start truncate rounded-sm text-left leading-4 hover:underline focus-visible:outline-2 focus-visible:outline-current"
            >
              {title}
            </button>
          ) : (
            <span className="truncate leading-4">{title}</span>
          ))}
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
              peaks={props.voice?.peaks ?? preview?.peaks}
              onSeek={(seconds) => {
                const element = audio.current;
                if (element?.hasAttribute("src")) element.currentTime = seconds;
                setElapsed(seconds);
              }}
            />
          )}
          <span
            data-thread-find-ignore
            className="relative flex h-6 w-10 shrink-0 items-center justify-center rounded-full bg-current/8 px-1 text-2xs font-semibold hover:bg-current/15 has-focus-visible:outline-2 has-focus-visible:outline-current"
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
        </span>
        <span className="flex items-center justify-between gap-1 text-2xs leading-3.5 text-current/75">
          <span>{mediaTime(position)}</span>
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
              <input
                type="range"
                aria-label={gt`Volume`}
                className="h-6 w-20 min-w-0 cursor-pointer accent-message-action"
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
          )}
          {props.voice && props.onOpen && (
            <button
              type="button"
              aria-label={gt`Audio preview`}
              onClick={() => {
                audio.current?.pause();
                props.onOpen?.();
              }}
              className="min-w-0 cursor-pointer truncate rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-current"
            >
              {title}
            </button>
          )}
          <span>{total ? `−${mediaTime(Math.ceil(total - position))}` : "–:––"}</span>
        </span>
      </span>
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
