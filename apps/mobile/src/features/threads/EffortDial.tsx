import * as Haptics from "expo-haptics";
import { useState } from "react";
import { I18nManager, View } from "react-native";
import {
  GestureDetector,
  useExclusiveGestures,
  usePanGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { AppText as Text } from "../../components/ui/AppText";
import { MotionSwap } from "../../components/ui/Motion";
import { MOBILE_TRANSITION } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";

const SHORTEST_BAR = 12;
const TALLEST_BAR = 36;

/** Options whose choices run from least to most, so they can sit on one scale. */
const LEVEL_OPTION_IDS = new Set(["effort", "reasoningEffort", "reasoning", "thinking"]);

export function isEffortScale(descriptorId: string, choiceCount: number): boolean {
  return LEVEL_OPTION_IDS.has(descriptorId) && choiceCount >= 3;
}

interface EffortChoice {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

function tick(top: boolean) {
  const feedback = top
    ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    : Haptics.selectionAsync();
  feedback.catch(() => undefined);
}

/** Every effort level on one scale: tap a bar or slide across them. */
export function EffortDial(props: {
  readonly label: string;
  readonly choices: ReadonlyArray<EffortChoice>;
  readonly selected: string | undefined;
  readonly onSelect: (id: string) => void;
}) {
  const { choices } = props;
  const width = useSharedValue(0);
  const under = useSharedValue(-1);
  const rtl = I18nManager.isRTL;
  const count = choices.length;
  // The bar under the finger, until it lifts and the choice is made.
  const [preview, setPreview] = useState<number | null>(null);
  const selectedIndex = choices.findIndex((choice) => choice.id === props.selected);
  const shownIndex = preview ?? selectedIndex;
  const shown = choices[shownIndex];
  const describes = choices.some((choice) => choice.description);

  const previewChoice = (index: number) => {
    setPreview(index);
    tick(index === count - 1);
  };
  const moveTo = (x: number) => {
    "worklet";
    const span = width.get();
    if (!span) return;
    const fraction = (rtl ? span - x : x) / span;
    const index = Math.min(count - 1, Math.max(0, Math.floor(fraction * count)));
    if (index === (under.get() < 0 ? selectedIndex : under.get())) return;
    under.set(index);
    scheduleOnRN(previewChoice, index);
  };
  const commit = (index: number) => {
    const choice = choices[index];
    setPreview(null);
    if (choice && choice.id !== props.selected) props.onSelect(choice.id);
  };
  const settle = (canceled: boolean) => {
    "worklet";
    if (under.get() < 0) return;
    scheduleOnRN(commit, canceled ? -1 : under.get());
    under.set(-1);
  };
  const step = (by: number) => {
    const choice = choices[selectedIndex + by];
    if (choice) props.onSelect(choice.id);
  };

  const pan = usePanGesture({
    activeOffsetX: [-6, 6],
    failOffsetY: [-12, 12],
    onActivate: (event) => moveTo(event.x),
    onUpdate: (event) => moveTo(event.x),
    onDeactivate: (event) => settle(event.canceled),
  });
  const tap = useTapGesture({
    onActivate: (event) => {
      moveTo(event.x);
      settle(false);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);

  return (
    <View className="gap-2 px-4 pb-4 pt-3">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="shrink text-base text-foreground" numberOfLines={1}>
          {props.label}
        </Text>
        <MotionSwap value={shown?.label ?? ""} className="shrink items-end justify-center">
          {(label) => (
            <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
              {label}
            </Text>
          )}
        </MotionSwap>
      </View>
      <GestureDetector gesture={gesture}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={props.label}
          accessibilityValue={{ text: choices[selectedIndex]?.label ?? "" }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) =>
            step(event.nativeEvent.actionName === "increment" ? 1 : -1)
          }
          className="h-12 flex-row items-end"
          onLayout={(event) => {
            width.set(event.nativeEvent.layout.width);
          }}
        >
          {choices.map((choice, index) => (
            <View
              key={choice.id}
              className="flex-1 overflow-hidden rounded-lg bg-subtle"
              style={{
                height:
                  SHORTEST_BAR +
                  ((TALLEST_BAR - SHORTEST_BAR) * index) / Math.max(1, choices.length - 1),
                // The gap is inside each bar's share of the width, so there is no dead space.
                marginHorizontal: 2,
              }}
            >
              <Animated.View
                className="absolute inset-0 bg-primary"
                style={{
                  opacity: index > shownIndex ? 0 : 0.3 + (0.7 * (index + 1)) / (shownIndex + 1),
                  transitionProperty: "opacity",
                  transitionDuration: MOBILE_MOTION.adjust,
                  transitionTimingFunction: MOBILE_TRANSITION.enter,
                }}
              />
            </View>
          ))}
        </View>
      </GestureDetector>
      {describes ? (
        <MotionSwap value={shown?.description ?? " "}>
          {(text) => (
            <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
              {text}
            </Text>
          )}
        </MotionSwap>
      ) : null}
    </View>
  );
}
