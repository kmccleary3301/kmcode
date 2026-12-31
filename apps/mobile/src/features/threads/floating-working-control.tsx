import type { SubagentPillSegment } from "@t3tools/client-runtime/state/thread-subagents";
import { GlassContainer, GlassView } from "expo-glass-effect";
import { useGT, plural, part } from "gt-react-native";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import {
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  LayoutAnimationConfig,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { withUniwind } from "uniwind";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useListMotion } from "../../components/ui/ListMotion";
import {
  CONTROL_ENTERING,
  CONTROL_EXITING,
  FADE_IN,
  FADE_OUT,
  MotionSwap,
  useMobileMotion,
} from "../../components/ui/Motion";
import { MOBILE_EASING } from "../../lib/easing";
import { ControlPill } from "../../components/ui/ControlPill";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { BrowserPreviewButton } from "../browser/browser-preview-button";
import { DevicePreviewButton } from "../devices/device-preview-button";
import type { FloatingStatusAction, FloatingWorkingStatus } from "./floating-working-status";

const CONTROL_HEIGHT = 48;
const CONTROL_GAP = 10;
const COMPOSER_CAPSULE_INSET = 6;
const GLASS_MERGE_SPACING = 12;
const SCROLL_BUTTON_WIDTH = 48;
const CONTROL_ROW_GAP = 16;
const CONTROL_SEPARATION = (CONTROL_ROW_GAP + SCROLL_BUTTON_WIDTH) / 2;
// Expo reapplies glass after layout or reattachment, restoring material UIKit can lose behind visible labels.
const UniwindGlassView = withUniwind(GlassView, {
  style: { fromClassName: "className" },
});
const UniwindGlassContainer = withUniwind(GlassContainer, {
  style: { fromClassName: "className" },
});
const AnimatedGlassView = Animated.createAnimatedComponent(UniwindGlassView);

// Segment widths feed back into labelWidth; ignore sub-point changes to avoid rounding-driven ellipsis loops.
function settleWidth(next: number) {
  return (current: number) => (Math.abs(current - next) < 1 ? current : next);
}

const CONTROL_OVERLAY_OFFSET = CONTROL_HEIGHT + CONTROL_GAP - COMPOSER_CAPSULE_INSET;
export const FLOATING_WORKING_CONTROL_COVERAGE = CONTROL_OVERLAY_OFFSET + CONTROL_GAP;

type FloatingWorkingControlProps = {
  readonly minimal?: boolean;
  readonly colorScheme: "light" | "dark";
  readonly status: FloatingWorkingStatus | null;
  readonly extensionStatus?: { readonly label: string; readonly onPress: () => void } | null;
  readonly devicePreview: { readonly count: number; readonly onPress: () => void } | null;
  readonly browserPreview: { readonly count: number; readonly onPress: () => void } | null;
  readonly showScrollToEnd: boolean;
  readonly onScrollToEnd: () => void;
  readonly agents: (SubagentPillSegment & { readonly alerts?: string }) | null;
  readonly onOpenAgents: () => void;
  readonly queuedCount: number;
  /** A message on its way into the queue. Its text travels from the composer into the button. */

  readonly onOpenQueue: () => void;
  readonly lift?: SharedValue<number>;
};

export function FloatingWorkingControl(props: FloatingWorkingControlProps) {
  return (
    <LayoutAnimationConfig skipEntering>
      <WorkingControl {...props} />
    </LayoutAnimationConfig>
  );
}

function AgentLabel({ agents }: { agents: NonNullable<FloatingWorkingControlProps["agents"]> }) {
  const prefix = agents.alerts || agents.label;
  const suffix = agents.label.slice(prefix.length);
  const text = (label: string) => (
    <Text className="font-t3-medium text-xs tabular-nums" numberOfLines={1}>
      {label}
    </Text>
  );
  return (
    <View className="min-w-0 shrink flex-row items-center">
      <MotionSwap value={prefix} className="shrink">
        {text}
      </MotionSwap>
      <MotionSwap value={suffix} className="shrink">
        {text}
      </MotionSwap>
    </View>
  );
}

