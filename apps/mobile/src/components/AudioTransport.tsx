import { useGT } from "gt-react-native";
import { useState } from "react";
import { View, type GestureResponderEvent } from "react-native";

import type { usePlaybackAudioPlayer } from "../features/voice-input/usePlaybackAudioPlayer";
import { useFormattingLocale } from "../i18n/formattingLocale";
import { mediaTime } from "../lib/useMediaPreview";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { Menu } from "./ui/Menu";
import { PressScale } from "./ui/PressScale";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function railPeaks(peaks: readonly number[] | undefined, width: number) {
  if (!peaks?.length || width <= 0) return [];
  const count = Math.min(peaks.length, Math.max(1, Math.floor(width / 4)));
  const stride = peaks.length / count;
  return Array.from({ length: count }, (_, index) => {
    let peak = 0;
    for (let i = Math.round(index * stride); i < Math.round((index + 1) * stride); i++) {
      peak = Math.max(peak, peaks[i] ?? 0);
    }
    return { index, height: 3 + Math.round(peak * 23) };
  });
}

type Playback = ReturnType<typeof usePlaybackAudioPlayer>;

function AudioRail(props: {
  readonly playback: Playback;
  readonly duration: number;
  readonly peaks?: readonly number[];
}) {
  const gt = useGT();
  const { playback, duration } = props;
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const bars = railPeaks(props.peaks, width);
  const clamp = (time: number) => Math.max(0, Math.min(duration, time));
  const position = clamp(drag ?? playback.currentTime);
  const progress = duration > 0 ? position / duration : 0;
  const enabled = duration > 0 && !playback.busy && !playback.failed;
  const timeAt = (event: GestureResponderEvent) =>
    clamp((event.nativeEvent.locationX / width) * duration);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={gt`Audio position`}
      accessibilityState={{ disabled: !enabled }}
      accessibilityValue={{
        min: 0,
        max: duration,
        now: position,
        text:
          duration > 0 ? `${mediaTime(position)} / ${mediaTime(duration)}` : mediaTime(position),
      }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (enabled)
          playback.seek(clamp(position + (nativeEvent.actionName === "increment" ? 5 : -5)));
      }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => enabled && width > 0}
      onResponderGrant={(event) => setDrag(timeAt(event))}
      onResponderMove={(event) => setDrag(timeAt(event))}
      onResponderRelease={(event) => {
        setDrag(null);
        if (enabled) playback.seek(timeAt(event));
      }}
      onResponderTerminate={() => setDrag(null)}
      className="min-h-12 min-w-0 flex-1 justify-center"
      style={{ direction: "ltr" }}
    >
      <View pointerEvents="none" className="h-7 justify-center">
        {bars.length > 0 ? (
          <View className="flex-row items-center justify-between">
            {bars.map(({ index, height }) => (
              <View
                key={index}
                className={
                  (index + 0.5) / bars.length <= progress
                    ? "rounded-full bg-primary"
                    : "rounded-full bg-foreground/35"
                }
                style={{ width: 2.5, height }}
              />
            ))}
          </View>
        ) : (
          <View className="h-1 overflow-hidden rounded-full bg-foreground/20">
            <View
              className="h-full rounded-full bg-primary"
              style={{ width: `${progress * 100}%` }}
            />
          </View>
        )}
        {duration > 0 ? (
          <View
            className={
              bars.length > 0
                ? "absolute -ml-0.5 h-7 w-1 rounded-full bg-primary"
                : "absolute -ml-1.5 size-3 rounded-full bg-primary"
            }
            style={{ left: `${progress * 100}%` }}
          />
        ) : null}
      </View>
      {playback.failed || playback.busy ? (
        <AppText
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          numberOfLines={1}
          className={
            playback.failed ? "text-xs text-danger-foreground" : "text-xs text-foreground-muted"
          }
        >
          {playback.failed ? gt`Retry audio` : gt`Loading…`}
        </AppText>
      ) : (
        <View pointerEvents="none" className="flex-row justify-between">
          <AppText
            numberOfLines={1}
            className="shrink text-xs tabular-nums text-foreground-secondary"
            adjustsFontSizeToFit
          >
            {mediaTime(position)}
          </AppText>
          <AppText
            numberOfLines={1}
            className="shrink text-xs tabular-nums text-foreground-muted"
            adjustsFontSizeToFit
          >
            {duration > 0 ? `−${mediaTime(duration - position)}` : "--:--"}
          </AppText>
        </View>
      )}
    </View>
  );
}

export function AudioTransport(props: {
  readonly playback: Playback;
  readonly duration: number;
  readonly peaks?: readonly number[];
  readonly onOpen?: () => void;
  readonly onLongPress?: () => void;
}) {
  const gt = useGT();
  const { playback } = props;
  const format = new Intl.NumberFormat(useFormattingLocale());
  const speed = format.format(playback.speed);
  const name = gt`Audio`;
  return (
    <View className="min-h-16 flex-row items-center gap-2 px-2 py-2">
      <PressScale
        accessibilityRole="button"
        accessibilityLabel={
          playback.playing ? gt`Pause audio` : playback.failed ? gt`Retry audio` : gt`Play audio`
        }
        accessibilityState={{ busy: playback.busy }}
        onPress={playback.toggle}
        onLongPress={props.onLongPress}
        contentClassName="size-11 items-center justify-center rounded-full bg-primary"
      >
        <SymbolView
          name={playback.playing ? "pause.fill" : playback.failed ? "arrow.clockwise" : "play.fill"}
          size={19}
          type="monochrome"
          tintColorClassName="accent-primary-foreground"
          style={{ marginLeft: playback.playing || playback.failed ? 0 : 2 }}
        />
      </PressScale>
      <AudioRail
        playback={playback}
        duration={playback.duration || props.duration}
        peaks={props.peaks}
      />
      <Menu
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
        <View className="h-11 w-12 justify-center">
          <AppText
            numberOfLines={1}
            adjustsFontSizeToFit
            className="overflow-hidden rounded-full bg-subtle px-1 py-1 text-center font-t3-medium text-xs tabular-nums text-foreground"
          >
            {gt`${{ speed }}×`}
          </AppText>
        </View>
      </Menu>
      {props.onOpen ? (
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ name }}`}
          onPress={props.onOpen}
          onLongPress={props.onLongPress}
          className="-ml-2 -mr-2"
          contentClassName="size-11 items-center justify-center"
        >
          <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
        </PressScale>
      ) : null}
    </View>
  );
}
