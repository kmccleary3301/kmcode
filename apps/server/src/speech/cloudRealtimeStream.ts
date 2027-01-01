import {
  CloudSpeechError,
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  type CloudSpeechStreamProvider,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import {
  cloudSpeechLanguages,
  effectiveSpeechLanguage,
  encodeSpeechPcm16,
} from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { loadUndici } from "../outboundHttp.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import {
  decodeSpeechPcm,
  SpeechInvalidAudioError,
  SpeechOperationError,
  type SpeechStream,
  type SpeechStreamWire,
} from "./SpeechService.ts";

const OPENAI_REALTIME_URL = "wss://api.openai.com/v1/realtime?intent=transcription";
const OPENAI_LIVE_MODEL = "gpt-live-transcribe";
const OPENAI_PCM_RATE = 24_000;
// OpenAI Realtime requires at least 100 ms of buffered audio to commit a turn.
const MIN_OPENAI_COMMIT_BYTES = Math.ceil(OPENAI_PCM_RATE * 2 * 0.1);

const GEMINI_LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const GEMINI_LIVE_MODEL = "models/gemini-3.5-transcribe-live";

// 15 minutes of 16 kHz mono PCM16 stays within both providers' single-session limits.
export const MAX_CLOUD_STREAM_PCM16_BYTES = 15 * 60 * 16_000 * Int16Array.BYTES_PER_ELEMENT;
const MAX_OUTBOUND_BUFFERED_BYTES = 2 * 1024 * 1024;
const MAX_INCOMING_MESSAGE_BYTES = 256 * 1024;
const MAX_TRANSCRIPT_CHARS = 200_000;

const SETUP_TIMEOUT = "15 seconds";
const FINISH_TIMEOUT = "15 seconds";
const BACKPRESSURE_POLL_INTERVAL = "50 millis";
const MAX_BACKPRESSURE_POLLS = 100;
const GEMINI_POST_FINAL_SETTLE = "300 millis";
const GEMINI_IDLE_FINISH_SETTLE = "1500 millis";

const WS_CONNECTING = 0;
const WS_OPEN = 1;

const textDecoder = new TextDecoder("utf-8", { fatal: false });
const isInvalidAudioError = Schema.is(SpeechInvalidAudioError);

const GEMINI_SPEECH_LANGUAGE_CODES: Readonly<Record<string, string>> = {
  ar: "ar-EG",
  bg: "bg-BG",
  ca: "ca-ES",
  cs: "cs-CZ",
  da: "da-DK",
  de: "de-DE",
  el: "el-GR",
  en: "en-US",
  es: "es-ES",
  fa: "fa-IR",
  fi: "fi-FI",
  fr: "fr-FR",
  hi: "hi-IN",
  hr: "hr-HR",
  hu: "hu-HU",
  id: "id-ID",
  it: "it-IT",
  ja: "ja-JP",
  ko: "ko-KR",
  mk: "mk-MK",
  ms: "ms-MY",
  nl: "nl-NL",
  pl: "pl-PL",
  pt: "pt-BR",
  ro: "ro-RO",
  ru: "ru-RU",
  sk: "sk-SK",
  sv: "sv-SE",
  th: "th-TH",
  tr: "tr-TR",
  uk: "uk-UA",
  ur: "ur-PK",
  vi: "vi-VN",
  zh: "cmn-Hans-CN",
};

const BCP47_TAG_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})+$/;

/** Maps T3's language hint to a Gemini BCP-47 locale, or `undefined` for automatic detection. */
export function geminiSpeechLanguageCode(language: string): string | undefined {
  const normalized = language.trim();
  if (!normalized || normalized === "auto") return undefined;
  const direct = GEMINI_SPEECH_LANGUAGE_CODES[normalized.toLowerCase()];
  if (direct) return direct;
  if (BCP47_TAG_PATTERN.test(normalized)) return normalized;
  const base = normalized.split(/[-_]/, 1)[0]?.toLowerCase();
  return base ? GEMINI_SPEECH_LANGUAGE_CODES[base] : undefined;
}

/**
 * Stateful 16 kHz -> 24 kHz (exact 2:3 ratio) mono PCM16 linear resampler.
 * Preserves boundary continuity across chunks with zero phase drift.
 */
