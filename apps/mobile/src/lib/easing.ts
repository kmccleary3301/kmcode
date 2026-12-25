import { cubicBezier, Easing } from "react-native-reanimated";

// The curve follows whoever started the motion.
const enter = [0.23, 1, 0.32, 1] as const;
const sheet = [0.32, 0.72, 0, 1] as const;
const move = [0.65, 0, 0.35, 1] as const;
export const MOBILE_EASING = {
  enter: Easing.bezier(...enter),
  move: Easing.bezier(...move),
  sheet: Easing.bezier(...sheet),
} as const;
export const MOBILE_TRANSITION = {
  enter: cubicBezier(...enter),
  move: cubicBezier(...move),
  sheet: cubicBezier(...sheet),
} as const;
