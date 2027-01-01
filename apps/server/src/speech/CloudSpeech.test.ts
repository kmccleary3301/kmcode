import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  CloudSpeechError,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  SecretProviderId,
  SpeechStreamCommand,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import {
  CloudSpeechWebSocketFactory,
  geminiSpeechLanguageCode,
  MAX_CLOUD_STREAM_PCM16_BYTES,
  resamplePcm16To24k,
  type CloudSpeechWebSocket,
  type CloudSpeechWebSocketCloseEvent,
  type CloudSpeechWebSocketMessageEvent,
} from "./cloudRealtimeStream.ts";

// ElevenLabs takes its key in its own header; the others take a bearer token.
const sentKey = (init: RequestInit | undefined) => {
  const headers = new Headers(init?.headers);
  return headers.get("xi-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "");
};
const isCloudSpeechError = Schema.is(CloudSpeechError);
const decodeStreamCommand = Schema.decodeUnknownEffect(SpeechStreamCommand);

it.effect.each(["openai", "xai", "elevenlabs"] as const)(
  "sends only to %s using its own saved key",
  (provider) =>
    Effect.gen(function* () {
      const reference = {
        provider: SecretProviderId.make("work"),
        reference: "op://Work/Voice/key",
      };
      let resolved: string | undefined;
      let cached: string | undefined;
      const read = vi.fn(() => Effect.sync(() => [(cached ??= resolved)]));
      const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "hello" }));
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.succeed(
                SecretResolver.SecretResolver,
                SecretResolver.SecretResolver.of({
                  read,
                  label: () => Effect.succeed("Work"),
                  invalidate: () =>
                    Effect.sync(() => {
                      cached = undefined;
                    }),
                }),
              ),
            ),
          ),
        ),
      );
      // A full dictionary plus a hint still stays within xAI's 100-term limit.
      const words = Array.from({ length: 99 }, (_, index) => `word${index}`);
      const transcribe = (pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer)) =>
        service
          .transcribe(provider, pcm, {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            speechLanguage: "en",
            speechCustomWords: ["T3 Code", ...words].map((term) => ({ term, aliases: [] })),
            speechHints: ["Server"],
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      yield* service.setKey(provider === "openai" ? "xai" : "openai", Redacted.make("other"));
      expect((yield* Effect.flip(transcribe()))._tag).toBe("CloudSpeechError");
      yield* service.setKey(provider, Redacted.make("chosen"));
      expect(yield* service.configured).toEqual({
        openai: true,
        xai: provider !== "elevenlabs",
        openrouter: false,
        elevenlabs: provider === "elevenlabs",
        gemini: false,
      });
      yield* Effect.flip(transcribe(new Uint8Array(3)));
      expect(upstream).not.toHaveBeenCalled();
      expect(yield* transcribe()).toBe("hello");
      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe(
        {
          openai: "https://api.openai.com/v1/audio/transcriptions",
          xai: "https://api.x.ai/v1/stt",
          elevenlabs: "https://api.elevenlabs.io/v1/speech-to-text",
        }[provider],
      );
      expect(init?.redirect).toBe("error");
      expect(sentKey(init)).toBe("chosen");
      if (provider === "elevenlabs")
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
      const form = init?.body as FormData;
      const fields = {
        openai: { model: "model", keyterms: "keywords[]", language: "languages[]" },
        xai: { model: "model", keyterms: "keyterm", language: "language" },
        elevenlabs: { model: "model_id", keyterms: "keyterms", language: "language_code" },
      }[provider];
      expect(form.get(fields.model)).toBe(
        { openai: "gpt-transcribe", xai: "grok-voice-transcribe-2.0", elevenlabs: "scribe_v3" }[
          provider
        ],
      );
      expect(form.getAll(fields.keyterms)).toEqual(["Server", "T3 Code", ...words.slice(0, 98)]);
      expect(form.get(fields.language)).toBe("en");
      expect([...form.keys()].at(-1)).toBe("file");
      const wav = new DataView(
        yield* Effect.promise(() => (form.get("file") as Blob).arrayBuffer()),
      );
      expect(wav.getUint32(24, true)).toBe(16_000);
      expect(wav.getInt16(46, true)).toBe(16384);
      upstream.mockResolvedValueOnce(
        new Response("sensitive upstream diagnostic", { status: 401 }),
      );
      expect(yield* Effect.flip(transcribe())).toMatchObject({ provider, reason: "rejected-key" });
      yield* service.setKey(provider, null);
      expect((yield* service.configured)[provider]).toBe(false);
      yield* Effect.flip(transcribe());
      expect(upstream).toHaveBeenCalledTimes(2);
      yield* service.setKey(provider, reference);
      expect((yield* service.configured)[provider]).toBe(true);
      expect(read).not.toHaveBeenCalled();
      resolved = "resolved-fixture";
      expect(yield* transcribe()).toBe("hello");
      expect(read).toHaveBeenCalledWith([reference]);
      expect(sentKey(upstream.mock.calls[2]?.[1])).toBe("resolved-fixture");
      resolved = undefined;
      expect(yield* Effect.flip(transcribe())).toMatchObject({
        provider,
        reason: "unreadable-key",
      });
      expect(upstream).toHaveBeenCalledTimes(3);
    }),
);

