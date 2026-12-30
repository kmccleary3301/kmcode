import { scheduleOnRN } from "react-native-worklets";
import { MOBILE_EASING } from "../../lib/easing";
import { useMobileMotion } from "../../components/ui/Motion";
import * as Haptics from "expo-haptics";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  AccessibilityActionEvent,
  AccessibilityActionInfo,
  ColorValue,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  StyleProp,
  ViewStyle,
} from "react-native";
import { Platform, StyleSheet, View } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  runOnUI,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { setListScrolling } from "../../lib/list-scroll-activity";
import {
  PULL_FOLLOWS_FINGER,
  PULL_LET_GO,
  PULL_STRIP_OPEN,
  pullStops,
  type SwipeAction,
  SwipePull,
} from "./swipe-pull";
import { SwipeRowActivationContext, type SwipeRowActivation } from "./swipe-row-activation";
import { registerThreadDismissal } from "./thread-dismissal";

/** Faster than this, in dp a second, a release is a flick and not a pick. */
const FLICK_SPEED = 900;
const FLICK_MIN_PULL = 24;
const NO_ACTIONS: ReadonlyArray<SwipeAction> = [];
const THREAD_SWIPE_SPRING = {
  damping: 42,
  mass: 1,
  overshootClamping: true,
  stiffness: 439,
};

/** Screen readers use the swipe gesture to move focus, so the row offers its swipe actions by name. */
export interface ThreadSwipeAccessibility {
  readonly accessibilityActions: ReadonlyArray<AccessibilityActionInfo>;
  readonly onAccessibilityAction: (event: AccessibilityActionEvent) => void;
}

/** Keep the scroll gate in context so scroll start cannot re-render every row and its subscriptions. */
const SwipeableScrollGateContext = createContext(true);
// Swipeable rebuilds its native pan gesture whenever its config changes identity, so the props
// that feed it stay stable across row re-renders such as selection.
const FAIL_OFFSET_Y: [number, number] = [-10, 10];

export function SwipeableScrollGateProvider(props: {
  readonly enabled: boolean;
  readonly activation?: SwipeRowActivation;
  readonly children: ReactNode;
}) {
  return (
    <SwipeableScrollGateContext.Provider value={props.enabled}>
      <SwipeRowActivationContext value={props.activation ?? null}>
        {props.children}
      </SwipeRowActivationContext>
    </SwipeableScrollGateContext.Provider>
  );
}

/** Trackpads can start pans mid-momentum, bypassing failOffsetY; disable swipes during vertical scrolls. */
export function useSwipeableScrollGate(options?: {
  readonly onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  readonly onScrollBeginDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
}) {
  const [gateActive, setGateActive] = useState(false);
  const gateActiveRef = useRef(false);
  const draggingRef = useRef(false);
  const momentumRef = useRef(false);
  const dragStartYRef = useRef(0);
  const scrollOwnerRef = useRef({});
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const externalOnScroll = options?.onScroll;
  const externalOnScrollBeginDrag = options?.onScrollBeginDrag;

  const update = useCallback((next: boolean) => {
    if (gateActiveRef.current !== next) {
      gateActiveRef.current = next;
      setGateActive(next);
    }
  }, []);
  const clearSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);
  const settleScroll = useCallback(() => {
    clearSettle();
    momentumRef.current = false;
    update(false);
    setListScrolling(false, scrollOwnerRef.current);
  }, [clearSettle, update]);
  const scheduleSettle = useCallback(
    (delayMs: number) => {
      clearSettle();
      settleTimerRef.current = setTimeout(settleScroll, delayMs);
    },
    [clearSettle, settleScroll],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the scroll settle timer and active scroll gate on unmount
  useEffect(
    () => () => {
      clearSettle();
      setListScrolling(false, scrollOwnerRef.current);
    },
    [clearSettle],
  );

  const onScrollBeginDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      draggingRef.current = true;
      momentumRef.current = false;
      dragStartYRef.current = event.nativeEvent.contentOffset.y;
      clearSettle();
      setListScrolling(true, scrollOwnerRef.current);
      externalOnScrollBeginDrag?.(event);
    },
    [clearSettle, externalOnScrollBeginDrag],
  );
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (
        draggingRef.current &&
        !gateActiveRef.current &&
        Math.abs(event.nativeEvent.contentOffset.y - dragStartYRef.current) > 4
      ) {
        update(true);
      }
      if (momentumRef.current) {
        // Guard against platforms dropping onMomentumScrollEnd after overscroll or list updates.
        scheduleSettle(400);
      }
      externalOnScroll?.(event);
    },
    [externalOnScroll, scheduleSettle, update],
  );
  const onScrollEndDrag = useCallback(() => {
    draggingRef.current = false;
    scheduleSettle(160);
  }, [scheduleSettle]);
  const onMomentumScrollBegin = useCallback(() => {
    momentumRef.current = true;
    setListScrolling(true, scrollOwnerRef.current);
    scheduleSettle(400);
  }, [scheduleSettle]);
  const onMomentumScrollEnd = useCallback(() => {
    settleScroll();
  }, [settleScroll]);

  return {
    swipeEnabled: !gateActive,
    scrollGateHandlers: {
      onScroll,
      onScrollBeginDrag,
      onScrollEndDrag,
      onMomentumScrollBegin,
      onMomentumScrollEnd,
    },
  };
}

