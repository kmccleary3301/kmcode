import { cubicBezier, Easing } from "react-native-reanimated";

// The curve follows whoever started the motion.
const enter = [0.23, 1, 0.32, 1] as const;
// Text and new content need more of the curve at intermediate opacity than a press.
const arrive = [0.33, 1, 0.68, 1] as const;
const sheet = [0.32, 0.72, 0, 1] as const;
const move = [0.65, 0, 0.35, 1] as const;
export const MOBILE_EASING = {
  arrive: Easing.bezier(...arrive),
  enter: Easing.bezier(...enter),
  move: Easing.bezier(...move),
  sheet: Easing.bezier(...sheet),
} as const;
export const MOBILE_TRANSITION = {
  arrive: cubicBezier(...arrive),
  enter: cubicBezier(...enter),
  move: cubicBezier(...move),
  sheet: cubicBezier(...sheet),
} as const;
