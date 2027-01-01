import {
  cloudSpeechLanguages,
  effectiveSpeechLanguage,
  encodeSpeechPcm16,
} from "@t3tools/shared/speech";
import {
  requireCloudSpeechKey,
  transcribeCloudPcm,
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  openSpeechStream,
  throwIfVoiceTranscriptionAborted,
  transcribeEnvironmentPcm,
  type VoiceInputErrorCode,
  VoiceTranscriptionError,
  type VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type {
  SpeechTranscriptionOptions,
  SpeechStreamText,
  EnvironmentSpeechStatus,
} from "@t3tools/contracts";
import type { CloudSpeechModelId, CloudSpeechProvider } from "@t3tools/contracts";
import { TARGET_RATE } from "./pcmResampler";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "./appleSpeech";
import { createBrowserPcmCapture } from "./browserPcmCapture";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { msg } from "gt-react";
import { m } from "../i18n/messages";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export function createBrowserVoiceInputPlatform(input: {
  readonly prepared: PreparedConnection;
  readonly cloudProvider?: CloudSpeechProvider | undefined;
  readonly canRetryCloud?: () => boolean;
  /** The exact OpenRouter model the grant names; required with that provider. */
  readonly cloudModel?: CloudSpeechModelId | undefined;
  readonly hasAudioConsent: () => boolean;
  readonly getTranscriptionOptions: () => SpeechTranscriptionOptions;
  readonly getStatusListener?: () => ((status: EnvironmentSpeechStatus) => void) | undefined;
  readonly getStreamingEnabled: () => boolean;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onText: (text: SpeechStreamText) => void;
  readonly onError: (message: string, code?: VoiceInputErrorCode) => void;
}) {
  return createBrowserPcmCapture(input, async (options, canStream) => {
    const onStatus = input.getStatusListener?.();
    const recordingOptions = input.getTranscriptionOptions();
    const streamingEnabled = input.getStreamingEnabled();
    const transcribe = async (
      source: string | ArrayBuffer,
      { signal: transcriptionSignal }: VoiceTranscriptionOptions,
    ) => {
      try {
        const recording =
          typeof source === "string"
            ? await (await fetch(source, { signal: transcriptionSignal })).arrayBuffer()
            : source;
        // PCM16 halves the upload; older environments only take the recorder's Float32.
        const pcm = input.prepared.descriptor?.capabilities.voicePcm16
          ? { s16le: encodeSpeechPcm16(new Float32Array(recording)) }
          : new Uint8Array(recording);
        const result = await runEnvironmentSpeech(
          input.cloudProvider
            ? transcribeCloudPcm(
                input.prepared,
                input.cloudProvider,
                pcm,
                recordingOptions,
                input.hasAudioConsent,
                input.cloudModel,
              )
            : transcribeEnvironmentPcm(
                input.prepared,
                pcm,
                recordingOptions,
                input.hasAudioConsent,
              ),
          { signal: transcriptionSignal },
        );
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        return result.text;
      } catch (cause) {
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        if (isVoiceTranscriptionError(cause)) throw cause;
        throw new VoiceTranscriptionError({
          code: "transcription-failed",
          message: m(msg("Voice transcription failed. Check the destination in Settings → Voice.")),
          cause,
        });
      }
    };
    if (input.cloudProvider) {
      if (input.cloudProvider === "openrouter" && !input.cloudModel)
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: m(msg("Choose an OpenRouter model in Settings → Voice.")),
        });
      await runEnvironmentSpeech(
        requireCloudSpeechKey(input.prepared, input.cloudProvider),
        options,
      );
      throwIfVoiceTranscriptionAborted(options.signal);
      if (
        (input.cloudProvider === "openai" || input.cloudProvider === "gemini") &&
        streamingEnabled
      ) {
        const url = canStream()
          ? await runEnvironmentSpeech(
              Effect.option(getEnvironmentSpeechStreamUrl(input.prepared)),
              options,
            )
          : Option.none();
        throwIfVoiceTranscriptionAborted(options.signal);
        const retryAllowed = input.canRetryCloud?.() === true;
        if (Option.isNone(url) || !canStream()) {
          if (!retryAllowed)
            throw new VoiceTranscriptionError({
              code: "unavailable",
              message: m(msg("Live transcription stopped. Record again to retry.")),
            });
        } else {
          const captured: Float32Array[] = [];
          let samples = 0;
          let streamFailure = false;
          const maxRetrySamples = TARGET_RATE * 60 * 5;
          const stream = openSpeechStream({
            url: url.value,
            cloudProvider: input.cloudProvider,
            audioEncoding: "pcm16",
            canSend: input.hasAudioConsent,
            options: recordingOptions,
            signal: options.signal,
            onText: input.onText,
            onError: () => {
              if (!input.hasAudioConsent() || !retryAllowed || samples > maxRetrySamples) {
                input.onError(m(msg("Live transcription stopped. Record again to retry.")));
              } else {
                streamFailure = true;
                input.onText({ committed: "", tentative: "" });
              }
            },
          });
          return {
            locale: effectiveSpeechLanguage(cloudSpeechLanguages, recordingOptions.speechLanguage),
            transcribe,
            streaming: {
              feed(pcm) {
                samples += pcm.length;
                if (retryAllowed && samples <= maxRetrySamples) captured.push(pcm);
                else if (captured.length) captured.length = 0;
                if (!streamFailure) stream.feed(pcm);
              },
              async finish({ signal }) {
                try {
                  return await stream.finish();
                } catch (error) {
                  throwIfVoiceTranscriptionAborted(signal);
                  if (
                    !retryAllowed ||
                    !input.canRetryCloud?.() ||
                    !streamFailure ||
                    !captured.length ||
                    !input.hasAudioConsent()
                  )
                    throw error;
                  const audio = new Float32Array(samples);
                  let offset = 0;
                  for (const pcm of captured) {
                    audio.set(pcm, offset);
                    offset += pcm.length;
                  }
                  return transcribe(audio.buffer, { signal });
                } finally {
                  captured.length = 0;
                }
              },
            },
          };
        }
      }
      return {
        locale: effectiveSpeechLanguage(cloudSpeechLanguages, recordingOptions.speechLanguage),
        transcribe,
      };
    }
    const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus(input.prepared), options);
    throwIfVoiceTranscriptionAborted(options.signal);
    onStatus?.(status);
    throwIfVoiceTranscriptionAborted(options.signal);
    if (!status.supported)
      throw new VoiceTranscriptionError({ code: "unavailable", message: status.reason });
    if (status.state === "missing-model")
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: m(msg("Could not start voice input")),
      });
    const language = status.languages
      ? effectiveSpeechLanguage(
          {
            languages: status.languages,
            supportsLanguageDetection: status.supportsLanguageDetection ?? false,
          },
          recordingOptions.speechLanguage,
        )
      : "auto";
    const nativeStreaming = status.supportsStreaming && streamingEnabled;
    const batchLocale =
      status.supportsTranslation && recordingOptions.speechTranslateToEnglish ? "en" : language;
    const batch = { locale: batchLocale, transcribe };
    if (
      !canStream() ||
      (status.supportsStreaming ? !nativeStreaming : !status.supportsBufferedStreaming)
    ) {
      return batch;
    }
    const url = await runEnvironmentSpeech(
      Effect.option(getEnvironmentSpeechStreamUrl(input.prepared)),
      options,
    );
    throwIfVoiceTranscriptionAborted(options.signal);
    if (!canStream() || Option.isNone(url)) return batch;

    // Keep references to worklet buffers, not a second encoded copy. Bound the retry window
    // to five minutes (~19 MB); a long healthy stream should not retain hours of microphone data.
    const captured: Float32Array[] = [];
    let samples = 0;
    const maxRetrySamples = TARGET_RATE * 60 * 5;
    let streamFailure: string | undefined;
    const stream = openSpeechStream({
      url: url.value,
      canSend: input.hasAudioConsent,
      options: recordingOptions,
      audioEncoding: status.supportsStreamPcm16 ? "pcm16" : "float32",
      signal: options.signal,
      onText: input.onText,
      onError: (error) => {
        if (!input.hasAudioConsent() || samples > maxRetrySamples) {
          input.onError(error.message);
        } else {
          streamFailure = error.message;
          input.onText({ committed: "", tentative: "" });
        }
      },
    });
    return {
      locale: nativeStreaming ? language : batchLocale,
      transcribe,
      streaming: {
        feed(pcm) {
          samples += pcm.length;
          if (samples <= maxRetrySamples) {
            captured.push(pcm);
          } else if (captured.length) {
            captured.length = 0;
            if (streamFailure !== undefined) input.onError(streamFailure);
          }
          if (streamFailure === undefined) stream.feed(pcm);
        },
        async finish({ signal }) {
          try {
            return await stream.finish();
          } catch (error) {
            throwIfVoiceTranscriptionAborted(signal);
            if (streamFailure === undefined || !captured.length || !input.hasAudioConsent()) {
              throw error;
            }
            // A websocket outage can still leave HTTPS usable. Never change the granted host,
            // enable a cloud provider, or commit a partial transcript on failure.
            const audio = new Float32Array(samples);
            let offset = 0;
            for (const pcm of captured) {
              audio.set(pcm, offset);
              offset += pcm.length;
            }
            return transcribe(audio.buffer, { signal });
          } finally {
            captured.length = 0;
          }
        },
      },
    };
  });
}

