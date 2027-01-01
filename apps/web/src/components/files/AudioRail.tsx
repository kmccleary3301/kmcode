import { audioBarHeights } from "@t3tools/shared/mediaPreview";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, type RefObject } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { ADJUST_MS, moveAt } from "~/lib/motion";
import { cn } from "~/lib/utils";
import { mediaTime } from "../media/useMediaPreview";

function peakPath(peaks: readonly number[], columns: number) {
  const heights = audioBarHeights(peaks, columns);
  let path = "";
  for (const [index, { height }] of heights.entries()) {
    const radius = (height - 2) / 2;
    path += `M${index * 5 + 2.5} ${14 - radius}V${14 + radius}`;
  }
  return { path, width: heights.length * 5 };
}

export function AudioRail(props: {
  readonly duration: number;
  readonly position: number;
  readonly peaks: readonly number[] | undefined;
  readonly compact: boolean;
  readonly audio: RefObject<HTMLAudioElement | null>;
  readonly running: boolean;
  readonly zoomed: boolean;
  readonly onSeek: (seconds: number) => void;
}) {
  const gt = useGT();
  const { audio, duration, position, peaks, zoomed, running, onSeek } = props;
  const scale = zoomed ? 3 : 1;
  const columns = (props.compact ? 48 : 96) * scale;
  const waveform = peaks?.length ? peakPath(peaks, columns) : null;
  const strip = useRef<HTMLSpanElement>(null);
  const tint = useRef<SVGPathElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const needle = useRef<HTMLSpanElement>(null);
  const gesture = useRef<{
    id: number;
    x: number;
    width: number;
    origin: number;
    moved: boolean;
  } | null>(null);

  const lens = useRef(zoomed ? 1 : 0);
  // React owns the timestamps and accessible slider. Only the moving ink tracks the media clock.
  const paint = useStableCallback((seconds: number) => {
    const fraction = duration ? Math.min(1, Math.max(0, seconds / duration)) : 0;
    const focus = lens.current;
    if (strip.current) {
      // Match the needle and recording at every intermediate magnification.
      const offset = (0.5 - 3 * fraction) * focus;
      strip.current.style.transform =
        focus === 0 && !zoomed
          ? ""
          : `translateX(${(offset / scale) * 100}%) scaleX(${(1 + 2 * focus) / scale})`;
    }
    if (tint.current) tint.current.style.clipPath = `inset(0 ${(1 - fraction) * 100}% 0 0)`;
    if (fill.current) fill.current.style.transform = `scaleX(${fraction})`;
    if (needle.current)
      needle.current.style.transform = `translateX(${(fraction + (0.5 - fraction) * focus) * 100}%)`;
  });
  const clock = useStableCallback(() => {
    const element = audio.current;
    return element && !element.ended && element.hasAttribute("src")
      ? element.currentTime
      : position;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize discrete seeks, pauses and new preview geometry before paint
  useLayoutEffect(() => {
    paint(running ? clock() : position);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- use the owning window's frame clock only while playing or changing magnification
  useLayoutEffect(() => {
    const view = audio.current?.ownerDocument.defaultView;
    if (!view || !duration) return;
    const target = zoomed ? 1 : 0;
    const start = lens.current;
    const began = view.performance.now();
    if (start !== target && view.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      lens.current = target;
      paint(clock());
    }
    let frame = 0;
    const tick = (now: number) => {
      if (lens.current !== target) {
        const t = Math.max(0, (now - began) / ADJUST_MS);
        lens.current = t >= 1 ? target : start + (target - start) * moveAt(t);
      }
      paint(clock());
      if (running || lens.current !== target) frame = view.requestAnimationFrame(tick);
    };
    if (running || lens.current !== target) frame = view.requestAnimationFrame(tick);
    return () => view.cancelAnimationFrame(frame);
  }, [audio, running, duration, paint, clock, zoomed]);

  const seek = (seconds: number) => {
    const time = Math.min(duration, Math.max(0, seconds));
    lens.current = zoomed ? 1 : 0;
    paint(time);
    onSeek(time);
  };
  return (
    <span
      className={cn(
        "relative flex min-w-0 flex-1 items-center rounded-md has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring",
        props.compact ? "h-10" : "h-14",
      )}
    >
      {waveform ? (
        <span
          aria-hidden
          className={cn("flex size-full overflow-hidden", zoomed && "mask-x-from-80%")}
        >
          <span
            ref={strip}
            className={cn("block h-full origin-left shrink-0", zoomed ? "w-[300%]" : "w-full")}
          >
            <svg
              className="size-full"
              viewBox={`0 0 ${waveform.width} 28`}
              preserveAspectRatio="none"
              stroke="currentColor"
              strokeWidth="2.25"
              strokeLinecap="round"
            >
              <path d={waveform.path} opacity="0.42" />
              <path ref={tint} d={waveform.path} className="stroke-message-action" />
            </svg>
          </span>
        </span>
      ) : (
        <span aria-hidden className="h-1 w-full rounded-full bg-current/20">
          <span ref={fill} className="block h-full origin-left rounded-full bg-message-action" />
        </span>
      )}
      {duration > 0 && (
        <span
          className="pointer-events-none absolute -inset-y-0.5 inset-x-0 overflow-clip"
          aria-hidden
        >
          <span
            ref={needle}
            className={cn(
              "absolute inset-y-0 left-0 flex items-center",
              waveform ? "right-0.5" : "right-2.5",
            )}
          >
            <span
              className={cn(
                "rounded-full bg-message-action",
                waveform ? "h-full w-0.5" : "size-2.5 shadow-sm",
              )}
            />
          </span>
        </span>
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
        className={cn(
          "absolute inset-0 m-0 size-full touch-pan-y opacity-0 disabled:cursor-default",
          zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        )}
        onChange={(event) => seek(event.target.valueAsNumber)}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || gesture.current) return;
          const target = event.currentTarget;
          const { left, width } = target.getBoundingClientRect();
          if (!width) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
          target.setPointerCapture(event.pointerId);
          gesture.current = {
            id: event.pointerId,
            x: event.clientX,
            width,
            origin: zoomed ? clock() : ((event.clientX - left) / width) * duration,
            moved: false,
          };
          if (!zoomed) seek(gesture.current.origin);
        }}
        onPointerMove={(event) => {
          const drag = gesture.current;
          if (!drag || drag.id !== event.pointerId) return;
          const delta = event.clientX - drag.x;
          if (zoomed && !drag.moved && Math.abs(delta) < 3) return;
          drag.moved = true;
          seek(drag.origin + (((zoomed ? -1 : 1) * delta) / (drag.width * scale)) * duration);
        }}
        onPointerUp={(event) => {
          const drag = gesture.current;
          if (!drag || drag.id !== event.pointerId) return;
          if (zoomed && !drag.moved) {
            const { left } = event.currentTarget.getBoundingClientRect();
            seek(drag.origin + (((event.clientX - left) / drag.width - 0.5) * duration) / scale);
          }
          gesture.current = null;
        }}
        onLostPointerCapture={(event) => {
          if (gesture.current?.id === event.pointerId) gesture.current = null;
        }}
        onKeyDown={(event) => {
          const delta = event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
          if (!delta) return;
          event.preventDefault();
          seek(clock() + delta);
        }}
      />
    </span>
  );
}
