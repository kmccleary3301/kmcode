import { cubicBezier, Easing, linear } from "react-native-reanimated";

// The curve follows whoever started the motion.
const enter = [0.23, 1, 0.32, 1] as const;
// Text and new content need more of the curve at intermediate opacity than a press.
const arrive = [0.33, 1, 0.68, 1] as const;
// New lines in the transcript. An ease-out is nearly opaque after two frames, which reads as a pop.
const appear = [0.3, 0.3, 0.4, 1] as const;
// A whole page that goes: slow at first, so a longer fade is seen as one.
const leave = [0.4, 0, 0.2, 1] as const;
const sheet = [0.32, 0.72, 0, 1] as const;
const move = [0.65, 0, 0.35, 1] as const;
// `settle` in ListEase.kt over its 480 ms, so what React and the list move leave and land together.
const settle = (t: number) => {
  "worklet";
  const phase = 8.16 * t;
  return t >= 1 ? 1 : 1 - (1 + phase) * Math.exp(-phase);
};
/** The same spring for a value that can turn back, which keeps its speed. */
export const MOBILE_SPRING = {
  open: { mass: 1, stiffness: 289, damping: 34, overshootClamping: true, energyThreshold: 2e-6 },
  close: { mass: 1, stiffness: 514, damping: 45.3, overshootClamping: true, energyThreshold: 2e-6 },
} as const;
export const MOBILE_EASING = {
  appear: Easing.bezier(...appear),
  arrive: Easing.bezier(...arrive),
  enter: Easing.bezier(...enter),
  leave: Easing.bezier(...leave),
  move: Easing.bezier(...move),
  sheet: Easing.bezier(...sheet),
  settle,
} as const;
export const MOBILE_TRANSITION = {
  appear: cubicBezier(...appear),
  arrive: cubicBezier(...arrive),
  enter: cubicBezier(...enter),
  move: cubicBezier(...move),
  sheet: cubicBezier(...sheet),
  settle: linear(...Array.from({ length: 17 }, (_, step) => settle(step / 16))),
} as const;
