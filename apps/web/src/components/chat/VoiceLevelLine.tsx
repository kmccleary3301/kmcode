import { useEffect, useRef } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";

const BAR_WIDTH = 2;
const BAR_PITCH = 5;
const MIN_BAR_HEIGHT = 2;
// Leave headroom for stressed syllables while lifting quiet speech above the baseline.
function meterHeight(level: number) {
  const signal = Math.max(0, level - 0.01);
  return (signal * 1.65) / (1 + signal * 0.65);
}

// Finish each transition within the worklet's 50 ms sample period.
const ATTACK_MS = 32;
const RELEASE_MS = 48;

/**
 * One row of thin bars that scrolls the microphone level across its full width, in the
 * text color it inherits. It draws `history` (newest last) when it mounts and each time
 * `subscribe` notifies, outside React; the history lives with the recording,
 * so a remounted row shows the same bars.
 */
export function VoiceLevelLine(props: {
  /** Notifies whenever `history`, which is mutated in place, gains a level. Absent, the bars hold still. */
  subscribe?: ((listener: () => void) => () => void) | undefined;
  history: Float32Array;
  /** Dissolve the oldest bars without hiding the newest syllable. */
  fadeEdges?: boolean;
  className?: string;
}) {
  const { subscribe, history, fadeEdges = false } = props;
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws each microphone level on the canvas as it arrives, without a React render
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    // A pop-out window has its own pixel ratio and styles.
    const view = canvas?.ownerDocument.defaultView;
    if (!canvas || !context || !view) return;
    let width = 0;
    let height = 0;
    let levels = new Float32Array(0);
    let frame: number | undefined;
    let previous = 0;
    let started = 0;
    const draw = (now: number, snap: boolean) => {
      const bars = levels.length;
      const inset = (width - (bars - 1) * BAR_PITCH - BAR_WIDTH) / 2;
      const elapsed = now - started;
      const delta = now - previous;
      previous = now;
      let moving = false;
      let changed = snap;
      for (let bar = 0; bar < bars; bar++) {
        const index = prefersReducedMotion ? history.length - 1 : history.length - bars + bar;
        const target = meterHeight(history[index] ?? 0);
        const current = levels[bar]!;
        if (Math.abs(target - current) < 0.001) continue;
        const duration = target > current ? ATTACK_MS : RELEASE_MS;
        if (snap || prefersReducedMotion || elapsed >= duration) {
          levels[bar] = target;
        } else {
          levels[bar] = current + (target - current) * (delta / (duration - elapsed + delta));
          moving = true;
        }
        changed = true;
      }
      if (moving) frame = view.requestAnimationFrame(advance);
      if (!changed) return;
      context.clearRect(0, 0, width, height);
      for (let bar = 0; bar < bars; bar++) {
        const level = levels[bar]!;
        const barHeight = prefersReducedMotion
          ? Math.max(MIN_BAR_HEIGHT, height * 0.35)
          : MIN_BAR_HEIGHT + level * (height - MIN_BAR_HEIGHT);
        const position = (bar + 0.5) / bars;
        const edge = fadeEdges ? Math.min(1, 0.22 + position * 2.2) : 1;
        context.globalAlpha = (0.32 + level * 0.68) * edge;
        context.beginPath();
        context.roundRect(
          inset + bar * BAR_PITCH,
          (height - barHeight) / 2,
          BAR_WIDTH,
          barHeight,
          1,
        );
        context.fill();
      }
    };
    const advance = () => {
      frame = undefined;
      draw(view.performance.now(), false);
    };
    const sample = (snap = false) => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      frame = undefined;
      context.fillStyle = view.getComputedStyle(canvas).color;
      const now = view.performance.now();
      // Paint the attack immediately, then interpolate from the visible bars if interrupted.
      started = now - 10;
      previous = started;
      draw(now, snap);
    };
    const resize = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const scale = view.devicePixelRatio || 1;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      const bars = Math.max(1, Math.floor((width + BAR_PITCH - BAR_WIDTH) / BAR_PITCH));
      levels = new Float32Array(bars);
      sample(true);
    };
    resize();
    const observer = new view.ResizeObserver(resize);
    observer.observe(canvas);
    const unsubscribe = subscribe?.(sample);
    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      observer.disconnect();
      unsubscribe?.();
    };
  }, [prefersReducedMotion, history, subscribe, fadeEdges]);

  return <canvas ref={canvasRef} aria-hidden className={cn("block min-w-0", props.className)} />;
}
