import type { MenuAction } from "@react-native-menu/menu";
import type { ComponentProps } from "react";
import { type ColorValue, Pressable, StyleSheet } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { useMobileMotion } from "../../components/ui/Motion";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";

export type SwipeTone = "done" | "later" | "keep" | "mark" | "copy" | "back" | "danger";

/** One color per action wherever it sits in the pull, each dark enough for white in both themes. */
const TONE_COLORS: Record<SwipeTone, string> = {
  done: "#2f7d57",
  later: "#6b57a8",
  keep: "#2f66b0",
  mark: "#96681c",
  copy: "#54606e",
  back: "#3d6f8c",
  danger: "#b3413b",
};
const QUIET_COLOR = { dark: "#45423d", light: "#8a857d" };

export interface SwipeAction {
  readonly accessibilityLabel: string;
  readonly icon: ComponentProps<typeof SymbolView>["name"];
  readonly label: string;
  readonly tone: SwipeTone;
  /** What the button in the strip opens. Letting go of a pull runs `onPress` instead. */
  readonly menu?: {
    readonly actions: MenuAction[];
    readonly onPressAction: NonNullable<ComponentProps<typeof Menu>["onPressAction"]>;
    readonly title?: string;
  };
  /** Omitted for a button that only opens its menu. */
  readonly onPress?: () => void;
}

export const PULL_FOLLOWS_FINGER = 0;
/** Let go: the color and icon hold while the row settles over them. */
export const PULL_LET_GO = 1;
export const PULL_STRIP_OPEN = 2;

const FIRST_STOP = 68;
const STOP_STEP = 68;
/** How far back a pull goes before it gives up a stage, so a still finger cannot flicker one. */
const STOP_SLACK = 8;
const GLYPH_WIDTH = 80;

/** How far each stage starts, in dp. The strip comes last, where the row has mostly left. */
export function pullStops(actionCount: number, stripCount: number, rowWidth: number) {
  const stages = Array.from({ length: actionCount }, (_, index) => FIRST_STOP + STOP_STEP * index);
  const last = stages.at(-1) ?? 0;
  return {
    stages,
    strip: stripCount > 0 ? Math.max(last + STOP_STEP, Math.min(rowWidth * 0.76, 320)) : Infinity,
  };
}

/**
 * What a pulled row uncovers. The pull picks one action at a time and says which by color and icon;
 * pulling on, or a flick, lays every action out in a strip instead.
 */
