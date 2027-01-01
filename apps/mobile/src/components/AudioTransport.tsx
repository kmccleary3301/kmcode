import { audioBarHeights } from "@t3tools/client-runtime/media-source";
import { useGT } from "gt-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { MenuView } from "@react-native-menu/menu";
import {
  GestureDetector,
  useExclusiveGestures,
  usePanGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import type { AudioPlayback } from "../features/voice-input/usePlaybackAudioPlayer";
import { useFormattingLocale } from "../i18n/formattingLocale";
import { MOBILE_EASING } from "../lib/easing";
import { useMobileMotion } from "./ui/Motion";
import { mediaTime } from "../lib/useMediaPreview";
import { useStableCallback } from "../lib/useStableCallback";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { Menu } from "./ui/Menu";
import { PressScale } from "./ui/PressScale";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const DETAIL_SCALE = 3;
const ThemedSvg = withUniwind(Svg);

function useAudioClock(playback: AudioPlayback, duration: number, reduced: boolean) {
  const { currentTime, speed, advancing, busy, seeking, failed } = playback;
  const clock = useSharedValue(currentTime);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interpolate native audio reports on the UI thread, never beyond two missing reports
  useEffect(() => {
    scheduleOnUI(() => {
      cancelAnimation(clock);
      if ((busy || failed) && !seeking) return;
      const time = Math.min(duration, Math.max(0, currentTime));
      if (!advancing || reduced || time === duration) {
        clock.set(time);
        return;
      }
      // Correct ordinary report jitter over the next half second, not in a visible step.
      if (Math.abs(clock.get() - time) > speed * 0.5) clock.set(time);
      const target = Math.min(duration, time + speed * 0.5);
      clock.set(
        withTiming(target, {
          duration: ((target - time) * 1000) / speed,
          easing: Easing.linear,
          reduceMotion: ReduceMotion.Never,
        }),
      );
    });
  }, [clock, currentTime, duration, speed, advancing, busy, seeking, failed, reduced]);
  return clock;
}

function waveformPath(peaks: readonly number[], width: number, height: number) {
  const bars = audioBarHeights(peaks, Math.max(1, Math.floor(width / 4)));
  const step = width / bars.length;
  let path = "";
  for (const [index, bar] of bars.entries()) {
    const length = Math.max(0.1, ((bar.height - 2) / 22) * (height - 2.5));
    path += `M${(index + 0.5) * step} ${(height - length) / 2}v${length}`;
  }
  return path;
}

function AudioRail(props: {
  readonly playback: AudioPlayback;
  readonly duration: number;
  readonly peaks?: readonly number[];
  readonly detail: boolean;
  readonly width: number;
  readonly height: number;
  readonly second: number;
  readonly setSecond: (second: number) => void;
}) {
  const gt = useGT();
  const { playback, duration, peaks, detail, width, height } = props;
  const span = detail ? width * DETAIL_SCALE : width;
  const path = peaks?.length ? waveformPath(peaks, span, height) : null;
  const enabled = duration > 0 && !playback.busy && !playback.failed;
  const { reduced } = useMobileMotion();
  const clock = useAudioClock(playback, duration, reduced);
  const focus = useDerivedValue(() => {
    const target = detail ? 1 : 0;
    return reduced ? target : withTiming(target, { duration: 220, easing: MOBILE_EASING.move });
  });
  const origin = useSharedValue(0);
  const drag = useSharedValue<number | null>(null);
  const clamp = (time: number) => {
    "worklet";
    return Math.max(0, Math.min(duration, time));
  };
  const position = useDerivedValue(() => clamp(drag.get() ?? clock.get()));
  const { second, setSecond } = props;
  const lastLabel = useSharedValue(0);
  useAnimatedReaction(
    () => Math.floor(position.get()),
    (now, before) => {
      if (now === before) return;
      const stamp = Date.now();
      if (drag.get() !== null && stamp - lastLabel.get() < 80) return;
      lastLabel.set(stamp);
      scheduleOnRN(setSecond, now);
    },
  );
  const seek = useStableCallback((time: number) => {
    if (enabled) playback.seek(clamp(time));
  });
  const commit = (time: number) => {
    "worklet";
    cancelAnimation(clock);
    clock.set(time);
    scheduleOnRN(seek, time);
  };
  const pan = usePanGesture({
    enabled,
    activeOffsetX: [-5, 5],
    failOffsetY: [-10, 10],
    shouldCancelWhenOutside: false,
    onActivate: (event) => {
      origin.set(clock.get());
      drag.set(clamp(detail ? origin.get() : (event.x / width) * duration));
    },
    onUpdate: (event) => {
      const time = detail
        ? origin.get() - (event.translationX / span) * duration
        : (event.x / width) * duration;
      drag.set(clamp(time));
    },
    onDeactivate: (event) => {
      const time = drag.get();
      if (!event.canceled && time !== null) commit(time);
      drag.set(null);
      scheduleOnRN(setSecond, Math.floor(clamp(clock.get())));
    },
  });
  const tap = useTapGesture({
    enabled,
    maxDistance: 10,
    onActivate: (event) => {
      const time = detail
        ? clock.get() + ((event.x - width / 2) / span) * duration
        : (event.x / width) * duration;
      commit(clamp(time));
    },
  });
  const gesture = useExclusiveGestures(pan, tap);

  // Slide a fixed-width clipping window over the played copy. Its contents counter-translate
  // so the two paths stay registered, without animating layout or redrawing individual bars.
  const fraction = useDerivedValue(() => (duration ? position.get() / duration : 0));
  const scale = useDerivedValue(() => (width * (1 + (DETAIL_SCALE - 1) * focus.get())) / span);
  const offset = useDerivedValue(() => fraction.get() * span * scale.get());
  const needle = useDerivedValue(() => {
    const progress = fraction.get();
    return width * (progress + (0.5 - progress) * focus.get());
  });
  const trackStyle = useAnimatedStyle(() => ({
    transformOrigin: "left center",
    transform: [{ translateX: needle.get() - offset.get() }, { scaleX: scale.get() }],
  }));
  const clipStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: needle.get() - width }],
  }));
  const playedStyle = useAnimatedStyle(() => ({
    transformOrigin: "left center",
    transform: [{ translateX: width - offset.get() }, { scaleX: scale.get() }],
  }));
  const needleStyle = useAnimatedStyle(() => ({ transform: [{ translateX: needle.get() }] }));
  const wave = (played: boolean) => (
    <ThemedSvg
      width={span}
      height={height}
      colorClassName={played ? "accent-primary" : "accent-foreground"}
    >
      <Path
        d={path ?? ""}
        stroke="currentColor"
        strokeOpacity={played ? 1 : 0.45}
        strokeWidth={2.5}
        strokeLinecap="round"
      />
    </ThemedSvg>
  );
  const elapsed = mediaTime(second);
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={gt`Audio position`}
        accessibilityState={{ disabled: !enabled }}
        accessibilityValue={{
          min: 0,
          max: duration,
          now: Math.min(duration, second),
          text: duration > 0 ? `${elapsed} / ${mediaTime(duration)}` : elapsed,
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) => {
          const step = detail ? 1 : Math.max(1, Math.min(5, Math.floor(duration / 10)));
          seek(playback.currentTime + (nativeEvent.actionName === "increment" ? step : -step));
        }}
        style={{ direction: "ltr" }}
      >
        <View pointerEvents="none" className="justify-center" style={{ height }}>
          <View className="overflow-hidden">
            {path ? (
              <Animated.View style={[{ width: span }, trackStyle]}>{wave(false)}</Animated.View>
            ) : (
              <View className="h-1 rounded-full bg-foreground/20" />
            )}
            <Animated.View className="absolute inset-0 overflow-hidden" style={clipStyle}>
              {path ? (
                <Animated.View style={[{ width: span }, playedStyle]}>{wave(true)}</Animated.View>
              ) : (
                <View className="h-full rounded-full bg-primary" />
              )}
            </Animated.View>
          </View>
          {duration > 0 ? (
            <Animated.View
              className={
                path
                  ? "absolute -ml-px w-0.5 items-center rounded-full bg-primary"
                  : "absolute -ml-1.5 size-3 rounded-full bg-primary"
              }
              style={[path ? { height: height + 4 } : null, needleStyle]}
            >
              {path ? <View className="-mt-px size-1 rounded-full bg-primary" /> : null}
            </Animated.View>
          ) : null}
        </View>
      </View>
    </GestureDetector>
  );
}

