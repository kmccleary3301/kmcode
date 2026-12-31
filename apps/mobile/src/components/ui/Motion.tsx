import { keyboardPageChange } from "../../features/layout/workspace/page-input";
import { PAGE_FADE } from "../../features/layout/workspace/page-transitions";
import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, type ViewInstance, type ViewProps } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type ExitAnimationsValues,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { useMobilePresentation } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { useReduceMotionEnabled } from "../../lib/appState";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING, MOBILE_TRANSITION } from "../../lib/easing";

const SWAP_LEAVE = 120;
const SWAP_WAIT = 40;

export function useMobileMotion() {
  const { duration } = useMobilePresentation();
  const reduced = useReduceMotionEnabled() || duration === 0;
  return {
    reduced,
    enter: reduced ? MOBILE_MOTION.adjust : duration,
    exit: reduced
      ? MOBILE_MOTION.press
      : duration === MOBILE_MOTION.enter
        ? MOBILE_MOTION.exit
        : MOBILE_MOTION.adjust,
  };
}

export const LEVEL_TIMING = {
  duration: MOBILE_MOTION.press,
  easing: MOBILE_EASING.enter,
  reduceMotion: ReduceMotion.Never,
} as const;

// Stationary feedback is safe when the system disables movement.
export const SHORT_FADE_IN = FadeIn.duration(MOBILE_MOTION.adjust)
  .easing(MOBILE_EASING.arrive)
  .reduceMotion(ReduceMotion.Never);
export const FADE_IN = FadeIn.duration(MOBILE_MOTION.enter)
  .easing(MOBILE_EASING.appear)
  .reduceMotion(ReduceMotion.Never);
// Details inside a transcript row: the rows below start moving two frames later.
export const DETAIL_IN = FadeIn.duration(MOBILE_MOTION.enter)
  .delay(MOBILE_MOTION.stagger)
  .easing(MOBILE_EASING.appear)
  .reduceMotion(ReduceMotion.Never);
// A wait that ends before this shows no spinner at all, instead of a flash of one.
export const WAIT_IN = FadeIn.duration(MOBILE_MOTION.swap)
  .delay(150)
  .easing(MOBILE_EASING.appear)
  .reduceMotion(ReduceMotion.Never);
export const FADE_OUT = FadeOut.duration(MOBILE_MOTION.exit)
  .easing(MOBILE_EASING.arrive)
  .reduceMotion(ReduceMotion.Never);
// A bar that gives way to another in the same place. The new one gets two frames to lay itself out
// underneath, then its title shows through.
export const BAR_OUT = FadeOut.duration(MOBILE_MOTION.adjust)
  .delay(40)
  .easing(MOBILE_EASING.arrive)
  .reduceMotion(ReduceMotion.Never);

/** The title and the actions of the new bar, once those of the last one are all but gone. */
export const BAR_IN = FadeIn.duration(MOBILE_MOTION.swap)
  .delay(80)
  .easing(MOBILE_EASING.enter)
  .reduceMotion(ReduceMotion.Never);

/** A round control over the page: it comes up in place, and goes a little faster. */
export const CONTROL_ENTERING = () => {
  "worklet";
  const timing = {
    duration: MOBILE_MOTION.enter,
    easing: MOBILE_EASING.enter,
    reduceMotion: ReduceMotion.Never,
  };
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.8 }] },
    animations: {
      opacity: withTiming(1, timing),
      transform: [{ scale: withTiming(1, timing) }],
    },
  };
};
export const CONTROL_EXITING = () => {
  "worklet";
  const timing = {
    duration: MOBILE_MOTION.exit,
    easing: MOBILE_EASING.arrive,
    reduceMotion: ReduceMotion.Never,
  };
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, timing),
      transform: [{ scale: withTiming(0.8, timing) }],
    },
  };
};

export function arrivalDelay(index: number) {
  return Math.min(index, MOBILE_MOTION.staggerLimit) * MOBILE_MOTION.stagger;
}