interface ThreadSwipeableProps {
  readonly backgroundColor: ColorValue;
  readonly children: (close: () => void, accessibility: ThreadSwipeAccessibility) => ReactNode;
  readonly containerStyle?: StyleProp<ViewStyle>;
  readonly enabled?: boolean;
  readonly enableTrackpadSwipe?: boolean;
  /** What letting go does, from the shortest pull to the longest. */
  readonly actions: ReadonlyArray<SwipeAction>;
  /** What a flick or the longest pull lays out as buttons. Omitted, neither opens anything. */
  readonly strip?: ReadonlyArray<SwipeAction>;
  readonly fullSwipeWidth: number;
  /** The list animates item layout; collapse in one step so its transition moves siblings once. */
  readonly listAnimatesLayout?: boolean;
  readonly onSwipeableClose?: (methods: SwipeableMethods) => void;
  readonly onSwipeableWillOpen?: (methods: SwipeableMethods) => void;
  readonly threadKey: string;
  readonly resetKey?: string;
  readonly dormant?: boolean;
  readonly simultaneousWith?: ComponentProps<typeof ReanimatedSwipeable>["simultaneousWith"];
}

const COLLAPSED_ROW_STYLE = { height: 0, overflow: "hidden" } as const;

export function ThreadSwipeable(props: ThreadSwipeableProps) {
  const swipeableRef = useRef<SwipeableMethods | null>(null);
  const { actions, strip = NO_ACTIONS } = props;
  const actionCount = actions.length;
  const stripCount = strip.length;
  const stops = useMemo(
    () => pullStops(actionCount, stripCount, props.fullSwipeWidth),
    [actionCount, props.fullSwipeWidth, stripCount],
  );
  const mode = useSharedValue(PULL_FOLLOWS_FINGER);
  const stage = useSharedValue(0);
  const speed = useSharedValue({ at: 0, x: 0, value: 0 });
  const close = useCallback(() => swipeableRef.current?.close(), []);
  const gateEnabled = !props.dormant && use(SwipeableScrollGateContext);
  const mountedRef = useRef(true);
  const dismissalRef = useRef<{ finished: Promise<void>; restore: () => void } | null>(null);
  const pendingDismissRef = useRef<{ id: number; resolve: () => void } | null>(null);
  const dismissalIdRef = useRef(0);
  const activeTranslationRef = useRef<SharedValue<number> | null>(null);
  const content = useMemo(
    () => ({ resetKey: props.resetKey, threadKey: props.threadKey }),
    [props.resetKey, props.threadKey],
  );
  const contentRef = useRef(content);
  const [actionsFor, setActionsFor] = useState<typeof content | null>(null);
  const [isDismissing, setIsDismissing] = useState(false);
  const [collapsedInList, setCollapsedInList] = useState(false);
  const dismissing = useSharedValue(false);
  const rowHeight = useSharedValue(0);
  const rowWidth = useSharedValue(props.fullSwipeWidth);
  const collapse = useSharedValue(0);
  const fallbackTranslation = useSharedValue(0);
  const actionOpacity = useSharedValue(1);
  const onSwipeableClose = props.onSwipeableClose;
  const { reduced, exit } = useMobileMotion();
  const listAnimatesLayout = props.listAnimatesLayout === true;

  const restoreRow = useCallback(() => {
    if (!mountedRef.current) return;
    dismissalRef.current = null;
    setActionsFor(null);
    // RN-to-UI jobs run in order, so this also resets a queued dismissal.
    runOnUI((methods: SwipeableMethods | null) => {
      "worklet";
      methods?.reset();
      // RNGH reset() leaves tap-to-close enabled; close() clears it.
      methods?.close();
      fallbackTranslation.set(0);
      collapse.set(0);
      actionOpacity.set(1);
      dismissing.set(false);
      mode.set(PULL_FOLLOWS_FINGER);
    })(swipeableRef.current);
    setIsDismissing(false);
    setCollapsedInList(false);
  }, [actionOpacity, collapse, dismissing, fallbackTranslation, mode]);

  const finishDismiss = useCallback((id?: number) => {
    const pending = pendingDismissRef.current;
    if (!pending || (id !== undefined && pending.id !== id)) return;
    pendingDismissRef.current = null;
    pending.resolve();
  }, []);
  const collapseInList = useCallback(
    (id: number) => {
      if (!mountedRef.current || pendingDismissRef.current?.id !== id) return;
      setCollapsedInList(true);
      finishDismiss(id);
    },
    [finishDismiss],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the row's Reanimated animations and settles a pending dismissal on unmount
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelAnimation(collapse);
      cancelAnimation(actionOpacity);
      cancelAnimation(fallbackTranslation);
      if (activeTranslationRef.current) cancelAnimation(activeTranslationRef.current);
      finishDismiss();
    };
  }, [actionOpacity, collapse, fallbackTranslation, finishDismiss]);

  // Reset recycled rows in place so their child views stay mounted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets the swipeable and its shared values when the list recycles this row for new content
  useLayoutEffect(() => {
    if (contentRef.current === content) return;
    contentRef.current = content;
    finishDismiss();
    restoreRow();
  }, [content, finishDismiss, restoreRow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the open swipeable and resets its shared values when the row goes dormant
  useLayoutEffect(() => {
    if (props.dormant && actionsFor !== null && dismissalRef.current === null) {
      restoreRow();
    }
  }, [actionsFor, props.dormant, restoreRow]);

  const dismiss = useCallback(
    (translation: SharedValue<number>, id: number) => {
      "worklet";
      if (dismissing.value) return;
      dismissing.set(true);
      const timing = {
        duration: reduced ? 0 : exit,
        easing: MOBILE_EASING.enter,
        reduceMotion: ReduceMotion.System,
      };
      actionOpacity.set(withTiming(0, timing));
      translation.set(
        withTiming(Math.min(translation.value, -rowWidth.value), timing, (finished) => {
          if (!finished) return;
          // LegendList re-measures rows only on React commits, so a UI-thread height animation
          // reaches it in late jumps. Collapse through React and let its transition move rows.
          if (listAnimatesLayout) {
            scheduleOnRN(collapseInList, id);
            return;
          }
          collapse.set(
            withTiming(1, timing, (collapsed) => {
              if (collapsed) scheduleOnRN(finishDismiss, id);
            }),
          );
        }),
      );
    },
    [
      actionOpacity,
      collapse,
      collapseInList,
      dismissing,
      finishDismiss,
      exit,
      reduced,
      listAnimatesLayout,
      rowWidth,
    ],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this row's animated dismissal in the module-level thread dismissal registry
  useLayoutEffect(
    () =>
      props.dormant
        ? undefined
        : registerThreadDismissal(props.threadKey, () => {
            if (dismissalRef.current) return dismissalRef.current;
            const id = ++dismissalIdRef.current;
            const finished = new Promise<void>((resolve) => {
              pendingDismissRef.current = { id, resolve };
            });
            setIsDismissing(true);
            if (swipeableRef.current) onSwipeableClose?.(swipeableRef.current);
            runOnUI(dismiss)(activeTranslationRef.current ?? fallbackTranslation, id);
            const dismissal = {
              finished,
              restore: () => {
                if (dismissalRef.current === dismissal) restoreRow();
              },
            };
            dismissalRef.current = dismissal;
            return dismissal;
          }),
    [dismiss, fallbackTranslation, onSwipeableClose, props.dormant, props.threadKey, restoreRow],
  );
  const dismissStyle = useAnimatedStyle(() => ({
    // Native prop updates omit undefined, leaving a collapsed height in place.
    height: dismissing.value ? rowHeight.value * (1 - collapse.value) : "auto",
    pointerEvents: dismissing.value ? "none" : "auto",
    overflow: "hidden",
    transform: [{ translateX: fallbackTranslation.value }],
  }));
  const runAction = useCallback(
    (action: SwipeAction | undefined) => {
      if (!action?.onPress || !mountedRef.current || contentRef.current !== content) return;
      action.onPress();
      if (!pendingDismissRef.current) swipeableRef.current?.close();
    },
    [content],
  );
  // Read at release, so a row that re-renders with new handlers keeps its native gesture.
  const actionsRef = useRef(actions);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the latest actions to the UI-thread release handler
  useLayoutEffect(() => {
    actionsRef.current = actions;
  }, [actions]);
  const commitPull = useCallback(
    (index: number) => runAction(actionsRef.current[index]),
    [runAction],
  );
  const handleSwipeableClose = useCallback(() => {
    if (!dismissalRef.current) setActionsFor(null);
    if (swipeableRef.current) onSwipeableClose?.(swipeableRef.current);
  }, [onSwipeableClose]);
  const handleRelease = useCallback(
    (translation: SharedValue<number>, canceled: boolean) => {
      "worklet";
      if (dismissing.value) return true;
      if (canceled || mode.value === PULL_STRIP_OPEN) return false;
      const moving = performance.now() - speed.value.at < 80 ? speed.value.value : 0;
      // A pull that ends before its colors have mounted has no speed yet, and was quick.
      const flicked =
        (moving < -FLICK_SPEED || speed.value.at === 0) && -translation.value > FLICK_MIN_PULL;
      if (stripCount > 0 && (flicked || stage.value > actionCount)) {
        mode.set(PULL_STRIP_OPEN);
        return false;
      }
      mode.set(PULL_LET_GO);
      // A row already on its way back was let go of, not picked.
      if (stage.value > 0 && moving < FLICK_SPEED / 2) {
        scheduleOnRN(commitPull, stage.value - 1);
        return true;
      }
      translation.set(
        withSpring(0, { ...THREAD_SWIPE_SPRING, velocity: moving }, (finished) => {
          if (finished) scheduleOnRN(handleSwipeableClose);
        }),
      );
      return true;
    },
    [actionCount, commitPull, dismissing, handleSwipeableClose, mode, speed, stage, stripCount],
  );
  const handleStage = useCallback(
    (next: number) => {
      if (!mountedRef.current || contentRef.current !== content || next === 0) return;
      void (next > actionCount
        ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
        : Haptics.selectionAsync());
    },
    [actionCount, content],
  );
  const { dormant, onSwipeableWillOpen, backgroundColor, containerStyle } = props;
  const handleWillOpen = useCallback(() => {
    if (!dormant && !dismissalRef.current && swipeableRef.current) {
      setActionsFor(content);
      onSwipeableWillOpen?.(swipeableRef.current);
    }
  }, [content, dormant, onSwipeableWillOpen]);
  const handleDragStart = useCallback(() => {
    // The finger caught a row that was still settling, so the pull counts again.
    mode.set(PULL_FOLLOWS_FINGER);
    handleWillOpen();
  }, [handleWillOpen, mode]);
  // A shared value write from JS schedules UI work even when the dimension is unchanged.
  const lastLayout = useRef({ height: 0, width: props.fullSwipeWidth });
  const onRowLayout = useCallback(
    ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
      if (layout.height !== lastLayout.current.height) rowHeight.set(layout.height);
      if (layout.width !== lastLayout.current.width) rowWidth.set(layout.width);
      lastLayout.current = layout;
    },
    [rowHeight, rowWidth],
  );
  const swipeAccessibility = useMemo<ThreadSwipeAccessibility>(() => {
    const offered = (strip.length > 0 ? strip : actions).filter((action) => action.onPress);
    return {
      accessibilityActions: offered.map((action, index) => ({
        name: `swipe:${index}`,
        label: action.accessibilityLabel,
      })),
      onAccessibilityAction: ({ nativeEvent }) => {
        // A row on its way out ignores touches, but not screen readers.
        if (dismissalRef.current || !nativeEvent.actionName.startsWith("swipe:")) return;
        runAction(offered[Number(nativeEvent.actionName.slice("swipe:".length))]);
      },
    };
  }, [actions, runAction, strip]);
  const renderRightActions = (
    _progress: SharedValue<number>,
    translation: SharedValue<number>,
    methods: SwipeableMethods,
  ) => {
    if (dormant) return null;
    // RNGH measures the slot when the pan activates, before JS receives the start-drag event.
    return (
      <View style={styles.fill}>
        {actionsFor === content && (
          <SwipeActionSlot
            actionOpacity={actionOpacity}
            activeTranslationRef={activeTranslationRef}
            mode={mode}
            speed={speed}
            translation={translation}
          >
            <SwipePull
              actions={actions}
              strip={strip}
              stops={stops}
              backgroundColor={backgroundColor}
              mode={mode}
              stage={stage}
              onStage={handleStage}
              onStripPress={runAction}
              onStripClose={() => methods.close()}
              translation={translation}
            />
          </SwipeActionSlot>
        )}
      </View>
    );
  };
  // The row keeps its rounded corners over the color it uncovers.
  const cornerRadius = StyleSheet.flatten(containerStyle)?.borderRadius;
  const childrenContainerStyle = useMemo(
    () => ({ backgroundColor, borderRadius: cornerRadius }),
    [backgroundColor, cornerRadius],
  );
  const swipeableContainerStyle = useMemo(
    () => [{ backgroundColor }, containerStyle],
    [backgroundColor, containerStyle],
  );

  return (
    <View style={collapsedInList ? COLLAPSED_ROW_STYLE : undefined}>
      <Animated.View style={dismissStyle}>
        <View onLayout={onRowLayout}>
          <ReanimatedSwipeable
            ref={swipeableRef}
            animationOptions={THREAD_SWIPE_SPRING}
            childrenContainerStyle={childrenContainerStyle}
            containerStyle={swipeableContainerStyle}
            dragOffsetFromRight={-8}
            enabled={gateEnabled && !isDismissing && props.enabled !== false}
            enableTrackpadTwoFingerGesture={props.enableTrackpadSwipe ?? true}
            // Reject vertical pans via patched RNGH failOffsetY; simultaneous trackpad scrolls otherwise open rows on horizontal drift.
            failOffsetY={FAIL_OFFSET_Y}
            friction={1}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableRelease={handleRelease}
            onSwipeableOpenStartDrag={handleDragStart}
            onSwipeableWillOpen={handleWillOpen}
            overshootFriction={1}
            overshootRight={false}
            renderRightActions={renderRightActions}
            rightThreshold={FLICK_MIN_PULL}
            // Only iPad trackpad pans need rows to swipe while the list scrolls; on Android touch it
            // lets a diagonal swipe scroll the list, which the scroll gate turns into a closed row.
            simultaneousWith={Platform.OS === "ios" ? props.simultaneousWith : undefined}
          >
            {
              /* oxlint-disable react/refs -- The render callback receives a close/open handler; only invoking that handler accesses the ref. */
              props.children(close, swipeAccessibility)
              /* oxlint-enable react/refs */
            }
          </ReanimatedSwipeable>
        </View>
      </Animated.View>
    </View>
  );
}

function SwipeActionSlot({
  actionOpacity,
  activeTranslationRef,
  children,
  mode,
  speed,
  translation,
}: {
  readonly actionOpacity: SharedValue<number>;
  readonly activeTranslationRef: RefObject<SharedValue<number> | null>;
  readonly children: ReactNode;
  readonly mode: SharedValue<number>;
  readonly speed: SharedValue<{ at: number; x: number; value: number }>;
  readonly translation: SharedValue<number>;
}) {
  // The release event carries no speed, so the pull keeps its own.
  useAnimatedReaction(
    () => translation.value,
    (x) => {
      if (x === 0) {
        mode.set(PULL_FOLLOWS_FINGER);
        speed.set({ at: 0, x: 0, value: 0 });
        return;
      }
      if (mode.value !== PULL_FOLLOWS_FINGER) return;
      const at = performance.now();
      const last = speed.value;
      const elapsed = at - last.at;
      if (elapsed < 1) return;
      const value = elapsed > 100 ? 0 : ((x - last.x) / elapsed) * 1000;
      speed.set({ at, x, value: elapsed > 100 ? 0 : last.value * 0.4 + value * 0.6 });
    },
  );
  const style = useAnimatedStyle(() => ({ opacity: actionOpacity.value, height: "100%" }));
  const attach = useCallback(() => {
    activeTranslationRef.current = translation;
    return () => {
      if (activeTranslationRef.current === translation) activeTranslationRef.current = null;
    };
  }, [activeTranslationRef, translation]);

  return (
    <Animated.View ref={attach} style={style}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ fill: { height: "100%", width: "100%" } });
