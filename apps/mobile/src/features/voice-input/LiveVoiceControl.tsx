import {
  getEnvironmentSpeechStreamUrl,
  openSpeechConversation,
  voiceInputBlocksSubmission,
  type SpeechConversationEvent,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import type * as WebRTC from "react-native-webrtc";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { useFocusEffect } from "@react-navigation/native";
import { useSharedValue } from "react-native-reanimated";
import { appAtomRegistry } from "../../state/atom-registry";
import { liveMicrophoneAtom, voiceInputAtom } from "./VoiceInputProvider";
import { CompactVoiceWaveform } from "./ComposerDictationControl";
import { Alert, NativeModules, Pressable, View } from "react-native";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";
import { createVoiceRecordingPermission } from "./voiceRecordingPermission";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { runSpeech } from "./voiceDestination";

type Props = {
  readonly ref: Ref<{ start(): void }>;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly disabled?: boolean;
};

type Line = { readonly role: "user" | "assistant"; readonly text: string; readonly key: string };
type Call = {
  readonly abort: AbortController;
  audio?: ReturnType<typeof acquireAudioSession>;
  permission?: ReturnType<typeof createVoiceRecordingPermission>;
  peer: WebRTC.RTCPeerConnection | null;
  stream: WebRTC.MediaStream | null;
  conversation: { stop(): void } | null;
  statsTimer: ReturnType<typeof setInterval> | null;
};

function loadWebRTC(): typeof import("react-native-webrtc") | null {
  if (!NativeModules.WebRTCModule) return null;
  return require("react-native-webrtc") as typeof import("react-native-webrtc");
}

function waitForIceGathering(peer: WebRTC.RTCPeerConnection, signal: AbortSignal) {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      peer.removeEventListener("icegatheringstatechange", finish);
      signal.removeEventListener("abort", abort);
    };
    const finish = () => {
      if (peer.iceGatheringState === "complete") {
        cleanup();
        resolve();
      }
    };
    const abort = () => {
      cleanup();
      reject(new Error("Voice connection cancelled"));
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          "The voice connection timed out. Try again on the same network as the OMP server.",
        ),
      );
    }, 10_000);
    peer.addEventListener("icegatheringstatechange", finish);
    signal.addEventListener("abort", abort, { once: true });
    finish();
  });
}