export function resamplePcm16To24k(): {
  readonly push: (pcm16: Uint8Array) => Uint8Array<ArrayBuffer>;
  readonly flush: () => Uint8Array<ArrayBuffer>;
} {
  let hasPrev = false;
  let prevSample = 0;
  let nextInputEven = true;
  const clamp = (value: number) => Math.max(-32768, Math.min(32767, Math.round(value)));

  return {
    push: (pcm16) => {
      if (pcm16.byteLength === 0) return new Uint8Array(0);
      const aligned = pcm16.byteOffset % 2 === 0 ? pcm16 : Uint8Array.from(pcm16);
      const input = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 2);
      // Worst case: 2 output samples per even input (after the first) and 1 per odd input.
      const output = new Int16Array(Math.ceil((input.length * 3) / 2) + 1);
      let outIndex = 0;
      for (let i = 0; i < input.length; i += 1) {
        const sample = input[i]!;
        if (nextInputEven) {
          if (hasPrev) {
            output[outIndex++] = clamp((prevSample * 2 + sample) / 3);
          }
          output[outIndex++] = sample;
        } else {
          output[outIndex++] = clamp((prevSample + sample * 2) / 3);
        }
        prevSample = sample;
        hasPrev = true;
        nextInputEven = !nextInputEven;
      }
      return new Uint8Array(output.buffer.slice(0, outIndex * Int16Array.BYTES_PER_ELEMENT));
    },
    flush: () => {
      // An odd-indexed final input emitted only its interpolated predecessor, not the endpoint itself.
      if (!hasPrev || !nextInputEven) return new Uint8Array(0);
      const output = new Int16Array([prevSample]);
      hasPrev = false;
      nextInputEven = false;
      return new Uint8Array(output.buffer);
    },
  };
}

export interface CloudSpeechWebSocketMessageEvent {
  readonly data: unknown;
}

export interface CloudSpeechWebSocketCloseEvent {
  readonly code?: number | undefined;
  readonly reason?: string | undefined;
}

export interface CloudSpeechWebSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(
    type: "message",
    listener: (event: CloudSpeechWebSocketMessageEvent) => void,
  ): void;
  addEventListener(type: "error", listener: () => void): void;
  addEventListener(type: "close", listener: (event: CloudSpeechWebSocketCloseEvent) => void): void;
  removeEventListener(type: "open", listener: () => void): void;
  removeEventListener(
    type: "message",
    listener: (event: CloudSpeechWebSocketMessageEvent) => void,
  ): void;
  removeEventListener(type: "error", listener: () => void): void;
  removeEventListener(
    type: "close",
    listener: (event: CloudSpeechWebSocketCloseEvent) => void,
  ): void;
}

export type CloudSpeechWebSocketConnect = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => CloudSpeechWebSocket;

export const CloudSpeechWebSocketFactory = Context.Reference<CloudSpeechWebSocketConnect>(
  "t3/speech/CloudSpeechWebSocketFactory",
  {
    defaultValue: () => (url, headers) => {
      const undici = loadUndici();
      return new undici.WebSocket(url, { headers }) as unknown as CloudSpeechWebSocket;
    },
  },
);