it.effect.each([
  {
    provider: "xai",
    window: "between pieces",
    text: "Read this sentence aloud. ".repeat(200),
    model: "",
    uploads: 1,
  },
  // An empty voice makes OpenRouter's request builder fetch the catalog for a default.
  {
    provider: "openrouter",
    window: "while the request is built",
    text: "Read this reply.",
    model: "acme/voice",
    uploads: 0,
  },
] as const)(
  "stops a reply when its vault-backed key locks $window",
  ({ provider, text, model, uploads }) =>
    Effect.gen(function* () {
      const reference = {
        provider: SecretProviderId.make("work"),
        reference: "op://Work/Voice/key",
      };
      let secret: string | undefined = "vault-key";
      const upstream = vi.fn<typeof fetch>(async (input) => {
        secret = undefined;
        return new URL(String(input)).pathname.endsWith("/models")
          ? Response.json({ data: [{ id: "acme/voice", supported_voices: ["reader"] }] })
          : new Response(Uint8Array.of(0xff, 0xfb), { headers: { "content-type": "audio/mpeg" } });
      });
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.succeed(
                SecretResolver.SecretResolver,
                SecretResolver.SecretResolver.of({
                  read: () => Effect.sync(() => [secret]),
                  label: () => Effect.succeed("Work"),
                  invalidate: () => Effect.void,
                }),
              ),
            ),
          ),
        ),
      );
      yield* service.setKey(provider, reference);
      const failure = yield* service
        .stream(provider, { text, model, voice: "", speed: 1, language: "en" })
        .pipe(Stream.runDrain, Effect.flip, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(failure).toMatchObject({ reason: "unreadable-key" });
      expect(
        upstream.mock.calls.filter(([url]) => !new URL(String(url)).pathname.endsWith("/models")),
      ).toHaveLength(uploads);
    }),
);