/** A small in-composer WebRTC call surface for a paired OMP thread. */
export function ComposerLiveVoiceControl(props: Props) {
  const gt = useGT();
  const preparedAtom = useMemo(
    () =>
      Atom.make((get) => {
        const presentation = get(environmentPresentations.presentationAtom(props.environmentId));
        if (
          presentation?.connection.phase !== "connected" ||
          !sessionHasScope(
            get(environmentSession.sessionStateAtom(props.environmentId)),
            AuthOrchestrationOperateScope,
          )
        )
          return null;
        return Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(props.environmentId)),
        );
      }),
    [props.environmentId],
  );
  const prepared = useAtomValue(preparedAtom);
  const [phase, setPhase] = useState<
    "idle" | "connecting" | "listening" | "working" | "speaking" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const levels = useSharedValue<ReadonlyArray<number>>([]);
  const output = useRef(0);
  const [lines, setLines] = useState<ReadonlyArray<Line>>([]);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const active = useRef<Call | null>(null);
  const mutedRef = useRef(false);
  const speakerMutedRef = useRef(false);
  const holdingToTalk = useRef(false);

  const disposeCall = useCallback((call: Call) => {
    if (active.current !== call) return;
    active.current = null;
    call.conversation?.stop();
    call.abort.abort();
    if (call.statsTimer) clearInterval(call.statsTimer);
    call.peer?.close();
    for (const track of call.stream?.getTracks() ?? []) track.stop();
    call.permission?.dispose();
    if (call.audio) void releaseAudioSession(call.audio).catch(() => {});
    appAtomRegistry.set(liveMicrophoneAtom, false);
  }, []);
  const close = useCallback(() => {
    const call = active.current;
    if (call) disposeCall(call);
    levels.set([]);
    output.current = 0;
    holdingToTalk.current = false;
    setMuted(false);
    setSpeakerMuted(false);
    mutedRef.current = false;
    speakerMutedRef.current = false;
    setPhase("idle");
  }, [disposeCall, levels]);

  // A navigation stack can retain a mounted composer after it is no longer visible.
  useFocusEffect(
    useCallback(
      () => () => {
        if (active.current) close();
      },
      [close],
    ),
  );
  // Stop native audio when the authorized server connection disappears.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ties native media resources to authorization state
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- closing also resets the native call UI state
    if (!prepared) close();
  }, [close, prepared]);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    for (const track of active.current?.stream?.getAudioTracks() ?? []) track.enabled = !next;
  }, []);

  const toggleSpeaker = useCallback(() => {
    const next = !speakerMutedRef.current;
    speakerMutedRef.current = next;
    setSpeakerMuted(next);
    for (const track of active.current?.peer
      ?.getReceivers()
      .flatMap((receiver) => (receiver.track ? [receiver.track] : [])) ?? []) {
      if (track.kind === "audio") track.enabled = !next;
    }
  }, []);

  const beginHold = useCallback(() => {
    const stream = active.current?.stream;
    if (!stream) return;
    holdingToTalk.current = true;
    mutedRef.current = false;
    setMuted(false);
    for (const track of stream.getAudioTracks()) track.enabled = true;
  }, []);

  const endHold = useCallback(() => {
    if (!holdingToTalk.current) return;
    holdingToTalk.current = false;
    mutedRef.current = true;
    setMuted(true);
    for (const track of active.current?.stream?.getAudioTracks() ?? []) track.enabled = false;
  }, []);

  const start = useCallback(async () => {
    if (active.current || props.disabled || appAtomRegistry.get(liveMicrophoneAtom)) return;
    if (
      !prepared ||
      voiceInputBlocksSubmission(appAtomRegistry.get(voiceInputAtom).session.getSnapshot().state)
    ) {
      setError(gt`Live voice is unavailable for this thread.`);
      setPhase("error");
      return;
    }
    appAtomRegistry.set(liveMicrophoneAtom, true);
    const abort = new AbortController();
    const call: Call = { abort, peer: null, stream: null, conversation: null, statsTimer: null };
    active.current = call;
    call.permission = createVoiceRecordingPermission(close);
    setError(null);
    setLines([]);
    setPhase("connecting");
    try {
      const url = await runSpeech(getEnvironmentSpeechStreamUrl(prepared), abort.signal);
      const availability = await new Promise<boolean>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(gt`Live voice is unavailable for this thread.`)),
          5000,
        );
        const probe = openSpeechConversation({
          url,
          command: { type: "probe", threadId: props.threadId },
          signal: abort.signal,
          onEvent: (event) => {
            if (event.type === "available") {
              clearTimeout(timeout);
              probe.stop();
              resolve(event.live);
            } else if (event.type === "error") {
              clearTimeout(timeout);
              probe.stop();
              reject(new Error(event.message));
            }
          },
        });
        abort.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timeout);
            probe.stop();
            reject(new Error("Voice connection cancelled"));
          },
          { once: true },
        );
      });
      if (abort.signal.aborted || active.current !== call) return;
      if (!availability) throw new Error(gt`Live voice is unavailable for this thread.`);
      const accepted = await new Promise<boolean>((resolve) => {
        Alert.alert(
          gt`Start live voice?`,
          gt`OMP sends audio and thread context to its voice provider. Calls can use your allowance and start work here.`,
          [
            { text: gt`Cancel`, style: "cancel", onPress: () => resolve(false) },
            { text: gt`Connect`, onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        );
      });
      if (abort.signal.aborted || active.current !== call) return;
      if (!accepted) {
        disposeCall(call);
        setPhase("idle");
        return;
      }
      const webRTC = loadWebRTC();
      if (!webRTC) throw new Error(gt`Update the app to a build with live voice support.`);
      const permission = await call.permission.requestPermission();
      if (active.current !== call) return;
      if (!permission.granted) throw new Error(gt`Could not start live voice.`);
      call.audio = acquireAudioSession("recording", close);
      if (!(await activateAudioSession(call.audio)) || active.current !== call) return;
      const stream = await webRTC.mediaDevices.getUserMedia({ audio: true, video: false });
      call.stream = stream;
      if (abort.signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const peer = new webRTC.RTCPeerConnection({ iceServers: [] });
      call.peer = peer;
      peer.addEventListener("track", (event) => {
        const track = event.track;
        if (active.current === call && track?.kind === "audio")
          track.enabled = !speakerMutedRef.current;
      });
      for (const track of stream.getTracks()) {
        track.enabled = !mutedRef.current;
        peer.addTrack(track, stream);
      }
      peer.createDataChannel("oai-events");
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForIceGathering(peer, abort.signal);
      const sdpOffer = peer.localDescription?.sdp;
      if (!sdpOffer) throw new Error("Could not create a voice connection.");
      const callUrl = await runSpeech(getEnvironmentSpeechStreamUrl(prepared), abort.signal);
      if (abort.signal.aborted || active.current !== call) return;
      const conversation = openSpeechConversation({
        url: callUrl,
        command: { type: "live_connect", threadId: props.threadId, sdpOffer },
        signal: abort.signal,
        onEvent: (event: SpeechConversationEvent) => {
          if (active.current !== call || abort.signal.aborted) return;
          if (event.type === "connected") {
            void peer
              .setRemoteDescription(
                new webRTC.RTCSessionDescription({ type: "answer", sdp: event.sdpAnswer }),
              )
              .catch((cause: unknown) => {
                if (active.current !== call) return;
                setError(
                  cause instanceof Error ? cause.message : gt`Could not connect live voice.`,
                );
                close();
                setPhase("error");
              });
          } else if (event.type === "live_phase") {
            if (event.phase === "error") {
              close();
              setError(gt`Live voice ended unexpectedly.`);
              setPhase("error");
            } else setPhase(event.phase === "muted" ? "listening" : event.phase);
          } else if (event.type === "live_levels") {
            output.current = event.output;
          } else if (event.type === "live_transcript") {
            setLines((previous) => {
              const key = `${event.role}:${event.turn}`;
              const index = previous.findIndex((line) => line.key === key);
              const next = [...previous];
              const line = { key, role: event.role, text: event.text } satisfies Line;
              if (index >= 0) next[index] = line;
              else next.push(line);
              return next.slice(-6);
            });
          } else if (event.type === "live_end") {
            close();
            if (event.error) {
              setError(event.error);
              setPhase("error");
            }
          } else if (event.type === "error") {
            close();
            setError(event.message);
            setPhase("error");
          }
        },
      });
      call.conversation = conversation;
      let sampling = false;
      call.statsTimer = setInterval(() => {
        if (active.current !== call || sampling) return;
        sampling = true;
        void peer
          .getStats()
          .then((stats) => {
            if (active.current !== call || abort.signal.aborted) return;
            let level = 0;
            let remote = 0;
            stats.forEach((value: { type?: string; kind?: string; audioLevel?: number }) => {
              if (value.type === "media-source" && value.kind === "audio")
                level = Math.max(level, value.audioLevel ?? 0);
              if (value.type === "inbound-rtp" && value.kind === "audio")
                remote = Math.max(remote, value.audioLevel ?? 0);
            });
            const amplitude = Math.max(
              mutedRef.current ? 0 : level,
              speakerMutedRef.current ? 0 : Math.max(remote, output.current),
            );
            levels.set((previous) => [
              ...previous.slice(-7),
              Math.sqrt(Math.min(1, Math.max(0, amplitude))),
            ]);
          })
          .catch(() => undefined)
          .finally(() => {
            sampling = false;
          });
      }, 100);
      peer.addEventListener("connectionstatechange", () => {
        if (
          active.current === call &&
          (peer.connectionState === "failed" || peer.connectionState === "disconnected")
        )
          close();
      });
    } catch (cause) {
      if (active.current !== call) return;
      close();
      setPhase("error");
      setError(cause instanceof Error ? cause.message : gt`Could not start live voice.`);
    }
  }, [close, disposeCall, gt, levels, prepared, props.disabled, props.threadId]);
  useImperativeHandle(props.ref, () => ({ start: () => void start() }), [start]);

  if (phase === "idle") return null;
  if (phase === "error")
    return (
      <View className="flex-row items-center gap-2 px-4 py-1">
        <AppText
          accessibilityRole="alert"
          className="min-w-0 flex-1 text-sm text-danger-foreground"
        >
          {error ?? gt`Voice unavailable`}
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Try live voice again`}
          onPress={() => void start()}
          className="size-10 items-center justify-center active:opacity-70"
        >
          <SymbolView name="arrow.clockwise" size={16} tintColorClassName="accent-icon" />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Dismiss voice input error`}
          onPress={close}
          className="size-10 items-center justify-center active:opacity-70"
        >
          <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-muted" />
        </Pressable>
      </View>
    );
  return (
    <View className="mx-2 mb-1 flex-row items-center gap-1 rounded-3xl bg-subtle pl-3 pr-1 py-1">
      <CompactVoiceWaveform audioLevels={levels} />
      <View className="mx-2 min-w-0 flex-1">
        {lines.slice(-1).map((line) => (
          <AppText key={line.key} className="text-xs text-foreground" numberOfLines={1}>
            {line.text}
          </AppText>
        ))}
        <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
          {muted
            ? gt`Muted`
            : phase === "connecting"
              ? gt`Connecting`
              : phase === "working"
                ? gt`Thinking`
                : phase === "speaking"
                  ? gt`Speaking`
                  : gt`Listening`}
        </AppText>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={muted ? gt`Unmute microphone` : gt`Mute microphone`}
        onPress={() => {
          if (!holdingToTalk.current) toggleMute();
        }}
        onLongPress={beginHold}
        onPressOut={endHold}
        className="size-10 items-center justify-center rounded-full active:opacity-70"
      >
        <SymbolView name={muted ? "mic.slash" : "mic"} size={17} tintColorClassName="accent-icon" />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={speakerMuted ? gt`Turn speaker on` : gt`Mute speaker`}
        onPress={toggleSpeaker}
        className="size-10 items-center justify-center rounded-full active:opacity-70"
      >
        <SymbolView
          name={speakerMuted ? "speaker.slash" : "speaker.wave.2"}
          size={17}
          tintColorClassName="accent-icon"
        />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`End live voice`}
        onPress={close}
        className="size-10 items-center justify-center rounded-full bg-danger/15 active:opacity-70"
      >
        <SymbolView name="stop.fill" size={14} tintColorClassName="accent-danger-foreground" />
      </Pressable>
    </View>
  );
}
