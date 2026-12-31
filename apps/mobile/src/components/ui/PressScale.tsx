import type { ComponentProps, ReactNode } from "react";
import {
  Pressable,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { useMobileMotion } from "./Motion";
import { MOBILE_EASING } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";

const PRESSED_SCALE = 0.97;
// Without scaling, a dimmer control is the only sign the press landed.
const REDUCED_PRESSED_OPACITY = 0.7;

const PRESS = {
  duration: MOBILE_MOTION.press,
  easing: MOBILE_EASING.enter,
  reduceMotion: ReduceMotion.Never,
} as const;
const RELEASE = {
  duration: MOBILE_MOTION.exit,
  easing: MOBILE_EASING.enter,
  reduceMotion: ReduceMotion.Never,
} as const;

/**
 * A button, chip or card that gives under the finger. The scale sits on the content, so the touch
 * target keeps its size. Full-width list rows use `RowPressable` instead: scaling those pulls their
 * edges off the screen.
 */
export function PressScale({
  children,
  className,
  contentClassName,
  contentStyle,
  onPressIn,
  onPressOut,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children"> & {
  readonly children: ReactNode;
  readonly contentClassName?: string | undefined;
  readonly contentStyle?: StyleProp<ViewStyle>;
}) {
  const pressed = useSharedValue(0);
  const { reduced: reduceMotion } = useMobileMotion();
  const feedback = useAnimatedStyle(() =>
    reduceMotion
      ? { opacity: 1 - pressed.get() * (1 - REDUCED_PRESSED_OPACITY), transform: [{ scale: 1 }] }
      : { opacity: 1, transform: [{ scale: 1 - pressed.get() * (1 - PRESSED_SCALE) }] },
  );
  return (
    <Pressable
      {...props}
      className={className}
      onPressIn={(event: GestureResponderEvent) => {
        pressed.set(withTiming(1, PRESS));
        onPressIn?.(event);
      }}
      onPressOut={(event: GestureResponderEvent) => {
        pressed.set(withTiming(0, RELEASE));
        onPressOut?.(event);
      }}
    >
      <Animated.View className={contentClassName} style={[contentStyle, feedback]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}
