import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { View, type ViewProps } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type ExitAnimationsValues,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useMobilePresentation } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { useReduceMotionEnabled } from "../../lib/appState";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING, MOBILE_TRANSITION } from "../../lib/easing";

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

// React Native Screens' Android fade, plus a frame or two for the next page to draw.
const PAGE_FADE_MS = 200;
const INSTANT = { duration: 0, reduceMotion: ReduceMotion.Never } as const;

// Stationary feedback is safe when the system disables movement.
export const FADE_IN = FadeIn.duration(MOBILE_MOTION.adjust)
  .easing(MOBILE_EASING.enter)
  .reduceMotion(ReduceMotion.Never);
// Details inside a transcript row: the rows below start moving two frames later.
export const DETAIL_IN = FadeIn.duration(MOBILE_MOTION.adjust)
  .delay(80)
  .easing(MOBILE_EASING.enter)
  .reduceMotion(ReduceMotion.Never);
// A wait that ends before this shows no spinner at all, instead of a flash of one.
export const WAIT_IN = FadeIn.duration(MOBILE_MOTION.adjust)
  .delay(150)
  .easing(MOBILE_EASING.enter)
  .reduceMotion(ReduceMotion.Never);
export const FADE_OUT = FadeOut.duration(MOBILE_MOTION.press)
  .easing(MOBILE_EASING.enter)
  .reduceMotion(ReduceMotion.Never);
// A bar that gives way to another in the same place. The new one gets two frames to lay itself out
// underneath, then its title shows through.
export const BAR_OUT = FadeOut.duration(MOBILE_MOTION.adjust)
  .delay(40)
  .easing(MOBILE_EASING.enter)
  .reduceMotion(ReduceMotion.Never);

const PANEL_FALL = 8;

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
      transform: [{ translateY: withTiming(rest + PANEL_FALL, timing) }],
    },
  };
}

export const PANEL_EXITING = (values: ExitAnimationsValues) => {
  "worklet";
  return panelExit(values, 0);
};

// For chrome that the next page draws in the same place. It stays until that page has faded in
// under it, so the two never show a gap.
export function HOLD_OUT() {
  "worklet";
  return {
    initialValues: { opacity: 1 },
    animations: { opacity: withDelay(PAGE_FADE_MS, withTiming(0, INSTANT), ReduceMotion.Never) },
  };
}

export function fadeStyle(visible: boolean) {
  return {
    opacity: visible ? 1 : 0,
    transitionProperty: "opacity",
    transitionDuration: visible ? MOBILE_MOTION.adjust : MOBILE_MOTION.press,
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

// A change of page or loading state, never a keystroke or streaming delta. Keep the native
// subtree alive so focus, scroll restoration and a running terminal survive the transition.
export function MotionStage({
  phase,
  style,
  ...props
}: ViewProps & {
  readonly phase: string | number | boolean;
}) {
  // The dim ships in the same commit as the new content. Set from an effect it would land a frame
  // or two late, after a flash of that content at full strength.
  const [shown, setShown] = useState(phase);
  const changing = shown !== phase;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the fade once the dimmed commit exists
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The dimmed frame must commit before the fade starts.
    if (changing) setShown(phase);
  }, [changing, phase]);
  return (
    <Animated.View
      {...props}
      style={[
        style,
        {
          opacity: changing ? 0.55 : 1,
          transitionProperty: "opacity",
          transitionDuration: changing ? 0 : MOBILE_MOTION.adjust,
          transitionTimingFunction: MOBILE_TRANSITION.enter,
        },
      ]}
    />
  );
}

type ContentKey = string | number;
type ContentValue = ContentKey | { readonly ios: string; readonly android: string };
function contentKey(value: ContentValue): ContentKey {
  return typeof value === "object" ? `${value.ios}:${value.android}` : value;
}

// Only small, inert labels and icons belong here. Keeping both keys through a reversal lets
// each layer head back from its current opacity without a second copy of the old label.
export function MotionSwap<T extends ContentValue>({
  value,
  children,
  icon = false,
  ...props
}: Omit<ViewProps, "children"> & {
  readonly value: T;
  readonly children: (value: T) => ReactNode;
  readonly icon?: boolean;
}) {
  const [pair, setPair] = useState<{ current: T; previous?: T }>({ current: value });
  if (contentKey(pair.current) !== contentKey(value))
    setPair({ current: value, previous: pair.current });
  const finish = useCallback((key: ContentKey) => {
    setPair((shown) =>
      shown.previous !== undefined && contentKey(shown.previous) === key
        ? { current: shown.current }
        : shown,
    );
  }, []);
  const keys = pair.previous === undefined ? [value] : [pair.previous, value];
  return (
    <View {...props}>
      {keys.map((key) => (
        <SwapLayer
          key={contentKey(key)}
          id={contentKey(key)}
          current={contentKey(key) === contentKey(value)}
          initial={pair.previous === undefined}
          icon={icon}
          finish={finish}
        >
          {children(key)}
        </SwapLayer>
      ))}
    </View>
  );
}

function SwapLayer({
  id,
  current,
  initial,
  icon,
  finish,
  children,
}: {
  readonly id: ContentKey;
  readonly current: boolean;
  readonly initial: boolean;
  readonly icon: boolean;
  readonly finish: (id: ContentKey) => void;
  readonly children: ReactNode;
}) {
  const { reduced } = useMobileMotion();
  const progress = useSharedValue(initial ? 1 : 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the two UI-thread layers and retires only the layer that finished fading
  useLayoutEffect(() => {
    if (initial) return;
    progress.set(
      withTiming(
        current ? 1 : 0,
        {
          duration: current ? MOBILE_MOTION.adjust : MOBILE_MOTION.press,
          easing: MOBILE_EASING.enter,
          reduceMotion: ReduceMotion.Never,
        },
        (done) => {
          if (done && !current) scheduleOnRN(finish, id);
        },
      ),
    );
  }, [current, finish, id, initial, progress]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: icon && !reduced ? [{ scale: 0.68 + progress.get() * 0.32 }] : [],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      aria-hidden={!current}
      style={[!current && { position: "absolute" }, style]}
    >
      {children}
    </Animated.View>
  );
}
