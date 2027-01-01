import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getEnvironmentSpeechStreamUrl,
  openSpeechConversation,
  type SpeechConversationEvent,
} from "@t3tools/client-runtime/voice-input";
import type { ThreadId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import { requestMicrophone } from "./requestMicrophone";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

export type LiveVoicePhase = Extract<SpeechConversationEvent, { type: "live_phase" }>["phase"];
export type LiveVoiceMode = "conversation" | "dictation";

export function createVoiceMeter() {
  const history = new Float32Array(80);
  const subscribers = new Set<() => void>();
  return {
    history,
    subscribe(listener: () => void) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    push(level: number) {
      history.copyWithin(0, 1);
      history[history.length - 1] = level;
      for (const listener of subscribers) listener();
    },
  };
}

// The browser owns both tracks. OMP has only the signaling sideband, so its native meters
// are silent. Read the loudest track locally without putting audio frames in React state.
function watchAudio(context: AudioContext, stream: MediaStream) {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return () => {
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return Math.min(1, 5 * Math.sqrt(energy / samples.length));
  };
}

type CallTarget = { prepared: PreparedConnection; threadId: ThreadId };

export async function probeLiveVoice(
  target: CallTarget,
  signal: AbortSignal,
  receive: (event: SpeechConversationEvent) => void,
) {
  const url = await runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(target.prepared), {
    signal,
  });
  openSpeechConversation({
    url,
    command: { type: "probe", threadId: target.threadId },
    signal,
    onEvent: receive,
  });
}

export function startLiveVoice(
  input: CallTarget & {
    mode: LiveVoiceMode;
    voice: string;
    meter: ReturnType<typeof createVoiceMeter>;
    onPhase: (phase: LiveVoicePhase) => void;
    onWords: (role: "user" | "assistant", text: string, final: boolean) => void;
    onEnd: (result: { error?: string; draft?: string }) => void;
  },
) {
  const controller = new AbortController();
  const { signal } = controller;
  let connection: ReturnType<typeof openSpeechConversation> | undefined;
  let peer: RTCPeerConnection | undefined;
  let local: MediaStream | undefined;
  let output: HTMLAudioElement | undefined;
  let audio: AudioContext | undefined;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let stopRequested = false;
  let muted = false;
  let silent = false;
  const release = () => {
    controller.abort();
    clearInterval(meterTimer);
    clearTimeout(deadline);
    local?.getTracks().forEach((track) => track.stop());
    peer?.close();
    if (output) {
      output.pause();
      output.srcObject = null;
    }
    void audio?.close();
  };
  const finish = (result: Parameters<typeof input.onEnd>[0]) => {
    if (signal.aborted) return;
    release();
    input.onEnd(result);
  };
  const fail = () =>
    finish({
      error: m(
        msg("Voice disconnected. Check your microphone and the OMP session, then try again."),
      ),
    });
  const onEvent = (event: SpeechConversationEvent) => {
    if (signal.aborted) return;
    switch (event.type) {
      case "connected":
        if (!peer) return fail();
        void peer.setRemoteDescription({ type: "answer", sdp: event.sdpAnswer }).catch(fail);
        break;
      case "live_phase":
        if (event.phase === "error") return fail();
        input.onPhase(event.phase);
        break;
      case "live_transcript":
        input.onWords(event.role, event.text, event.final);
        break;
      case "live_end":
        if (event.error) return fail();
        finish({});
        break;
      case "dictation_state":
        if (event.state === "recording") clearTimeout(deadline);
        input.onPhase(
          event.state === "recording"
            ? "listening"
            : event.state === "starting"
              ? "connecting"
              : "working",
        );
        break;
      case "dictation_transcript":
        input.onWords("user", event.text, false);
        break;
      case "dictation_levels":
        input.meter.push(event.level);
        break;
      case "dictation_end":
        if (event.error) return fail();
        finish({ draft: event.text });
        break;
      case "error":
        finish({ error: event.message });
        break;
    }
  };
  const connect = async () => {
    const ticket = () =>
      runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(input.prepared), { signal });
    if (input.mode === "dictation") {
      connection = openSpeechConversation({
        url: await ticket(),
        signal,
        onEvent,
        command: { type: "dictation_start", threadId: input.threadId, captureId: randomUUID() },
      });
      return;
    }
    audio = new AudioContext();
    await audio.resume();
    const device = await chooseRecordingMicrophone();
    signal.throwIfAborted();
    local = await requestMicrophone(device, signal);
    if (signal.aborted) {
      local.getTracks().forEach((track) => track.stop());
      return;
    }
    const track = local.getAudioTracks()[0];
    if (!track) return fail();
    track.enabled = !muted;
    track.onended = fail;
    peer = new RTCPeerConnection();
    peer.addTrack(track, local);
    peer.createDataChannel("oai-events");
    const speaker = new Audio();
    output = speaker;
    speaker.muted = silent;
    const context = audio;
    const inputLevel = watchAudio(context, local);
    let outputLevel: (() => number) | undefined;
    meterTimer = setInterval(() => {
      input.meter.push(
        Math.max(muted ? 0 : inputLevel(), speaker.muted ? 0 : (outputLevel?.() ?? 0)),
      );
    }, 50);
    peer.ontrack = (event) => {
      if (signal.aborted) return;
      const stream = new MediaStream([event.track]);
      outputLevel = watchAudio(context, stream);
      speaker.srcObject = stream;
      void speaker.play().catch(fail);
    };
    peer.onconnectionstatechange = () => {
      if (peer?.connectionState === "connected") clearTimeout(deadline);
      if (peer?.connectionState === "disconnected") {
        clearTimeout(deadline);
        deadline = setTimeout(fail, 10_000);
      }
      if (peer?.connectionState === "failed" || peer?.connectionState === "closed") fail();
    };
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const sdpOffer = peer.localDescription?.sdp;
    if (!sdpOffer) return fail();
    connection = openSpeechConversation({
      url: await ticket(),
      signal,
      onEvent,
      command: {
        type: "live_connect",
        threadId: input.threadId,
        sdpOffer,
        ...(input.voice ? { voice: input.voice } : {}),
      },
    });
  };
  deadline = setTimeout(fail, 45_000);
  void connect().catch(fail);
  return {
    cancel: release,
    stop() {
      if (stopRequested || signal.aborted) return;
      stopRequested = true;
      connection?.stop();
      if (input.mode === "conversation" || !connection) return finish({});
      input.onPhase("working");
      clearTimeout(deadline);
      deadline = setTimeout(fail, 60_000);
    },
    mute(value: boolean) {
      muted = value;
      local?.getAudioTracks().forEach((track) => {
        track.enabled = !value;
      });
    },
    silence(value: boolean) {
      silent = value;
      if (output) output.muted = value;
    },
  };
}