function WorkingControl(props: FloatingWorkingControlProps) {
  const gt = useGT();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const minimal = props.minimal;
  const { reduced, enter, exit } = useMobileMotion();
  const [overlayWidth, setOverlayWidth] = useState(windowWidth);
  const [queueWidth, setQueueWidth] = useState(0);
  const [actionWidth, setActionWidth] = useState(0);
  const [extensionWidth, setExtensionWidth] = useState(0);
  const extensionStatus = props.extensionStatus ?? null;
  const extensionOnly = props.status?.kind === "extension";
  const useGlass = NATIVE_LIQUID_GLASS_SUPPORTED && !extensionOnly;
  const actions: ReadonlyArray<FloatingStatusAction> =
    props.status?.kind === "goal"
      ? props.status.actions
      : props.status?.kind === "stop" && props.status.action !== null
        ? [props.status.action]
        : [];
  const [agentsWidth, setAgentsWidth] = useState(0);
  const hasQueue = props.queuedCount > 0;
  const hasPreview = props.devicePreview !== null || props.browserPreview !== null;
  const [previewWidth, setPreviewWidth] = useState(0);
  const agents = props.agents;
  const hasAgents = agents !== null;
  // Only reserve the scroll button's slot while it is visible; otherwise match the composer's side inset.
  const reservedWidth = props.showScrollToEnd ? SCROLL_BUTTON_WIDTH + CONTROL_ROW_GAP + 24 : 24;
  const availableLabelWidth = Math.max(
    0,
    Math.min(overlayWidth, windowWidth) -
      reservedWidth -
      (actions.length > 0 ? actionWidth : 0) -
      (hasQueue ? queueWidth : 0) -
      (hasAgents ? agentsWidth : 0) -
      (hasPreview ? previewWidth : 0),
  );
  const labelWidth = Math.max(
    minimal ? 100 : 0,
    availableLabelWidth - (extensionStatus === null ? 0 : extensionWidth),
  );
  const separationProgress = useSharedValue(props.showScrollToEnd ? 1 : 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates the Reanimated separation value when scroll-to-end visibility changes
  useEffect(() => {
    separationProgress.set(
      withTiming(props.showScrollToEnd ? 1 : 0, {
        duration: props.showScrollToEnd ? enter : exit,
        easing: MOBILE_EASING.enter,
        reduceMotion: ReduceMotion.Never,
      }),
    );
  }, [props.showScrollToEnd, separationProgress, enter, exit]);

  const lift = props.lift;
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -(lift?.value ?? 0) }],
  }));
  const arrowTransformStyle = useAnimatedStyle(() => ({
    transform: reduced
      ? []
      : [{ translateX: -CONTROL_SEPARATION * (1 - separationProgress.value) }],
  }));
  const arrowContentStyle = useAnimatedStyle(() => ({
    opacity: separationProgress.value,
    transform: reduced ? [] : [{ scale: 0.8 + 0.2 * separationProgress.value }],
  }));

  const combinedArrowStyle = useAnimatedStyle(() => ({
    opacity: separationProgress.get(),
    transform: reduced
      ? []
      : [
          { translateX: -CONTROL_SEPARATION * (1 - separationProgress.get()) },
          { scale: 0.8 + 0.2 * separationProgress.get() },
        ],
  }));

  // Animate an in-flow sizer for native glass layout. Measure labels at fixed width to avoid repeated animation retargeting.
  const capsuleWidth = useSharedValue<number | null>(null);
  const measuredWidthRef = useRef<number | null>(null);
  const handleLabelLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width === measuredWidthRef.current) {
      return;
    }
    const first = measuredWidthRef.current === null;
    measuredWidthRef.current = width;
    capsuleWidth.set(
      first || reduced
        ? width
        : withTiming(width, { duration: enter, easing: MOBILE_EASING.enter }),
    );
  };
  const hasStatus = props.status !== null;
  const hasCapsule = hasStatus || hasQueue || hasAgents || hasPreview;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the Reanimated capsule width value and measured width when the status goes away
  useEffect(() => {
    if (!hasStatus) {
      measuredWidthRef.current = null;
      capsuleWidth.set(null);
    }
  }, [capsuleWidth, hasStatus]);
  const showScrollToEnd = props.showScrollToEnd;
  const capsuleStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX:
          CONTROL_SEPARATION * (reduced ? Number(!showScrollToEnd) : 1 - separationProgress.value),
      },
    ],
  }));
  const capsuleSizerStyle = useAnimatedStyle(() => ({
    width: capsuleWidth.value ?? 0,
  }));

  // It is measured twice before its label has a width. That must not slide it in from the side.
  const capsuleLayout = useListMotion({ hasRows: hasCapsule, resizes: true });

  // Pressing "Scroll to end" hides it, so it must act on release, not press-in: React Native's
  // responder stays on a view removed mid-touch, and the next tap (often Send) is lost.
  // The minimal row stays, for its controls to leave by themselves.
  if (!minimal && !hasCapsule && !props.showScrollToEnd) {
    return null;
  }

  const previewCompact =
    hasStatus ||
    hasAgents ||
    hasQueue ||
    (props.devicePreview !== null && props.browserPreview !== null);
  const statusInteractive =
    props.status?.kind === "connection" ||
    props.status?.kind === "extension" ||
    props.status?.kind === "child-input" ||
    props.status?.kind === "goal";
  const capsuleInteractive =
    statusInteractive ||
    extensionStatus !== null ||
    actions.length > 0 ||
    hasQueue ||
    hasAgents ||
    hasPreview;
  const statusContent =
    props.status !== null ? (
      <View
        pointerEvents={statusInteractive ? "box-none" : "none"}
        className="h-12 items-center justify-center overflow-hidden"
      >
        <Animated.View className="h-12" style={capsuleSizerStyle} />
        <View
          pointerEvents={statusInteractive ? "box-none" : "none"}
          className="absolute h-12 items-center justify-center"
          style={{ width: labelWidth }}
        >
          {/* The first label comes with its capsule; only a later one fades in. */}
          <LayoutAnimationConfig skipEntering>
            <FloatingStatusLabel
              key={
                props.status.kind === "extension"
                  ? props.status.kind
                  : `${props.status.kind}:${props.status.label}`
              }
              status={props.status}
              onLayout={handleLabelLayout}
            />
          </LayoutAnimationConfig>
        </View>
      </View>
    ) : null;

  const capsuleContent = (
    <View className="flex-row items-center">
      {statusContent}
      {extensionStatus !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={extensionStatus.label}
          accessibilityHint={gt`Shows the full Pi status`}
          onPress={extensionStatus.onPress}
          onLayout={(event) => setExtensionWidth(settleWidth(event.nativeEvent.layout.width))}
          style={{ maxWidth: availableLabelWidth * 0.5 }}
          className="h-12 flex-row items-center px-3 active:opacity-70"
        >
          {hasStatus ? <View className="absolute left-0 h-4 w-px bg-border" /> : null}
          <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
            {extensionStatus.label}
          </Text>
        </Pressable>
      ) : null}
      {actions.length > 0 ? (
        <View
          onLayout={(event) => setActionWidth(settleWidth(event.nativeEvent.layout.width))}
          className="h-12 flex-row items-center"
        >
          {actions.map((action) => (
            <Fragment key={action.label}>
              <View className="h-4 w-px bg-border" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={action.accessibilityLabel}
                accessibilityState={{ disabled: action.disabled }}
                disabled={action.disabled}
                onPress={action.onPress}
                className={`h-12 items-center justify-center px-3 active:opacity-70 ${action.disabled ? "opacity-50" : ""}`}
              >
                <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                  {action.label}
                </Text>
              </Pressable>
            </Fragment>
          ))}
        </View>
      ) : null}
      {hasPreview ? (
        <View
          className="h-12 flex-row items-center"
          onLayout={(event) => setPreviewWidth(settleWidth(event.nativeEvent.layout.width))}
        >
          {hasStatus ? <View className="h-4 w-px bg-border" /> : null}
          {props.devicePreview !== null ? (
            <DevicePreviewButton {...props.devicePreview} compact={previewCompact} />
          ) : null}
          {props.browserPreview !== null ? (
            <BrowserPreviewButton {...props.browserPreview} compact={previewCompact} />
          ) : null}
        </View>
      ) : null}
      {agents !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open agents, ${{ agents: agents.accessibilityLabel }}`}
          accessibilityHint={gt`Opens this turn's subagents`}
          onPress={props.onOpenAgents}
          style={
            minimal
              ? {
                  minHeight: 44,
                  maxWidth: Math.max(140, overlayWidth - (props.showScrollToEnd ? 80 : 32)),
                }
              : undefined
          }
          onLayout={(event) => setAgentsWidth(settleWidth(event.nativeEvent.layout.width))}
          className="h-12 flex-row items-center gap-1.5 px-3 active:opacity-70"
        >
          {hasStatus || hasPreview ? <View className="absolute left-0 h-4 w-px bg-border" /> : null}
          <SymbolView
            name="person.2"
            size={minimal ? 15 : 13}
            tintColorClassName="accent-foreground"
          />
          <AgentLabel agents={agents} />
        </Pressable>
      ) : null}
      {hasQueue ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${plural(
            { count: props.queuedCount },
            {
              one: part`Open queue, ${{ count: props.queuedCount }} message`,
              other: part`Open queue, ${{ count: props.queuedCount }} messages`,
            },
          )}`}
          accessibilityHint={gt`Opens queued messages to send now, edit, or remove`}
          onPress={props.onOpenQueue}
          onLayout={(event) => setQueueWidth(settleWidth(event.nativeEvent.layout.width))}
          style={{
            minHeight: minimal ? 44 : undefined,
            maxWidth: Math.min(overlayWidth, windowWidth) * 0.45,
          }}
          className="h-12 flex-row items-center gap-2 px-3 active:opacity-70"
        >
          {hasStatus || hasPreview || hasAgents ? (
            <View className="absolute left-0 h-4 w-px bg-border" />
          ) : null}
          <SymbolView name="list.number" size={13} tintColorClassName="accent-foreground" />
          <MotionSwap
            blend
            value={gt`${plural(
              { count: props.queuedCount },
              {
                other: part`${{ count: props.queuedCount }} queued`,
              },
            )}`}
            style={{ flexShrink: 1 }}
          >
            {(label) => (
              <Text
                className="font-t3-medium text-xs tabular-nums"
                numberOfLines={1}
                ellipsizeMode="clip"
              >
                {label}
              </Text>
            )}
          </MotionSwap>
        </Pressable>
      ) : null}
    </View>
  );

  if (minimal) {
    // Only the capsule and jump disc have a backing.
    return (
      <Animated.View
        pointerEvents="box-none"
        className="absolute inset-x-0 z-20"
        style={[{ top: -48, height: 48 }, liftStyle]}
        onLayout={(e) => setOverlayWidth(e.nativeEvent.layout.width)}
      >
        {/* A message sent out of the queue below lets this down with the messages left there. */}
        <View
          nativeID="status-strip"
          pointerEvents="box-none"
          className="flex-1 flex-row items-center justify-center gap-1 px-3"
        >
          {hasCapsule ? (
            <Animated.View
              entering={FADE_IN}
              exiting={FADE_OUT}
              layout={capsuleLayout}
              className="h-[48px] min-w-0 shrink justify-center"
            >
              {/* A view keeps its parent's final width, so the ground and the clip each grow too. */}
              <Animated.View
                layout={capsuleLayout}
                pointerEvents="none"
                className="absolute inset-x-0 rounded-full border border-raised-border bg-raised"
                style={{ height: Math.min(48, Math.max(34, Math.ceil(20 * fontScale) + 10)) }}
              />
              <Animated.View layout={capsuleLayout} className="overflow-hidden rounded-full">
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  bounces={false}
                  // It takes its next width at once. The capsule around it clips what leaves.
                  style={{ overflow: "visible" }}
                  contentContainerStyle={{ alignItems: "center" }}
                >
                  {capsuleContent}
                </ScrollView>
              </Animated.View>
            </Animated.View>
          ) : null}
          {props.showScrollToEnd ? (
            <Animated.View
              entering={reduced ? FADE_IN : CONTROL_ENTERING}
              exiting={reduced ? FADE_OUT : CONTROL_EXITING}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Scroll to end`}
                onPress={props.onScrollToEnd}
                className="size-[44px] items-center justify-center active:opacity-70"
              >
                {/* The list leaves this disc out of the picture of a page it sends away. */}
                <View
                  nativeID="scroll-to-end"
                  className="size-[34px] items-center justify-center rounded-full border border-raised-border bg-raised"
                >
                  <SymbolView
                    name="chevron.down"
                    size={15}
                    tintColorClassName="accent-foreground-secondary"
                  />
                </View>
              </Pressable>
            </Animated.View>
          ) : null}
        </View>
      </Animated.View>
    );
  }
  return (
    <Animated.View
      pointerEvents="box-none"
      className="absolute left-0 right-0 z-20 items-center"
      style={[{ top: -CONTROL_OVERLAY_OFFSET }, liftStyle]}
      onLayout={(event) => setOverlayWidth(event.nativeEvent.layout.width)}
      entering={useGlass || extensionOnly ? undefined : FADE_IN}
      exiting={useGlass || extensionOnly ? undefined : FADE_OUT}
    >
      {hasCapsule && useGlass ? (
        <UniwindGlassContainer
          spacing={GLASS_MERGE_SPACING}
          pointerEvents="box-none"
          className="flex-row items-center gap-4"
        >
          {/* No overflow-hidden on interactive GlassView: clipsToBounds clips UIKit's interactive glass highlight inside the expanding rim. */}
          <AnimatedGlassView
            colorScheme={props.colorScheme}
            glassEffectStyle="regular"
            isInteractive={capsuleInteractive}
            pointerEvents={capsuleInteractive ? "box-none" : "none"}
            className="h-11 items-center justify-center rounded-full"
            style={capsuleStyle}
          >
            {capsuleContent}
          </AnimatedGlassView>

          <AnimatedGlassView
            colorScheme={props.colorScheme}
            glassEffectStyle={{
              style: props.showScrollToEnd ? "regular" : "none",
              animate: !reduced,
            }}
            isInteractive
            pointerEvents={props.showScrollToEnd ? "auto" : "none"}
            accessibilityElementsHidden={!props.showScrollToEnd}
            importantForAccessibility={props.showScrollToEnd ? "auto" : "no-hide-descendants"}
            className="h-12 w-12 items-center justify-center rounded-full"
            style={arrowTransformStyle}
          >
            <Animated.View style={arrowContentStyle}>
              <ScrollToEndButton disabled={!props.showScrollToEnd} onPress={props.onScrollToEnd} />
            </Animated.View>
          </AnimatedGlassView>
        </UniwindGlassContainer>
      ) : hasCapsule ? (
        <View pointerEvents="box-none" className="flex-row items-center gap-4">
          <Animated.View
            pointerEvents={capsuleInteractive ? "box-none" : "none"}
            className="h-12 items-center justify-center rounded-full border border-raised-border bg-raised shadow-lg shadow-adaptive-black-a10-a20"
            style={capsuleStyle}
          >
            {capsuleContent}
          </Animated.View>

          <Animated.View
            pointerEvents={props.showScrollToEnd ? "auto" : "none"}
            accessibilityElementsHidden={!props.showScrollToEnd}
            importantForAccessibility={props.showScrollToEnd ? "auto" : "no-hide-descendants"}
            style={combinedArrowStyle}
          >
            <ControlPill
              accessibilityLabel={gt`Scroll to end`}
              className="h-12 w-12 rounded-full border border-raised-border bg-raised shadow-lg shadow-adaptive-black-a10-a20"
              disabled={!props.showScrollToEnd}
              icon={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
              onPress={props.onScrollToEnd}
            />
          </Animated.View>
        </View>
      ) : NATIVE_LIQUID_GLASS_SUPPORTED ? (
        <UniwindGlassView
          colorScheme={props.colorScheme}
          glassEffectStyle="regular"
          isInteractive
          className="h-12 w-12 items-center justify-center rounded-full"
        >
          <ScrollToEndButton onPress={props.onScrollToEnd} />
        </UniwindGlassView>
      ) : (
        <ControlPill
          accessibilityLabel={gt`Scroll to end`}
          // On its own it sits over the text being read, so it stays small.
          className="mt-2 h-10 w-10 rounded-full border border-raised-border bg-raised shadow-lg shadow-adaptive-black-a10-a20 android:h-10 android:w-10"
          hitSlop={8}
          icon={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
          onPress={props.onScrollToEnd}
        />
      )}
    </Animated.View>
  );
}

function FloatingStatusLabel(props: {
  readonly status: FloatingWorkingStatus;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}) {
  const gt = useGT();
  if (props.status.kind === "extension") {
    return (
      <StatusLabelRow
        accessibilityLabel={props.status.label}
        accessibilityRole="button"
        onPress={props.status.onPress}
        onLayout={props.onLayout}
        className="gap-1.5"
        animated={false}
      >
        <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {props.status.label}
        </Text>
        <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground" />
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "child-input") {
    return (
      <StatusLabelRow
        key="child-input"
        accessibilityLabel={props.status.accessibilityLabel}
        accessibilityRole="button"
        className="gap-2"
        onLayout={props.onLayout}
        onPress={props.status.onPress}
      >
        <SymbolView name="text.bubble" size={13} tintColorClassName="accent-foreground" />
        <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {props.status.label}
        </Text>
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "connection") {
    return (
      <StatusLabelRow
        key="connection"
        accessibilityLabel={props.status.label}
        accessibilityRole="button"
        className="gap-2"
        onLayout={props.onLayout}
        onPress={props.status.onPress}
      >
        <View className="h-2 w-2 rounded-full bg-danger-foreground" />
        <Text
          className="max-w-[260px] shrink font-t3-medium text-xs text-foreground"
          numberOfLines={1}
        >
          {props.status.label}
        </Text>
      </StatusLabelRow>
    );
  }
  if (props.status.kind === "stop") {
    return (
      <StatusLabelRow
        key="stop"
        accessibilityLabel={props.status.label}
        className="gap-2"
        onLayout={props.onLayout}
      >
        {props.status.unresponsive ? (
          <SymbolView
            name="exclamationmark.triangle"
            size={13}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
          />
        ) : (
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        )}
        <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {props.status.label}
        </Text>
      </StatusLabelRow>
    );
  }
  const inlineObjective = props.status.objective.replace(/\s+/gu, " ").trim();
  return (
    <StatusLabelRow
      key="goal"
      accessibilityLabel={props.status.accessibilityLabel}
      accessibilityHint={gt`Shows the goal objective and usage`}
      accessibilityRole="button"
      className="gap-2"
      onLayout={props.onLayout}
      onPress={props.status.onPress}
    >
      <SymbolView
        name="target"
        size={13}
        tintColorClassName="accent-foreground"
        type="monochrome"
      />
      <Text
        className="shrink font-t3-medium text-xs text-foreground tabular-nums"
        numberOfLines={1}
      >
        {props.status.label}
        {props.status.usage !== null ? (
          <Text className="font-t3-medium text-xs text-foreground-muted">
            {` · ${props.status.usage}`}
          </Text>
        ) : null}
        {inlineObjective.length > 0 ? (
          <Text className="font-t3-regular text-xs text-foreground-muted">
            {` · ${inlineObjective}`}
          </Text>
        ) : null}
      </Text>
    </StatusLabelRow>
  );
}

function StatusLabelRow(props: {
  readonly animated?: boolean;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly accessibilityRole?: "button";
  readonly className?: string;
  readonly children: ReactNode;
  readonly onLayout: (event: LayoutChangeEvent) => void;
  readonly onPress?: () => void;
}) {
  const rowClassName = `h-12 flex-row items-center px-4 ${props.className ?? ""}`;
  return (
    <Animated.View
      className="absolute max-w-full"
      entering={props.animated === false ? undefined : FADE_IN}
      exiting={props.animated === false ? undefined : FADE_OUT}
      onLayout={props.onLayout}
    >
      {props.onPress ? (
        <Pressable
          accessibilityLabel={props.accessibilityLabel}
          accessibilityHint={props.accessibilityHint}
          accessibilityRole={props.accessibilityRole}
          className={`${rowClassName} active:opacity-70`}
          onPress={props.onPress}
        >
          {props.children}
        </Pressable>
      ) : (
        <View accessible accessibilityLabel={props.accessibilityLabel} className={rowClassName}>
          {props.children}
        </View>
      )}
    </Animated.View>
  );
}

function ScrollToEndButton(props: { readonly disabled?: boolean; readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <ControlPill
      accessibilityLabel={gt`Scroll to end`}
      className="h-12 w-12 rounded-full bg-raised"
      disabled={props.disabled}
      icon={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
      onPress={props.onPress}
    />
  );
}