it.effect("splits CJK replies into pieces of at most 1,000 characters", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(
      async () =>
        new Response(Uint8Array.of(0xff, 0xfb), { headers: { "content-type": "audio/mpeg" } }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    yield* service.setKey("xai", Redacted.make("speech-key"));
    yield* service
      .stream("xai", {
        text: "読み上げのテストです。".repeat(250),
        model: "grok-tts",
        voice: "",
        speed: 1,
        language: "ja",
      })
      .pipe(Stream.runDrain, Effect.provideService(FetchHttpClient.Fetch, upstream));
    const inputs = upstream.mock.calls.map(
      ([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text,
    );
    expect(inputs.length).toBeGreaterThan(1);
    expect(inputs.every((input) => input.length <= 1000)).toBe(true);
  }),
);

it.effect("uploads to OpenRouter only for a listed exact model, as zero-retention JSON WAV", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).pathname.endsWith("/models")
        ? Response.json({ data: [{ id: "acme/transcribe-1" }, { id: "acme/transcribe-2" }] })
        : Response.json({ text: "hello" }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    const uploads = () =>
      upstream.mock.calls.filter(([url]) => String(url).endsWith("/audio/transcriptions"));
    const transcribe = (model: string | undefined) =>
      service
        .transcribe(
          "openrouter",
          new Uint8Array(new Float32Array([0, 0.5]).buffer),
          { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
          model,
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey("openrouter", Redacted.make("router-key"));
    expect(yield* Effect.flip(transcribe(undefined))).toMatchObject({ provider: "openrouter" });
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(yield* Effect.flip(transcribe("acme/transcribe-2"))).toMatchObject({
      reason: "unavailable",
    });
    expect(yield* Effect.flip(transcribe("acme/delisted"))).toMatchObject({
      provider: "openrouter",
    });
    expect(uploads()).toEqual([]);
    expect(yield* transcribe("acme/transcribe-2")).toBe("hello");
    const [[url, init]] = uploads() as [[URL, RequestInit]];
    expect(new URL(String(upstream.mock.calls[0]![0])).searchParams.get("zdr")).toBe("true");
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer router-key");
    expect(headers.get("content-type")).toContain("application/json");
    const body = JSON.parse(yield* Effect.promise(() => new Response(init.body).text())) as {
      model: string;
      models?: unknown;
      provider: { zdr: boolean };
      input_audio: { format: string; data: string };
    };
    expect(body).toMatchObject({
      model: "acme/transcribe-2",
      provider: { zdr: true },
      input_audio: { format: "wav" },
    });
    expect(body.models).toBeUndefined();
    const wav = Buffer.from(body.input_audio.data, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readInt16LE(46)).toBe(16384);
  }),
);

class FakeCloudWebSocket implements CloudSpeechWebSocket {
  readyState = 0;
  bufferedAmount = 0;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  private readonly onSend:
    | ((payload: Record<string, unknown>, socket: FakeCloudWebSocket) => void)
    | undefined;
  readonly sent: Array<Record<string, unknown>> = [];
  readonly closedWith: Array<{ code?: number; reason?: string }> = [];
  private readonly listeners = {
    open: new Set<() => void>(),
    message: new Set<(event: CloudSpeechWebSocketMessageEvent) => void>(),
    error: new Set<() => void>(),
    close: new Set<(event: CloudSpeechWebSocketCloseEvent) => void>(),
  };

  constructor(
    url: string,
    headers: Readonly<Record<string, string>>,
    onSend?: (payload: Record<string, unknown>, socket: FakeCloudWebSocket) => void,
  ) {
    this.url = url;
    this.headers = headers;
    this.onSend = onSend;
  }

  send(data: string) {
    const payload = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(payload);
    this.onSend?.(payload, this);
  }

  close(code?: number, reason?: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closedWith.push({
      ...(code !== undefined ? { code } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  addEventListener(type: "open", listener: () => void): void;
  addEventListener(
    type: "message",
    listener: (event: CloudSpeechWebSocketMessageEvent) => void,
  ): void;
  addEventListener(type: "error", listener: () => void): void;
  addEventListener(type: "close", listener: (event: CloudSpeechWebSocketCloseEvent) => void): void;
  addEventListener(type: keyof FakeCloudWebSocket["listeners"], listener: never) {
    this.listeners[type].add(listener);
  }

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
  removeEventListener(type: keyof FakeCloudWebSocket["listeners"], listener: never) {
    this.listeners[type].delete(listener);
  }

  listenerCount() {
    return (
      this.listeners.open.size +
      this.listeners.message.size +
      this.listeners.error.size +
      this.listeners.close.size
    );
  }

  emitOpen() {
    this.readyState = 1;
    for (const listener of Array.from(this.listeners.open)) listener();
  }

  emitJson(payload: unknown) {
    const data = JSON.stringify(payload);
    for (const listener of Array.from(this.listeners.message)) listener({ data });
  }

  emitBinaryJson(payload: unknown) {
    const data = new TextEncoder().encode(JSON.stringify(payload));
    for (const listener of Array.from(this.listeners.message)) listener({ data });
  }

  emitClose(code = 1000, reason = "") {
    this.readyState = 3;
    for (const listener of Array.from(this.listeners.close)) listener({ code, reason });
  }
}

it.effect(
  "transcribes batch Gemini via Interactions API with x-goog-api-key and BCP-47 hints",
  () =>
    Effect.gen(function* () {
      const reference = {
        provider: SecretProviderId.make("work"),
        reference: "op://Work/Voice/gemini-key",
      };
      let resolved: string | undefined = "vault-gemini-key";
      const upstream = vi.fn<typeof fetch>(async () =>
        Response.json({ outputs: [{ type: "text", text: "um hello t3" }] }),
      );
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.succeed(
                SecretResolver.SecretResolver,
                SecretResolver.SecretResolver.of({
                  read: () => Effect.sync(() => [resolved]),
                  label: () => Effect.succeed("Work"),
                  invalidate: () => Effect.void,
                }),
              ),
            ),
          ),
        ),
      );
      yield* service.setKey("gemini", reference);
      expect((yield* service.configured).gemini).toBe(true);

      const text = yield* service
        .transcribe(
          "gemini",
          new Uint8Array(new Float32Array([0, 0.5]).buffer),
          {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            speechLanguage: "zh",
            speechCustomWords: [{ term: "T3 Code", aliases: ["t3"] }],
            speechHints: ["Server"],
          },
          undefined,
          "float32",
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(text).toBe("um hello T3 Code");
      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
      expect(String(url)).not.toContain("key=");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-goog-api-key")).toBe("vault-gemini-key");
      expect(headers.has("authorization")).toBe(false);
      const body = JSON.parse(yield* Effect.promise(() => new Response(init?.body).text())) as {
        model: string;
        store: boolean;
        input: Array<{ type: string; mime_type: string; data: string }>;
        generation_config: {
          transcription_config: {
            mode: { type: string };
            language_codes?: string[];
            custom_vocabulary?: string[];
          };
        };
      };
      expect(body.model).toBe("gemini-3.5-transcribe");
      expect(body.store).toBe(false);
      expect(body.input[0]?.mime_type).toBe("audio/wav");
      expect(body.generation_config.transcription_config).toEqual({
        mode: { type: "smart" },
        language_codes: ["cmn-Hans-CN"],
        custom_vocabulary: ["Server", "T3 Code"],
      });
      const wav = Buffer.from(body.input[0]!.data, "base64");
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readInt16LE(46)).toBe(16384);

      // Correction cues require verbatim mode so the cue is preserved for cleanup.
      upstream.mockResolvedValueOnce(Response.json({ output_text: "make it 42, sorry, 24" }));
      const verbatimText = yield* service
        .transcribe(
          "gemini",
          new Uint8Array(new Int16Array([0, 16384]).buffer),
          {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            speechLanguage: "auto",
            speechCorrectionWord: "sorry",
          },
          undefined,
          "pcm16",
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(verbatimText).toBe("make it 42, sorry, 24");
      const verbatimBody = JSON.parse(
        yield* Effect.promise(() => new Response(upstream.mock.calls[1]?.[1]?.body).text()),
      ) as {
        generation_config: {
          transcription_config: { mode: { type: string }; language_codes?: string[] };
        };
      };
      expect(verbatimBody.generation_config.transcription_config.mode).toEqual({
        type: "verbatim",
      });
      expect(verbatimBody.generation_config.transcription_config.language_codes).toBeUndefined();

      upstream.mockResolvedValueOnce(new Response("secret-diagnostic", { status: 429 }));
      const rateLimited = yield* Effect.flip(
        service
          .transcribe("gemini", new Uint8Array(new Float32Array([0, 0.5]).buffer), {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
      );
      expect(rateLimited).toMatchObject({ provider: "gemini", reason: "rate-limit" });
      expect(rateLimited.message).not.toContain("secret-diagnostic");

      resolved = undefined;
      const unreadable = yield* Effect.flip(
        service
          .transcribe("gemini", new Uint8Array(new Float32Array([0, 0.5]).buffer), {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
      );
      expect(unreadable).toMatchObject({ provider: "gemini", reason: "unreadable-key" });
      expect(geminiSpeechLanguageCode("en")).toBe("en-US");
      expect(geminiSpeechLanguageCode("zh")).toBe("cmn-Hans-CN");
      expect(geminiSpeechLanguageCode("auto")).toBeUndefined();
      expect(geminiSpeechLanguageCode("pt-PT")).toBe("pt-PT");
    }),
);

it.effect("decodes distinct cloudStart command without changing legacy start", () =>
  Effect.gen(function* () {
    expect(
      yield* decodeStreamCommand({
        type: "cloudStart",
        cloudProvider: "gemini",
        options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      }),
    ).toEqual({
      type: "cloudStart",
      cloudProvider: "gemini",
      options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      audioEncoding: "float32",
      partialText: true,
    });
    expect(
      yield* decodeStreamCommand({
        type: "start",
        options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      }),
    ).toEqual({
      type: "start",
      options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      audioEncoding: "float32",
      partialText: true,
    });
    expect(
      Exit.isFailure(
        yield* Effect.exit(
          decodeStreamCommand({
            type: "cloudStart",
            options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          }),
        ),
      ),
    ).toBe(true);
  }),
);

it.effect("resamples 16 kHz PCM16 to 24 kHz linearly across chunk boundaries", () =>
  Effect.sync(() => {
    const resampler = resamplePcm16To24k();
    // Linear ramp s[i] = 3 * i -> 24 kHz output should be 0, 2, 4, 6, 8, ...
    const chunk1 = new Uint8Array(new Int16Array([0, 3, 6]).buffer);
    const chunk2 = new Uint8Array(new Int16Array([9, 12, 15]).buffer);
    const out1 = [...new Int16Array(resampler.push(chunk1).buffer)];
    const out2 = [...new Int16Array(resampler.push(chunk2).buffer)];
    const tail = [...new Int16Array(resampler.flush().buffer)];
    expect([...out1, ...out2, ...tail]).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 15]);
  }),
);

it.effect("streams live OpenAI transcription via gpt-live-transcribe and finalizes cleanly", () =>
  Effect.gen(function* () {
    const sockets: FakeCloudWebSocket[] = [];
    const connect = (url: string, headers: Readonly<Record<string, string>>) => {
      const ws = new FakeCloudWebSocket(url, headers, (payload, socket) => {
        if (payload.type === "session.update") {
          socket.emitJson({ type: "session.updated" });
        } else if (payload.type === "input_audio_buffer.commit") {
          socket.emitJson({
            type: "conversation.item.input_audio_transcription.completed",
            transcript: "um hello t3",
          });
        }
      });
      sockets.push(ws);
      queueMicrotask(() => ws.emitOpen());
      return ws;
    };

    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    yield* service.setKey("openai", Redacted.make("sk-openai-test"));

    const scope = yield* Scope.make();
    const stream = yield* service
      .startCloudStream(
        "openai",
        {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
          speechCustomWords: [{ term: "T3 Code", aliases: ["t3"] }],
          speechHints: ["Server", "bad<tag>"],
        },
        { audioEncoding: "pcm16", partialText: true },
      )
      .pipe(Scope.provide(scope), Effect.provideService(CloudSpeechWebSocketFactory, connect));

    const ws = sockets[0]!;
    expect(ws.url).toBe("wss://api.openai.com/v1/realtime?intent=transcription");
    expect(ws.headers).toEqual({ Authorization: "Bearer sk-openai-test" });
    expect(ws.sent[0]).toEqual({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24_000 },
            transcription: {
              model: "gpt-live-transcribe",
              languages: ["en"],
              keywords: ["Server", "T3 Code"],
            },
            turn_detection: null,
          },
        },
      },
    });

    ws.emitJson({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "hello t3",
    });
    const update = yield* stream.feed(new Uint8Array(new Int16Array([0, 1000, 2000, 3000]).buffer));
    expect(update).toEqual({
      revision: 1,
      text: { committed: "", tentative: "hello T3 Code" },
    });

    const finalText = yield* stream.finish;
    expect(finalText).toBe("hello T3 Code");
    expect(ws.sent.some((frame) => frame.type === "input_audio_buffer.commit")).toBe(true);
    // Short audio is padded up to 100 ms (4800 bytes at 24 kHz PCM16) before commit.
    const appendedBytes = ws.sent
      .filter((frame) => frame.type === "input_audio_buffer.append")
      .reduce((sum, frame) => sum + Buffer.from(String(frame.audio), "base64").byteLength, 0);
    expect(appendedBytes).toBeGreaterThanOrEqual(4800);
    expect(ws.closedWith[0]?.code).toBe(1000);

    yield* Scope.close(scope, Exit.void);
    expect(ws.listenerCount()).toBe(0);
  }),
);

it.effect(
  "streams live Gemini transcription via gemini-3.5-transcribe-live with binary frames and settle",
  () =>
    Effect.gen(function* () {
      const sockets: FakeCloudWebSocket[] = [];
      let sendTurnComplete = true;
      const connect = (url: string, headers: Readonly<Record<string, string>>) => {
        const ws = new FakeCloudWebSocket(url, headers, (payload, socket) => {
          if ("setup" in payload) {
            socket.emitBinaryJson({ setupComplete: {} });
          } else if (
            "realtimeInput" in payload &&
            typeof payload.realtimeInput === "object" &&
            payload.realtimeInput !== null &&
            "audioStreamEnd" in payload.realtimeInput
          ) {
            socket.emitBinaryJson({
              serverContent: {
                inputTranscription: { text: "hello T3 Code" },
                ...(sendTurnComplete ? { turnComplete: true } : {}),
              },
            });
          }
        });
        sockets.push(ws);
        queueMicrotask(() => ws.emitOpen());
        return ws;
      };

      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(SecretResolverLayer.layer),
            Layer.provide(NodeCrypto.layerSecureRandom),
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          ),
        ),
      );
      yield* service.setKey("gemini", Redacted.make("gm-secret-key"));

      const scope = yield* Scope.make();
      const stream = yield* service
        .startCloudStream(
          "gemini",
          {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            speechLanguage: "en",
            speechCustomWords: [{ term: "T3 Code", aliases: [] }],
            speechHints: ["Realtime"],
          },
          { audioEncoding: "pcm16", partialText: true },
        )
        .pipe(Scope.provide(scope), Effect.provideService(CloudSpeechWebSocketFactory, connect));

      const ws = sockets[0]!;
      expect(ws.url).toBe(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
      );
      expect(ws.url).not.toContain("key=");
      expect(ws.headers).toEqual({ "x-goog-api-key": "gm-secret-key" });
      expect(ws.sent[0]).toEqual({
        setup: {
          model: "models/gemini-3.5-transcribe-live",
          generationConfig: { responseModalities: ["TEXT"] },
          inputAudioTranscription: {
            mode: "SMART",
            languageCodes: ["en-US"],
            customVocabulary: ["Realtime", "T3 Code"],
          },
        },
      });

      ws.emitBinaryJson({
        serverContent: { interimInputTranscription: { text: "hello" } },
      });
      const pcmChunk = new Uint8Array(new Int16Array([100, -100, 200, -200]).buffer);
      const update = yield* stream.feed(pcmChunk);
      expect(update).toEqual({ revision: 1, text: { committed: "", tentative: "hello" } });
      expect(ws.sent[1]).toEqual({
        realtimeInput: {
          audio: {
            mimeType: "audio/pcm;rate=16000",
            data: Buffer.from(pcmChunk).toString("base64"),
          },
        },
      });

      const text = yield* stream.finish;
      expect(text).toBe("hello T3 Code");
      expect(ws.sent.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });
      expect(ws.closedWith[0]?.code).toBe(1000);
      yield* Scope.close(scope, Exit.void);

      // Also settles cleanly if Gemini sends inputTranscription without turnComplete.
      sendTurnComplete = false;
      const scope2 = yield* Scope.make();
      const stream2 = yield* service
        .startCloudStream("gemini", DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, {
          audioEncoding: "pcm16",
          partialText: false,
        })
        .pipe(Scope.provide(scope2), Effect.provideService(CloudSpeechWebSocketFactory, connect));
      const ack = yield* stream2.feed(pcmChunk);
      expect(ack.text).toBeNull();
      const finishFiber = yield* Effect.forkChild(stream2.finish);
      yield* TestClock.adjust("500 millis");
      expect(yield* Fiber.join(finishFiber)).toBe("hello T3 Code");
      yield* Scope.close(scope2, Exit.void);
    }),
);

