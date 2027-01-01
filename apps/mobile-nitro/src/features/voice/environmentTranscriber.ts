import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechUpload } from "@t3tools/shared/speech";
import { msg } from "gt-i18n";

import { translatableMessage } from "@t3tools/client-runtime/errors";

export function createEnvironmentTranscriber(input: {
  readonly canSend: () => boolean;
  readonly prepare: (signal: AbortSignal) => Promise<
    | string
    | {
        readonly locale: string;
        readonly start: (
          path: string,
          options: { readonly signal: AbortSignal; readonly onPreview?: (text: string) => void },
        ) => Promise<() => Promise<string | null>>;
      }
  >;
  readonly readM4a?: ((path: string) => Promise<Uint8Array>) | undefined;
  /** Only live cloud sessions set this, after the user explicitly opts into paid batch retry. */
  readonly liveBatchRetry?: boolean | undefined;
  readonly decode: (path: string) => Promise<Uint8Array>;
  readonly upload: (pcm: SpeechUpload, signal: AbortSignal) => Promise<string>;
}): VoiceTranscriber {
  type Prepared = {
    readonly locale: string;
    readonly start?: (
      path: string,
      options: { readonly signal: AbortSignal; readonly onPreview?: (text: string) => void },
    ) => Promise<() => Promise<string | null>>;
  };
  function check(signal: AbortSignal) {
    throwIfVoiceTranscriptionAborted(signal);
    if (!input.canSend()) {
      throw new VoiceTranscriptionError({
        code: "cancelled",
        ...translatableMessage(msg("Your transcription choice changed.")),
      });
    }
  }
  return {
    async prepare({ signal }) {
      check(signal);
      let prepared: Prepared = { locale: "auto" };
      let finish: (() => Promise<string | null>) | undefined;
      const ready = input.prepare(signal).then((resolved) => {
        check(signal);
        prepared = typeof resolved === "string" ? { locale: resolved } : resolved;
      });
      void ready.catch(() => {});
      return {
        get locale() {
          return prepared.locale;
        },
        async start(path, { signal: startSignal, onPreview }) {
          await ready;
          check(startSignal);
          if (prepared.start && (path.endsWith(".pcm") || path.endsWith(".wav"))) {
            try {
              finish = await prepared.start(path, { signal: startSignal, onPreview });
            } catch (error) {
              if (!input.liveBatchRetry) throw error;
            }
            check(startSignal);
          }
          return null;
        },
        async transcribe(path, { signal: transcribeSignal }) {
          await ready;
          check(transcribeSignal);
          if (finish) {
            const complete = finish;
            finish = undefined;
            let text: string | null = null;
            try {
              text = await complete();
            } catch (error) {
              if (!input.liveBatchRetry) throw error;
            }
            check(transcribeSignal);
            if (text !== null) return text;
            if (!input.liveBatchRetry)
              throw new VoiceTranscriptionError({
                code: "transcription-failed",
                ...translatableMessage(msg("Live transcription returned no result.")),
              });
          }
          const m4a = path.endsWith(".m4a") ? input.readM4a : undefined;
          const decoded = await (m4a ?? input.decode)(path);
          check(transcribeSignal);
          if (!decoded.length || (!m4a && decoded.length % 2)) {
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
            });
          }
          const text = await input.upload(
            m4a ? { m4a: decoded } : { s16le: decoded },
            transcribeSignal,
          );
          check(transcribeSignal);
          return text;
        },
      };
    },
  };
}