const canBlur = Platform.OS === "android" && Number(Platform.Version) >= 31;

function softMask(progress: number, reduced: boolean) {
  "worklet";
  return canBlur && !reduced && progress > 0 && progress < 1
    ? [{ blur: (1 - progress) * MOBILE_MOTION.blur }]
    : [];
}

export function arrivalStyle(alpha: number, reduced: boolean) {
  "worklet";
  return {
    opacity: alpha,
    transform: reduced || alpha === 1 ? [] : [{ translateY: (1 - alpha) * MOBILE_MOTION.rise }],
  };
}

// Only mounted for fresh insertions. Offscreen and recycled rows have no animation to replay.
export function Arrive({
  index,
  wait = 0,
  children,
}: {
  readonly index: number;
  readonly wait?: number;
  readonly children: ReactNode;
}) {
  const { reduced } = useMobileMotion();
  const progress = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start on the first committed frame. No JS ticks.
  useLayoutEffect(() => {
    progress.set(
      withDelay(
        reduced ? 0 : wait + arrivalDelay(index),
        withTiming(1, {
          duration: reduced ? MOBILE_MOTION.adjust : MOBILE_MOTION.appear,
          easing: MOBILE_EASING.appear,
          reduceMotion: ReduceMotion.Never,
        }),
        ReduceMotion.Never,
      ),
    );
  }, [index, progress, reduced, wait]);
  const style = useAnimatedStyle(() => arrivalStyle(progress.get(), reduced));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/**
 * The panels hang from the composer, so when one goes they shrink from the top and would carry it
 * down with them. This holds it where it stood while it fades. A panel that stood in the composer's
 * place would be carried up by [composerHeight].
 */
export function panelExit(values: ExitAnimationsValues, composerHeight: number) {
  "worklet";
  const timing = { duration: MOBILE_MOTION.exit, reduceMotion: ReduceMotion.System };
  const rest = composerHeight - values.currentHeight;
  return {
    initialValues: { opacity: 1, transform: [{ translateY: rest }] },
    animations: {
      opacity: withTiming(0, timing),
      transform: [{ translateY: withTiming(rest + MOBILE_MOTION.travel, timing) }],
    },
  };
}

export const PANEL_EXITING = (values: ExitAnimationsValues) => {
  "worklet";
  return panelExit(values, 0);
};

export function fadeStyle(visible: boolean) {
  return {
    opacity: visible ? 1 : 0,
    transitionProperty: "opacity",
    transitionDuration: visible ? MOBILE_MOTION.enter : MOBILE_MOTION.exit,
    transitionTimingFunction: MOBILE_TRANSITION.arrive,
  } as const;
}

/** One of several texts in the same place: the last is gone before the next one shows. */
export function swapStyle(visible: boolean) {
  return {
    opacity: visible ? 1 : 0,
    transitionProperty: "opacity",
    transitionDuration: visible ? MOBILE_MOTION.swap : SWAP_LEAVE,
    transitionDelay: visible ? SWAP_WAIT : 0,
    transitionTimingFunction: MOBILE_TRANSITION.enter,
  } as const;
}

export function DisclosureTurn({
  expanded,
  from = 0,
  to = 90,
  children,
}: {
  readonly expanded: boolean;
  readonly from?: number;
  readonly to?: number;
  readonly children: ReactNode;
}) {
  const { reduced, enter, exit } = useMobileMotion();
  return (
    <Animated.View
      pointerEvents="none"
      aria-hidden
      style={{
        transform: [{ rotate: `${expanded ? to : from}deg` }],
        transitionProperty: "transform",
        transitionDuration: reduced ? 0 : expanded ? enter : exit,
        transitionTimingFunction: MOBILE_TRANSITION.enter,
      }}
    >
      {children}
    </Animated.View>
  );
}

// Loading, filtering and sheet content must not start a second transition.
export function MotionStage({
  phase: _phase,
  ...props
}: ViewProps & {
  readonly phase: string | number | boolean;
}) {
  return <View {...props} />;
}

/** The title of a `FadePane`, in the one bar over all of them. */
export function PageTitle({
  active,
  initial,
  children,
}: {
  readonly active: boolean;
  /** The title that was there first does not arrive. */
  readonly initial: boolean;
  readonly children: ReactNode;
}) {
  const fade = usePageFade(active, initial);
  return (
    <Animated.View
      pointerEvents={active ? "auto" : "none"}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
      accessibilityElementsHidden={!active}
      style={[StyleSheet.absoluteFill, { justifyContent: "center" }, fade]}
    >
      {children}
    </Animated.View>
  );
}

/** One of several pages in the same place, on a ground of their color. */
export function FadePane({
  active,
  initial,
  preview = false,
  style,
  ...props
}: ViewProps & {
  readonly active: boolean;
  /** The page that was there first does not arrive. */
  readonly initial: boolean;
  readonly preview?: boolean;
}) {
  const fade = usePageFade(active, initial, preview);
  return (
    <Animated.View
      {...props}
      needsOffscreenAlphaCompositing
      style={[StyleSheet.absoluteFill, { zIndex: active ? 1 : 0 }, style, fade]}
    />
  );
}

function usePageFade(active: boolean, initial: boolean, preview = false) {
  const { animatePages, pageLength } = useMobilePresentation();
  const opacity = useSharedValue(initial ? 1 : 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades on the UI thread, from wherever an earlier switch had got to
  useLayoutEffect(() => {
    const fades = animatePages && (preview || !keyboardPageChange());
    if (!fades) {
      opacity.set(active ? 1 : 0);
      return;
    }
    const move = () => {
      "worklet";
      const to = withTiming(active ? 1 : 0, {
        duration: (active ? PAGE_FADE.in : PAGE_FADE.out) * pageLength,
        easing: active ? MOBILE_EASING.arrive : MOBILE_EASING.leave,
        reduceMotion: ReduceMotion.Never,
      });
      opacity.set(active ? withDelay(PAGE_FADE.wait * pageLength, to, ReduceMotion.Never) : to);
    };
    // Mounting the next page holds up the frames after this commit, and a fade that ran meanwhile
    // would be over when they come. So it sets off once two frames in a row are on time.
    scheduleOnUI(() => {
      "worklet";
      let onTime = 0;
      let last = 0;
      let left = 24;
      const wait = (now: number) => {
        onTime = last > 0 && now - last < 28 ? onTime + 1 : 0;
        last = now;
        left = left - 1;
        if (onTime >= 2 || left === 0) move();
        else requestAnimationFrame(wait);
      };
      requestAnimationFrame(wait);
    });
  }, [active, animatePages, opacity, pageLength, preview]);
  return useAnimatedStyle(() => ({ opacity: opacity.get() }));
}

type ContentKey = string | number;
const SWAP_OUT = MOBILE_MOTION.exit / 2;
/** What follows a swap sets off once its new text does. */
export const SWAP_LEAD = MOBILE_MOTION.adjust / 2;

/** What stands after a word that swaps. It closes up once the longer of the two is mostly gone. */
export const STEP_SLIDE = LinearTransition.duration(MOBILE_MOTION.swap)
  .delay(SWAP_LEAD)
  .easing(MOBILE_EASING.move);
/** A time or a result that a line gains, in the empty space after its words. */
export const CLOCK_IN = FadeIn.duration(MOBILE_MOTION.swap)
  .delay(SWAP_LEAD)
  .easing(MOBILE_EASING.appear)
  .reduceMotion(ReduceMotion.Never);
/** The same between two others, once the last of them has made way. */
export const RESULT_IN = FadeIn.duration(MOBILE_MOTION.swap)
  .delay(SWAP_LEAD * 2)
  .easing(MOBILE_EASING.appear)
  .reduceMotion(ReduceMotion.Never);

type ContentValue = ContentKey | { readonly ios: string; readonly android: string };
function contentKey(value: ContentValue): ContentKey {
  return typeof value === "object" ? `${value.ios}:${value.android}` : value;
}

/** The same words around another count, or the same start. Anything else would cross into a smear. */
function nearlySame(a: ContentValue, b: ContentValue) {
  const [one, other] = [a, b].map((value) => String(contentKey(value)).replace(/\d+/g, "#"));
  return one!.startsWith(other!) || other!.startsWith(one!);
}

function createMeasuredWidth() {
  let width: number | undefined;
  return {
    get: () => width,
    set: (next: number) => {
      width = next;
    },
  };
}

// What leaves stays until its own fade is over, also when the next change lands meanwhile.
// Keys last through a reversal, so each layer heads back from its current opacity.
export function MotionSwap<T extends ContentValue>({
  value,
  from,
  fromLevel = 1,
  waitForLayout = false,
  loose = false,
  pressable = false,
  children,
  icon = false,
  blend = false,
  roll = false,
  end = false,
  ...props
}: Omit<ViewProps, "children"> & {
  readonly value: T;
  /** The label that occupied this slot before a virtualized row changed keys. */
  readonly from?: T | undefined;
  /** How far that label had faded in by then. */
  readonly fromLevel?: number;
  /** Keep the previous full-width row until the incoming row has a measured height. */
  readonly waitForLayout?: boolean;
  /** `from` is short, and can be wider than what takes its place. */
  readonly loose?: boolean;
  /** What is shown takes touches. */
  readonly pressable?: boolean;
  readonly children: (value: T) => ReactNode;
  readonly icon?: boolean;
  /** A text that crosses over to one that is nearly the same, so what both have never dims. */
  readonly blend?: boolean;
  readonly roll?: boolean;
  /** The slot ends its row, so what leaves keeps its right edge. */
  readonly end?: boolean;
}) {
  const [ready, setReady] = useState(!waitForLayout);
  const [shown, setShown] = useState<{
    readonly current: T;
    readonly leaving: readonly T[];
    readonly near: boolean;
  }>({ current: from ?? value, leaving: [], near: true });
  if (contentKey(shown.current) !== contentKey(value))
    setShown({
      current: value,
      near: nearlySame(shown.current, value),
      leaving: [...shown.leaving, shown.current].filter(
        (key) => contentKey(key) !== contentKey(value),
      ),
    });
  const finish = useCallback((gone: ContentKey) => {
    setShown((now) => ({
      ...now,
      leaving: now.leaving.filter((key) => contentKey(key) !== gone),
    }));
  }, []);
  return (
    <View {...props}>
      {[...shown.leaving, value].map((key) => (
        <SwapLayer
          key={contentKey(key)}
          id={contentKey(key)}
          current={contentKey(key) === contentKey(value)}
          initial={shown.leaving.length === 0}
          level={from !== undefined && contentKey(key) === contentKey(from) ? fromLevel : 1}
          fullWidth={waitForLayout}
          loose={loose}
          touchable={pressable || waitForLayout}
          onReady={setReady}
          ready={ready}
          icon={icon}
          blend={blend && shown.near}
          roll={roll}
          end={end}
          finish={finish}
        >
          {children(key)}
        </SwapLayer>
      ))}
    </View>
  );
}

/**
 * What a list row shows at its end, or on a line of it, or nothing. The layers a change needs are only mounted once
 * there has been one, because most rows of a long list never see it.
 */
export function useRowEndSwap(value: string, shown: ReactNode, wholeLine = false): ReactNode {
  const [first] = useState({ value, shown });
  const [changed, setChanged] = useState(false);
  if (!changed && first.value !== value) setChanged(true);
  if (!changed) return shown;
  return (
    <MotionSwap
      value={value}
      from={first.value}
      end={!wholeLine}
      waitForLayout={wholeLine}
      pressable
    >
      {(key) => (key === value ? shown : first.shown)}
    </MotionSwap>
  );
}

// What leaves keeps the words it had. Its row can already hold the next step's.
const SwapContent = memo(
  function SwapContent(props: { readonly current: boolean; readonly children: ReactNode }) {
    return props.children;
  },
  (_, next) => !next.current,
);

const LOOSE = { start: 0, end: -240 } as const;

function SwapLayer({
  id,
  current,
  initial,
  level,
  ready,
  fullWidth,
  loose,
  touchable,
  onReady,
  icon,
  blend,
  roll,
  end,
  finish,
  children,
}: {
  readonly id: ContentKey;
  readonly current: boolean;
  readonly initial: boolean;
  readonly level: number;
  readonly ready: boolean;
  readonly fullWidth: boolean;
  readonly loose: boolean;
  readonly touchable: boolean;
  readonly onReady: (ready: true) => void;
  readonly icon: boolean;
  readonly blend: boolean;
  readonly roll: boolean;
  readonly end: boolean;
  readonly finish: (id: ContentKey) => void;
  readonly children: ReactNode;
}) {
  const { reduced } = useMobileMotion();
  const progress = useSharedValue(initial ? 1 : current ? 0 : level);
  const layer = useRef<ViewInstance>(null);
  // An outgoing layer is laid out in the width of the new label, which cuts a longer one to "Wo…".
  // Its own width has to come in the same commit, or one frame shows that.
  const [natural] = useState(createMeasuredWidth);
  const width = current || fullWidth ? undefined : natural.get();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a layout event waits until JavaScript is free, and the room for the new row would stand empty that long
  useLayoutEffect(() => {
    if (ready || !current) return;
    layer.current?.measure((_x, _y, _width, height) => {
      if (height > 0) onReady(true);
    });
  }, [current, onReady, ready]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the two UI-thread layers and retires only the layer that finished fading
  useLayoutEffect(() => {
    if (initial || !ready) return;
    // Two different labels in one place read as a smear, so the old one is mostly
    // gone before the new one shows. An icon keeps its place and can cross over.
    const crosses = icon || blend;
    const fade = withTiming(
      current ? 1 : 0,
      {
        duration: reduced ? 0 : crosses || current ? MOBILE_MOTION.swap : SWAP_OUT,
        easing: crosses || fullWidth ? MOBILE_EASING.move : MOBILE_EASING.appear,
        reduceMotion: ReduceMotion.Never,
      },
      (done) => {
        if (done && !current) scheduleOnRN(finish, id);
      },
    );
    progress.set(current && !crosses && !reduced ? withDelay(SWAP_OUT, fade) : fade);
  }, [blend, current, finish, fullWidth, icon, id, initial, progress, ready, reduced]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    // Only a glyph. Words that come into focus halfway through a fade seem to jump.
    filter: icon ? softMask(progress.get(), reduced) : [],
    transform: reduced
      ? []
      : icon
        ? [{ scale: 0.94 + progress.get() * 0.06 }]
        : roll
          ? [{ translateY: (current ? 1 : -1) * (1 - progress.get()) * MOBILE_MOTION.travel }]
          : [],
  }));
  return (
    <Animated.View
      ref={layer}
      onLayout={(event) => {
        const { width: laid, height } = event.nativeEvent.layout;
        if (current) natural.set(laid);
        if (current && !ready && height > 0) onReady(true);
      }}
      pointerEvents={current && touchable ? "box-none" : "none"}
      aria-hidden={!current}
      style={[
        !current && { position: "absolute", width },
        !current && fullWidth && { left: 0, right: 0 },
        !current && loose && width === undefined && LOOSE,
        !current && end && { right: 0 },
        style,
      ]}
    >
      <SwapContent current={current}>{children}</SwapContent>
    </Animated.View>
  );
}
