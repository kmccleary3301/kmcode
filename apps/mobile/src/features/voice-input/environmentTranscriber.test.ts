import type { SpeechUpload } from "@t3tools/shared/speech";
import { expect, it, vi } from "vite-plus/test";
import { createEnvironmentTranscriber } from "./environmentTranscriber";

it("never uploads a recording whose grant changed while the phone decoded it", async () => {
  let grant = 1;
  const decoding = Promise.withResolvers<void>();
  const decoded = Promise.withResolvers<Uint8Array>();
  const upload = vi.fn(async () => "hello");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => grant === 1,
    prepare: async () => "en",
    decode: () => {
      decoding.resolve();
      return decoded.promise;
    },
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const transcription = recording.transcribe("file:///draft.m4a", options);
  await decoding.promise;
  grant++;
  decoded.resolve(new Uint8Array([0, 128, 0, 64]));
  await expect(transcription).rejects.toMatchObject({ code: "cancelled" });
  expect(upload).not.toHaveBeenCalled();
});

it("uploads the decoded 16-bit samples only after the recording is finished", async () => {
  const upload = vi.fn(async (pcm: SpeechUpload) => {
    expect(pcm).toEqual({ s16le: new Uint8Array([0, 128, 0, 64]) });
    return "hello";
  });
  const ready = Promise.withResolvers<string>();
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: () => ready.promise,
    decode: async () => new Uint8Array([255, 0, 128, 0, 64, 255]).subarray(1, 5),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const starting = recording.start?.("file:///draft.m4a", options);
  expect(upload).not.toHaveBeenCalled();
  ready.resolve("en");
  await starting;
  expect(recording.locale).toBe("en");
  expect(upload).not.toHaveBeenCalled();
  await expect(recording.transcribe("file:///draft.m4a", options)).resolves.toBe("hello");
});

it("uploads an odd-length M4A intact and rechecks the grant after reading it", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  let granted = true;
  const upload = vi.fn(async () => "hello");
  const decode = vi.fn();
  const readM4a = vi.fn(async () => bytes);
  const transcriber = createEnvironmentTranscriber({
    canSend: () => granted,
    prepare: async () => "en",
    readM4a,
    decode,
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.transcribe("file:///voice.m4a", options);
  expect(upload).toHaveBeenCalledWith({ m4a: bytes }, options.signal);
  readM4a.mockImplementationOnce(async () => {
    granted = false;
    return bytes;
  });
  await expect(recording.transcribe("file:///voice.m4a", options)).rejects.toMatchObject({
    code: "cancelled",
  });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(decode).not.toHaveBeenCalled();
});

it("uses a granted live stream result instead of uploading the recording again", async () => {
  const finish = vi.fn(async () => "streamed words");
  const start = vi.fn(async () => finish);
  const upload = vi.fn(async () => "batch words");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => ({ locale: "auto", start }),
    decode: async () => new Uint8Array([0, 0]),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.start?.("file:///voice.pcm", options);
  await expect(recording.transcribe("file:///voice.pcm", options)).resolves.toBe("streamed words");
  expect(finish).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
});

it("retries a failed opted-in stream with the same finished recording", async () => {
  const upload = vi.fn(async () => "batch result");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => ({
      locale: "en",
      start: async () => async () => Promise.reject(new Error("stream failed")),
    }),
    retryFailedStart: () => true,
    failedStartNeedsRetryOptIn: true,
    decode: async () => new Uint8Array([0, 0]),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.start?.("file:///same-capture.pcm", options);
  await expect(recording.transcribe("file:///same-capture.pcm", options)).resolves.toBe(
    "batch result",
  );
  expect(upload).toHaveBeenCalledOnce();
});

it("does not upload when paid retry is revoked during decoding", async () => {
  const upload = vi.fn(async () => "unwanted retry");
  let retry = true;
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => ({ locale: "auto", start: async () => async () => null }),
    failedStartNeedsRetryOptIn: true,
    retryFailedStart: () => retry,
    decode: async () => {
      retry = false;
      return new Uint8Array([1, 0]);
    },
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.start?.("voice.wav", options);
  await expect(recording.transcribe("voice.wav", options)).rejects.toMatchObject({
    code: "transcription-failed",
  });
  expect(upload).not.toHaveBeenCalled();
});

it("does not retry a failed stream without opt-in", async () => {
  const upload = vi.fn(async () => "batch result");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => ({
      locale: "en",
      start: async () => async () => Promise.reject(new Error("stream failed")),
    }),
    failedStartNeedsRetryOptIn: true,
    decode: async () => new Uint8Array([0, 0]),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.start?.("file:///same-capture.pcm", options);
  await expect(recording.transcribe("file:///same-capture.pcm", options)).rejects.toThrow(
    "stream failed",
  );
  expect(upload).not.toHaveBeenCalled();
});

it("does not batch retry a stream with no result unless opted in", async () => {
  const upload = vi.fn(async () => "batch result");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => ({
      locale: "en",
      start: async () => async () => null,
    }),
    failedStartNeedsRetryOptIn: true,
    decode: async () => new Uint8Array([0, 0]),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.start?.("file:///same-capture.pcm", options);
  await expect(recording.transcribe("file:///same-capture.pcm", options)).rejects.toMatchObject({
    code: "transcription-failed",
  });
  expect(upload).not.toHaveBeenCalled();
});
