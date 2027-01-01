import * as NodeZlib from "node:zlib";
import { describe, expect, it } from "vite-plus/test";

import { decodePng, diffScreenshots, encodePng, type RgbaImage } from "./screenshotDiff.ts";

function makeSolidImage(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const offset = i * 4;
    data[offset] = rgba[0];
    data[offset + 1] = rgba[1];
    data[offset + 2] = rgba[2];
    data[offset + 3] = rgba[3];
  }
  return { width, height, data };
}

function buildCustomPng(options: {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly rawScanlines: Uint8Array;
  readonly palette?: Uint8Array | undefined;
  readonly trns?: Uint8Array | undefined;
}): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (parts: ReadonlyArray<Uint8Array>): number => {
    let c = 0xffffffff;
    for (const part of parts) {
      for (const byte of part) {
        c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Uint8Array): Buffer => {
    const typeBytes = Buffer.from(type, "ascii");
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    typeBytes.copy(out, 4);
    Buffer.from(data).copy(out, 8);
    out.writeUInt32BE(crc32([typeBytes, data]), 8 + data.length);
    return out;
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(options.width, 0);
  ihdr.writeUInt32BE(options.height, 4);
  ihdr[8] = options.bitDepth;
  ihdr[9] = options.colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const chunks: Buffer[] = [
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
  ];
  if (options.palette) chunks.push(makeChunk("PLTE", options.palette));
  if (options.trns) chunks.push(makeChunk("tRNS", options.trns));
  chunks.push(makeChunk("IDAT", NodeZlib.deflateSync(options.rawScanlines)));
  chunks.push(makeChunk("IEND", new Uint8Array(0)));
  return Buffer.concat(chunks);
}

describe("pure-TS PNG codec and screenshot diff", () => {
  it("round-trips RGBA images cleanly", () => {
    const original: RgbaImage = {
      width: 2,
      height: 2,
      data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 64, 10, 20, 30, 255]),
    };

    const encoded = encodePng(original);
    const decoded = decodePng(encoded);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(Array.from(decoded.data)).toEqual(Array.from(original.data));
  });

  it("decodes RGB (colorType 2) PNGs using Sub, Up, Average, and Paeth scanline filters", () => {
    // Rows exercise Sub (1), Up (2), Average (3), and Paeth (4) PNG scanline filters.
    const scanlines = new Uint8Array([
      1, 10, 20, 30, 20, 30, 40, 2, 5, 5, 5, 5, 5, 5, 3, 8, 13, 18, 10, 15, 20, 4, 0, 0, 0, 0, 0, 0,
    ]);
    const png = buildCustomPng({
      width: 2,
      height: 4,
      bitDepth: 8,
      colorType: 2,
      rawScanlines: scanlines,
    });

    const decoded = decodePng(png);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(4);
    expect(Array.from(decoded.data.slice(0, 8))).toEqual([10, 20, 30, 255, 30, 50, 70, 255]);
    expect(Array.from(decoded.data.slice(8, 16))).toEqual([15, 25, 35, 255, 35, 55, 75, 255]);
    expect(Array.from(decoded.data.slice(16, 24))).toEqual([15, 25, 35, 255, 35, 55, 75, 255]);
    expect(Array.from(decoded.data.slice(24, 32))).toEqual([15, 25, 35, 255, 35, 55, 75, 255]);
  });

  it("decodes palette (colorType 3) PNGs with tRNS alpha", () => {
    const palette = new Uint8Array([255, 0, 0, 0, 128, 255]);
    const trns = new Uint8Array([255, 64]);
    const scanlines = new Uint8Array([0, 0, 1]);
    const png = buildCustomPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      rawScanlines: scanlines,
      palette,
      trns,
    });

    const decoded = decodePng(png);
    expect(Array.from(decoded.data)).toEqual([255, 0, 0, 255, 0, 128, 255, 64]);
  });

  it("rejects corrupted PNG signatures and CRC mismatches", () => {
    expect(() => decodePng(Buffer.from("not a png"))).toThrow(/signature mismatch/i);
    const valid = encodePng(makeSolidImage(2, 2, [0, 0, 0, 255]));
    const corrupted = Buffer.from(valid);
    const lastByte = corrupted[corrupted.length - 1] ?? 0;
    corrupted[corrupted.length - 1] = lastByte ^ 0xff;
    expect(() => decodePng(corrupted)).toThrow(/CRC mismatch/i);
  });

  it("compares pixels with per-channel threshold, red overlay, heatmap, and size mismatch", () => {
    const before = makeSolidImage(4, 4, [100, 100, 100, 255]);
    const slightlyDifferent = makeSolidImage(4, 4, [101, 100, 100, 255]);
    const beforePng = encodePng(before);
    const slightPng = encodePng(slightlyDifferent);

    // Default threshold=1 treats per-channel delta of 1 as equal.
    const withinThreshold = diffScreenshots(beforePng, slightPng);
    expect(withinThreshold.equal).toBe(true);
    expect(withinThreshold.diffPixels).toBe(0);
    expect(withinThreshold.diffPng).toBeUndefined();

    // threshold=0 flags all 16 pixels.
    const strict = diffScreenshots(beforePng, slightPng, { threshold: 0 });
    expect(strict.equal).toBe(false);
    expect(strict.diffPixels).toBe(16);
    expect(strict.diffPercent).toBe(100);
    expect(strict.diffPng).toBeDefined();
    const diffDecoded = decodePng(strict.diffPng!);
    expect(Array.from(diffDecoded.data.slice(0, 4))).toEqual([255, 0, 0, 255]);

    // Heatmap mode dims unchanged pixels and scales changed pixels from amber to red.
    const partial = makeSolidImage(4, 4, [100, 100, 100, 255]);
    partial.data[0] = 250; // delta=150 on pixel 0
    const heatmap = diffScreenshots(beforePng, encodePng(partial), { threshold: 1, heatmap: true });
    expect(heatmap.equal).toBe(false);
    expect(heatmap.diffPixels).toBe(1);
    expect(heatmap.totalPixels).toBe(16);
    const heatmapDecoded = decodePng(heatmap.diffPng!);
    expect(heatmapDecoded.data[0]).toBe(255);
    expect(heatmapDecoded.data[1]).toBeGreaterThan(0);
    expect(heatmapDecoded.data[1]).toBeLessThan(200);
    // Unchanged pixel 1 is dimmed to 45% brightness.
    expect(heatmapDecoded.data[4]).toBe(45);

    // Size mismatch returns explicit dimensions.
    const bigger = encodePng(makeSolidImage(6, 4, [100, 100, 100, 255]));
    const mismatch = diffScreenshots(beforePng, bigger);
    expect(mismatch.equal).toBe(false);
    expect(mismatch.sizeMismatch).toBe(true);
    expect(mismatch.expectedSize).toEqual({ width: 4, height: 4 });
    expect(mismatch.actualSize).toEqual({ width: 6, height: 4 });
    expect(mismatch.message).toContain("expected 4x4, got 6x4");
  });
});
