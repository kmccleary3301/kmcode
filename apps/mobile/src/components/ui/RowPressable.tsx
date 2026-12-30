import type { ComponentProps, ReactNode } from "react";
import {
  Platform,
  Pressable,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { cn } from "../../lib/cn";
import { MOBILE_EASING } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { useHoverGesture } from "../../lib/useHoverGesture";

// iPhones do not emit pointer hover events; skipping Gesture.Hover() avoids mounting a native
// gesture recognizer and overlay View on every touch list row.
const SUPPORTS_POINTER_HOVER = Platform.OS !== "ios" || Platform.isPad;

type RowPressableProps = Omit<ComponentProps<typeof Pressable>, "children"> & {
  readonly children: ReactNode;
  readonly interactionClassName?: string;
  readonly interactionOpacity?: number;
};

const PRESS = {
  duration: 70,
  easing: MOBILE_EASING.enter,
  reduceMotion: ReduceMotion.Never,
} as const;
const RELEASE = {
  duration: MOBILE_MOTION.exit,
  easing: MOBILE_EASING.enter,
  reduceMotion: ReduceMotion.Never,
} as const;
// Long enough for a scroll to claim the touch first, so a flick does not light the row under it.
// A tap shorter than this still shows its tint.
const PRESS_DELAY = 60;

/** The tint lands once the touch settles on the row and fades after it lifts. */
function PressTintRow({
  children,
  className,
  interactionClassName = "bg-row-hover",
  hoverOpacity = 0,
  onPressIn,
  onPressOut,
  ...props
}: Omit<RowPressableProps, "interactionOpacity"> & { readonly hoverOpacity?: number }) {
  const pressed = useSharedValue(0);
  const tint = useAnimatedStyle(() => ({ opacity: pressed.get() }));
  return (
    <Pressable
      unstable_pressDelay={PRESS_DELAY}
      {...props}
      onPressIn={(event: GestureResponderEvent) => {
        pressed.set(withTiming(1, PRESS));
        onPressIn?.(event);
      }}
      onPressOut={(event: GestureResponderEvent) => {
        pressed.set(withTiming(0, RELEASE));
        onPressOut?.(event);
      }}
      className={cn("relative overflow-hidden", className)}
    >
      {hoverOpacity > 0 ? (
        <View
          pointerEvents="none"
          className={cn("absolute inset-0", interactionClassName)}
          style={{ opacity: hoverOpacity }}
        />
      ) : null}
      <Animated.View
        pointerEvents="none"
        className={cn("absolute inset-0", interactionClassName)}
        style={tint}
      />
      {children}
    </Pressable>
  );
}

const INK_DOWN = 0.5;
export const INK_LEAVE = {
  ...RELEASE,
  duration: MOBILE_MOTION.enter,
  easing: MOBILE_EASING.arrive,
};

/**
 * A line of the transcript that opens something. It has no edges of its own, so a tint would draw a
 * box around it. Its ink dims under the finger instead.
 */
export function InkPressable({
  children,
  contentClassName,
  contentStyle,
  onPressIn,
  onPressOut,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children"> & {
  readonly children: ReactNode;
  readonly contentClassName?: string;
  readonly contentStyle?: StyleProp<ViewStyle>;
}) {
  const pressed = useSharedValue(0);
  const ink = useAnimatedStyle(() => ({ opacity: 1 - pressed.get() * INK_DOWN }));
  return (
    <Pressable
      unstable_pressDelay={PRESS_DELAY}
      {...props}
      onPressIn={(event: GestureResponderEvent) => {
        pressed.set(withTiming(1, PRESS));
        onPressIn?.(event);
      }}
      onPressOut={(event: GestureResponderEvent) => {
        pressed.set(withTiming(0, INK_LEAVE));
        onPressOut?.(event);
      }}
    >
      <Animated.View className={contentClassName} style={[contentStyle, ink]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}

function HoverableRowPressable({ interactionOpacity = 1, ...props }: RowPressableProps) {
  const { hovered, hoverGesture } = useHoverGesture(props.disabled ?? false);
  return (
    <GestureDetector gesture={hoverGesture}>
      <PressTintRow {...props} hoverOpacity={hovered ? interactionOpacity : 0} />
    </GestureDetector>
  );
}

export function RowPressable(props: RowPressableProps) {
  if (SUPPORTS_POINTER_HOVER) return <HoverableRowPressable {...props} />;
  const { interactionOpacity: _hoverOnly, ...row } = props;
  return <PressTintRow {...row} />;
}
