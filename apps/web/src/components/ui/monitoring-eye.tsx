import { useId } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

/** Where the eye looks, from its center, and how high its lids stand, in viewBox units. */
interface Pose {
  readonly x: number;
  readonly y: number;
  readonly upper: number;
  readonly lower: number;
}
type Move = readonly [to: Pose, moveMs: number, holdMs: number];

const REST: Pose = { x: 0, y: 0, upper: 5, lower: 19 };
/** Both lids on one line, so a closed eye keeps the weight of an open one. */
const SHUT: Pose = { x: 0, y: 0, upper: 15, lower: 15 };
const DOWN: Pose = { x: 0, y: 1.4, upper: 6.6, lower: 19 };
const DOWN_RIGHT: Pose = { x: 3.2, y: 0.9, upper: 6, lower: 19 };
const LEFT: Pose = { ...REST, x: -3.4 };
const RIGHT: Pose = { ...REST, x: 3.4 };

const TURN_MS = 170;
const BLINK: ReadonlyArray<Move> = [
  [SHUT, 90, 30],
  [REST, 150, 0],
];
const ROUNDS: ReadonlyArray<ReadonlyArray<Move>> = [
  BLINK,
  [
    [DOWN, TURN_MS, 900],
    [REST, TURN_MS, 0],
  ],
  [...BLINK, ...BLINK],
  [[LEFT, TURN_MS, 620], [RIGHT, TURN_MS, 780], ...BLINK],
  [[DOWN, TURN_MS, 640], [DOWN_RIGHT, TURN_MS, 560], ...BLINK],
  [
    [RIGHT, TURN_MS, 520],
    [LEFT, TURN_MS, 700],
    [REST, TURN_MS, 0],
  ],
];
const FIRST_ROUND_MS = 700;
const PAUSE_MS = [2_000, 5_000] as const;

function lids({ upper, lower }: Pose) {
  const bend = (lid: number) => 12 + (lid - 12) * 0.62;
  return `M2.1 12C3.75 ${bend(upper)} 7.65 ${upper} 12 ${upper}S20.25 ${bend(upper)} 21.9 12C20.25 ${bend(lower)} 16.35 ${lower} 12 ${lower}S3.75 ${bend(lower)} 2.1 12Z`;
}

function between(from: Pose, to: Pose, part: number): Pose {
  const eased = part * part * (3 - 2 * part);
  const mix = (a: number, b: number) => a + (b - a) * eased;
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    upper: mix(from.upper, to.upper),
    lower: mix(from.lower, to.lower),
  };
}

/** Every eye on screen looks the same way at once, from one clock. Frames run only during a move. */
const eyes = new Set<(pose: Pose) => void>();
let pose = REST;
let timer: ReturnType<typeof setTimeout> | undefined;
let frame = 0;
let last = -1;

function look(next: Pose) {
  pose = next;
  for (const draw of eyes) draw(next);
}

function play(moves: ReadonlyArray<Move>, index: number) {
  const move = moves[index];
  if (!move) {
    const [least, most] = PAUSE_MS;
    timer = setTimeout(startRound, least + Math.random() * (most - least));
    return;
  }
  const [to, moveMs, holdMs] = move;
  const from = pose;
  const startedAt = performance.now();
  const step = (now: number) => {
    const part = Math.min(1, Math.max(0, (now - startedAt) / moveMs));
    look(between(from, to, part));
    if (part < 1) frame = requestAnimationFrame(step);
    else if (holdMs > 0) timer = setTimeout(play, holdMs, moves, index + 1);
    else play(moves, index + 1);
  };
  frame = requestAnimationFrame(step);
}

function startRound() {
  last = (last + 1 + Math.floor(Math.random() * (ROUNDS.length - 1))) % ROUNDS.length;
  play(ROUNDS[last]!, 0);
}

function watch(svg: SVGSVGElement | null) {
  const iris = svg?.querySelector("circle");
  if (!svg || !iris) return;
  const outlines = svg.querySelectorAll("path");
  const draw = (next: Pose) => {
    for (const outline of outlines) outline.setAttribute("d", lids(next));
    iris.setAttribute("transform", `translate(${next.x} ${next.y})`);
  };
  return observeVisibleAnimation(svg, (running) => {
    if (running) {
      if (eyes.size === 0) timer = setTimeout(startRound, FIRST_ROUND_MS);
      eyes.add(draw);
      draw(pose);
      return;
    }
    if (eyes.delete(draw) && eyes.size === 0) {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      pose = REST;
    }
    draw(REST);
  });
}

/** The Monitoring mark: the view icon, awake. It looks straight ahead under reduced motion. */
export function MonitoringEye({ className }: { readonly className?: string | undefined }) {
  const clipId = useId();
  return (
    <svg
      ref={watch}
      aria-hidden="true"
      data-monitoring-eye=""
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      className={cn("shrink-0", className)}
    >
      <clipPath id={clipId}>
        <path d={lids(REST)} />
      </clipPath>
      <path d={lids(REST)} />
      <g clipPath={`url(#${clipId})`}>
        <circle cx="12" cy="12" r="3" />
      </g>
    </svg>
  );
}
