import type { ComponentProps, ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import {
  Platform,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated from "react-native-reanimated";

import { MotionSwap, useMobileMotion } from "./ui/Motion";
import { cn } from "../lib/cn";
import { MOBILE_MOTION } from "../lib/designTokens";
import { MOBILE_TRANSITION } from "../lib/easing";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import { AppText as Text } from "./ui/AppText";
import { SymbolView } from "./ui/AppSymbol";
import { PressScale } from "./ui/PressScale";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";

const COMPOSER_TOOLBAR_GAP = 8;
const COMPOSER_TOOLBAR_FADE_WIDTH = 18;
const COMPOSER_TOOLBAR_SCROLL_EPSILON = 4;
export function ComposerInlineControl(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityHint?: string;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
  readonly emphasized?: boolean;
  /** The control asks for a decision; it stays usable. */
  readonly tone?: "warning";
  readonly icon?: ComponentProps<typeof SymbolView>["name"];
  readonly renderIcon?: (size: number) => ReactNode;
  readonly label: string;
  readonly labelEllipsizeMode?: ComponentProps<typeof Text>["ellipsizeMode"];
  readonly suffix?: ReactNode;
  readonly suffixWidth?: number;
  /** Show only the icon and chevron; the label still names the control for accessibility. */
  readonly iconOnly?: boolean;
  readonly maxWidth?: ViewStyle["maxWidth"];
  readonly onPress?: () => void;
  readonly selected?: boolean;
  readonly static?: boolean;
  readonly chevronDirection?: "down" | "right";
  readonly showChevron?: boolean;
}) {
  const { scale, smallIconSize } = useAndroidControlSizing();
  const [pressed, setPressed] = useState(false);
  const iconSize = props.size === "large" ? 20 : smallIconSize;
  return (
    <View
      style={{
        maxWidth: props.maxWidth ?? 190,
        overflow: props.iconOnly === undefined ? undefined : "hidden",
      }}
    >
      <PressScale
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityHint={props.accessibilityHint}
        accessibilityRole={props.static ? undefined : "button"}
        accessibilityState={
          props.static ? undefined : { disabled: props.disabled, selected: props.selected }
        }
        className="min-h-12 justify-center"
        contentClassName={cn(
          "min-h-10 flex-row items-center gap-2 rounded-xl px-2",
          (pressed || props.selected) && "bg-subtle",
        )}
        disabled={props.disabled || props.static}
        onPress={props.onPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={{ opacity: props.disabled ? 0.45 : 1 }}
      >
        {props.renderIcon ? (
          // minWidth, not width: an account tab beside the logo makes the icon wider.
          <View
            className="shrink-0 items-center justify-center"
            style={{ minWidth: iconSize, height: iconSize }}
          >
            {props.renderIcon(iconSize)}
          </View>
        ) : props.icon ? (
          <SymbolView
            name={props.icon}
            size={iconSize}
            tintColorClassName={
              props.tone === "warning"
                ? "accent-warning-foreground"
                : props.emphasized || props.selected
                  ? "accent-icon"
                  : "accent-icon-muted"
            }
            type="monochrome"
          />
        ) : null}
        {props.iconOnly ? null : (
          <Text
            className={cn(
              "shrink",
              props.size === "large" ? "text-base font-t3-medium" : "text-sm font-t3-medium",
              props.tone === "warning"
                ? "text-warning-foreground"
                : props.emphasized || props.selected
                  ? "text-foreground"
                  : "text-foreground-muted",
            )}
            numberOfLines={1}
            ellipsizeMode={props.labelEllipsizeMode}
          >
            {props.label}
          </Text>
        )}
        {!props.iconOnly && props.suffix ? (
          <View
            className={cn("min-w-0", props.suffixWidth === undefined ? "shrink" : "shrink-0")}
            style={{ width: props.suffixWidth }}
          >
            {props.suffix}
          </View>
        ) : null}
        {props.showChevron === false ? null : (
          <SymbolView
            name={props.chevronDirection === "right" ? "chevron.right" : "chevron.down"}
            size={Math.round((props.size === "large" ? 12 : 10) * scale)}
            tintColorClassName={
              props.emphasized || props.selected ? "accent-icon" : "accent-icon-muted"
            }
            type="monochrome"
          />
        )}
      </PressScale>
    </View>
  );
}

export function ComposerToolbarRow(props: {
  readonly children: ReactNode;
  readonly paddingBottom?: number;
  readonly paddingHorizontal?: number;
  readonly paddingTop?: number;
  readonly style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      className="flex-row items-center gap-1.5"
      style={[
        {
          paddingBottom: props.paddingBottom ?? 8,
          paddingHorizontal: props.paddingHorizontal ?? 6,
          paddingTop: props.paddingTop ?? 8,
        },
        props.style,
      ]}
    >
      {props.children}
    </View>
  );
}

export function ComposerToolbarScroller(props: {
  readonly children: ReactNode;
  readonly align?: "start" | "end";
  readonly fadeOpaque?: string;
  readonly fadeTransparent?: string;
  readonly fadeSurface?: "card" | "sheet";
  readonly contentPaddingRight?: number;
}) {
  const metricsRef = useRef({
    contentWidth: 0,
    offsetX: 0,
    viewportWidth: 0,
    showLeftFade: false,
    showRightFade: false,
  });
  const [scrollEdges, setScrollEdges] = useState({
    showLeftFade: false,
    showRightFade: false,
  });

  const updateScrollEdges = useCallback(() => {
    const metrics = metricsRef.current;
    const maxOffset = Math.max(0, metrics.contentWidth - metrics.viewportWidth);
    const showLeftFade = metrics.offsetX > COMPOSER_TOOLBAR_SCROLL_EPSILON;
    const showRightFade = metrics.offsetX < maxOffset - COMPOSER_TOOLBAR_SCROLL_EPSILON;
    if (metrics.showLeftFade === showLeftFade && metrics.showRightFade === showRightFade) {
      return;
    }
    metrics.showLeftFade = showLeftFade;
    metrics.showRightFade = showRightFade;
    setScrollEdges({ showLeftFade, showRightFade });
  }, []);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const viewportWidth = event.nativeEvent.layout.width;
      if (metricsRef.current.viewportWidth === viewportWidth) return;
      metricsRef.current.viewportWidth = viewportWidth;
      updateScrollEdges();
    },
    [updateScrollEdges],
  );

  const handleContentSizeChange = useCallback(
    (contentWidth: number) => {
      if (metricsRef.current.contentWidth === contentWidth) return;
      metricsRef.current.contentWidth = contentWidth;
      updateScrollEdges();
    },
    [updateScrollEdges],
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetX = event.nativeEvent.contentOffset.x;
      if (Math.abs(metricsRef.current.offsetX - offsetX) < 1) return;
      metricsRef.current.offsetX = offsetX;
      updateScrollEdges();
    },
    [updateScrollEdges],
  );

  return (
    <View className="relative min-w-0 flex-1">
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        onContentSizeChange={handleContentSizeChange}
        onLayout={handleLayout}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          alignItems: "center",
          flexGrow: props.align === "end" ? 1 : undefined,
          justifyContent: props.align === "end" ? "flex-end" : undefined,
          gap: COMPOSER_TOOLBAR_GAP,
          paddingLeft: 0,
          paddingRight: props.contentPaddingRight ?? 1,
        }}
      >
        {props.children}
      </ScrollView>
      {scrollEdges.showLeftFade ? (
        <View
          className={cn(
            "absolute inset-y-0 left-0",
            props.fadeOpaque === undefined && "bg-linear-to-r to-transparent",
            props.fadeOpaque === undefined &&
              (props.fadeSurface === "sheet" ? "from-sheet" : "from-card"),
          )}
          pointerEvents="none"
          style={{
            width: COMPOSER_TOOLBAR_FADE_WIDTH,
            experimental_backgroundImage:
              props.fadeOpaque === undefined
                ? undefined
                : `linear-gradient(to right, ${props.fadeOpaque} 0%, ${props.fadeTransparent ?? "transparent"} 100%)`,
          }}
        />
      ) : null}
      {scrollEdges.showRightFade ? (
        <View
          className={cn(
            "absolute inset-y-0 right-0",
            props.fadeOpaque === undefined && "bg-linear-to-r from-transparent",
            props.fadeOpaque === undefined &&
              (props.fadeSurface === "sheet" ? "to-sheet" : "to-card"),
          )}
          pointerEvents="none"
          style={{
            width: COMPOSER_TOOLBAR_FADE_WIDTH,
            experimental_backgroundImage:
              props.fadeOpaque === undefined
                ? undefined
                : `linear-gradient(to right, ${props.fadeTransparent ?? "transparent"} 0%, ${props.fadeOpaque} 100%)`,
          }}
        />
      ) : null}
    </View>
  );
}

