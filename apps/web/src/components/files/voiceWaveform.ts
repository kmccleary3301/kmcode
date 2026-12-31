import { useEffect, useState } from "react";

// Keep just the peaks through the draft → pending → uploaded handoff, never the audio.
const peaks = new Map<string, number[]>();
const waveformBars = Array.from({ length: 36 }, (_, i) => String(i));

export function recordingFile(wav: Uint8Array<ArrayBuffer>) {
  const name = `recording-${Date.now()}.wav`;
  const file = new File([wav], name, { type: "audio/wav" });
  peaks.set(name, recordingPeaks(wav.buffer, wav.byteOffset, wav.byteLength));
  if (peaks.size > 64) peaks.delete(peaks.keys().next().value!);
  return file;
}

function recordingPeaks(buffer: ArrayBuffer, offset = 0, length = buffer.byteLength) {
  if (length <= 44 || length % 2 !== 0) return [];
  const samples = new Int16Array(buffer, offset + 44, (length - 44) / 2);
  const bars = waveformBars.length;
  const values = waveformBars.map((_, i) => {
    const end = Math.floor(((i + 1) * samples.length) / bars);
    let energy = 0;
    for (let j = Math.floor((i * samples.length) / bars); j < end; j++) {
      energy += samples[j]! ** 2;
    }
    return energy;
  });
  const max = Math.max(1, ...values);
  return values.map((peak) => Math.sqrt(peak / max));
}

export function useVoiceSource(
  name: string,
  duration: number | null | undefined,
  file: File | null | undefined,
  src: string | undefined,
) {
  const cached = peaks.get(name);
  const [preview, setPreview] = useState<{
    file: File;
    url: string;
    peaks: number[] | undefined;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The draft owns a local playback URL until upload or removal.
  useEffect(() => {
    if (duration == null || !file) return;
    const url = URL.createObjectURL(file);
    // oxlint-disable-next-line react/set-state-in-effect -- Publish the URL only after the file is mounted.
    setPreview({ file, url, peaks: cached });
    let disposed = false;
    if (!cached) {
      void file.arrayBuffer().then(
        (buffer) => {
          if (!disposed) setPreview({ file, url, peaks: recordingPeaks(buffer) });
        },
        () => undefined,
      );
    }
    return () => {
      disposed = true;
      URL.revokeObjectURL(url);
    };
  }, [cached, duration, file]);

  if (file && preview?.file === file) return preview;
  return { url: src, peaks: cached };
}
