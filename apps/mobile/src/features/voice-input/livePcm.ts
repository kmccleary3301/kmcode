import { wavPcmOffset } from "@t3tools/client-runtime/voice-input";
import { File, FileMode, type FileHandle } from "expo-file-system";

type LivePcmSink = {
  feed(bytes: Uint8Array): void;
  finish(): Promise<string>;
  cancel(): void;
};

/** Follow the recorder's own file so device routing, interruption and retry stay with one recorder.
 * Stop drains the last frames before asking for a final result. A failed stream leaves the file intact. */
export function followLivePcm(uri: string, signal: AbortSignal, sink: LivePcmSink) {
  let file: FileHandle | undefined;
  let offset = uri.endsWith(".pcm") ? 0 : undefined;
  let sent = 0;
  let stopped = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    try {
      file?.close();
    } catch {}
    sink.cancel();
  };

  async function drain(final: boolean) {
    if (closed) return;
    file ??= new File(uri).open(FileMode.ReadOnly);
    let end = file.size ?? 0;
    if (offset === undefined || (final && uri.endsWith(".wav"))) {
      if (end < 44) {
        if (final) close();
        return;
      }
      file.offset = 0;
      const data = wavPcmOffset(await file.readBytes(8192));
      if (closed) return;
      if (!data || (offset !== undefined && offset !== data.offset)) return close();
      offset = data.offset;
      if (final) end = offset + data.size;
      file.offset = offset + sent;
    }
    let left = end - offset - sent;
    if (left < 0 || (final && left % 2)) return close();
    while (left >= 2 && !closed) {
      const bytes = await file.readBytes(Math.min(32_000, left - (left % 2)));
      if (closed) return;
      if (!bytes.length || bytes.length % 2) return close();
      sink.feed(bytes);
      sent += bytes.length;
      left -= bytes.length;
    }
  }
  let pending = Promise.resolve();
  function tick() {
    pending = drain(false).then(() => {
      if (!closed && !stopped) timer = setTimeout(tick, 160);
    }, close);
  }
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) close();
  else tick();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    try {
      await pending;
      await drain(true);
      return closed || sent === 0 ? null : await sink.finish();
    } catch {
      return null;
    } finally {
      close();
    }
  };
}