export function ComposerActionButton(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly icon: ComponentProps<typeof SymbolView>["name"];
  readonly onPress: () => void;
  readonly variant?: "primary" | "danger";
  // Menu injects onLongPress on Android and onTouchStart/onPress on iOS.
  readonly onLongPress?: PressableProps["onLongPress"];
  readonly onTouchStart?: PressableProps["onTouchStart"];
}) {
  const { scale, smallIconSize } = useAndroidControlSizing();
  const colors = useUniwindTheme();
  const { reduced } = useMobileMotion();
  const circleSize = Math.round((props.size === "large" ? 44 : 37) * scale);
  const tone = props.variant === "danger" ? "danger" : props.disabled ? "off" : "on";
  return (
    <PressScale
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-12 shrink-0 items-center justify-center"
      // The same 4dp on every side, so the circle sits concentric in the end of the pill.
      style={{ width: props.size === "large" ? 62 : circleSize + 8 }}
      disabled={props.disabled}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      onTouchStart={props.onTouchStart}
    >
      {/* One disc for every state. Its color and glyph change over the same moment. */}
      <Animated.View
        className="items-center justify-center rounded-full"
        style={{
          width: circleSize,
          height: circleSize,
          backgroundColor:
            colors[
              tone === "danger"
                ? "--color-danger"
                : tone === "off"
                  ? "--color-subtle"
                  : "--color-primary"
            ],
          transitionProperty: "backgroundColor",
          transitionDuration: reduced ? 0 : MOBILE_MOTION.swap,
          transitionTimingFunction: MOBILE_TRANSITION.move,
        }}
      >
        <MotionSwap
          value={`${typeof props.icon === "object" ? props.icon.android : props.icon}:${tone}`}
          blend
          className="items-center justify-center"
        >
          {() => (
            // Fade the icon as one layer: a translucent tint, or opacity on a Tabler icon (which
            // copies it onto every path), stacks where the SVG strokes overlap.
            <View
              className={tone === "off" ? "opacity-38" : undefined}
              needsOffscreenAlphaCompositing={tone === "off"}
            >
              <SymbolView
                name={props.icon}
                size={props.size === "large" ? Math.round(20 * scale) : smallIconSize}
                weight="semibold"
                tintColorClassName={
                  tone === "danger"
                    ? "accent-danger-foreground"
                    : tone === "off"
                      ? "accent-foreground"
                      : "accent-primary-foreground"
                }
                type="monochrome"
              />
            </View>
          )}
        </MotionSwap>
      </Animated.View>
    </PressScale>
  );
}

