import {
  VoiceInputController,
  voiceInputBlocksSubmission,
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceDraftSnapshot,
  type VoiceInputState,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import type { DesktopBridge } from "@t3tools/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { shouldOfferAppleSpeech, resolveAppleSpeechLocale } from "./appleSpeech.ts";
import { createAppleSpeechCapture } from "./appleSpeechCapture.ts";
import type { AppleSpeechCapture } from "./appleSpeechCapture.ts";

type AppleSpeechBridge = NonNullable<DesktopBridge["appleSpeech"]>;

export type AppleSpeechInputOptions = {
  readonly locales: readonly string[];
  readonly ownerKey: string;
  readonly readDraft: () => VoiceDraftSnapshot | null;
  readonly commitDraft: (
    text: string,
    selection: { readonly start: number; readonly end: number },
  ) => void;
};

export type AppleSpeechInput = {
  readonly state: VoiceInputState;
  readonly available: boolean;
  readonly blocksSubmission: boolean;
  readonly start: () => void;
  readonly stop: () => void;
  readonly cancel: () => void;
};

export function createAppleSpeechTranscriber(input: {
  readonly bridge: AppleSpeechBridge;
  readonly locale: string;
  readonly setCaptureSignal: (signal: AbortSignal) => void;
}): VoiceTranscriber {
  return {
    prepare: async ({ signal }) => {
      input.setCaptureSignal(signal);
      const preparation = await input.bridge.prepare(input.locale);
      throwIfVoiceTranscriptionAborted(signal);
      if (!preparation.ok) {
        const code =
          preparation.code === "unsupported-locale"
            ? "unsupported-locale"
            : preparation.code === "unavailable"
              ? "unavailable"
              : "preparation-failed";
        throw new VoiceTranscriptionError(code, "Apple Speech could not prepare dictation.");
      }
      const locale = preparation.value;
      return {
        locale,
        transcribe: async (uri, options) => {
          throwIfVoiceTranscriptionAborted(options.signal);
          const response = await fetch(uri);
          if (!response.ok) {
            throw new VoiceTranscriptionError(
              "transcription-failed",
              "The dictation recording could not be read.",
            );
          }
          const pcm = new Uint8Array(await response.arrayBuffer());
          throwIfVoiceTranscriptionAborted(options.signal);
          const result = await input.bridge.transcribe({ locale, pcm });
          throwIfVoiceTranscriptionAborted(options.signal);
          if (!result.ok) {
            const code =
              result.code === "unsupported-locale"
                ? "unsupported-locale"
                : result.code === "unavailable"
                  ? "unavailable"
                  : "transcription-failed";
            throw new VoiceTranscriptionError(code, "Apple Speech could not transcribe dictation.");
          }
          return result.value;
        },
      };
    },
  };
}

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

export function useAppleSpeechInput(options: AppleSpeechInputOptions): AppleSpeechInput {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const controllerRef = useRef<VoiceInputController | null>(null);
  const captureRef = useRef<AppleSpeechCapture | null>(null);
  const [state, setState] = useState(IDLE_STATE);

  if (captureRef.current === null) {
    captureRef.current = createAppleSpeechCapture({
      onDurationLimit: () => {
        void controllerRef.current?.stop();
      },
      onError: (message) => {
        void controllerRef.current?.interruptRecording(message);
      },
    });
  }

  if (controllerRef.current === null) {
    const capture = captureRef.current;
    controllerRef.current = new VoiceInputController({
      recorder: capture.recorder,
      getTranscriber: () => {
        const current = optionsRef.current;
        const bridge = window.desktopBridge?.appleSpeech;
        if (!bridge || !shouldOfferAppleSpeech(true, current.locales)) return null;
        const systemLocale = window.desktopBridge?.getSystemLocale?.() ?? navigator.language;
        const locale = resolveAppleSpeechLocale(current.locales, systemLocale, [
          navigator.language,
        ]);
        return locale
          ? createAppleSpeechTranscriber({ bridge, locale, setCaptureSignal: capture.setSignal })
          : null;
      },
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      // The browser Web Audio graph owns microphone setup and release.
      configureRecording: async () => {},
      releaseRecording: async () => {},
      deleteRecording: capture.deleteRecording,
      readDraft: () => optionsRef.current.readDraft(),
      commitDraft: (text, selection) => optionsRef.current.commitDraft(text, selection),
      onStateChange: setState,
    });
  }

  const controller = controllerRef.current;
  useEffect(() => {
    controller.ownerChanged();
  }, [controller, options.ownerKey]);
  useEffect(() => () => controller.dispose(), [controller]);

  const start = useCallback(() => {
    void controller.start();
  }, [controller]);
  const stop = useCallback(() => {
    void controller.stop();
  }, [controller]);
  const cancel = useCallback(() => {
    controller.cancel();
  }, [controller]);
  const available = shouldOfferAppleSpeech(
    typeof window !== "undefined" && window.desktopBridge?.appleSpeech !== undefined,
    options.locales,
  );

  return {
    state,
    available,
    blocksSubmission: voiceInputBlocksSubmission(state),
    start,
    stop,
    cancel,
  };
}
