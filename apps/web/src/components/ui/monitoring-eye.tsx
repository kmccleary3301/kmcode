import { MOVE_EASING } from "~/lib/motion";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

/** Where the eye looks, in viewBox units from its center, and how long it stays there. */
type Look = readonly [x: number, y: number, holdMs: number];

const GLANCES: ReadonlyArray<ReadonlyArray<Look>> = [
  [[0, 1.4, 900]],
  [
    [-2.5, 0, 620],
    [2.5, 0, 780],
  ],
  [
    [0, 1.4, 640],
    [2.3, 0.8, 560],
  ],
  [
    [2.5, 0, 520],
    [-2.5, 0, 700],
  ],
];
const TURN_MS = 190;
const BLINK_MS = 180;
const FIRST_GLANCE_MS = 700;
const REST_MS = [2_600, 6_200] as const;
/** The lid follows the eye down. */
const lid = (y: number) => 1 - y * 0.1;

function glance(eye: Element, iris: Element, looks: ReadonlyArray<Look>) {
  const moves = [...looks, [0, 0, 0] as const];
  const duration = moves.reduce((sum, [, , hold]) => sum + TURN_MS + hold, BLINK_MS);
  const irisFrames: Keyframe[] = [{ offset: 0, transform: "translate(0px, 0px)" }];
  const lidFrames: Keyframe[] = [{ offset: 0, transform: "scaleY(1)" }];
  let at = 0;
  for (const [x, y, hold] of moves) {
    for (const wait of [TURN_MS, hold]) {
      at += wait;
      const offset = at / duration;
      irisFrames.push({ offset, transform: `translate(${x}px, ${y}px)` });
      lidFrames.push({ offset, transform: `scaleY(${lid(y)})` });
    }
  }
  lidFrames.push(
    { offset: (at + BLINK_MS * 0.45) / duration, transform: "scaleY(0.16)" },
    { offset: 1, transform: "scaleY(1)" },
  );
  irisFrames.push({ offset: 1, transform: "translate(0px, 0px)" });
  const eased = (frames: Keyframe[]) => frames.map((frame) => ({ ...frame, easing: MOVE_EASING }));
  return [
    eye.animate(eased(lidFrames), { duration }),
    iris.animate(eased(irisFrames), { duration }),
  ];
}

/** Glances now and then while on screen. Between glances nothing runs. */
function watch(svg: SVGSVGElement | null) {
  const eye = svg?.firstElementChild;
  const iris = eye?.lastElementChild;
  if (!svg || !eye || !iris) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let playing: Animation[] = [];
  let last = -1;
  const look = () => {
    last = (last + 1 + Math.floor(Math.random() * (GLANCES.length - 1))) % GLANCES.length;
    playing = glance(eye, iris, GLANCES[last]!);
    const [least, most] = REST_MS;
    const length = Number(playing[0]!.effect?.getComputedTiming().duration);
    timer = setTimeout(look, length + least + Math.random() * (most - least));
  };
  return observeVisibleAnimation(svg, (running) => {
    clearTimeout(timer);
    if (running) timer = setTimeout(look, FIRST_GLANCE_MS + Math.random() * REST_MS[0]);
    else for (const animation of playing.splice(0)) animation.cancel();
  });
}

/** The Monitoring mark: an eye that keeps watch. It looks straight ahead under reduced motion. */
export function MonitoringEye({ className }: { readonly className?: string | undefined }) {
  return (
    <svg
      ref={watch}
      aria-hidden="true"
      data-monitoring-eye=""
      viewBox="0 0 16 16"
      fill="none"
      className={cn("shrink-0", className)}
    >
      <g className="origin-center">
        <path
          d="M1.4 8C3.1 5 5.3 3.5 8 3.5S12.9 5 14.6 8C12.9 11 10.7 12.5 8 12.5S3.1 11 1.4 8Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="8" r="2.1" fill="currentColor" />
      </g>
    </svg>
  );
}
