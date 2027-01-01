import { useEffect, useRef } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";

const BAR_WIDTH = 2;
const BAR_PITCH = 5;
const MIN_BAR_HEIGHT = 2;
// The worklet already applies 4× gain and attack/release smoothing. A soft knee keeps
// loud speech from turning into a rectangle, while room noise stays on the baseline.
function meterHeight(level: number) {
  const signal = Math.max(0, level - 0.012);
  return (signal * 2.5) / (1 + signal * 1.5);
}
// Fractions of the row over which bars fade in from the oldest end and out at the newest.
const OLD_EDGE_FADE = 0.28;
const NEW_EDGE_FADE = 0.06;

/**
 * One row of thin bars that scrolls the microphone level across its full width, in the
 * text color it inherits. It draws `history` (newest last) when it mounts and each time
 * `subscribe` notifies, outside React and never on a timer; the history lives with the recording,
 * so a remounted row shows the same bars.
 */
export function VoiceLevelLine(props: {
  /** Notifies whenever `history`, which is mutated in place, gains a level. Absent, the bars hold still. */
  subscribe?: ((listener: () => void) => () => void) | undefined;
  history: Float32Array;
  /** Bars dissolve toward both ends, the older end more slowly, so a full-width row has no hard edge. */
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
    const draw = () => {
      context.clearRect(0, 0, width, height);
      context.fillStyle = view.getComputedStyle(canvas).color;
      const bars = Math.max(1, Math.floor((width + BAR_PITCH - BAR_WIDTH) / BAR_PITCH));
      const inset = (width - (bars - 1) * BAR_PITCH - BAR_WIDTH) / 2;
      const current = meterHeight(history[history.length - 1] ?? 0);
      for (let bar = 0; bar < bars; bar++) {
        // Reduced motion holds every bar still and lets only its opacity follow the voice.
        const level = prefersReducedMotion
          ? 0.4
          : meterHeight(history[history.length - bars + bar] ?? 0);
        const barHeight = Math.max(MIN_BAR_HEIGHT, level * height);
        const position = (bar + 0.5) / bars;
        const edge = fadeEdges
          ? Math.min(1, position / OLD_EDGE_FADE, (1 - position) / NEW_EDGE_FADE)
          : 1;
        const voice = prefersReducedMotion ? 0.3 + current * 0.6 : 0.4 + level * 0.6;
        context.globalAlpha = voice * edge;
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
    const resize = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const scale = view.devicePixelRatio || 1;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      draw();
    };
    resize();
    const observer = new view.ResizeObserver(resize);
    observer.observe(canvas);
    const unsubscribe = subscribe?.(draw);
    return () => {
      observer.disconnect();
      unsubscribe?.();
    };
  }, [prefersReducedMotion, history, subscribe, fadeEdges]);

  return <canvas ref={canvasRef} aria-hidden className={cn("block min-w-0", props.className)} />;
}
