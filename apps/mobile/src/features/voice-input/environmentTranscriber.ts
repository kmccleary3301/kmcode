import { translatableMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react-native";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceTranscriber,
  type VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechUpload } from "@t3tools/shared/speech";

type PreparedEnvironment = {
  readonly locale: string;
  readonly start?: (
    uri: string,
    options: VoiceTranscriptionOptions,
  ) => Promise<() => Promise<string | null>>;
};

export function createEnvironmentTranscriber(input: {
  readonly canSend: () => boolean;
  readonly prepare: (signal: AbortSignal) => Promise<string | PreparedEnvironment>;
  readonly readM4a?: ((path: string) => Promise<Uint8Array>) | undefined;
  readonly decode: (uri: string) => Promise<Uint8Array>;
  readonly upload: (pcm: SpeechUpload, signal: AbortSignal) => Promise<string>;
  readonly retryFailedStart?: () => boolean;
  readonly failedStartNeedsRetryOptIn?: boolean;
}): VoiceTranscriber {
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
      let prepared: PreparedEnvironment = { locale: "auto" };
      let finish: (() => Promise<string | null>) | undefined;
      let retry = false;
      const ready = input.prepare(signal).then((resolved) => {
        check(signal);
        prepared = typeof resolved === "string" ? { locale: resolved } : resolved;
      });
      void ready.catch(() => {});
      return {
        get locale() {
          return prepared.locale;
        },
        async start(uri, options) {
          await ready;
          check(options.signal);
          if (prepared.start && (uri.endsWith(".pcm") || uri.endsWith(".wav"))) {
            finish = await prepared.start(uri, options).catch((error: unknown) => {
              check(options.signal);
              if (input.failedStartNeedsRetryOptIn && !input.retryFailedStart?.()) throw error;
              retry = true;
              return undefined;
            });
            check(options.signal);
          }
          return null;
        },
        async transcribe(uri, { signal }) {
          await ready;
          check(signal);
          if (finish) {
            const complete = finish;
            finish = undefined;
            try {
              const final = await complete();
              check(signal);
              if (final !== null) return final;
            } catch (error) {
              check(signal);
              if (input.failedStartNeedsRetryOptIn && !input.retryFailedStart?.()) throw error;
            }
            retry = true;
          }
          const checkRetry = () => {
            if (retry && input.failedStartNeedsRetryOptIn && !input.retryFailedStart?.()) {
              throw new VoiceTranscriptionError({
                code: "transcription-failed",
                ...translatableMessage(msg("Live transcription returned no result.")),
              });
            }
          };
          checkRetry();
          const m4a = uri.endsWith(".m4a") ? input.readM4a : undefined;
          const decoded = await (m4a ?? input.decode)(uri);
          check(signal);
          checkRetry();
          if (!decoded.length || (!m4a && decoded.length % 2)) {
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
            });
          }
          const text = await input.upload(m4a ? { m4a: decoded } : { s16le: decoded }, signal);
          check(signal);
          return text;
        },
      };
    },
  };
}
