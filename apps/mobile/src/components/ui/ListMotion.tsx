import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { View, type ViewInstance } from "react-native";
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
  resizes = false,
  searching = false,
}: {
  readonly hasRows?: boolean;
  readonly horizontal?: boolean;
  /** One view whose width follows its content. Both of its edges move. */
  readonly resizes?: boolean;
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
    if (resizes) {
      const from = !reduced && settled.get() && values.currentWidth > 0;
      // Clear the old label before either edge can cross it. Grow before the new ink arrives.
      const shrink = from && values.targetWidth < values.currentWidth;
      const resize = (target: number) => {
        const move = withTiming(target, {
          duration: shrink ? MOBILE_MOTION.swap : MOBILE_MOTION.exit / 2,
          easing: MOBILE_EASING.move,
        });
        return shrink ? withDelay(MOBILE_MOTION.exit / 2, move) : move;
      };
      return {
        initialValues: {
          originX: from ? values.currentOriginX : values.targetOriginX,
          originY: values.targetOriginY,
          width: from ? values.currentWidth : values.targetWidth,
          height: values.targetHeight,
        },
        animations: {
          originX: resize(values.targetOriginX),
          originY: values.targetOriginY,
          width: resize(values.targetWidth),
          height: values.targetHeight,
        },
      };
    }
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
const CELL_WAIT_MS = 300;

// By now the rows below have glided clear of the gap, so no two rows are read over each other.
const CLEARED_MS = 160;

function arrive(opacity: SharedValue<number>, delay: number, reduced: boolean) {
  opacity.set(0);
  opacity.set(
    withDelay(
      reduced ? 0 : delay,
      withTiming(1, {
        duration: reduced ? MOBILE_MOTION.adjust : MOBILE_MOTION.appear,
        easing: MOBILE_EASING.appear,
        reduceMotion: ReduceMotion.Never,
      }),
      ReduceMotion.Never,
    ),
  );
}

/** What a cell last drew for a row, and what it drew while the row was of another kind. */
interface Drawn {
  readonly view: RefObject<ViewInstance | null>;
  readonly kind: string;
  readonly row: ReactNode;
  readonly was: Drawn | null;
}

interface Departure {
  readonly id: number;
  readonly box: { top: number; left: number; width: number; height: number };
  readonly row: ReactNode;
}

type Kinds = ReadonlyMap<string, string>;

const NONE_CROSSING: ReadonlySet<string> = new Set();

/**
 * The rows that would have to pass others on the way to their new place. The longest run that keeps
 * its order stays, so one row that jumps to the top does not count as many that sink.
 */
function crossing(before: Kinds, now: Kinds): ReadonlySet<string> {
  const places = new Map([...before.keys()].map((key, index) => [key, index]));
  const kept = [...now.keys()].filter((key) => places.has(key));
  const order = kept.map((key) => places.get(key)!);
  const ends: number[] = [];
  const previous = order.map((place, index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (order[ends[middle]!]! < place) low = middle + 1;
      else high = middle;
    }
    ends[low] = index;
    return low > 0 ? ends[low - 1]! : -1;
  });
  if (ends.length === kept.length) return NONE_CROSSING;
  const moved = new Set(kept);
  for (let index = ends.at(-1)!; index >= 0; index = previous[index]!) moved.delete(kept[index]!);
  return moved;
}

const NONE_LEAVING: readonly Departure[] = [];

class Arrivals {
  private readonly cells = new Map<string, SharedValue<number>>();
  private readonly drawn = new Map<string, Drawn>();
  private readonly listeners = new Set<() => void>();
  private leaving = NONE_LEAVING;
  private departures = 0;
  private frame: RefObject<ViewInstance | null> | null = null;
  /** Rows the last insertion added that had no cell yet with their delays, and when it was. */
  private waiting = { keys: new Map<string, number>(), since: 0, reduced: false };

  draw(key: string, kind: string, row: ReactNode, view: RefObject<ViewInstance | null>) {
    const last = this.drawn.get(key);
    this.drawn.set(key, { view, kind, row, was: last && last.kind !== kind ? last : null });
  }

