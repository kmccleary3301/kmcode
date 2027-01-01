import { expect, it } from "vite-plus/test";
import { wavPcmOffset } from "./wav.ts";

it("skips odd padded chunks in a growing iOS recording and rejects partial or stereo headers", () => {
  const bytes = new Uint8Array(58);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  ascii(0, "RIFF");
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint16(34, 16, true);
  ascii(36, "JUNK");
  view.setUint32(40, 1, true);
  ascii(46, "data");
  expect(wavPcmOffset(bytes.subarray(0, 31))).toBeNull();
  expect(wavPcmOffset(bytes)).toEqual({ offset: 54, size: 0 });
  view.setUint32(50, 4, true);
  expect(wavPcmOffset(bytes)).toEqual({ offset: 54, size: 4 });
  view.setUint16(22, 2, true);
  expect(wavPcmOffset(bytes)).toBeNull();
});
