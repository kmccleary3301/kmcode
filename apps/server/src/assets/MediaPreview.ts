// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's spawner cannot inherit the validated seekable file descriptor as stdin.
import * as NodeChildProcess from "node:child_process";

import {
  isWorkspaceAudioPreviewPath,
  isWorkspaceVideoPreviewPath,
} from "@t3tools/shared/filePreview";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { resolveAsset, type ResolvedAsset } from "./AssetAccess.ts";
import {
  mediaFileRevision,
  openMediaFile,
  statMediaFile,
  type OpenMediaFile,
} from "./MediaFile.ts";

type Kind = "audio" | "video";
type Preview = { duration: number; peaks: number[] } | { duration: number; poster: string };

export class MediaPreview extends Context.Service<
  MediaPreview,
  {
    readonly read: (
      token: string,
      name: string,
      kind: Kind,
    ) => Effect.Effect<Preview | null, never, Effect.Services<ReturnType<typeof resolveAsset>>>;
  }
>()("t3/assets/MediaPreview") {}

// One sample per visible column even at 3× in the expanded player.
const BARS = 288;
const SAMPLE_RATE = 24000;
// Clients refuse a poster past 512 KiB, and base64 adds a third.
const MAX_OUTPUT_BYTES = 352 * 1024;

// Only inherited stdin is readable, even when a container references other files.
// Restrict demuxers too, so a playlist or device is never an input.
const inputOptions = [
  "-v",
  "error",
  "-protocol_whitelist",
  "fd",
  "-format_whitelist",
  "aac,aiff,avi,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,mpegts,ogg,wav",
  "-max_alloc",
  "67108864",
  "-max_pixels",
  "16777216",
  "-threads",
  "1",
];

const runTool = (command: string, file: OpenMediaFile, args: string[]) =>
  Effect.callback<Buffer | null>((resume) => {
    let child;
    try {
      child = NodeChildProcess.spawn(command, [...inputOptions, ...args], {
        stdio: [file.handle.fd, "pipe", "ignore"],
        timeout: 8000,
        killSignal: "SIGKILL",
        windowsHide: true,
      });
    } catch {
      return resume(Effect.succeed(null));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = () => child.kill("SIGKILL");
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) stop();
      else chunks.push(chunk);
    });
    child.stdout?.on("error", () => {
      stop();
      resume(Effect.succeed(null));
    });
    child.on("error", () => resume(Effect.succeed(null)));
    child.once("close", (code) =>
      resume(
        Effect.succeed(
          code === 0 && size > 0 && size <= MAX_OUTPUT_BYTES ? Buffer.concat(chunks) : null,
        ),
      ),
    );
    return Effect.sync(stop);
  });

function audioOptions(duration: number) {
  const samples = Math.max(1, Math.ceil((duration * SAMPLE_RATE) / BARS));
  // FFmpeg computes one peak per frame, keeping decoded PCM out of the server.
  const filters = [
    "aformat=channel_layouts=mono",
    `aresample=${SAMPLE_RATE}`,
    `asetnsamples=n=${samples}:p=0`,
    "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level",
    "ametadata=mode=print:key=lavfi.astats.Overall.Peak_level:file='pipe\\:1'",
  ];
  return ["-i", "fd:", "-map", "0:a:0", "-af", filters.join(","), "-f", "null", "-"];
}

function audioPeaks(output: Buffer) {
  const levels = Array.from(
    output.toString().matchAll(/^lavfi\.astats\.Overall\.Peak_level=(-inf|-?[\d.]+)$/gm),
    ([, level]) => (level === "-inf" ? 0 : 10 ** (Number(level) / 20)),
  );
  if (!levels.length || !levels.every(Number.isFinite)) return null;
  const max = Math.max(...levels);
  return Array.from({ length: BARS }, (_, index) => {
    const amplitude = levels[Math.floor((index * levels.length) / BARS)]!;
    return max === 0 ? 0 : Math.round((amplitude / max) * 1000) / 1000;
  });
}

function videoOptions(duration: number) {
  return [
    "-ss",
    String(Math.min(1, duration / 10)),
    "-i",
    "fd:",
    "-map",
    "0:V:0",
    "-frames:v",
    "1",
    "-vf",
    "scale=960:640:force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-threads",
    "1",
    "-c:v",
    "mjpeg",
    "-q:v",
    "5",
    "-f",
    "image2pipe",
    "pipe:1",
  ];
}

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const bin = platform === "darwin" ? "/opt/homebrew/bin/" : "";
  // A row of watched videos asks for up to 30 posters at once.
  const pending = yield* Semaphore.make(48);
  const workers = yield* Semaphore.make(2);
  const cache = new Map<string, Preview>();

  const generate = Effect.fn("MediaPreview.generate")(function* (
    path: string,
    file: OpenMediaFile,
    kind: Kind,
  ) {
    const revision = mediaFileRevision(file.info);
    const key = kind + ":" + revision;
    const cached = cache.get(key);
    if (cached) return cached;

    // Inherited descriptors share an offset. Open a second, identity-checked handle
    // for the probe so the decoder starts at byte zero on the original handle.
    const probe = yield* openMediaFile(path, {
      device: String(file.info.dev),
      inode: String(file.info.ino),
    });
    if (!probe || mediaFileRevision(probe.info) !== revision) return null;
    const metadata = yield* runTool(bin + "ffprobe", probe, [
      "-i",
      "fd:",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
    ]);
    const duration = Number(metadata?.toString());
    if (!Number.isFinite(duration) || duration <= 0 || duration > 4 * 3600) return null;
    const output = yield* runTool(bin + "ffmpeg", file, [
      "-nostdin",
      "-filter_threads",
      "1",
      ...(kind === "audio" ? audioOptions(duration) : videoOptions(duration)),
    ]);
    if (!output || mediaFileRevision(yield* statMediaFile(path, file)) !== revision) return null;
    let result: Preview;
    if (kind === "audio") {
      const peaks = audioPeaks(output);
      if (!peaks) return null;
      result = { duration, peaks };
    } else {
      result = { duration, poster: "data:image/jpeg;base64," + output.toString("base64") };
    }
    cache.set(key, result);
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    return result;
  }, workers.withPermits(1));

  const read = Effect.fn("MediaPreview.read")(
    function* (token: string, name: string, kind: Kind) {
      const asset: ResolvedAsset | null = yield* resolveAsset(token, name, "media-preview");
      if (asset?.kind !== "file") return null;
      const matches = kind === "audio" ? isWorkspaceAudioPreviewPath : isWorkspaceVideoPreviewPath;
      if (!matches(asset.path)) return null;
      const file = asset.file ?? (yield* openMediaFile(asset.path));
      if (!file || file.info.size <= 0n || file.info.size > 2n * 1024n ** 3n) return null;
      return yield* generate(asset.path, file, kind);
    },
    Effect.scoped,
    pending.withPermitsIfAvailable(1),
    Effect.timeout("18 seconds"),
    Effect.map(Option.getOrNull),
    Effect.orElseSucceed(() => null),
  );
  return MediaPreview.of({ read });
});

export const layer = Layer.effect(MediaPreview, make);
