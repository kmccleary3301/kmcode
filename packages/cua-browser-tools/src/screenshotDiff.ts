import * as NodeZlib from "node:zlib";
import type { Page } from "playwright-core";

import { requireTargetLocator, type TargetInput } from "./target.ts";

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface ScreenshotDiffOptions {
  /** Max per-channel RGBA delta (0-255, default 1). */
  readonly threshold?: number | undefined;
  /** Render severity-scaled heatmap colors instead of flat red diff pixels. */
  readonly heatmap?: boolean | undefined;
  /** Generate `diffPng` even when images match identically (default false). */
  readonly alwaysGenerateDiffPng?: boolean | undefined;
}

export interface ScreenshotDiffResult {
  readonly equal: boolean;
  readonly sizeMismatch: boolean;
  readonly expectedSize: { readonly width: number; readonly height: number };
  readonly actualSize: { readonly width: number; readonly height: number };
  readonly diffPixels: number;
  readonly totalPixels: number;
  readonly diffPercent: number;
  readonly diffPng?: Buffer | undefined;
  readonly message: string;
}

export interface CaptureScreenshotDiffOptions extends ScreenshotDiffOptions {
  readonly target?: TargetInput | undefined;
  readonly fullPage?: boolean | undefined;
  readonly highlight?: boolean | undefined;
  readonly disableAnimations?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CaptureScreenshotDiffResult extends ScreenshotDiffResult {
  readonly currentPng: Buffer;
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const ADAM7_PASSES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(chunks: ReadonlyArray<Uint8Array>): number {
  let c = 0xffffffff;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i] ?? 0;
      c = (CRC32_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function channelsForColorType(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1;
    case 2:
      return 3;
    case 3:
      return 1;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function unfilterPass(
  raw: Uint8Array,
  startOffset: number,
  passWidth: number,
  passHeight: number,
  channels: number,
  bitDepth: number,
): { readonly pixels: Uint8Array; readonly nextOffset: number } {
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const rowBytes = Math.ceil((passWidth * channels * bitDepth) / 8);
  const pixels = new Uint8Array(passHeight * rowBytes);

  let cursor = startOffset;
  for (let row = 0; row < passHeight; row++) {
    if (cursor >= raw.length) {
      throw new Error("Truncated PNG image data.");
    }
    const filterType = raw[cursor++] ?? 0;
    const rowOffset = row * rowBytes;
    const prevRowOffset = (row - 1) * rowBytes;

    for (let x = 0; x < rowBytes; x++) {
      const filt = raw[cursor++] ?? 0;
      const a = x >= bpp ? (pixels[rowOffset + x - bpp] ?? 0) : 0;
      const b = row > 0 ? (pixels[prevRowOffset + x] ?? 0) : 0;
      const c = row > 0 && x >= bpp ? (pixels[prevRowOffset + x - bpp] ?? 0) : 0;

      let recon: number;
      switch (filterType) {
        case 0:
          recon = filt;
          break;
        case 1:
          recon = (filt + a) & 0xff;
          break;
        case 2:
          recon = (filt + b) & 0xff;
          break;
        case 3:
          recon = (filt + ((a + b) >>> 1)) & 0xff;
          break;
        case 4:
          recon = (filt + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
      }
      pixels[rowOffset + x] = recon;
    }
  }

  return { pixels, nextOffset: cursor };
}

function readSample(
  rowBytes: Uint8Array,
  rowStart: number,
  sampleIndex: number,
  bitDepth: number,
): number {
  if (bitDepth === 8) {
    return rowBytes[rowStart + sampleIndex] ?? 0;
  }
  if (bitDepth === 16) {
    const pos = rowStart + sampleIndex * 2;
    return ((rowBytes[pos] ?? 0) << 8) | (rowBytes[pos + 1] ?? 0);
  }
  const samplesPerByte = 8 / bitDepth;
  const byteIndex = Math.floor(sampleIndex / samplesPerByte);
  const bitPosition = 8 - bitDepth - (sampleIndex % samplesPerByte) * bitDepth;
  const mask = (1 << bitDepth) - 1;
  return ((rowBytes[rowStart + byteIndex] ?? 0) >>> bitPosition) & mask;
}

function scaleSampleTo8Bit(sample: number, bitDepth: number): number {
  if (bitDepth === 8) return sample;
  if (bitDepth === 16) return sample >>> 8;
  const maxVal = (1 << bitDepth) - 1;
  return Math.round((sample * 255) / maxVal);
}

function writePassToRgba(
  target: Uint8Array,
  imageWidth: number,
  passBytes: Uint8Array,
  passWidth: number,
  passHeight: number,
  xStart: number,
  yStart: number,
  xStep: number,
  yStep: number,
  colorType: number,
  bitDepth: number,
  palette: Uint8Array | undefined,
  trns: Uint8Array | undefined,
): void {
  const channels = channelsForColorType(colorType);
  const rowStride = Math.ceil((passWidth * channels * bitDepth) / 8);

  const trnsGray =
    colorType === 0 && trns && trns.length >= 2
      ? ((trns[0] ?? 0) << 8) | (trns[1] ?? 0)
      : undefined;
  const trnsRgb =
    colorType === 2 && trns && trns.length >= 6
      ? ([
          ((trns[0] ?? 0) << 8) | (trns[1] ?? 0),
          ((trns[2] ?? 0) << 8) | (trns[3] ?? 0),
          ((trns[4] ?? 0) << 8) | (trns[5] ?? 0),
        ] as const)
      : undefined;

  for (let py = 0; py < passHeight; py++) {
    const rowStart = py * rowStride;
    const dstY = yStart + py * yStep;
    for (let px = 0; px < passWidth; px++) {
      const dstX = xStart + px * xStep;
      const dstOffset = (dstY * imageWidth + dstX) * 4;
      const sampleBase = px * channels;

      if (colorType === 6) {
        target[dstOffset] = scaleSampleTo8Bit(
          readSample(passBytes, rowStart, sampleBase, bitDepth),
          bitDepth,
        );
        target[dstOffset + 1] = scaleSampleTo8Bit(
          readSample(passBytes, rowStart, sampleBase + 1, bitDepth),
          bitDepth,
        );
        target[dstOffset + 2] = scaleSampleTo8Bit(
          readSample(passBytes, rowStart, sampleBase + 2, bitDepth),
          bitDepth,
        );
        target[dstOffset + 3] = scaleSampleTo8Bit(
          readSample(passBytes, rowStart, sampleBase + 3, bitDepth),
          bitDepth,
        );
      } else if (colorType === 2) {
        const rawR = readSample(passBytes, rowStart, sampleBase, bitDepth);
        const rawG = readSample(passBytes, rowStart, sampleBase + 1, bitDepth);
        const rawB = readSample(passBytes, rowStart, sampleBase + 2, bitDepth);
        target[dstOffset] = scaleSampleTo8Bit(rawR, bitDepth);
        target[dstOffset + 1] = scaleSampleTo8Bit(rawG, bitDepth);
        target[dstOffset + 2] = scaleSampleTo8Bit(rawB, bitDepth);
        const transparent =
          trnsRgb !== undefined &&
          rawR === trnsRgb[0] &&
          rawG === trnsRgb[1] &&
          rawB === trnsRgb[2];
        target[dstOffset + 3] = transparent ? 0 : 255;
      } else if (colorType === 0) {
        const rawGray = readSample(passBytes, rowStart, sampleBase, bitDepth);
        const gray = scaleSampleTo8Bit(rawGray, bitDepth);
        target[dstOffset] = gray;
        target[dstOffset + 1] = gray;
        target[dstOffset + 2] = gray;
        target[dstOffset + 3] = trnsGray !== undefined && rawGray === trnsGray ? 0 : 255;
      } else if (colorType === 4) {
        const gray = scaleSampleTo8Bit(
          readSample(passBytes, rowStart, sampleBase, bitDepth),
          bitDepth,
        );
        const alpha = scaleSampleTo8Bit(
          readSample(passBytes, rowStart, sampleBase + 1, bitDepth),
          bitDepth,
        );
        target[dstOffset] = gray;
        target[dstOffset + 1] = gray;
        target[dstOffset + 2] = gray;
        target[dstOffset + 3] = alpha;
      } else if (colorType === 3) {
        if (!palette) {
          throw new Error("Indexed PNG is missing PLTE palette chunk.");
        }
        const index = readSample(passBytes, rowStart, sampleBase, bitDepth);
        const palOffset = index * 3;
        target[dstOffset] = palette[palOffset] ?? 0;
        target[dstOffset + 1] = palette[palOffset + 1] ?? 0;
        target[dstOffset + 2] = palette[palOffset + 2] ?? 0;
        target[dstOffset + 3] = trns && index < trns.length ? (trns[index] ?? 255) : 255;
      }
    }
  }
}

export function decodePng(input: Buffer | Uint8Array): RgbaImage {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 8) {
    throw new Error("Invalid PNG: buffer too short.");
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error("Invalid PNG: signature mismatch.");
    }
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  let hasIhdr = false;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idatChunks: Uint8Array[] = [];

  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    const type = String.fromCharCode(
      typeBytes[0] ?? 0,
      typeBytes[1] ?? 0,
      typeBytes[2] ?? 0,
      typeBytes[3] ?? 0,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Invalid PNG: truncated ${type} chunk.`);
    }
    const chunkData = bytes.subarray(dataStart, dataEnd);
    const expectedCrc = readUint32BE(bytes, dataEnd);
    const actualCrc = crc32([typeBytes, chunkData]);
    if (expectedCrc !== actualCrc) {
      throw new Error(`Invalid PNG: CRC mismatch in ${type} chunk.`);
    }

    if (type === "IHDR") {
      if (length !== 13) throw new Error("Invalid PNG: IHDR chunk length must be 13.");
      width = readUint32BE(chunkData, 0);
      height = readUint32BE(chunkData, 4);
      bitDepth = chunkData[8] ?? 0;
      colorType = chunkData[9] ?? 0;
      const compressionMethod = chunkData[10] ?? 0;
      const filterMethod = chunkData[11] ?? 0;
      interlaceMethod = chunkData[12] ?? 0;
      if (compressionMethod !== 0 || filterMethod !== 0) {
        throw new Error("Unsupported PNG compression or filter method.");
      }
      if (![1, 2, 4, 8, 16].includes(bitDepth)) {
        throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
      }
      if (interlaceMethod !== 0 && interlaceMethod !== 1) {
        throw new Error(`Unsupported PNG interlace method: ${interlaceMethod}`);
      }
      hasIhdr = true;
    } else if (type === "PLTE") {
      palette = chunkData;
    } else if (type === "tRNS") {
      trns = chunkData;
    } else if (type === "IDAT") {
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!hasIhdr || width <= 0 || height <= 0) {
    throw new Error("Invalid PNG: missing or empty IHDR chunk.");
  }
  if (idatChunks.length === 0) {
    throw new Error("Invalid PNG: missing IDAT image data.");
  }

  const totalIdatLength = idatChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const compressed = new Uint8Array(totalIdatLength);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.length;
  }

  let inflated: Uint8Array;
  try {
    inflated = new Uint8Array(NodeZlib.inflateSync(compressed));
  } catch (error) {
    throw new Error("Failed to decompress PNG IDAT data.", { cause: error });
  }

  const channels = channelsForColorType(colorType);
  const rgba = new Uint8Array(width * height * 4);

  if (interlaceMethod === 0) {
    const { pixels } = unfilterPass(inflated, 0, width, height, channels, bitDepth);
    writePassToRgba(
      rgba,
      width,
      pixels,
      width,
      height,
      0,
      0,
      1,
      1,
      colorType,
      bitDepth,
      palette,
      trns,
    );
  } else {
    let cursor = 0;
    for (const [xStart, yStart, xStep, yStep] of ADAM7_PASSES) {
      const passWidth = Math.ceil((width - xStart) / xStep);
      const passHeight = Math.ceil((height - yStart) / yStep);
      if (passWidth <= 0 || passHeight <= 0) continue;
      const { pixels, nextOffset } = unfilterPass(
        inflated,
        cursor,
        passWidth,
        passHeight,
        channels,
        bitDepth,
      );
      cursor = nextOffset;
      writePassToRgba(
        rgba,
        width,
        pixels,
        passWidth,
        passHeight,
        xStart,
        yStart,
        xStep,
        yStep,
        colorType,
        bitDepth,
        palette,
        trns,
      );
    }
  }

  return { width, height, data: rgba };
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.allocUnsafe(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  typeBytes.copy(chunk, 4);
  if (data.length > 0) {
    chunk.set(data, 8);
  }
  writeUint32BE(chunk, 8 + data.length, crc32([typeBytes, data]));
  return chunk;
}

export function encodePng(image: RgbaImage): Buffer {
  const { width, height, data } = image;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid RGBA image dimensions: ${width}x${height}`);
  }
  if (data.length !== width * height * 4) {
    throw new Error(
      `Invalid RGBA buffer length: expected ${width * height * 4}, received ${data.length}.`,
    );
  }

  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, width);
  writeUint32BE(ihdr, 4, height);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // non-interlaced

  const rowStride = width * 4;
  const raw = new Uint8Array(height * (rowStride + 1));
  for (let y = 0; y < height; y++) {
    const rawOffset = y * (rowStride + 1);
    raw[rawOffset] = 0; // None filter
    raw.set(data.subarray(y * rowStride, (y + 1) * rowStride), rawOffset + 1);
  }

  const compressed = NodeZlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ]);
}

