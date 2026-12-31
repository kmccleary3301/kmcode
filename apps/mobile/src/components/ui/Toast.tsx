import { scheduleOnRN } from "react-native-worklets";

import { useGT } from "gt-react-native";
import { cn } from "../../lib/cn";
import { MOBILE_EASING } from "../../lib/easing";
import { MOBILE_MOTION, MOBILE_SHAPE } from "../../lib/designTokens";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { AppText } from "./AppText";
import { Button } from "./Button";
import { GlassSurface } from "./GlassSurface";
import { DisclosureTurn, FADE_OUT, MotionStage, useMobileMotion } from "./Motion";
import { PressScale } from "./PressScale";
import { useControlTheme } from "./useControlTheme";
import { IconButton } from "./IconButton";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { type AppSymbolName, SymbolView } from "./AppSymbol";

export type ToastProps = {
  readonly message: string;
  readonly description?: string;
  readonly singleLine?: boolean;
  readonly tone?: "default" | "success" | "warning" | "danger";
  /** Replaces the icon the tone gives. */
  readonly icon?: AppSymbolName;
  readonly busy?: boolean;
  readonly action?: { readonly label: string; readonly onPress: () => void };
  /** Details a chevron beside the message reveals below it while `expanded`. */
  readonly children?: ReactNode;
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  /** The toast's height without its details, which stays put while they animate open. */
  readonly onCollapsedHeightChange?: (height: number) => void;
} & (
  | { readonly dismissMode: "swipe"; readonly onDismiss: () => void }
  | { readonly dismissMode?: "button"; readonly onDismiss?: () => void }
);

export function Toast(props: ToastProps) {
  return props.dismissMode === "swipe" ? (
    <SwipeableToast {...props} />
  ) : (
    <ToastContent {...props} />
  );
}

function ToastContent(props: ToastProps & { readonly glassReady?: boolean }) {
  const gt = useGT();
  const { fontScale } = useWindowDimensions();
  const { colorScheme } = useControlTheme();
  const borderRadius = Platform.OS === "ios" ? 28 : MOBILE_SHAPE.toast;
  const { onCollapsedHeightChange } = props;
  // Explicit single-line notices reserve the action's width and truncate the text.
  const inlineAction = props.singleLine || (!props.description && fontScale < 1.5);
  const message =
    props.singleLine && props.description
      ? `${props.message}: ${props.description}`
      : props.message;
  const action = props.action ? (
    <Button
      label={props.action.label}
      onPress={props.action.onPress}
      size={Platform.OS === "ios" ? "compact" : "default"}
    />
  ) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces the toast message to VoiceOver through AccessibilityInfo
  useEffect(() => {
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(props.message);
  }, [props.message]);
  const surface = (
    <GlassSurface
      key={props.glassReady === false ? "entering" : "settled"}
      chrome={Platform.OS === "ios" && colorScheme === "dark" ? "none" : undefined}
      tintColor={Platform.OS === "ios" ? null : undefined}
      className={Platform.OS === "ios" ? "bg-transparent p-2" : "p-3"}
      style={{ borderRadius }}
    >
      <MotionStage
        phase={props.message}
        onLayout={
          onCollapsedHeightChange &&
          ((event) => {
            // The surface pads this block equally above and below.
            const { y, height } = event.nativeEvent.layout;
            onCollapsedHeightChange(height + y * 2);
          })
        }
      >
        <View
          className={cn(
            "flex-row items-center gap-3",
            // Match the leading inset to the action label's, which sits inside the button's padding.
            Platform.OS === "ios" && inlineAction && action && "pl-5",
            Platform.OS === "ios" && props.onExpandedChange && "pl-3",
          )}
        >
          {props.busy ? (
            <AppActivityIndicator />
          ) : (
            <SymbolView
              name={
                props.icon ??
                (props.tone === "danger" || props.tone === "warning"
                  ? "exclamationmark.triangle"
                  : "checkmark.circle")
              }
              size={20}
              tintColorClassName={
                props.tone === "danger"
                  ? "accent-danger-foreground"
                  : props.tone === "warning"
                    ? "accent-warning-foreground"
                    : props.tone === "success"
                      ? "accent-success"
                      : "accent-icon"
              }
            />
          )}
          <View className="min-w-0 flex-1" accessibilityLiveRegion="polite">
            <AppText
              textRole="footnote"
              className="font-t3-medium"
              numberOfLines={props.singleLine ? 1 : undefined}
              accessibilityLabel={props.singleLine ? message : undefined}
            >
              {props.message}
              {props.singleLine && props.description ? (
                <AppText className="font-sans text-foreground-muted">
                  {"  "}
                  {props.description}
                </AppText>
              ) : null}
            </AppText>
            {props.description && !props.singleLine ? (
              <AppText textRole="label" className="text-foreground-muted">
                {props.description}
              </AppText>
            ) : null}
          </View>
          {inlineAction && action ? <View className="self-center">{action}</View> : null}
          {props.onExpandedChange ? (
            <Disclosure
              expanded={props.expanded === true}
              onExpandedChange={props.onExpandedChange}
            />
          ) : null}
          {props.onDismiss && props.dismissMode !== "swipe" ? (
            <IconButton
              accessibilityLabel={gt`Dismiss message`}
              icon="xmark"
              onPress={props.onDismiss}
            />
          ) : null}
        </View>
        {action && !inlineAction ? <View className="mt-2 self-end">{action}</View> : null}
      </MotionStage>
      {props.children ? (
        <ToastExpansion expanded={props.expanded === true}>{props.children}</ToastExpansion>
      ) : null}
    </GlassSurface>
  );
  return Platform.OS === "ios" ? (
    <View
      style={{
        borderRadius,
        boxShadow: [
          {
            offsetX: 0,
            offsetY: 0,
            blurRadius: 8,
            color: colorScheme === "dark" ? "rgba(0, 0, 0, 0.22)" : "rgba(0, 0, 0, 0.08)",
          },
        ],
      }}
    >
      {surface}
    </View>
  ) : (
    surface
  );
}

