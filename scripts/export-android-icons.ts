#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

const CANVAS = 1024;
// Android masks the central 72dp of a 108dp adaptive layer. The outer 18dp on
// each side is overscan for launcher effects, not part of the visible artwork.
const ANDROID_CANVAS = 108 * 4;
const ANDROID_VISIBLE = 72 * 4;
const ANDROID_BLEED = (ANDROID_CANVAS - ANDROID_VISIBLE) / 2;
const OUTPUT_DIRECTORY = "apps/mobile/assets";
const SOURCE_FILE = "kmcode-cloud-nightly.svg";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const rasterize = (layer: string, svg: string, width: number) =>
  Effect.tryPromise({
    try: () => sharp(Buffer.from(svg), { density: 300 }).resize(width, width).png().toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const squareArtwork = (source: string) =>
  source
    .replace(
      /<clipPath id="kmc-cloud-n-frame">[\s\S]*?<\/clipPath>/,
      '<clipPath id="kmc-cloud-n-frame"><path d="M0 0H1024V1024H0Z"/></clipPath>',
    )
    .replace(/<path d="M360 32H664[\s\S]*?filter="url\(#kmc-cloud-n-edge-softness\)"\/>/, "");

const adaptiveLayer = (layer: string, artwork: string) =>
  Effect.tryPromise({
    try: () => {
      // The SVG's rounded tile spans 32..992. Keep both layers registered to
      // that same frame and extend only their edge pixels into the overscan.
      const tile = artwork.replace('viewBox="0 0 1024 1024"', 'viewBox="32 32 960 960"');
      return sharp(Buffer.from(tile), { density: 144 })
        .resize(ANDROID_VISIBLE, ANDROID_VISIBLE)
        .extend({
          top: ANDROID_BLEED,
          bottom: ANDROID_BLEED,
          left: ANDROID_BLEED,
          right: ANDROID_BLEED,
          extendWith: "copy",
        })
        .png()
        .toBuffer();
    },
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const monochromeMark = (mark: string) => {
  const whiteMark = mark
    .replace(/ fill="url\(#[^)]+\)"/g, ' fill="#fff"')
    .replace(/ stroke="url\(#[^)]+\)"/g, ' stroke="#fff"')
    .replace(/ filter="url\(#[^)]+\)"/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">${whiteMark}</svg>`;
};

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const assetDirectory = path.join(repositoryRoot, OUTPUT_DIRECTORY);
  const source = yield* fs.readFileString(path.join(assetDirectory, SOURCE_FILE));
  const square = squareArtwork(source);
  const mark = square.match(/<g id="kmc-cloud-n-mark"[\s\S]*?<\/g>/)?.[0];
  if (!mark) throw new Error("Cloud artwork is missing its launcher mark.");
  const background = square.replace(mark, "");
  const foreground = square.replace(
    /<g id="kmc-cloud-n-tile"[\s\S]*?(?=<g id="kmc-cloud-n-mark")/,
    "",
  );
  const whiteMark = monochromeMark(mark);
  const outputs = [
    ["kmcode-cloud-nightly.png", yield* rasterize("launcher", square, CANVAS)],
    ["android-icon-background-cloud-nightly.png", yield* adaptiveLayer("background", background)],
    ["android-icon-foreground.png", yield* adaptiveLayer("foreground", foreground)],
    ["android-icon-mark.png", yield* adaptiveLayer("monochrome", whiteMark)],
    ["android-notification-icon.png", yield* rasterize("notification", whiteMark, ANDROID_CANVAS)],
  ] as const;
  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(assetDirectory, name), contents);
    yield* Console.log(`wrote ${OUTPUT_DIRECTORY}/${name}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
