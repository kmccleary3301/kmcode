import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import * as Schema from "effect/Schema";
import { parseUrl } from "./url.ts";
import { videoMimeType } from "./video.ts";

const MediaPreview = Schema.Struct({
  duration: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  peaks: Schema.optionalKey(
    Schema.Array(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(512),
    ),
  ),
  poster: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(512 * 1024),
      Schema.isPattern(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/u),
    ),
  ),
});
const decodePreview = Schema.decodeUnknownOption(MediaPreview);

/** Pool the energy in each visible column. Taking the maximum makes short transients
 * look like sustained speech, especially on narrow phone rails. Silence stays a dot. */
export function audioBarHeights(peaks: readonly number[], columns: number) {
  const count = Math.min(peaks.length, columns);
  const heights = new Array<{ start: number; height: number }>(count);
  let from = 0;
  let loudest = 0;
  for (let index = 0; index < count; index++) {
    const to = Math.floor(((index + 1) * peaks.length) / count);
    let energy = 0;
    for (let i = from; i < to; i++) energy += peaks[i]! ** 2;
    const amplitude = Math.sqrt(energy / (to - from));
    loudest = Math.max(loudest, amplitude);
    heights[index] = { start: from, height: amplitude };
    from = to;
  }
  // Normalize the pooled signal, not the raw peak. A single transient shouldn't
  // flatten the entire overview. Bound the gain so the noise floor stays quiet.
  const reference = Math.max(0.25, loudest);
  for (const column of heights) {
    column.height = 2 + Math.round(22 * (column.height / reference) ** 0.85);
  }
  return heights;
}

/** Never probe the media itself, including on hosts that predate preview support. */
export async function loadMediaPreview(
  src: string,
  kind: "audio" | "video",
  signal?: AbortSignal,
): Promise<typeof MediaPreview.Type | null> {
  const relative = src.startsWith("/api/assets/");
  const url = parseUrl(src, relative ? "https://relative.invalid" : undefined);
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    !/^\/api\/assets\/[^/]+\/[^/]+$/u.test(url.pathname)
  ) {
    return null;
  }
  url.pathname = url.pathname.replace("/api/assets/", "/api/media-preview/");
  url.searchParams.set("kind", kind);
  const target = (relative ? "" : url.origin) + url.pathname + url.search;
  const result = await Effect.runPromiseExit(
    HttpClient.get(target).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) =>
        response.headers["content-type"]?.startsWith("application/json")
          ? response.json
          : Effect.succeed(null),
      ),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provide(FetchHttpClient.layer),
      Effect.timeout("20 seconds"),
    ),
    signal ? { signal } : undefined,
  );
  if (Exit.isFailure(result)) return null;
  const preview = Option.getOrNull(decodePreview(result.value));
  return preview && (kind === "audio" ? preview.peaks : preview.poster) ? preview : null;
}

const ICON_EXTENSION_BY_MIME_TYPE: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/vnd.sqlite3": "sqlite",
  "text/x-python": "py",
  "text/javascript": "js",
  "text/x-ruby": "rb",
  "text/x-shellscript": "sh",
};

export function fileIconPathForMimeType(path: string, mimeType?: string): string {
  const extension = ICON_EXTENSION_BY_MIME_TYPE[mimeType ?? ""];
  return extension ? `file.${extension}` : path;
}

export const WORKSPACE_IMAGE_PREVIEW_EXTENSIONS = [
  ".avif",
  ".bmp",
  ".gif",
  ".ico",
  ".heic",
  ".heif",
  ".jfif",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".tif",
  ".tiff",
  ".webp",
] as const;

const IMAGE_MIME_TYPE_BY_EXTENSION = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  // Chrome on Windows saves JPEGs from the web as .jfif.
  [".jfif", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".webp", "image/webp"],
]);

const AUDIO_MIME_TYPE_BY_EXTENSION = new Map([
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".flac", "audio/flac"],
  [".aac", "audio/aac"],
  [".m4a", "audio/mp4"],
  [".opus", "audio/ogg"],
  [".aiff", "audio/aiff"],
  [".webm-audio", "audio/webm"],
  [".weba", "audio/webm"],
]);

export function audioMimeTypeFromExtension(extension: string): string | null {
  if (!/^\.[a-z0-9-]+$/i.test(extension)) return null;
  return AUDIO_MIME_TYPE_BY_EXTENSION.get(extension.toLowerCase()) ?? null;
}

/** Classifies a literal filesystem extension, without URL decoding or suffix removal. */
export function mediaMimeTypeFromExtension(extension: string): string | null {
  if (!/^\.[a-z0-9]+$/i.test(extension)) return null;
  return (
    IMAGE_MIME_TYPE_BY_EXTENSION.get(extension.toLowerCase()) ??
    videoMimeType({ name: `media${extension}`, mimeType: "" })
  );
}

/** Classifies an authored media path or URL. Filesystem validation uses the literal extension. */
export function mediaMimeType(path: string): string | null {
  const trimmed = path.trim();
  const source = trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
  const dataMimeType = /^data:((?:image|video|audio)\/[\w.+-]+)[;,]/i.exec(source)?.[1];
  if (dataMimeType) return dataMimeType.toLowerCase();

  let sourcePath = source.split(/[?#]/, 1)[0] ?? "";
  if (/^(?:https?:|file:|\/\/)/i.test(source)) {
    try {
      sourcePath = new URL(source, "https://media.invalid").pathname;
    } catch {
      return null;
    }
  }
  try {
    sourcePath = decodeURIComponent(sourcePath);
  } catch {}
  const basename = sourcePath.split(/[\\/]/).at(-1) ?? "";
  const extensionIndex = basename.lastIndexOf(".");
  return extensionIndex < 0
    ? null
    : (mediaMimeTypeFromExtension(basename.slice(extensionIndex)) ??
        audioMimeTypeFromExtension(basename.slice(extensionIndex)));
}

export function mediaKindFromPath(path: string): "image" | "video" | "audio" | null {
  const mimeType = mediaMimeType(path);
  if (mimeType === null) return null;
  return mimeType.startsWith("audio/")
    ? "audio"
    : mimeType.startsWith("video/")
      ? "video"
      : "image";
}

export function isWorkspaceImagePreviewPath(path: string): boolean {
  const literalPath = path.toLowerCase();
  return WORKSPACE_IMAGE_PREVIEW_EXTENSIONS.some((extension) => literalPath.endsWith(extension));
}

/** The trimmed path a tool's viewed image previews from, when clients can load it. */
export function viewedImagePreviewPath(path: unknown): string | undefined {
  const trimmed = typeof path === "string" ? path.trim() : "";
  return trimmed.length <= 4096 &&
    !/[\r\n]/.test(trimmed) &&
    !/^(?!file:)[a-z][a-z\d+.-]+:\/\//i.test(trimmed) &&
    isWorkspaceImagePreviewPath(trimmed)
    ? trimmed
    : undefined;
}

export function isWorkspaceAudioPreviewPath(path: string): boolean {
  const extensionIndex = path.lastIndexOf(".");
  return extensionIndex >= 0 && audioMimeTypeFromExtension(path.slice(extensionIndex)) !== null;
}