  erase(key: string, view: RefObject<ViewInstance | null>) {
    if (this.drawn.get(key)?.view === view) this.drawn.delete(key);
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  departed = () => this.leaving;

  /** The view the leaving rows are drawn in, over the list. */
  over(frame: RefObject<ViewInstance | null>) {
    this.frame = frame;
    return () => {
      this.frame = null;
      this.leaving = NONE_LEAVING;
    };
  }

  /** Rows that would slide through others. Without a view to leave in, they have to. */
  crossing(before: Kinds, now: Kinds) {
    return this.frame ? crossing(before, now) : NONE_CROSSING;
  }

  /**
   * Runs in the commit that changes the rows, before the list has moved their cells. A row that
   * passes others, or goes further than the list is high, leaves like a removed one.
   */
  leave(
    before: Kinds,
    now: Kinds,
    moved: ReadonlySet<string>,
    placeOf: ((key: string) => number | undefined) | undefined,
  ) {
    const frame = this.frame?.current?.getBoundingClientRect();
    if (!frame) return;
    const gone: Departure[] = [];
    for (const [key, last] of this.drawn) {
      const kind = before.get(key);
      const drawn = last.kind === kind ? last : last.was;
      const place = now.get(key) === kind && !moved.has(key) ? placeOf?.(key) : Infinity;
      const box = drawn && place !== undefined && last.view.current?.getBoundingClientRect();
      if (!box || box.height === 0 || box.bottom <= frame.top || box.top >= frame.bottom) continue;
      const top = box.top - frame.top;
      if (Math.abs(place - top) <= frame.height) continue;
      const { width, height } = box;
      const left = box.left - frame.left;
      gone.push({ id: ++this.departures, box: { top, left, width, height }, row: drawn.row });
    }
    if (gone.length > 0) this.show([...this.leaving, ...gone]);
  }

  leaveAll() {
    this.leave(
      new Map([...this.drawn].map(([key, last]) => [key, last.kind])),
      new Map(),
      NONE_CROSSING,
      undefined,
    );
  }

  /** Rows that had no cell, in a place the reader can see now. */
  returning(keys: Iterable<string>, placeOf: ((key: string) => number | undefined) | undefined) {
    const height = this.frame?.current?.getBoundingClientRect().height ?? 0;
    return [...keys].filter((key) => {
      const place = this.drawn.has(key) ? undefined : placeOf?.(key);
      return place !== undefined && place >= 0 && place < height;
    });
  }

  gone(id: number) {
    this.show(this.leaving.filter((row) => row.id !== id));
  }

  private show(leaving: readonly Departure[]) {
    this.leaving = leaving;
    for (const notify of this.listeners) notify();
  }

  /**
   * [coming] tells of each row whether others stand below it and have to make room first.
   * [changed] rows are drawn by another cell from now on, so theirs is no longer in place.
   */
  add(coming: ReadonlyMap<string, boolean>, changed: ReadonlySet<string>, reduced: boolean) {
    const waiting = new Map<string, number>();
    let index = 0;
    for (const [key, between] of coming) {
      const opacity = changed.has(key) ? undefined : this.cells.get(key);
      const delay = (between ? CLEARED_MS : MOBILE_MOTION.stagger) + arrivalDelay(index);
      if (opacity) arrive(opacity, delay, reduced);
      else waiting.set(key, delay);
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

// Only a data commit can start a fade, so a row scrolled into view later cannot replay its own.
// A row whose [kindOf] changes, or whose [placeOf] below the list's top edge moves by more than the
// list shows, leaves one cell and arrives in another. One that passes others does it in its own.
// First rows are there with the list, unless they [followLoader]. Changes made [away] show later.
export function useListArrivals<Item extends { readonly key: string }>(
  items: readonly Item[],
  enabled: boolean,
  {
    kindOf,
    placeOf,
    followLoader = false,
    away = false,
  }: {
    readonly kindOf?: (item: Item) => string;
    readonly placeOf?: (key: string) => number | undefined;
    readonly followLoader?: boolean;
    readonly away?: boolean;
  } = {},
) {
  const { reduced } = useMobileMotion();
  const [arrivals] = useState(() => new Arrivals());
  const previous = useRef<Kinds | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends insertions to the UI thread once the list has committed the new data
  useLayoutEffect(() => {
    if (enabled && away) return;
    const before = previous.current;
    const kinds = new Map(items.map((item) => [item.key, kindOf?.(item) ?? ""]));
    previous.current = enabled ? kinds : null;
    if (!enabled || !before || (before.size === 0 && !followLoader)) return;
    const moved = arrivals.crossing(before, kinds);
    arrivals.leave(before, kinds, moved, placeOf);
    const changed = new Set([...before.keys()].filter((key) => kinds.get(key) !== before.get(key)));
    const returning = new Set(arrivals.returning(before.keys(), placeOf));
    const coming: [string, boolean][] = [];
    let above = false;
    for (const key of [...kinds.keys()].reverse()) {
      if (!before.has(key) || changed.has(key) || moved.has(key) || returning.has(key))
        coming.push([key, above]);
      else above = true;
    }
    arrivals.add(new Map(coming.reverse()), changed, reduced);
  }, [arrivals, items, enabled, away, kindOf, placeOf, followLoader, reduced]);
  return arrivals;
}

/**
 * The rows for a list that can lose all of them at once. The list drops its cells in the commit
 * that empties it, so that commit still draws the last rows, and they fade from where they stood.
 */
export function useEmptiedRows<Item>(items: readonly Item[], enabled: boolean, arrivals: Arrivals) {
  const [rows, setRows] = useState(items);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the last rows once their places are read, before the frame is drawn
  useLayoutEffect(() => {
    if (rows === items) return;
    if (enabled && items.length === 0) arrivals.leaveAll();
    // oxlint-disable-next-line react/set-state-in-effect -- the list has to draw the last rows once more before their places can be read
    setRows(items);
  }, [arrivals, enabled, items, rows]);
  return enabled && items.length === 0 ? rows : items;
}

interface ListCellProps {
  readonly arrivals: Arrivals;
  readonly id: string;
  readonly kind?: string;
  readonly children: ReactNode;
}

/** A pooled cell that takes a new row starts over, or it draws that row for a frame at full ink. */
export function ListCell(props: ListCellProps) {
  const { arrivals, id } = props;
  const [turn, setTurn] = useState({ id, count: 0 });
  if (turn.id !== id) setTurn({ id, count: arrivals.awaits(id) ? turn.count + 1 : turn.count });
  return <ListCellRow key={turn.count} {...props} />;
}

function ListCellRow({ arrivals, id, kind = "", children }: ListCellProps) {
  // A cell made for a new row starts clear, so the row never shows for a frame before its fade.
  const [initial] = useState(() => (arrivals.awaits(id) ? 0 : 1));
  const opacity = useSharedValue(initial);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the pooled native view to its current row and clears any previous fade
  useLayoutEffect(
    () => arrivals.bind(id, opacity, initial === 0),
    [arrivals, id, initial, opacity],
  );
  const view = useRef<ViewInstance>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the committed row at hand for the fade it leaves with
  useLayoutEffect(
    () => arrivals.draw(id, kind, children, view),
    [arrivals, id, kind, children, view],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pooled cell that goes to another row no longer shows this one
  useLayoutEffect(() => () => arrivals.erase(id, view), [arrivals, id, view]);
  const { reduced } = useMobileMotion();
  const style = useAnimatedStyle(() => arrivalStyle(opacity.get(), reduced));
  return (
    <Animated.View style={style}>
      <View ref={view} collapsable={false}>
        {children}
      </View>
    </Animated.View>
  );
}

/** Rows that left the list, each fading where it stood while the others close the gap. */
export function ListDepartures({ arrivals }: { readonly arrivals: Arrivals }) {
  const rows = useSyncExternalStore(arrivals.subscribe, arrivals.departed);
  const frame = useRef<ViewInstance>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lends the rows' owner the view it measures against
  useLayoutEffect(() => arrivals.over(frame), [arrivals]);
  return (
    <View
      ref={frame}
      collapsable={false}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute inset-0 overflow-hidden"
    >
      {rows.map((row) => (
        <LeavingRow key={row.id} arrivals={arrivals} departure={row} />
      ))}
    </View>
  );
}

function LeavingRow({ arrivals, departure }: { arrivals: Arrivals; departure: Departure }) {
  const { exit } = useMobileMotion();
  const { id, box, row } = departure;
  const opacity = useSharedValue(1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades on the UI thread from the first committed frame, then drops the copy
  useLayoutEffect(() => {
    opacity.set(
      withTiming(0, {
        duration: exit,
        easing: MOBILE_EASING.arrive,
        reduceMotion: ReduceMotion.Never,
      }),
    );
    const timer = setTimeout(() => arrivals.gone(id), exit + 50);
    return () => clearTimeout(timer);
  }, [arrivals, exit, id, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return <Animated.View style={[{ position: "absolute", ...box }, style]}>{row}</Animated.View>;
}
