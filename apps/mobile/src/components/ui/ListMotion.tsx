import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Animated, {
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type LayoutAnimationFunction,
  type SharedValue,
} from "react-native-reanimated";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";
import { arrivalDelay, arrivalStyle, useMobileMotion } from "./Motion";

// Existing clipped cards and option sections need the frame to follow its contents.
export function useDisclosureLayout() {
  const { reduced, enter } = useMobileMotion();
  return reduced ? undefined : LinearTransition.duration(enter).easing(MOBILE_EASING.move);
}

const FIRST_LAYOUT_MS = 400;

// LegendList skips layout transitions while scrolling and when a cell changes owner.
// Lay out at final size so estimated first-row corrections never animate.
// Search results change on every key and must stay in place.
// Pass searching when the field opens; a row may reach the UI thread in that same commit.
export function useListMotion({
  hasRows = true,
  horizontal = false,
  searching = false,
}: {
  readonly hasRows?: boolean;
  readonly horizontal?: boolean;
  readonly searching?: boolean;
} = {}) {
  const { reduced, enter } = useMobileMotion();
  const settled = useSharedValue(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the UI thread when the first layout is over
  useLayoutEffect(() => {
    settled.set(false);
    if (!hasRows || searching) return;
    const timer = setTimeout(() => settled.set(true), FIRST_LAYOUT_MS);
    return () => clearTimeout(timer);
  }, [hasRows, searching, settled]);
  const move: LayoutAnimationFunction = (values) => {
    "worklet";
    if (horizontal) {
      const delta =
        !settled.get() || values.currentWidth === 0
          ? 0
          : values.currentOriginX - values.targetOriginX;
      return {
        initialValues: { transform: [{ translateX: reduced ? 0 : delta }] },
        animations: {
          transform: [
            { translateX: withTiming(0, { duration: enter, easing: MOBILE_EASING.move }) },
          ],
        },
      };
    }
    const delta = values.currentOriginY - values.targetOriginY;
    const offset =
      reduced ||
      !settled.get() ||
      Math.abs(delta) > values.windowHeight ||
      values.currentHeight === 0
        ? 0
        : delta;
    return {
      initialValues: { transform: [{ translateY: offset }] },
      animations: {
        transform: [{ translateY: withTiming(0, { duration: enter, easing: MOBILE_EASING.move }) }],
      },
    };
  };
  return move;
}

// The list assigns cells to new rows a moment after the commit that adds them.
const CELL_WAIT_MS = 100;

// The rows below are still gliding clear of the gap, so the new one waits for them.
function arrive(opacity: SharedValue<number>, index: number, reduced: boolean) {
  opacity.set(0);
  opacity.set(
    withDelay(
      reduced ? 0 : MOBILE_MOTION.stagger + arrivalDelay(index),
      withTiming(1, {
        duration: reduced ? MOBILE_MOTION.adjust : MOBILE_MOTION.enter,
        easing: MOBILE_EASING.arrive,
        reduceMotion: ReduceMotion.Never,
      }),
      ReduceMotion.Never,
    ),
  );
}

class Arrivals {
  private readonly cells = new Map<string, SharedValue<number>>();
  /** Rows the last insertion added that had no cell yet, and when it was. */
  private waiting = { keys: new Map<string, number>(), since: 0, reduced: false };

  add(keys: Iterable<string>, reduced: boolean) {
    const waiting = new Map<string, number>();
    let index = 0;
    for (const key of keys) {
      const opacity = this.cells.get(key);
      if (opacity) arrive(opacity, index, reduced);
      else waiting.set(key, index);
      index++;
    }
    if (waiting.size > 0) this.waiting = { keys: waiting, since: performance.now(), reduced };
  }

  awaits(key: string) {
    return this.waiting.keys.has(key) && performance.now() - this.waiting.since < CELL_WAIT_MS;
  }

  /** [hidden] is a cell made for a new row. It still has to show if the row came too late to fade. */
  bind(key: string, opacity: SharedValue<number>, hidden: boolean) {
    this.cells.set(key, opacity);
    if (this.awaits(key)) arrive(opacity, this.waiting.keys.get(key) ?? 0, this.waiting.reduced);
    else if (hidden) opacity.set(1);
    this.waiting.keys.delete(key);
    return () => {
      this.cells.delete(key);
      opacity.set(1);
    };
  }
}

// Only a data commit can start a fade. Rows outside the rendered window get no cell in time,
// so scrolling to an inserted item later cannot replay its arrival.
export function useListArrivals(items: readonly { readonly key: string }[], enabled: boolean) {
  const { reduced } = useMobileMotion();
  const [arrivals] = useState(() => new Arrivals());
  const previous = useRef<Set<string> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends insertions to the UI thread once the list has committed the new data
  useLayoutEffect(() => {
    const before = previous.current;
    const keys = new Set(items.map((item) => item.key));
    previous.current = enabled ? keys : null;
    if (enabled && before?.size)
      arrivals.add(
        [...keys].filter((key) => !before.has(key)),
        reduced,
      );
  }, [arrivals, items, enabled, reduced]);
  return arrivals;
}

export function ListCell({
  arrivals,
  id,
  children,
}: {
  readonly arrivals: Arrivals;
  readonly id: string;
  readonly children: ReactNode;
}) {
  // A cell made for a new row starts clear, so the row never shows for a frame before its fade.
  const [initial] = useState(() => (arrivals.awaits(id) ? 0 : 1));
  const opacity = useSharedValue(initial);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the pooled native view to its current row and clears any previous fade
  useLayoutEffect(
    () => arrivals.bind(id, opacity, initial === 0),
    [arrivals, id, initial, opacity],
  );
  const { reduced } = useMobileMotion();
  const style = useAnimatedStyle(() => arrivalStyle(opacity.get(), reduced));
  return <Animated.View style={style}>{children}</Animated.View>;
}
