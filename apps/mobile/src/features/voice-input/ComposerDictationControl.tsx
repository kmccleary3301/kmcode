import type { VoiceInputErrorCode, VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { use, useEffect, useRef, useSyncExternalStore } from "react";
import { AccessibilityInfo, Linking, Platform, Pressable, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming, type SharedValue } from "react-native-reanimated";

import { LEVEL_TIMING, SHORT_FADE_IN, useMobileMotion } from "../../components/ui/Motion";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { voiceInputAtom } from "./VoiceInputProvider";

type MeterProps = { readonly audioLevels: SharedValue<ReadonlyArray<number>> };

// The recorder publishes every 80 ms. Settle before the next sample so pauses stay visible.
const ATTACK = { ...LEVEL_TIMING, duration: 52 };
const RELEASE = { ...LEVEL_TIMING, duration: 80 };

function WaveformBar({
  audioLevels,
  index,
  count,
  reduced,
}: MeterProps & {
  readonly index: number;
  readonly count: number;
  readonly reduced: boolean;
}) {
  const tint = Math.min(1, 0.22 + ((index + 0.5) / count) * 2.2);
  const height = count === VOICE_WAVEFORM_SAMPLE_COUNT ? 18 : 14;
  const animatedStyle = useAnimatedStyle(() => {
    const samples = audioLevels.value;
    const slot = reduced ? samples.length - 1 : samples.length - count + index;
    const sample = samples[slot] ?? 0;
    const signal = Math.max(0, sample - 0.01);
    const level = (signal * 1.65) / (1 + signal * 0.65);
    const timing = sample > (samples[slot - 1] ?? 0) ? ATTACK : RELEASE;
    return {
      opacity: withTiming(tint * (0.32 + level * 0.68), timing),
      transform: [
        {
          scaleY: reduced ? 0.35 : withTiming((2.5 + level * (height - 2.5)) / height, timing),
        },
      ],
    };
  });
  return (
    <Animated.View
      className="rounded-full bg-foreground"
      style={[{ width: 2.5, height }, animatedStyle]}
    />
  );
}

function VoiceWaveform({ audioLevels, compact }: MeterProps & { readonly compact?: boolean }) {
  const { reduced } = useMobileMotion();
  const count = compact ? 8 : VOICE_WAVEFORM_SAMPLE_COUNT;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="flex-row items-center justify-between"
      style={{ width: compact ? 32 : 90, height: compact ? 14 : 18, direction: "ltr" }}
    >
      {Array.from({ length: count }, (_, index) => (
        <WaveformBar
          key={index}
          audioLevels={audioLevels}
          index={index}
          count={count}
          reduced={reduced}
        />
      ))}
    </View>
  );
}

export function CompactVoiceWaveform(props: MeterProps) {
  return <VoiceWaveform {...props} compact />;
}

export function ComposerDictationLevelPill(props: MeterProps) {
  const { session } = useAtomValue(voiceInputAtom);
  const preview = useSyncExternalStore(session.subscribePreview, session.getPreview);
  const live = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().state.phase === "recording",
  );
  return (
    <View pointerEvents="none" className="max-w-full items-center">
      <Animated.View
        entering={SHORT_FADE_IN}
        className={cn(
          "max-w-full flex-row items-center gap-3 rounded-[18px] border border-raised-border bg-raised px-3 py-2 shadow-md shadow-black/10",
          preview && "w-[320px]",
        )}
      >
        {preview ? (
          <Animated.View
            entering={SHORT_FADE_IN}
            className="min-w-0 flex-1 flex-row items-center gap-0.5"
          >
            <Text
              className="min-w-0 shrink text-base text-foreground/80"
              numberOfLines={1}
              ellipsizeMode="head"
              accessibilityLiveRegion="none"
            >
              {preview}
            </Text>
            {live ? <View className="h-4 w-[1.5px] rounded-full bg-foreground" /> : null}
          </Animated.View>
        ) : null}
        <View style={{ opacity: live ? 1 : 0.45 }}>
          <VoiceWaveform audioLevels={props.audioLevels} />
        </View>
      </Animated.View>
    </View>
  );
}