async function waitForAppleSpeech<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([request, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Records like the environment path, then transcribes in the desktop main process; audio stays on this Mac. */
export function createAppleSpeechVoiceInputPlatform(input: {
  readonly hasAudioConsent: () => boolean;
  readonly getTranscriptionOptions: () => SpeechTranscriptionOptions;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onError: (message: string, code?: VoiceInputErrorCode) => void;
}) {
  return createBrowserPcmCapture(input, async ({ signal }) => {
    const appleSpeech = window.desktopBridge?.appleSpeech;
    const { speechLanguage } = input.getTranscriptionOptions();
    // The packaged app pins `navigator.language` to en-US, so "auto" asks the OS.
    const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
    if (!appleSpeech) throw new Error("Apple Speech is not available.");
    signal.throwIfAborted();
    const prepared = await waitForAppleSpeech(
      appleSpeech.prepare(
        resolveAppleSpeechLocale(readAppleSpeechLocales(), speechLanguage, system) ??
          navigator.language,
      ),
      signal,
    );
    throwIfVoiceTranscriptionAborted(signal);
    if (!prepared.ok) {
      if (prepared.code === "failed") throw new Error("Apple Speech could not prepare.");
      throw new VoiceTranscriptionError({
        code: prepared.code,
        message:
          prepared.code === "unsupported-locale"
            ? m(msg("Apple Speech does not support this language."))
            : m(msg("Apple Speech is not available on this Mac.")),
      });
    }
    const locale = prepared.value;
    return {
      locale,
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        const response = await fetch(uri, { signal: transcriptionSignal });
        const pcm = new Uint8Array(await response.arrayBuffer());
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        if (!input.hasAudioConsent())
          throw new VoiceTranscriptionError({
            code: "cancelled",
            message: m(msg("Voice transcription was cancelled.")),
          });
        const result = await waitForAppleSpeech(
          appleSpeech.transcribe({ locale, pcm }),
          transcriptionSignal,
        );
        throwIfVoiceTranscriptionAborted(transcriptionSignal);
        if (!result.ok) throw new Error("Apple Speech could not transcribe.");
        return result.value;
      },
    };
  });
}