function PlaybackSpeed({ playback }: { playback: AudioPlayback }) {
  const gt = useGT();
  const format = new Intl.NumberFormat(useFormattingLocale());
  const speed = format.format(playback.speed);
  // The app-root menu portal sits behind an Android sheet.
  const SpeedMenu = Platform.OS === "android" ? MenuView : Menu;
  return (
    <SpeedMenu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`Playback speed: ${{ speed }}×`}
      title={gt`Playback speed`}
      actions={SPEEDS.map((rate) => ({
        id: String(rate),
        title: gt`${{ speed: format.format(rate) }}×`,
        state: rate === playback.speed ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent }) => playback.changeSpeed(Number(nativeEvent.event))}
    >
      <View className="h-11 w-11 justify-center">
        <AppText
          numberOfLines={1}
          adjustsFontSizeToFit
          className="overflow-hidden rounded-full bg-subtle px-1 py-1 text-center font-t3-medium text-xs tabular-nums text-foreground"
        >
          {gt`${{ speed }}×`}
        </AppText>
      </View>
    </SpeedMenu>
  );
}

export function AudioTransport(props: {
  readonly playback: AudioPlayback;
  readonly duration: number;
  readonly peaks?: readonly number[];
  readonly children?: ReactNode;
  readonly onOpen?: () => void;
  readonly onLongPress?: () => void;
}) {
  const gt = useGT();
  const { playback } = props;
  const [second, setSecond] = useState(Math.floor(playback.currentTime));
  const [width, setWidth] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const duration = playback.duration || props.duration;
  const canZoom = Boolean(props.peaks?.length && duration > 0);
  const detail = canZoom && zoomed;
  const height = props.children ? 56 : 44;
  const name = gt`Audio`;
  const total = mediaTime(duration);
  const remaining = mediaTime(duration - second);
  return (
    <View>
      <View className="min-h-16 flex-row items-center gap-2 px-2 py-1">
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={
            playback.playing ? gt`Pause audio` : playback.failed ? gt`Retry audio` : gt`Play audio`
          }
          accessibilityState={{ busy: playback.busy }}
          onPress={playback.toggle}
          onLongPress={props.onLongPress}
          className="size-11 items-center justify-center"
          contentClassName="size-10 items-center justify-center rounded-full bg-primary"
        >
          <SymbolView
            name={
              playback.playing ? "pause.fill" : playback.failed ? "arrow.clockwise" : "play.fill"
            }
            size={19}
            type="monochrome"
            tintColorClassName="accent-primary-foreground"
            style={{ marginLeft: playback.playing || playback.failed ? 0 : 2 }}
          />
        </PressScale>
        <View
          className="min-w-0 flex-1 justify-center"
          style={{ minHeight: height }}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        >
          {width > 0 ? (
            <AudioRail
              playback={playback}
              duration={duration}
              peaks={props.peaks}
              detail={detail}
              width={width}
              height={height}
              second={second}
              setSecond={setSecond}
            />
          ) : null}
        </View>
        <AppText
          accessible={false}
          numberOfLines={1}
          adjustsFontSizeToFit
          className="text-right text-xs tabular-nums text-foreground-secondary"
          style={{ direction: "ltr", width: total.length * 7 + 10 }}
        >
          {duration <= 0 ? "--:--" : second > 0 || playback.playing ? `−${remaining}` : total}
        </AppText>
        {props.onOpen ? (
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ name }}`}
            onPress={props.onOpen}
            onLongPress={props.onLongPress}
            className="-ml-2 -mr-2"
            contentClassName="size-11 items-center justify-center"
          >
            <SymbolView
              name="chevron.right"
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
          </PressScale>
        ) : null}
      </View>
      {props.children ? (
        <View className="flex-row flex-wrap items-center justify-evenly">
          <PlaybackSpeed playback={playback} />
          {props.children}
          {canZoom ? (
            <PressScale
              accessibilityRole="button"
              accessibilityLabel={detail ? gt`Zoom out` : gt`Zoom in`}
              onPress={() => setZoomed(!detail)}
              contentClassName="size-11 items-center justify-center"
            >
              <SymbolView
                name={detail ? "minus.magnifyingglass" : "plus.magnifyingglass"}
                size={18}
                tintColorClassName={detail ? "accent-primary" : "accent-foreground-secondary"}
              />
            </PressScale>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
