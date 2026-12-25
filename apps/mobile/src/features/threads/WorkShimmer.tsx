import { MaskedView } from "@expo/ui/community/masked-view";
import { useEffect, useId } from "react";
import { Animated, StyleSheet, useAnimatedValue } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { startShimmerSteps } from "./work-shimmer-steps";
import type { WorkShimmerProps } from "./WorkShimmer.types";

const SHIMMER_WIDTH = 72;

export function WorkShimmer(props: WorkShimmerProps) {
  // Native from creation, so each setValue updates the view without a React render.
  const progress = useAnimatedValue(0, { useNativeDriver: true });
  const gradientId = `work-shimmer-${useId().replaceAll(":", "")}`;

  // Uses a native Animated value instead of Reanimated, whose per-frame commits
  // starve React's while commit pausing is disabled (package.json). See
  // docs/internals/16_performance-regressions.md.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Steps the native shimmer value on timers while visible and active, and stops them on cleanup.
  useEffect(() => {
    progress.setValue(0);
    if (!props.active) return;
    return startShimmerSteps(progress);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A width change restarts the shimmer at its new travel distance.
  }, [props.active, props.contentWidth, progress]);

  // The React Compiler memoizes these, so re-renders don't rebuild the native
  // animation nodes.
  const sweepTranslateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-SHIMMER_WIDTH, props.contentWidth],
  });
  const counterSweepTranslateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [SHIMMER_WIDTH, -props.contentWidth],
  });

  return (
    <>
      {props.children(false)}
      {props.active ? (
        <Animated.View
          pointerEvents="none"
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            overflow: "hidden",
            width: SHIMMER_WIDTH,
            transform: [{ translateX: sweepTranslateX }],
          }}
        >
          <MaskedView
            style={StyleSheet.absoluteFill}
            maskElement={
              <Svg width="100%" height="100%">
                <Defs>
                  <LinearGradient id={gradientId} x1="0%" x2="100%" y1="0%" y2="0%">
                    <Stop offset="0" stopColor="white" stopOpacity={0} />
                    <Stop offset="0.15" stopColor="white" stopOpacity={0.12} />
                    <Stop offset="0.35" stopColor="white" stopOpacity={0.55} />
                    <Stop offset="0.5" stopColor="white" stopOpacity={1} />
                    <Stop offset="0.65" stopColor="white" stopOpacity={0.55} />
                    <Stop offset="0.85" stopColor="white" stopOpacity={0.12} />
                    <Stop offset="1" stopColor="white" stopOpacity={0} />
                  </LinearGradient>
                </Defs>
                <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
              </Svg>
            }
          >
            <Animated.View
              style={{
                width: props.availableWidth,
                transform: [{ translateX: counterSweepTranslateX }],
              }}
            >
              {props.children(true)}
            </Animated.View>
          </MaskedView>
        </Animated.View>
      ) : null}
    </>
  );
}