it.effect(
  "enforces secret safety, error classification, bounds, and cleanup on cloud streams",
  () =>
    Effect.gen(function* () {
      const sockets: FakeCloudWebSocket[] = [];
      const connect = vi.fn((url: string, headers: Readonly<Record<string, string>>) => {
        const ws = new FakeCloudWebSocket(url, headers);
        sockets.push(ws);
        return ws;
      });
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(SecretResolverLayer.layer),
            Layer.provide(NodeCrypto.layerSecureRandom),
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          ),
        ),
      );

      // Missing key fails without opening any upstream WebSocket.
      const missing = yield* Effect.flip(
        service
          .startCloudStream("gemini", DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
          .pipe(Effect.scoped, Effect.provideService(CloudSpeechWebSocketFactory, connect)),
      );
      expect(missing).toMatchObject({ provider: "gemini", reason: "missing-key" });
      expect(connect).not.toHaveBeenCalled();

      // Upstream auth rejection during setup maps to rejected-key without leaking diagnostics.
      yield* service.setKey("openai", Redacted.make("sk-bad-secret"));
      const authConnect = (url: string, headers: Readonly<Record<string, string>>) => {
        const ws = new FakeCloudWebSocket(url, headers, (_payload, socket) => {
          socket.emitJson({
            type: "error",
            error: { code: "invalid_api_key", message: "Invalid key sk-bad-secret" },
          });
        });
        queueMicrotask(() => ws.emitOpen());
        return ws;
      };
      const rejected = yield* Effect.flip(
        service
          .startCloudStream("openai", DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
          .pipe(Effect.scoped, Effect.provideService(CloudSpeechWebSocketFactory, authConnect)),
      );
      expect(rejected).toMatchObject({ provider: "openai", reason: "rejected-key" });
      expect(rejected.message).not.toContain("sk-bad-secret");

      // Scope exit mid-stream always closes the upstream socket and removes listeners.
      let activeSocket: FakeCloudWebSocket | undefined;
      const liveConnect = (url: string, headers: Readonly<Record<string, string>>) => {
        const ws = new FakeCloudWebSocket(url, headers, (payload, socket) => {
          if (payload.type === "session.update") socket.emitJson({ type: "session.updated" });
        });
        activeSocket = ws;
        queueMicrotask(() => ws.emitOpen());
        return ws;
      };
      const scope = yield* Scope.make();
      const stream = yield* service
        .startCloudStream("openai", DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, {
          audioEncoding: "pcm16",
          partialText: true,
        })
        .pipe(
          Scope.provide(scope),
          Effect.provideService(CloudSpeechWebSocketFactory, liveConnect),
        );

      // Invalid odd-length PCM16 chunk fails with SpeechInvalidAudioError.
      const badAudio = yield* Effect.flip(stream.feed(new Uint8Array(3)));
      expect(badAudio._tag).toBe("SpeechInvalidAudioError");

      // Upstream rate-limit mid-stream wraps typed CloudSpeechError without leaking raw payload.
      activeSocket!.emitJson({
        type: "error",
        error: { code: "rate_limit_exceeded", message: "raw internal quota details" },
      });
      const failedFeed = yield* Effect.flip(stream.feed(new Uint8Array(4)));
      expect(failedFeed._tag).toBe("SpeechOperationError");
      if (failedFeed._tag === "SpeechOperationError") {
        expect(isCloudSpeechError(failedFeed.cause)).toBe(true);
        expect(failedFeed.cause).toMatchObject({ provider: "openai", reason: "rate-limit" });
      }

      yield* Scope.close(scope, Exit.void);
      expect(activeSocket!.readyState).toBe(3);
      expect(activeSocket!.listenerCount()).toBe(0);
      expect(MAX_CLOUD_STREAM_PCM16_BYTES).toBeGreaterThan(0);
    }),
);
