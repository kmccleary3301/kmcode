import * as NodeAssert from "node:assert/strict";
import { describe, it } from "@effect/vitest";
import sharp from "sharp";

import { IconExportSourceMissingError, portableIconSvg } from "./icon-export.ts";

describe("portable icon export", () => {
  it("renders embedded image layers into the portable SVG", async () => {
    const layer = await sharp({
      create: { width: 1, height: 1, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const svg = portableIconSvg(
      JSON.stringify({ groups: [{ layers: [{ "image-name": "red.png" }] }] }),
      new Map([["red.png", layer]]),
      false,
    );
    const rendered = await sharp(Buffer.from(svg)).resize(32, 32).raw().toBuffer({
      resolveWithObject: true,
    });
    const centerPixelOffset = (16 * rendered.info.width + 16) * rendered.info.channels;

    NodeAssert.deepEqual(
      Array.from(rendered.data.subarray(centerPixelOffset, centerPixelOffset + 4)),
      [255, 0, 0, 255],
    );
  });

  it("reports a missing layer as a typed source error", () => {
    NodeAssert.throws(
      () =>
        portableIconSvg(
          JSON.stringify({ groups: [{ layers: [{ "image-name": "missing.png" }] }] }),
          new Map(),
          false,
        ),
      IconExportSourceMissingError,
    );
  });
});
