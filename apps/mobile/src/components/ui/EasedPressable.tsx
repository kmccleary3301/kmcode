import type { ComponentProps, ReactNode } from "react";
import { StyleSheet, type GestureResponderEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Pressable as StockPressable } from "uniwind/components/Pressable";

import { INK_LEAVE, RowPressable } from "./RowPressable";

type Props = ComponentProps<typeof StockPressable>;

const DIM = /(?:^|\s)active:opacity-(\d+)/;
const TINT = /(?:^|\s)active:(bg-\S+)/;
const AnimatedPressable = Animated.createAnimatedComponent(StockPressable);

function restingOpacity(className: string, disabled: boolean) {
  const off = disabled ? /(?:^|\s)disabled:opacity-(\d+)/.exec(className) : null;
  const resting = off ?? /(?:^|\s)opacity-(\d+)/.exec(className);
  return resting ? Number(resting[1]) / 100 : 1;
}

function DimmingPressable({
  dimmed,
  onPressIn,
  onPressOut,
  style,
  ...props
}: Omit<Props, "style"> & {
  readonly dimmed: number;
  readonly style?: Exclude<Props["style"], (...args: never) => unknown>;
}) {
  const pressed = useSharedValue(0);
  const own = StyleSheet.flatten(style)?.opacity;
  const resting =
    typeof own === "number" ? own : restingOpacity(props.className ?? "", props.disabled === true);
  const dim = useAnimatedStyle(() => ({
    opacity: resting * (1 - pressed.get() * (1 - dimmed)),
  }));
  return (
    <AnimatedPressable
      {...props}
      style={[style, dim]}
      onPressIn={(event: GestureResponderEvent) => {
        pressed.set(1);
        onPressIn?.(event);
      }}
      onPressOut={(event: GestureResponderEvent) => {
        pressed.set(withTiming(0, INK_LEAVE));
        onPressOut?.(event);
      }}
    />
  );
}

/**
 * Metro serves this wherever the app imports `Pressable` (see metro.config.js), so `active:opacity-*`
 * and `active:bg-*` land with the touch and fade out after it instead of blinking off.
 */
export function Pressable(props: Props) {
  const { className = "", style, children } = props;
  if (typeof style === "function" || typeof children === "function")
    return <StockPressable {...props} />;
  const dimmed = DIM.exec(className);
  if (dimmed)
    return (
      <DimmingPressable
        {...props}
        style={style}
        className={className.replace(DIM, "")}
        dimmed={Number(dimmed[1]) / 100}
      />
    );
  const tint = TINT.exec(className);
  if (!tint) return <StockPressable {...props} />;
  return (
    <RowPressable
      {...props}
      className={className.replace(TINT, "")}
      interactionClassName={tint[1]!}
    >
      {children satisfies ReactNode}
    </RowPressable>
  );
}