export function SwipePull(props: {
  readonly actions: ReadonlyArray<SwipeAction>;
  readonly strip: ReadonlyArray<SwipeAction>;
  readonly stops: ReturnType<typeof pullStops>;
  readonly backgroundColor: ColorValue;
  readonly translation: SharedValue<number>;
  readonly mode: SharedValue<number>;
  /** 0 before the first stage, then the picked action's number, then one more for the strip. */
  readonly stage: SharedValue<number>;
  readonly onStage: (stage: number) => void;
  readonly onStripPress: (action: SwipeAction) => void;
  readonly onStripClose: () => void;
}) {
  const { actions, mode, onStage, stage, stops, strip, translation } = props;
  const { colorScheme } = useControlTheme();
  const quiet = QUIET_COLOR[colorScheme === "dark" ? "dark" : "light"];
  const stripStage = actions.length + 1;
  const colors = [
    quiet,
    ...actions.map((action) => TONE_COLORS[action.tone]),
    props.backgroundColor as string,
  ];
  const fill = useSharedValue(quiet);
  const { stages: stageStops, strip: stripStop } = stops;

  useAnimatedReaction(
    () => {
      if (mode.get() === PULL_STRIP_OPEN) return stripStage;
      if (mode.get() === PULL_LET_GO) return -1;
      const pulled = -translation.get();
      const reached = (stop: number, at: number) =>
        pulled >= stop - (stage.get() >= at ? STOP_SLACK : 0);
      if (reached(stripStop, stripStage)) return stripStage;
      let next = 0;
      for (let index = 0; index < stageStops.length; index += 1) {
        if (reached(stageStops[index]!, index + 1)) next = index + 1;
      }
      return next;
    },
    (next, previous) => {
      if (next < 0 || (next === stage.get() && previous !== null)) return;
      if (mode.get() === PULL_FOLLOWS_FINGER && next !== stage.get()) scheduleOnRN(onStage, next);
      stage.set(next);
      fill.set(
        withTiming(colors[next]!, {
          duration: MOBILE_MOTION.exit,
          easing: MOBILE_EASING.arrive,
          reduceMotion: ReduceMotion.Never,
        }),
      );
    },
  );
  const fillStyle = useAnimatedStyle(() => ({ backgroundColor: fill.get() }));
  const stripStyle = useAnimatedStyle(() => ({
    pointerEvents: stage.get() === stripStage ? "auto" : "none",
  }));

  return (
    <Animated.View style={[StyleSheet.absoluteFill, fillStyle]}>
      {actions.map((action, index) => (
        <PullGlyph
          key={action.label}
          action={action}
          position={index + 1}
          firstStop={stageStops[0]!}
          stage={stage}
          translation={translation}
        />
      ))}
      {strip.length > 0 ? (
        <Animated.View style={[StyleSheet.absoluteFill, styles.strip, stripStyle]}>
          {strip.map((action, index) => (
            <StripButton
              key={action.label}
              action={action}
              index={index}
              stage={stage}
              stripStage={stripStage}
              onPress={props.onStripPress}
              onClose={props.onStripClose}
            />
          ))}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/** Icons trade places along the pull: the next one comes from the edge as the last one leaves. */
function PullGlyph(props: {
  readonly action: SwipeAction;
  readonly position: number;
  readonly firstStop: number;
  readonly stage: SharedValue<number>;
  readonly translation: SharedValue<number>;
}) {
  const { firstStop, position, stage, translation } = props;
  const { reduced } = useMobileMotion();
  const travel = reduced ? 0 : 22;
  const place = useDerivedValue(() =>
    withTiming(Math.max(-1, Math.min(1, position - Math.max(stage.get(), 1))), {
      duration: MOBILE_MOTION.swap,
      easing: MOBILE_EASING.enter,
      reduceMotion: ReduceMotion.Never,
    }),
  );
  const style = useAnimatedStyle(() => {
    const near = interpolate(
      -translation.get(),
      [firstStop * 0.4, firstStop],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      opacity: (1 - Math.abs(place.get())) * near,
      transform: [{ translateX: place.get() * travel }, { scale: 0.86 + 0.14 * near }],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={[styles.glyph, style]}
    >
      <SymbolView name={props.action.icon} size={22} tintColor="#ffffff" type="monochrome" />
      <Text
        className="text-3xs font-t3-medium"
        maxFontSizeMultiplier={1.1}
        numberOfLines={1}
        style={styles.glyphLabel}
      >
        {props.action.label}
      </Text>
    </Animated.View>
  );
}

function StripButton(props: {
  readonly action: SwipeAction;
  readonly index: number;
  readonly stage: SharedValue<number>;
  readonly stripStage: number;
  readonly onPress: (action: SwipeAction) => void;
  readonly onClose: () => void;
}) {
  const { action, index, stage, stripStage } = props;
  const { reduced } = useMobileMotion();
  const travel = reduced ? 0 : 20;
  const shown = useDerivedValue(() => {
    const open = stage.get() === stripStage;
    return withDelay(
      open && !reduced ? index * 28 : 0,
      withTiming(open ? 1 : 0, {
        duration: open ? MOBILE_MOTION.enter : MOBILE_MOTION.press,
        easing: open ? MOBILE_EASING.enter : MOBILE_EASING.arrive,
        reduceMotion: ReduceMotion.Never,
      }),
      ReduceMotion.Never,
    );
  });
  const style = useAnimatedStyle(() => ({
    opacity: shown.get(),
    transform: [{ translateX: (1 - shown.get()) * travel }],
  }));
  const danger = action.tone === "danger";
  const button = (
    <Pressable
      accessibilityLabel={action.accessibilityLabel}
      accessibilityRole="button"
      onPress={action.menu ? undefined : () => props.onPress(action)}
      style={({ pressed }) => [styles.stripButton, { opacity: pressed ? 0.55 : 1 }]}
    >
      <SymbolView
        name={action.icon}
        size={22}
        tintColorClassName={danger ? "accent-danger-foreground" : "accent-foreground"}
        type="monochrome"
      />
      <Text
        className={
          danger
            ? "text-3xs font-t3-medium text-danger-foreground"
            : "text-3xs font-t3-medium text-foreground-secondary"
        }
        maxFontSizeMultiplier={1.1}
        numberOfLines={1}
      >
        {action.label}
      </Text>
    </Pressable>
  );
  return (
    <Animated.View style={[styles.stripSlot, style]}>
      {action.menu ? (
        <Menu
          actions={action.menu.actions}
          onPressAction={(event) => {
            props.onClose();
            action.menu?.onPressAction(event);
          }}
          title={action.menu.title}
          style={styles.fill}
        >
          {button}
        </Menu>
      ) : (
        button
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { height: "100%", width: "100%" },
  glyph: {
    alignItems: "center",
    bottom: 0,
    gap: 2,
    justifyContent: "center",
    position: "absolute",
    right: 0,
    top: 0,
    width: GLYPH_WIDTH,
  },
  glyphLabel: { color: "#ffffff" },
  strip: { flexDirection: "row", paddingHorizontal: 8 },
  stripSlot: { flex: 1, height: "100%" },
  stripButton: {
    alignItems: "center",
    gap: 2,
    height: "100%",
    justifyContent: "center",
    width: "100%",
  },
});