function writeHeatmapPixel(target: Uint8Array, offset: number, maxDelta: number): void {
  const intensity = Math.min(1, maxDelta / 255);
  // Amber (small deltas) -> Orange -> Bright Red (large deltas)
  target[offset] = 255;
  target[offset + 1] = Math.round(200 * (1 - intensity));
  target[offset + 2] = 0;
  target[offset + 3] = 255;
}

export function diffScreenshots(
  beforePng: Buffer | Uint8Array,
  afterPng: Buffer | Uint8Array,
  options?: ScreenshotDiffOptions,
): ScreenshotDiffResult {
  const expected = decodePng(beforePng);
  const actual = decodePng(afterPng);
  const threshold = options?.threshold ?? 1;
  const heatmap = options?.heatmap === true;

  if (expected.width !== actual.width || expected.height !== actual.height) {
    const totalPixels = Math.max(expected.width * expected.height, actual.width * actual.height);
    return {
      equal: false,
      sizeMismatch: true,
      expectedSize: { width: expected.width, height: expected.height },
      actualSize: { width: actual.width, height: actual.height },
      diffPixels: totalPixels,
      totalPixels,
      diffPercent: 100,
      message: `Screenshot size mismatch: expected ${expected.width}x${expected.height}, got ${actual.width}x${actual.height}.`,
    };
  }

  const totalPixels = expected.width * expected.height;
  const diffData = new Uint8Array(totalPixels * 4);
  let diffPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const offset = i * 4;
    const actualR = actual.data[offset] ?? 0;
    const actualG = actual.data[offset + 1] ?? 0;
    const actualB = actual.data[offset + 2] ?? 0;
    const actualA = actual.data[offset + 3] ?? 0;

    const redDelta = Math.abs(actualR - (expected.data[offset] ?? 0));
    const greenDelta = Math.abs(actualG - (expected.data[offset + 1] ?? 0));
    const blueDelta = Math.abs(actualB - (expected.data[offset + 2] ?? 0));
    const alphaDelta = Math.abs(actualA - (expected.data[offset + 3] ?? 0));
    const maxDelta = Math.max(redDelta, greenDelta, blueDelta, alphaDelta);
    const different = maxDelta > threshold;

    if (different) {
      diffPixels++;
      if (heatmap) {
        writeHeatmapPixel(diffData, offset, maxDelta);
      } else {
        diffData[offset] = 255;
        diffData[offset + 1] = 0;
        diffData[offset + 2] = 0;
        diffData[offset + 3] = 255;
      }
    } else if (heatmap) {
      // Dim unchanged pixels slightly so heatmap hotspots stand out clearly.
      diffData[offset] = Math.round(actualR * 0.45);
      diffData[offset + 1] = Math.round(actualG * 0.45);
      diffData[offset + 2] = Math.round(actualB * 0.45);
      diffData[offset + 3] = 255;
    } else {
      diffData[offset] = actualR;
      diffData[offset + 1] = actualG;
      diffData[offset + 2] = actualB;
      diffData[offset + 3] = 255;
    }
  }

  const diffPercent = totalPixels === 0 ? 0 : (diffPixels / totalPixels) * 100;
  const shouldGenerateDiff = diffPixels > 0 || options?.alwaysGenerateDiffPng === true;
  const diffPng = shouldGenerateDiff
    ? encodePng({ width: expected.width, height: expected.height, data: diffData })
    : undefined;

  return {
    equal: diffPixels === 0,
    sizeMismatch: false,
    expectedSize: { width: expected.width, height: expected.height },
    actualSize: { width: actual.width, height: actual.height },
    diffPixels,
    totalPixels,
    diffPercent,
    ...(diffPng !== undefined ? { diffPng } : {}),
    message:
      diffPixels === 0
        ? "Screenshot matches baseline."
        : `Screenshot differs from baseline: ${diffPixels} pixels (${diffPercent.toFixed(2)}%).`,
  };
}

