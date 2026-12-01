import type { DesktopBridge } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createAppleSpeechTranscriber } from "./useAppleSpeechInput.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Apple Speech transcriber", () => {
  it("prepares the chosen locale and sends captured PCM to the desktop bridge", async () => {
    const preparedLocales: string[] = [];
    const transcriptions: Array<{ readonly locale: string; readonly pcm: Uint8Array }> = [];
    const bridge: NonNullable<DesktopBridge["appleSpeech"]> = {
      supportedLocales: async () => ["en-US"],
      prepare: async (locale) => {
        preparedLocales.push(locale);
        return { ok: true, value: locale };
      },
      transcribe: async (input) => {
        transcriptions.push(input);
        return { ok: true, value: "Recognized words" };
      },
    };
    const captureSignals: AbortSignal[] = [];
    const signal = new AbortController().signal;
    const pcm = Uint8Array.of(2, 3, 5);
    const requestedUris: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      requestedUris.push(String(input));
      return new Response(pcm);
    });

    const transcriber = createAppleSpeechTranscriber({
      bridge,
      locale: "en-US",
      setCaptureSignal: (captureSignal) => captureSignals.push(captureSignal),
    });
    const prepared = await transcriber.prepare({ signal });
    const transcript = await prepared.transcribe("blob:recording", { signal });

    expect(preparedLocales).toEqual(["en-US"]);
    expect(captureSignals).toEqual([signal]);
    expect(requestedUris).toEqual(["blob:recording"]);
    expect(transcriptions).toEqual([{ locale: "en-US", pcm }]);
    expect(transcript).toBe("Recognized words");
  });

  it("preserves unsupported-locale errors from the native prepare call", async () => {
    const bridge: NonNullable<DesktopBridge["appleSpeech"]> = {
      supportedLocales: async () => [],
      prepare: async () => ({ ok: false, code: "unsupported-locale" }),
      transcribe: async () => ({ ok: true, value: "" }),
    };
    const transcriber = createAppleSpeechTranscriber({
      bridge,
      locale: "xx-XX",
      setCaptureSignal: () => {},
    });

    await expect(
      transcriber.prepare({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      code: "unsupported-locale",
    });
  });
});