function VoiceActionButton(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly icon: AppSymbolName;
  readonly loading?: boolean;
  readonly onPress: () => void;
  readonly onCancel?: (() => void) | undefined;
  readonly holdToRecord?: boolean;
}) {
  const { scale } = useAndroidControlSizing();
  const gt = useGT();
  const loading = props.loading === true;
  const touchIcon = useRef<AppSymbolName | null>(null);
  const { session } = useAtomValue(voiceInputAtom);
  const release = useRef<(() => void) | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finish a held capture if navigation removes its press target
  useEffect(() => () => release.current?.(), []);
  const iconSize = Math.round((props.size === "large" ? 24 : 20) * scale);

  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy: props.loading, disabled: props.disabled && !loading }}
      className={cn(
        "size-[44px] shrink-0 items-center justify-center",
        !props.disabled && "active:opacity-70",
      )}
      accessibilityActions={
        props.onCancel ? [{ name: "cancel", label: gt`Cancel dictation` }] : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "cancel") props.onCancel?.();
      }}
      delayLongPress={props.holdToRecord ? 280 : 500}
      onLongPress={
        props.holdToRecord
          ? () => {
              release.current = session.hold(props.onPress);
            }
          : props.onCancel
      }
      onPressOut={() => {
        const finish = release.current;
        release.current = undefined;
        finish?.();
      }}
      disabled={props.disabled && !loading}
      onTouchStart={() => {
        touchIcon.current = props.disabled ? null : props.icon;
      }}
      onPress={(event) => {
        // Keep the native button focused, but never let a cancelled Stop gesture start the mic.
        if (typeof event.nativeEvent.identifier === "number" && touchIcon.current !== props.icon)
          return;
        if (!props.disabled) props.onPress();
      }}
      style={{ opacity: props.disabled && !props.loading ? 0.4 : 1 }}
    >
      {props.loading ? (
        <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
      ) : (
        <SymbolView
          name={props.icon}
          size={iconSize}
          tintColorClassName={
            props.icon === "stop.fill" ? "accent-danger-foreground" : "accent-icon"
          }
          type="monochrome"
        />
      )}
    </Pressable>
  );
}

/**
 * What a failed dictation has to say. Silence is not a failure: it is a quiet note that clears
 * itself. `floating` gives the row its own surface for use above the composer, so it adds no height.
 */
export function ComposerDictationError(props: {
  readonly error: string | null;
  readonly code?: VoiceInputErrorCode | undefined;
  readonly floating?: boolean;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const heardNothing = props.error !== null && props.code === "no-speech";
  const { session } = useAtomValue(voiceInputAtom);
  const note = heardNothing ? props.error : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notify the session and VoiceOver when the note first becomes visible
  useEffect(() => {
    if (note === null || !session.showSilenceNote()) return;
    // Live regions reach TalkBack; VoiceOver needs an explicit announcement.
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(note);
  }, [note, session]);
  if (!props.error) return null;
  return (
    <View
      className={cn(
        "min-w-0 flex-row items-center gap-2 px-4 py-3",
        props.floating && "rounded-3xl bg-raised shadow-md shadow-black/10",
      )}
    >
      <Text
        accessibilityLiveRegion="polite"
        accessibilityRole={heardNothing ? undefined : "alert"}
        className={cn(
          "min-w-0 flex-1 text-sm",
          heardNothing ? "text-foreground-muted" : "text-danger-foreground",
        )}
      >
        {props.error}
      </Text>
      {heardNothing ? null : (
        <Pressable
          accessibilityLabel={gt`Dismiss voice input error`}
          accessibilityRole="button"
          className="size-7 items-center justify-center active:opacity-70"
          hitSlop={8}
          onPress={props.onDismiss}
        >
          <SymbolView
            name="xmark"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      )}
    </View>
  );
}

/**
 * Single-slot dictation button: mic when idle or errored, stop while recording,
 * and a non-tappable spinner while preparing or finishing.
 */
export function ComposerDictationButton(props: {
  readonly size?: "regular" | "large";
  readonly state: VoiceInputState;
  readonly statusLabel: string | null;
  readonly rawAudio?: boolean;
  readonly isAvailable: boolean;
  readonly disabled?: boolean;
  readonly onStart: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const phase = props.state.phase;
  if (!props.isAvailable) {
    if (phase !== "error" || props.state.errorCode === "no-speech") return null;
    const closeInspectorSheet = use(InspectorSheetContext);
    const openVoice = () => navigation.navigate("SettingsVoice");
    return (
      <VoiceActionButton
        size={props.size}
        accessibilityLabel={gt`Voice`}
        icon="gearshape"
        onPress={closeInspectorSheet ? () => closeInspectorSheet(openVoice) : openVoice}
      />
    );
  }

  const openSettings = phase === "error" && props.state.errorAction === "settings";
  const busy = phase === "preparing" || phase === "transcribing" || phase === "post-processing";
  const recording = phase === "recording";

  return (
    <VoiceActionButton
      size={props.size}
      accessibilityLabel={
        busy
          ? (props.statusLabel ?? gt`Preparing voice input`)
          : recording
            ? gt`Stop voice input`
            : openSettings
              ? gt`Open microphone settings`
              : props.rawAudio
                ? gt`Raw audio`
                : gt`Start dictation`
      }
      disabled={busy || (!recording && props.disabled)}
      icon={recording ? "stop.fill" : "mic"}
      loading={busy}
      holdToRecord={!busy && !recording && !openSettings}
      onCancel={busy || recording ? props.onCancel : undefined}
      onPress={
        recording
          ? props.onStop
          : openSettings
            ? () => {
                props.onCancel();
                void Linking.openSettings();
              }
            : props.onStart
      }
    />
  );
}