function Disclosure(props: {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}) {
  const gt = useGT();
  const { expanded } = props;
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={gt`Details`}
      accessibilityState={{ expanded }}
      hitSlop={4}
      onPress={() => props.onExpandedChange(!expanded)}
      className={cn("rounded-full bg-secondary", Platform.OS === "ios" ? "size-10" : "size-12")}
      contentClassName="size-full items-center justify-center rounded-full"
    >
      <DisclosureTurn expanded={expanded} to={180}>
        <SymbolView name="chevron.up" size={16} tintColorClassName="accent-secondary-foreground" />
      </DisclosureTurn>
    </PressScale>
  );
}

const SWIPE_SPRING = {
  duration: MOBILE_MOTION.settle,
  dampingRatio: 0.8,
  reduceMotion: ReduceMotion.System,
} as const;
/**
 * Animates the clip's height every frame so the glass grows with it; a layout transition on the
 * content alone left the glass jumping to its final size. Content stays mounted until collapsed.
 */
function ToastExpansion(props: { readonly expanded: boolean; readonly children: ReactNode }) {
  const { expanded } = props;
  const { reduced, enter, exit } = useMobileMotion();
  const [mounted, setMounted] = useState(expanded);
  if (expanded && !mounted) setMounted(true);
  const contentHeight = useSharedValue(0);
  const progress = useDerivedValue(() =>
    withTiming(
      expanded ? 1 : 0,
      {
        duration: expanded ? enter : exit,
        easing: MOBILE_EASING.enter,
        reduceMotion: ReduceMotion.Never,
      },
      (finished) => {
        if (finished && !expanded) scheduleOnRN(setMounted, false);
      },
    ),
  );
  const clipStyle = useAnimatedStyle(() => ({
    height: contentHeight.get() * (reduced ? Number(expanded) : progress.get()),
    opacity: progress.get(),
  }));
  if (!mounted) return null;
  return (
    <Animated.View style={[{ overflow: "hidden" }, clipStyle]}>
      {/* Absolute, so it lays out at its natural height inside the shorter clip. */}
      <View
        className={cn(
          "absolute inset-x-0 top-0",
          Platform.OS === "ios" ? "px-3 pt-1 pb-2" : "pt-3",
        )}
        onLayout={(event) => contentHeight.set(event.nativeEvent.layout.height)}
      >
        {props.children}
      </View>
    </Animated.View>
  );
}
function SwipeableToast(props: ToastProps & { readonly onDismiss: () => void }) {
  const gt = useGT();
  const [glassReady, setGlassReady] = useState(Platform.OS !== "ios");
  const finishEntering = useCallback(() => setGlassReady(true), []);
  // UIKit can skip glass on a moving host; remount the surface after entry so its blur installs.
  const { reduced } = useMobileMotion();
  const toastEntering = () => {
    "worklet";
    const timing = {
      duration: reduced ? MOBILE_MOTION.adjust : MOBILE_MOTION.enter,
      easing: MOBILE_EASING.arrive,
      reduceMotion: ReduceMotion.Never,
    };
    return {
      initialValues: {
        opacity: 0,
        transform: [{ translateY: reduced ? 0 : MOBILE_MOTION.travel }],
      },
      animations: {
        opacity: withTiming(1, timing),
        transform: [{ translateY: withTiming(0, timing) }],
      },
      callback: (finished: boolean) => {
        if (finished) scheduleOnRN(finishEntering);
      },
    };
  };
  const { onDismiss } = props;
  const start = useSharedValue(0);
  const translation = useSharedValue(0);
  const width = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the Reanimated swipe translation animation on unmount
  useLayoutEffect(
    () => () => {
      cancelAnimation(translation);
    },
    [translation],
  );
  const gesture = usePanGesture({
    activeOffsetX: [-10, 10],
    failOffsetY: [-12, 12],
    onActivate: () => {
      cancelAnimation(translation);
      start.set(translation.get());
    },
    onUpdate: (event) => {
      translation.set(start.get() + event.translationX);
    },
    onDeactivate: (event) => {
      const distance = translation.get();
      if (
        !event.canceled &&
        (Math.abs(distance) > width.get() * 0.25 ||
          (Math.abs(event.velocityX) > 800 && distance * event.velocityX > 0))
      ) {
        if (reduced) {
          scheduleOnRN(onDismiss);
          return;
        }
        const direction = Math.sign(distance || event.velocityX);
        const velocity = event.velocityX * direction > 0 ? event.velocityX : 0;
        translation.set(
          withSpring(
            direction * (width.get() + 24),
            { ...SWIPE_SPRING, velocity, overshootClamping: true },
            (finished) => {
              if (finished) scheduleOnRN(onDismiss);
            },
          ),
        );
      } else {
        translation.set(
          reduced ? 0 : withSpring(0, { ...SWIPE_SPRING, velocity: event.velocityX }),
        );
      }
    },
  });
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translation.get() }],
  }));
  return (
    <Animated.View
      className={Platform.OS === "android" ? "overflow-hidden" : undefined}
      pointerEvents="box-none"
      needsOffscreenAlphaCompositing
      entering={toastEntering}
      exiting={FADE_OUT}
      onAccessibilityEscape={onDismiss}
      onLayout={(event) => {
        width.set(event.nativeEvent.layout.width);
      }}
    >
      <GestureDetector gesture={gesture}>
        <Animated.View collapsable={false} style={animatedStyle}>
          {Platform.OS === "android" ? (
            // Keep the dismiss target separate so TalkBack can also focus the action button.
            <View
              accessible
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              accessibilityLabel={props.message}
              accessibilityActions={[{ name: "dismiss", label: gt`Dismiss message` }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "dismiss") onDismiss();
              }}
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <ToastContent {...props} glassReady={glassReady} />
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}