async function withTemporaryStyle(
  page: Page,
  css: string,
  callback: () => Promise<Buffer>,
): Promise<Buffer> {
  const tag = await page.addStyleTag({ content: css });
  try {
    return await callback();
  } finally {
    await tag.evaluate((node) => (node as HTMLElement).remove()).catch(() => {});
  }
}

export async function captureAndDiffScreenshot(
  page: Page,
  baselinePng: Buffer | Uint8Array,
  options?: CaptureScreenshotDiffOptions,
): Promise<CaptureScreenshotDiffResult> {
  const target =
    options?.target !== undefined
      ? await requireTargetLocator(page, options.target, { timeoutMs: options.timeoutMs })
      : undefined;

  const capture = async (): Promise<Buffer> => {
    if (target) {
      return await target.locator.screenshot({ type: "png" });
    }
    return await page.screenshot({
      type: "png",
      fullPage: options?.fullPage === true,
    });
  };

  const highlightCss =
    '[data-cua-highlight="true"]{outline:2px solid #ff3b30 !important;outline-offset:2px !important;}';
  const disableAnimationsCss = "*{animation:none !important;transition:none !important;}";

  const captureWithHighlight = async (): Promise<Buffer> => {
    if (!options?.highlight || !target) return await capture();
    return await withTemporaryStyle(page, highlightCss, async () => {
      await target.locator.evaluate((el) =>
        (el as HTMLElement).setAttribute("data-cua-highlight", "true"),
      );
      try {
        return await capture();
      } finally {
        await target.locator
          .evaluate((el) => (el as HTMLElement).removeAttribute("data-cua-highlight"))
          .catch(() => {});
      }
    });
  };

  const currentPng = options?.disableAnimations
    ? await withTemporaryStyle(page, disableAnimationsCss, captureWithHighlight)
    : await captureWithHighlight();

  const diffResult = diffScreenshots(baselinePng, currentPng, options);
  return {
    ...diffResult,
    currentPng,
  };
}
