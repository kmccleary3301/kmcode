import { describe, expect, it } from "@effect/vitest";
import type { SpeechUpload } from "@t3tools/shared/speech";

import { createEnvironmentTranscriber } from "./environmentTranscriber.ts";

describe("createEnvironmentTranscriber", () => {
  it("uploads the decoded 16-bit signed PCM as recorded", async () => {
    const s16le = new Uint8Array(new Int16Array([0, 16384, -32768]).buffer);
    let uploaded: SpeechUpload | null = null;

    const transcriber = createEnvironmentTranscriber({
      canSend: () => true,
      prepare: async () => "en",
      decode: async () => s16le,
      upload: async (pcm) => {
        uploaded = pcm;
        return "hello world";
      },
    });

    const signal = new AbortController().signal;
    const prepared = await transcriber.prepare({ signal });
    const text = await prepared.transcribe("/tmp/test.m4a", { signal });
    expect(text).toBe("hello world");
    expect(prepared.locale).toBe("en");
    expect(uploaded).toEqual({ s16le });
  });

  it("cancels cleanly if transcription choice changes before upload", async () => {
    let allowed = true;
    let uploadCalls = 0;

    const transcriber = createEnvironmentTranscriber({
      canSend: () => allowed,
      prepare: async () => "auto",
      decode: async () => {
        allowed = false;
        return new Uint8Array(new Int16Array([100, 200]).buffer);
      },
      upload: async () => {
        uploadCalls += 1;
        return "should not run";
      },
    });

    const signal = new AbortController().signal;
    const prepared = await transcriber.prepare({ signal });
    await expect(prepared.transcribe("/tmp/test.m4a", { signal })).rejects.toThrow(
      "Your transcription choice changed.",
    );
    expect(uploadCalls).toBe(0);
  });

  it("rejects empty or odd-length PCM buffers", async () => {
    const transcriber = createEnvironmentTranscriber({
      canSend: () => true,
      prepare: async () => "auto",
      decode: async () => new Uint8Array([1, 2, 3]),
      upload: async () => "unused",
    });

    const signal = new AbortController().signal;
    const prepared = await transcriber.prepare({ signal });
    await expect(prepared.transcribe("/tmp/test.m4a", { signal })).rejects.toThrow(
      "This recording couldn’t be read",
    );
  });

  it.each([true, false])(
    "only retries failed WAV startup with consent: %s",
    async (liveBatchRetry) => {
      const transcriber = createEnvironmentTranscriber({
        canSend: () => true,
        liveBatchRetry,
        prepare: async () => ({
          locale: "auto",
          start: async () => {
            throw new Error("offline");
          },
        }),
        decode: async () => new Uint8Array([2, 4]),
        upload: async () => "retry succeeded",
      });
      const options = { signal: new AbortController().signal };
      const prepared = await transcriber.prepare(options);
      const start = prepared.start?.("audio.wav", options);
      if (!liveBatchRetry) {
        await expect(start).rejects.toThrow("offline");
        return;
      }
      await start;
      await expect(prepared.transcribe("audio.wav", options)).resolves.toBe("retry succeeded");
    },
  );

  it("does not retry a silent successful stream even with consent", async () => {
    const transcriber = createEnvironmentTranscriber({
      canSend: () => true,
      liveBatchRetry: true,
      prepare: async () => ({ locale: "auto", start: async () => async () => "" }),
      decode: async () => new Uint8Array([2, 4]),
      upload: async () => "unwanted retry",
    });
    const options = { signal: new AbortController().signal };
    const prepared = await transcriber.prepare(options);
    await prepared.start?.("audio.wav", options);
    await expect(prepared.transcribe("audio.wav", options)).resolves.toBe("");
  });

  it("uses a granted live stream result instead of uploading the recording again", async () => {
    let finishCalls = 0;
    let uploadCalls = 0;
    const finish = async () => {
      finishCalls++;
      return "streamed words";
    };
    const transcriber = createEnvironmentTranscriber({
      canSend: () => true,
      prepare: async () => ({ locale: "auto", start: async () => finish }),
      decode: async () => new Uint8Array([0, 0]),
      upload: async () => {
        uploadCalls++;
        return "batch words";
      },
    });
    const signal = new AbortController().signal;
    const prepared = await transcriber.prepare({ signal });
    await prepared.start?.("/tmp/live.pcm", { signal });
    await expect(prepared.transcribe("/tmp/live.pcm", { signal })).resolves.toBe("streamed words");
    expect(finishCalls).toBe(1);
    expect(uploadCalls).toBe(0);
  });

  it("does not turn a live failure into paid batch transcription without opt-in", async () => {
    let uploadCalls = 0;
    const transcriber = createEnvironmentTranscriber({
      canSend: () => true,
      prepare: async () => ({
        locale: "auto",
        start: async () => async () => {
          throw new Error("stream failed");
        },
      }),
      decode: async () => new Uint8Array(new Int16Array([10, 20]).buffer),
      upload: async () => {
        uploadCalls++;
        return "batch words";
      },
    });
    const signal = new AbortController().signal;
    const prepared = await transcriber.prepare({ signal });
    await prepared.start?.("/tmp/live.pcm", { signal });
    await expect(prepared.transcribe("/tmp/live.pcm", { signal })).rejects.toThrow("stream failed");
    expect(uploadCalls).toBe(0);
  });

  it("uses the configured same-provider batch path only after explicit live retry opt-in", async () => {
    let uploadCalls = 0;
    const transcriber = createEnvironmentTranscriber({
      canSend: () => true,
      liveBatchRetry: true,
      prepare: async () => ({
        locale: "auto",
        start: async () => async () => {
          throw new Error("stream failed");
        },
      }),
      decode: async () => new Uint8Array(new Int16Array([10, 20]).buffer),
      upload: async () => {
        uploadCalls++;
        return "batch words";
      },
    });
    const signal = new AbortController().signal;
    const prepared = await transcriber.prepare({ signal });
    await prepared.start?.("/tmp/live.pcm", { signal });
    await expect(prepared.transcribe("/tmp/live.pcm", { signal })).resolves.toBe("batch words");
    expect(uploadCalls).toBe(1);
  });
});
