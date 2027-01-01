// AVAudioRecorder can pad a growing WAV before the samples. The data size is final only after stop.
export function wavPcmOffset(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645)
    return null;
  let pcm = false;
  for (let pos = 12; pos + 8 <= bytes.length;) {
    const tag = view.getUint32(pos);
    const size = view.getUint32(pos + 4, true);
    pos += 8;
    if (tag === 0x666d7420) {
      pcm =
        size >= 16 &&
        pos + 16 <= bytes.length &&
        view.getUint16(pos, true) === 1 &&
        view.getUint16(pos + 2, true) === 1 &&
        view.getUint32(pos + 4, true) === 16000 &&
        view.getUint16(pos + 14, true) === 16;
    }
    if (pcm && tag === 0x64617461) return { offset: pos, size };
    pos += size + (size % 2);
  }
  return null;
}