function joinTranscriptParts(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  if (/\s$/.test(left) || /^\s/.test(right)) return left + right;
  if (/^[.,!?;:)\]}]/.test(right) || /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]$/u.test(left)) {
    return left + right;
  }
  return `${left} ${right}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function classifyErrorDetails(details: {
  readonly code?: unknown;
  readonly status?: unknown;
  readonly type?: unknown;
  readonly message?: unknown;
}): CloudSpeechError["reason"] {
  const numericCode = typeof details.code === "number" ? details.code : undefined;
  const tokens = [
    typeof details.code === "string" ? details.code : "",
    typeof details.status === "string" ? details.status : "",
    typeof details.type === "string" ? details.type : "",
    typeof details.message === "string" ? details.message : "",
  ]
    .join(" ")
    .toLowerCase();
  if (
    numericCode === 401 ||
    numericCode === 402 ||
    numericCode === 403 ||
    /\b(invalid_api_key|authentication_error|unauthenticated|permission_denied|unauthorized|forbidden|api key|invalid key|billing)\b/.test(
      tokens,
    )
  ) {
    return "rejected-key";
  }
  if (
    numericCode === 429 ||
    /\b(rate_limit|insufficient_quota|resource_exhausted|quota|too_many_requests)\b/.test(tokens)
  ) {
    return "rate-limit";
  }
  if (
    numericCode === 404 ||
    /\b(model_not_found|not_found|does not exist|unsupported model)\b/.test(tokens)
  ) {
    return "model-unavailable";
  }
  return "unavailable";
}

function classifyCloseEvent(event: CloudSpeechWebSocketCloseEvent): CloudSpeechError["reason"] {
  const code = event.code;
  const reason = (event.reason ?? "").toLowerCase();
  if (code === 4001 || code === 4003) return "rejected-key";
  if (code === 4029) return "rate-limit";
  if (code === 4004) return "model-unavailable";
  if (reason) {
    const classified = classifyErrorDetails({ message: reason });
    if (classified !== "unavailable") return classified;
  }
  return "unavailable";
}

function toPcm16Bytes(bytes: Uint8Array, encoding: SpeechStreamWire["audioEncoding"]): Uint8Array {
  if (bytes.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES) {
    throw new SpeechInvalidAudioError({
      byteLength: bytes.byteLength,
      message: "Speech stream audio limit exceeded.",
    });
  }
  if (encoding === "pcm16") {
    if (bytes.byteLength === 0 || bytes.byteLength % Int16Array.BYTES_PER_ELEMENT !== 0) {
      throw new SpeechInvalidAudioError({
        byteLength: bytes.byteLength,
        message: "audio must be 16 kHz mono PCM16",
      });
    }
    return bytes;
  }
  return encodeSpeechPcm16(decodeSpeechPcm(bytes, "float32"));
}

function decodeWsMessagePayload(data: unknown): Promise<string | undefined> | string | undefined {
  if (typeof data === "string") {
    return Buffer.byteLength(data, "utf8") <= MAX_INCOMING_MESSAGE_BYTES ? data : undefined;
  }
  if (data instanceof ArrayBuffer) {
    return data.byteLength <= MAX_INCOMING_MESSAGE_BYTES
      ? textDecoder.decode(new Uint8Array(data))
      : undefined;
  }
  if (ArrayBuffer.isView(data)) {
    return data.byteLength <= MAX_INCOMING_MESSAGE_BYTES
      ? textDecoder.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      : undefined;
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    if (data.size > MAX_INCOMING_MESSAGE_BYTES) return undefined;
    return data.text();
  }
  return undefined;
}

function buildOpenAiSessionUpdate(language: string, options: SpeechTranscriptionOptions) {
  const keywords = speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  ).filter((term) => !/[<>\r\n]/.test(term));
  return {
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: {
            type: "audio/pcm",
            rate: OPENAI_PCM_RATE,
          },
          transcription: {
            model: OPENAI_LIVE_MODEL,
            ...(language !== "auto" ? { languages: [language] } : {}),
            ...(keywords.length > 0 ? { keywords } : {}),
          },
          turn_detection: null,
        },
      },
    },
  };
}

function buildGeminiSetup(language: string, options: SpeechTranscriptionOptions) {
  const languageCode = geminiSpeechLanguageCode(language);
  const customVocabulary = speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  );
  return {
    setup: {
      model: GEMINI_LIVE_MODEL,
      generationConfig: {
        responseModalities: ["TEXT"],
      },
      inputAudioTranscription: {
        mode:
          options.speechRemoveFillerWords && !options.speechCorrectionWord ? "SMART" : "VERBATIM",
        ...(languageCode ? { languageCodes: [languageCode] } : {}),
        ...(customVocabulary.length > 0 ? { customVocabulary } : {}),
      },
    },
  };
}

export interface OpenCloudSpeechStreamInput {
  readonly provider: CloudSpeechStreamProvider;
  readonly apiKey: string;
  readonly options: SpeechTranscriptionOptions;
  readonly wire: SpeechStreamWire;
  readonly connect: CloudSpeechWebSocketConnect;
}

/**
 * Opens a bounded, scoped realtime transcription stream against OpenAI (`gpt-live-transcribe`)
 * or Gemini (`gemini-3.5-transcribe-live`) and exposes it as a standard `SpeechStream`.
 */
export const openCloudSpeechStream = Effect.fn("CloudSpeech.openRealtimeStream")(function* (
  input: OpenCloudSpeechStreamInput,
): Effect.fn.Return<SpeechStream, CloudSpeechError, Scope.Scope> {
  const { provider, apiKey, options, wire, connect } = input;
  const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
  const url = provider === "openai" ? OPENAI_REALTIME_URL : GEMINI_LIVE_URL;
  // Pass credentials only in WebSocket headers, never in URL query parameters.
  const headers: Record<string, string> =
    provider === "openai" ? { Authorization: `Bearer ${apiKey}` } : { "x-goog-api-key": apiKey };

  const readyDeferred = yield* Deferred.make<void, CloudSpeechError>();
  const geminiActivity = yield* Queue.sliding<void>(1);

  let ready = false;
  let closed = false;
  let finishing = false;
  let finished = false;
  let busy = false;
  let totalPcm16Bytes = 0;
  let pendingOpenAiCommitBytes = 0;
  let audioSeq = 0;
  let lastGeminiFinalizedSeq = 0;
  let geminiReceivedFinalDuringFinish = false;
  let finishDeferred: Deferred.Deferred<void, CloudSpeechError> | undefined;

  let revision = 0;
  let committed = "";
  let tentative = "";
  let lastRawCommitted = "";
  let lastCorrectedCommitted = "";
  let streamFailure: CloudSpeechError | undefined;

  const resampler = provider === "openai" ? resamplePcm16To24k() : undefined;

  const makeCloudError = (reason: CloudSpeechError["reason"]) =>
    new CloudSpeechError({ provider, reason });

  const failStream = (error: CloudSpeechError) => {
    if (!streamFailure) streamFailure = error;
    Deferred.doneUnsafe(readyDeferred, Exit.fail(error));
    if (finishDeferred) Deferred.doneUnsafe(finishDeferred, Exit.fail(error));
    Queue.offerUnsafe(geminiActivity, undefined);
  };

  const resolveFinish = () => {
    if (finishDeferred) Deferred.doneUnsafe(finishDeferred, Exit.succeed(undefined));
    Queue.offerUnsafe(geminiActivity, undefined);
  };

  const enforceTranscriptLimit = () => {
    if (committed.length + tentative.length > MAX_TRANSCRIPT_CHARS) {
      failStream(makeCloudError("unavailable"));
      return false;
    }
    return true;
  };

  const handleOpenAiMessage = (message: Record<string, unknown>) => {
    const type = asString(message.type);
    if (!type) return;
    if (type === "session.updated") {
      ready = true;
      Deferred.doneUnsafe(readyDeferred, Exit.succeed(undefined));
      return;
    }
    if (type === "conversation.item.input_audio_transcription.delta") {
      const delta = asString(message.delta);
      if (delta) {
        tentative += delta;
        revision += 1;
        enforceTranscriptLimit();
      }
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const transcript = asString(message.transcript);
      if (transcript !== undefined) {
        committed = joinTranscriptParts(committed, transcript);
        tentative = "";
        revision += 1;
        if (!enforceTranscriptLimit()) return;
      }
      if (finishing) resolveFinish();
      return;
    }
    if (type === "conversation.item.input_audio_transcription.failed") {
      const errorObj = asRecord(message.error);
      failStream(
        makeCloudError(
          classifyErrorDetails({
            code: errorObj?.code,
            type: errorObj?.type,
            message: errorObj?.message,
          }),
        ),
      );
      return;
    }
    if (type === "error") {
      const errorObj = asRecord(message.error);
      const errorCode = asString(errorObj?.code);
      if (finishing && errorCode === "input_audio_buffer_commit_empty") {
        resolveFinish();
        return;
      }
      failStream(
        makeCloudError(
          classifyErrorDetails({
            code: errorObj?.code,
            type: errorObj?.type,
            message: errorObj?.message,
          }),
        ),
      );
    }
  };

  const handleGeminiMessage = (message: Record<string, unknown>) => {
    if ("setupComplete" in message && message.setupComplete !== undefined) {
      ready = true;
      Deferred.doneUnsafe(readyDeferred, Exit.succeed(undefined));
      return;
    }
    const errorObj = asRecord(message.error);
    if (errorObj) {
      failStream(
        makeCloudError(
          classifyErrorDetails({
            code: errorObj.code,
            status: errorObj.status,
            message: errorObj.message,
          }),
        ),
      );
      return;
    }
    if ("goAway" in message && message.goAway !== undefined) {
      if (finishing) resolveFinish();
      else failStream(makeCloudError("unavailable"));
      return;
    }
    const serverContent = asRecord(message.serverContent);
    if (!serverContent) return;

    const interim = asRecord(serverContent.interimInputTranscription);
    if (interim) {
      const text = asString(interim.text);
      if (text !== undefined) {
        tentative = text;
        revision += 1;
        if (!enforceTranscriptLimit()) return;
        if (finishing) Queue.offerUnsafe(geminiActivity, undefined);
      }
    }

    const inputTranscription = asRecord(serverContent.inputTranscription);
    if (inputTranscription) {
      const text = asString(inputTranscription.text);
      if (text !== undefined && text.length > 0) {
        committed = joinTranscriptParts(committed, text);
        tentative = "";
        revision += 1;
        lastGeminiFinalizedSeq = audioSeq;
        if (!enforceTranscriptLimit()) return;
      }
      if (finishing) {
        geminiReceivedFinalDuringFinish = true;
        if (inputTranscription.finished === true) {
          resolveFinish();
        } else {
          Queue.offerUnsafe(geminiActivity, undefined);
        }
      }
    }

    if (serverContent.turnComplete === true || serverContent.generationComplete === true) {
      lastGeminiFinalizedSeq = audioSeq;
      if (finishing) resolveFinish();
    }
  };

  const handleDecodedJson = (raw: string) => {
    if (closed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      failStream(makeCloudError("unavailable"));
      return;
    }
    const record = asRecord(parsed);
    if (!record) return;
    if (provider === "openai") handleOpenAiMessage(record);
    else handleGeminiMessage(record);
  };

  const safeSend = (socket: CloudSpeechWebSocket, payload: unknown) => {
    if (closed || socket.readyState !== WS_OPEN) {
      return makeCloudError("unavailable");
    }
    try {
      socket.send(JSON.stringify(payload));
      return undefined;
    } catch {
      return makeCloudError("unavailable");
    }
  };

  const socket = yield* Effect.acquireRelease(
    Effect.try({
      try: () => connect(url, headers),
      catch: () => makeCloudError("unavailable"),
    }),
    (ws) =>
      Effect.sync(() => {
        closed = true;
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("message", onMessage);
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onClose);
        if (ws.readyState === WS_CONNECTING || ws.readyState === WS_OPEN) {
          try {
            ws.close(1000, "stream closed");
          } catch {
            // Closing an already terminating socket must not throw in finalizers.
          }
        }
        const closedError = streamFailure ?? makeCloudError("unavailable");
        Deferred.doneUnsafe(readyDeferred, Exit.fail(closedError));
        if (finishDeferred) Deferred.doneUnsafe(finishDeferred, Exit.fail(closedError));
      }),
  );

  const onOpen = () => {
    if (closed) return;
    const initPayload =
      provider === "openai"
        ? buildOpenAiSessionUpdate(language, options)
        : buildGeminiSetup(language, options);
    const sendFailure = safeSend(socket, initPayload);
    if (sendFailure) failStream(sendFailure);
  };

  const onMessage = (event: CloudSpeechWebSocketMessageEvent) => {
    if (closed) return;
    const decoded = decodeWsMessagePayload(event.data);
    if (decoded === undefined) {
      failStream(makeCloudError("unavailable"));
      return;
    }
    if (typeof decoded === "string") {
      handleDecodedJson(decoded);
      return;
    }
    void decoded.then(
      (text) => {
        if (text === undefined) failStream(makeCloudError("unavailable"));
        else handleDecodedJson(text);
      },
      () => failStream(makeCloudError("unavailable")),
    );
  };

  const onError = () => {
    if (closed) return;
    // Wait briefly for `close` (which often carries the specific code/reason), unless already failing.
    if (!ready && !finishing) return;
    failStream(makeCloudError("unavailable"));
  };

  const onClose = (event: CloudSpeechWebSocketCloseEvent) => {
    if (closed) return;
    closed = true;
    if (finishing && (event.code === undefined || event.code === 1000)) {
      resolveFinish();
      return;
    }
    failStream(makeCloudError(classifyCloseEvent(event)));
  };

  socket.addEventListener("open", onOpen);
  socket.addEventListener("message", onMessage);
  socket.addEventListener("error", onError);
  socket.addEventListener("close", onClose);
  if (socket.readyState === WS_OPEN) onOpen();

  yield* Deferred.await(readyDeferred).pipe(
    Effect.timeoutOrElse({
      duration: SETUP_TIMEOUT,
      orElse: () => Effect.fail(makeCloudError("unavailable")),
    }),
  );

  const wrapOperationError = (cause: CloudSpeechError) =>
    new SpeechOperationError({ operation: "cloud streaming transcription", cause });

  // Untraced: per-chunk backpressure check runs inside feed/finish operations.
  const waitForBackpressure = Effect.fnUntraced(function* () {
    for (let attempt = 0; attempt < MAX_BACKPRESSURE_POLLS; attempt += 1) {
      if (streamFailure) return yield* wrapOperationError(streamFailure);
      if (closed || socket.readyState !== WS_OPEN) {
        return yield* wrapOperationError(makeCloudError("unavailable"));
      }
      if (socket.bufferedAmount <= MAX_OUTBOUND_BUFFERED_BYTES) return;
      yield* Effect.sleep(BACKPRESSURE_POLL_INTERVAL);
    }
    const err = makeCloudError("unavailable");
    failStream(err);
    return yield* wrapOperationError(err);
  });

  const currentPreview = () => {
    if (!wire.partialText) return null;
    if (committed !== lastRawCommitted) {
      lastRawCommitted = committed;
      lastCorrectedCommitted = applySpeechAliases(committed, options.speechCustomWords);
    }
    return {
      committed: lastCorrectedCommitted,
      tentative: applySpeechAliases(tentative, options.speechCustomWords),
    };
  };

  const closeNormally = () => {
    if (socket.readyState === WS_CONNECTING || socket.readyState === WS_OPEN) {
      try {
        socket.close(1000);
      } catch {
        // Ignore close errors after finalization.
      }
    }
  };

  // Untraced: per-chunk hot path called in arrival order from the WebSocket loop.
  const feed: SpeechStream["feed"] = Effect.fnUntraced(function* (bytes: Uint8Array) {
    if (busy || finished || finishing || closed) {
      return yield* wrapOperationError(streamFailure ?? makeCloudError("unavailable"));
    }
    if (streamFailure) return yield* wrapOperationError(streamFailure);
    busy = true;
    return yield* Effect.gen(function* () {
      const pcm16 = yield* Effect.try({
        try: () => toPcm16Bytes(bytes, wire.audioEncoding),
        catch: (cause) =>
          isInvalidAudioError(cause)
            ? cause
            : new SpeechInvalidAudioError({
                byteLength: bytes.byteLength,
                message: "Invalid PCM audio.",
              }),
      });
      if (totalPcm16Bytes + pcm16.byteLength > MAX_CLOUD_STREAM_PCM16_BYTES) {
        const err = makeCloudError("unavailable");
        failStream(err);
        return yield* wrapOperationError(err);
      }
      yield* waitForBackpressure();

      if (provider === "openai") {
        const resampled = resampler!.push(pcm16);
        if (resampled.byteLength > 0) {
          const sendError = safeSend(socket, {
            type: "input_audio_buffer.append",
            audio: Buffer.from(
              resampled.buffer,
              resampled.byteOffset,
              resampled.byteLength,
            ).toString("base64"),
          });
          if (sendError) {
            failStream(sendError);
            return yield* wrapOperationError(sendError);
          }
          pendingOpenAiCommitBytes += resampled.byteLength;
        }
      } else {
        const sendError = safeSend(socket, {
          realtimeInput: {
            audio: {
              mimeType: "audio/pcm;rate=16000",
              data: Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString(
                "base64",
              ),
            },
          },
        });
        if (sendError) {
          failStream(sendError);
          return yield* wrapOperationError(sendError);
        }
      }

      totalPcm16Bytes += pcm16.byteLength;
      audioSeq += 1;
      return { revision, text: currentPreview() };
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          busy = false;
        }),
      ),
    );
  });

  const finalizeGemini = Effect.fn("CloudSpeech.finalizeGemini")(function* (
    waitForComplete: Deferred.Deferred<void, CloudSpeechError>,
  ) {
    // Discard pre-finish activity signals so settle timers start fresh after audioStreamEnd.
    yield* Queue.takeAll(geminiActivity);
    const settleWatcher = Effect.gen(function* () {
      while (true) {
        const hadFinal = geminiReceivedFinalDuringFinish;
        const settledIdle =
          !tentative && (committed.length > 0 || lastGeminiFinalizedSeq === audioSeq);
        const idleDuration = hadFinal
          ? GEMINI_POST_FINAL_SETTLE
          : settledIdle
            ? GEMINI_IDLE_FINISH_SETTLE
            : FINISH_TIMEOUT;
        const heard = yield* Queue.take(geminiActivity).pipe(Effect.timeoutOption(idleDuration));
        if (Option.isNone(heard)) {
          if (
            geminiReceivedFinalDuringFinish ||
            (!tentative && (committed.length > 0 || lastGeminiFinalizedSeq === audioSeq))
          ) {
            return;
          }
          return yield* makeCloudError("unavailable");
        }
      }
    });

    yield* Effect.raceFirst(
      Deferred.await(waitForComplete).pipe(
        Effect.timeoutOrElse({
          duration: FINISH_TIMEOUT,
          orElse: () => Effect.fail(makeCloudError("unavailable")),
        }),
      ),
      settleWatcher,
    );
  });

  const finish: SpeechStream["finish"] = Effect.gen(function* () {
    if (busy || finished || finishing) {
      return yield* wrapOperationError(streamFailure ?? makeCloudError("unavailable"));
    }
    if (streamFailure) return yield* wrapOperationError(streamFailure);
    busy = true;
    finishing = true;
    return yield* Effect.gen(function* () {
      if (totalPcm16Bytes === 0) {
        finished = true;
        closeNormally();
        return "";
      }

      const pendingFinish = yield* Deferred.make<void, CloudSpeechError>();
      finishDeferred = pendingFinish;

      if (provider === "openai") {
        const tail = resampler!.flush();
        if (tail.byteLength > 0) {
          yield* waitForBackpressure();
          const tailErr = safeSend(socket, {
            type: "input_audio_buffer.append",
            audio: Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength).toString("base64"),
          });
          if (tailErr) {
            failStream(tailErr);
            return yield* wrapOperationError(tailErr);
          }
          pendingOpenAiCommitBytes += tail.byteLength;
        }
        if (pendingOpenAiCommitBytes > 0 && pendingOpenAiCommitBytes < MIN_OPENAI_COMMIT_BYTES) {
          const pad = new Uint8Array(MIN_OPENAI_COMMIT_BYTES - pendingOpenAiCommitBytes);
          const padErr = safeSend(socket, {
            type: "input_audio_buffer.append",
            audio: Buffer.from(pad.buffer).toString("base64"),
          });
          if (padErr) {
            failStream(padErr);
            return yield* wrapOperationError(padErr);
          }
          pendingOpenAiCommitBytes = MIN_OPENAI_COMMIT_BYTES;
        }
        const commitErr = safeSend(socket, { type: "input_audio_buffer.commit" });
        if (commitErr) {
          failStream(commitErr);
          return yield* wrapOperationError(commitErr);
        }
        yield* Deferred.await(pendingFinish).pipe(
          Effect.timeoutOrElse({
            duration: FINISH_TIMEOUT,
            orElse: () => Effect.fail(makeCloudError("unavailable")),
          }),
          Effect.mapError(wrapOperationError),
        );
      } else {
        const endErr = safeSend(socket, { realtimeInput: { audioStreamEnd: true } });
        if (endErr) {
          failStream(endErr);
          return yield* wrapOperationError(endErr);
        }
        yield* finalizeGemini(pendingFinish).pipe(Effect.mapError(wrapOperationError));
      }

      if (streamFailure) return yield* wrapOperationError(streamFailure);
      finished = true;
      closeNormally();

      const rawText = joinTranscriptParts(committed, tentative);
      const corrected = applySpeechAliases(rawText, options.speechCustomWords);
      return (
        options.speechRemoveFillerWords
          ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
          : corrected
      ).trim();
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          busy = false;
        }),
      ),
    );
  }).pipe(Effect.withSpan("CloudSpeech.finishRealtimeStream"));

  return { feed, finish };
});
