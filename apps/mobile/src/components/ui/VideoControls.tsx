import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";
import type { VideoClock } from "../../lib/useVideoClock";
import { SymbolView } from "./AppSymbol";
import { AppText } from "./AppText";
import { MotionSwap } from "./Motion";
import { PressScale } from "./PressScale";
import { SegmentedControl } from "./SegmentedControl";

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3, 4].map((value) => ({ value, label: `${value}×` }));
const SKIP_SECONDS = 5;
const THUMB = 14;
const TRACK = 4;
const GRABBED = 1.5;

function clockTime(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(value / 60);
  const rest = String(value % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}:${rest}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}

/** Renders once a second, not once a frame. */
function Elapsed(props: { readonly position: SharedValue<number>; readonly length: number }) {
  const { position } = props;
  const [second, setSecond] = useState(0);
  useAnimatedReaction(
    // The clock and the player round a whole second differently.
    () => Math.floor(position.get() + 0.02),
    (now, before) => {
      if (now !== before) scheduleOnRN(setSecond, now);
    },
  );
  return (
    <View>
      {/* The longest it gets, so the line beside it never moves. */}
      <AppText aria-hidden className="text-sm tabular-nums opacity-0">
        {clockTime(props.length)}
      </AppText>
      {/* Digits differ a little in width, so it may reach past that rather than wrap. */}
      <AppText
        numberOfLines={1}
        className="absolute -left-4 right-0 text-right text-sm text-white tabular-nums"
      >
        {clockTime(Math.min(second, props.length))}
      </AppText>
    </View>
  );
}

function Scrubber(props: { readonly clock: VideoClock }) {
  const gt = useGT();
  const { position, duration, buffered, length, grab, jump, release, skip } = props.clock;
  const width = useSharedValue(0);
  const grabbed = useSharedValue(0);
  const ease = (to: 0 | 1) => {
    "worklet";
    const time = to === 1 ? MOBILE_MOTION.press : MOBILE_MOTION.exit;
    grabbed.set(withTiming(to, { duration: time, easing: MOBILE_EASING.enter }));
  };
  const share = (seconds: number) => {
    "worklet";
    return duration.get() > 0 ? Math.min(seconds / duration.get(), 1) : 0;
  };
  const moveTo = (x: number) => {
    "worklet";
    if (width.get() > 0) jump((x / width.get()) * duration.get());
  };
  const pan = usePanGesture({
    minDistance: 0,
    shouldCancelWhenOutside: false,
    onBegin: (event) => {
      grab();
      ease(1);
      moveTo(event.x);
    },
    onUpdate: (event) => moveTo(event.x),
    onFinalize: () => {
      ease(0);
      release();
    },
  });
  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: 1 + grabbed.get() * (GRABBED - 1) }],
  }));
  const bufferedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (share(buffered.get()) - 1) * width.get() }],
  }));
  const playedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (share(position.get()) - 1) * width.get() }],
  }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: share(position.get()) * width.get() - THUMB / 2 },
      { scale: 1 + grabbed.get() * (GRABBED - 1) },
    ],
  }));
  return (
    <GestureDetector gesture={pan}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={gt`Video position`}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) =>
          skip(nativeEvent.actionName === "increment" ? SKIP_SECONDS : -SKIP_SECONDS)
        }
        pointerEvents={length > 0 ? "auto" : "none"}
        className="h-12 flex-1 justify-center"
        onLayout={(event) => width.set(event.nativeEvent.layout.width)}
      >
        <Animated.View
          className="overflow-hidden rounded-full bg-white/20"
          style={[{ height: TRACK }, trackStyle]}
        >
          <Animated.View className="absolute inset-0 bg-white/25" style={bufferedStyle} />
          <Animated.View className="absolute inset-0 bg-white" style={playedStyle} />
        </Animated.View>
        <Animated.View
          className="absolute left-0 rounded-full bg-white"
          style={[{ width: THUMB, height: THUMB }, thumbStyle]}
        />
      </View>
    </GestureDetector>
  );
}

/** What stands at the foot of a video: play, where it is, sound and speed. */
export function VideoControls(props: {
  readonly clock: VideoClock;
  readonly playing: boolean;
  readonly muted: boolean;
  readonly speed: number;
  readonly bottomInset: number;
  readonly onPlayPause: () => void;
  readonly onMute: () => void;
  readonly onSpeed: (speed: number) => void;
}) {
  const gt = useGT();
  const { clock, muted } = props;
  const state = props.playing ? "pause.fill" : clock.ended ? "arrow.counterclockwise" : "play.fill";
  return (
    <View className="bg-black/85" style={{ paddingBottom: props.bottomInset + 12 }}>
      <View className="flex-row items-center px-2 pt-1">
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={props.playing ? gt`Pause` : clock.ended ? gt`Play again` : gt`Play`}
          onPress={props.onPlayPause}
          contentClassName="size-12 items-center justify-center"
        >
          <MotionSwap icon value={state} className="size-[26px] items-center justify-center">
            {(name) => <SymbolView name={name} size={26} tintColor="#ffffff" type="monochrome" />}
          </MotionSwap>
        </PressScale>
        <View className="flex-1 flex-row items-center gap-4 px-1">
          <Elapsed position={clock.position} length={clock.length} />
          <Scrubber clock={clock} />
          <AppText
            className={`text-sm text-white/70 tabular-nums ${clock.length > 0 ? "" : "opacity-0"}`}
          >
            {clockTime(clock.length)}
          </AppText>
        </View>
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={muted ? gt`Turn sound on` : gt`Turn sound off`}
          onPress={props.onMute}
          contentClassName="size-12 items-center justify-center"
        >
          <MotionSwap
            icon
            value={muted ? "speaker.slash" : "speaker.wave.2"}
            className="size-[22px] items-center justify-center"
          >
            {(name) => <SymbolView name={name} size={22} tintColor="#ffffff" type="monochrome" />}
          </MotionSwap>
        </PressScale>
      </View>
      <SegmentedControl
        className="px-4 pt-1"
        variant="media"
        options={SPEEDS.map((speed) => ({
          ...speed,
          accessibilityLabel: gt`Speed ${{ speed: speed.label }}`,
        }))}
        selected={props.speed}
        onSelect={props.onSpeed}
      />
    </View>
  );
}
