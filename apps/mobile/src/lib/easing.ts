import { cubicBezier, Easing } from "react-native-reanimated";

// CSS transitions and worklets take different representations of the same curves.
const enter = [0.23, 1, 0.32, 1] as const;
const sheet = [0.32, 0.72, 0, 1] as const;
const move = [0.77, 0, 0.175, 1] as const;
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
