import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useMobileMotion } from "../../components/ui/Motion";
import { MOBILE_EASING, MOBILE_SPRING, MOBILE_TRANSITION } from "../../lib/easing";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { useStableCallback } from "../../lib/useStableCallback";
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type ViewInstance } from "react-native";
import { InkPressable, RowPressable } from "../../components/ui/RowPressable";
import { THREAD_WORK_ROW_MIN_HEIGHT, type deriveThreadWorkLogSizing } from "../../lib/layout";

export function WorkLogBlock({
  children,
  layout = "standalone",
  continues = false,
}: {
  children: ReactNode;
  layout?: "standalone" | "group-header";
  continues?: boolean | undefined;
}) {
  return (
    <View className={continues || layout === "group-header" ? "-mx-1 px-1" : "-mx-1 mb-1 px-1"}>
      {children}
    </View>
  );
}

/** What a line opened hangs from a rail under its icon, so it reads as part of that line. */
export function StepRail({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  if (!enabled) return children;
  return (
    <View className="border-border" style={styles.stepRail}>
      {children}
    </View>
  );
}

const RAIL_ICON_CLEARANCE = 13;

/** Joins a row's icon to its neighbours'. It stops short of the icon, so the glyph stays clean. */
export function WorkLogRail(props: {
  readonly rowHeight: number;
  readonly above: boolean;
  readonly below: boolean;
}) {
  const center = props.rowHeight / 2;
  return (
    <>
      {props.above ? (
        <View
          pointerEvents="none"
          className="absolute top-0 bg-separator"
          style={[styles.rail, { height: center - RAIL_ICON_CLEARANCE }]}
        />
      ) : null}
      {props.below ? (
        <View
          pointerEvents="none"
          className="absolute bottom-0 bg-separator"
          style={[styles.rail, { top: center + RAIL_ICON_CLEARANCE }]}
        />
      ) : null}
    </>
  );
}

export function WorkLogIconSlot({ children, minimal }: { children: ReactNode; minimal?: boolean }) {
  if (minimal)
    return (
      <View className="h-[20px] w-[16px] shrink-0 items-center justify-center">{children}</View>
    );
  return <View className="relative h-6 w-6 shrink-0 items-center justify-center">{children}</View>;
}

export function WorkLogPressable({
  children,
  rowSizing,
  density = "balanced",
  trailing,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children" | "className" | "style" | "hitSlop"> & {
  children: ReactNode;
  rowSizing?: ReturnType<typeof deriveThreadWorkLogSizing>;
  density?: "compact" | "balanced" | "generous";
  trailing?: ReactNode;
}) {
  const minHeight = rowSizing?.estimatedRowHeight ?? THREAD_WORK_ROW_MIN_HEIGHT;
  const pressable = rowSizing?.minimal ? (
    <InkPressable
      {...props}
      contentClassName="flex-row items-center gap-[8px]"
      contentStyle={{ minHeight }}
    >
      {children}
    </InkPressable>
  ) : (
    <RowPressable
      {...props}
      hitSlop={8}
      interactionClassName="bg-subtle"
      className="rounded-lg px-0.5 py-0"
    >
      <View
        className={cn(
          "flex-row items-center",
          density === "compact" ? "gap-1" : density === "generous" ? "gap-2" : "gap-1.5",
        )}
        style={{ minHeight }}
      >
        {children}
      </View>
    </RowPressable>
  );
  return trailing ? (
    <View className="flex-row items-center gap-2">
      <View className="min-w-0 flex-1">{pressable}</View>
      {trailing}
    </View>
  ) : (
    pressable
  );
}

export function WorkLogLabel({
  children,
  tone = "default",
  wrap = false,
  fill = true,
}: {
  children: ReactNode;
  tone?: "default" | "danger" | "warning";
  wrap?: boolean;
  fill?: boolean;
}) {
  return (
    <Text
      selectable={false}
      numberOfLines={wrap ? 0 : 1}
      ellipsizeMode="tail"
      className={cn(
        "min-w-0 text-sm text-foreground-muted",
        fill && "flex-1",
        tone === "danger" && "font-t3-medium text-danger-foreground",
        tone === "warning" && "font-t3-medium text-warning-foreground",
      )}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  // The icon slot is 24 wide inside 2 of row padding.
  rail: { left: 13.5, width: 1 },
  // Under the middle of a 16 wide icon. What it holds starts where the words of the line do.
  stepRail: { marginStart: 7.5, borderStartWidth: 1, paddingStart: 15.5 },
  // Yoga leaves scroll contents unconstrained along the vertical axis, even at height zero.
  clip: { overflow: "scroll" },
  body: { flexShrink: 0 },
});

export const FOLD_OPEN_MS = 480;
export const FOLD_CLOSE_MS = 360;
// The clip has cut a line off at its edge until about then, which only shows if the line does.
const INK_WAIT_MS = 80;
const INK_IN_MS = 240;
const INK_OUT_MS = 130;

export function TranscriptCaret({
  expanded,
  right = false,
}: {
  expanded: boolean;
  right?: boolean;
}) {
  const { reduced } = useMobileMotion();
  return (
    <Animated.View
      aria-hidden
      pointerEvents="none"
      style={{
        transform: [{ rotate: expanded ? (right ? "90deg" : "180deg") : "0deg" }],
        transitionProperty: "transform",
        transitionDuration: reduced ? 0 : expanded ? FOLD_OPEN_MS : FOLD_CLOSE_MS,
        transitionTimingFunction: MOBILE_TRANSITION.settle,
      }}
    >
      <SymbolView
        name={right ? "chevron.right" : "chevron.down"}
        size={14}
        tintColorClassName="accent-foreground-muted"
      />
    </Animated.View>
  );
}

// The inner view lays out at its final width. Reversing a transition keeps both
// the current clip and ink, including while the initial layout is pending.
export function TranscriptBody({
  enabled = true,
  ...props
}: {
  open: boolean;
  children: ReactNode;
  enabled?: boolean;
  /** Its place among the bodies that came just now. One that was there before opens at once. */
  arrives?: number | undefined;
}) {
  if (!enabled) return props.open ? props.children : null;
  return <MeasuredBody {...props} />;
}

function MeasuredBody({
  open,
  arrives,
  children,
}: {
  open: boolean;
  arrives?: number | undefined;
  children: ReactNode;
}) {
  const { reduced } = useMobileMotion();
  const [restored, setRestored] = useState(open && arrives === undefined);
  const [delay] = useState(arrives === undefined ? 0 : arrives * MOBILE_MOTION.stagger);
  const [content, setContent] = useState(open ? children : null);
  if (!open && restored) setRestored(false);
  if (open && content !== children) setContent(() => children);
  if (reduced && !open && content != null) setContent(null);
  if (reduced) return open ? children : null;
  if (!open && content == null) return null;
  return (
    <BodyClip open={open} restored={restored} delay={delay} release={() => setContent(null)}>
      {open ? children : content}
    </BodyClip>
  );
}

function BodyClip({
  open,
  restored,
  delay,
  release,
  children,
}: {
  open: boolean;
  restored: boolean;
  delay: number;
  release: () => void;
  children: ReactNode;
}) {
  const body = useRef<ViewInstance>(null);
  const progress = useSharedValue(restored ? 1 : 0);
  const ink = useSharedValue(restored ? 1 : 0);
  const height = useSharedValue(0);
  const wait = useRef(delay);
  const finish = useStableCallback(() => {
    if (!open) release();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read Yoga's unconstrained body before paint, then retarget from the displayed clip on the UI thread.
  useLayoutEffect(() => {
    const measured = body.current?.getBoundingClientRect().height;
    if (measured) height.set(measured);
    const first = wait.current;
    wait.current = 0;
    const move = withSpring(
      open ? 1 : 0,
      open ? MOBILE_SPRING.open : MOBILE_SPRING.close,
      (done) => {
        if (done && !open) scheduleOnRN(finish);
      },
    );
    progress.set(first > 0 ? withDelay(first, move) : move);
    cancelAnimation(ink);
    ink.set(
      open
        ? withDelay(
            first + INK_WAIT_MS,
            withTiming(1, { duration: INK_IN_MS, easing: MOBILE_EASING.appear }),
          )
        : withTiming(0, { duration: INK_OUT_MS, easing: MOBILE_EASING.arrive }),
    );
  }, [open, progress, ink, height, finish]);
  const clip = useAnimatedStyle(() => ({
    height: progress.get() === 1 ? "auto" : progress.get() * height.get(),
    opacity: ink.get(),
  }));
  return (
    <Animated.View
      collapsable={false}
      nativeID="fold-body"
      pointerEvents={open ? "auto" : "none"}
      aria-hidden={!open}
      style={[styles.clip, clip]}
    >
      <View
        collapsable={false}
        ref={body}
        style={styles.body}
        onLayout={(event) => {
          const next = event.nativeEvent.layout.height;
          if (next > 0) height.set(next);
        }}
      >
        {children}
      </View>
    </Animated.View>
  );
}