export function ComposerToolbarButton(props: {
  readonly icon?: ComponentProps<typeof SymbolView>["name"];
  readonly iconNode?: ReactNode;
  readonly label?: string;
  readonly accessibilityLabel?: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly maxWidth?: number;
  readonly minWidth?: number;
  readonly onPress?: () => void;
  readonly showChevron?: boolean;
  readonly textTransform?: "none" | "uppercase";
  readonly variant?: "default" | "primary" | "danger";
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const variant = props.variant ?? "default";
  const isCircle = !props.label && props.showChevron === false;
  const [pressed, setPressed] = useState(false);
  const iconTintClassName =
    variant === "primary"
      ? props.disabled
        ? "accent-icon-subtle"
        : "accent-primary-foreground"
      : variant === "danger"
        ? "accent-danger-foreground"
        : "accent-icon";

  return (
    <PressScale
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      accessibilityState={{ selected: props.active, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      className="min-h-12 max-w-[172px]"
      contentClassName={cn(
        "min-h-10 flex-row items-center justify-center rounded-full",
        isCircle ? "w-10" : "gap-2 px-3.5",
        variant === "primary"
          ? props.disabled
            ? "bg-subtle-strong"
            : "bg-primary"
          : variant === "danger"
            ? "bg-danger"
            : props.active || pressed
              ? "bg-subtle"
              : "bg-transparent",
        variant === "primary" && "shadow-md shadow-adaptive-black-a10-a20",
        props.className,
      )}
      style={() => [
        {
          maxWidth: props.maxWidth,
          minWidth:
            Platform.OS === "android" && props.minWidth !== undefined
              ? Math.max(48, props.minWidth)
              : props.minWidth,
          opacity: props.disabled ? 0.55 : 1,
        },
        props.style,
      ]}
    >
      {props.iconNode ? (
        <View className="h-4 w-4 items-center justify-center">{props.iconNode}</View>
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={16}
          tintColorClassName={iconTintClassName}
          type="monochrome"
        />
      ) : null}
      {props.label ? (
        <Text
          className={cn(
            "shrink text-center text-sm font-t3-medium",
            variant === "primary"
              ? props.disabled
                ? "text-foreground-muted"
                : "text-primary-foreground"
              : variant === "danger"
                ? "text-danger-foreground"
                : "text-foreground",
          )}
          ellipsizeMode="tail"
          numberOfLines={1}
          style={{ textTransform: props.textTransform ?? "none" }}
        >
          {props.label}
        </Text>
      ) : null}
      {props.showChevron === false ? null : (
        <SymbolView
          name="chevron.down"
          size={11}
          tintColorClassName={iconTintClassName}
          type="monochrome"
        />
      )}
    </PressScale>
  );
}
