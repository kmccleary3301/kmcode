import {
  resolveViewedImageAsset,
  type OpenedMedia,
} from "@t3tools/client-runtime/work-log/presentation";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import { viewedImageMarkdownSource } from "@t3tools/shared/markdownLinks";
import { mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { videoMimeType } from "@t3tools/shared/video";

import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { inlineFilePreviewKind } from "../../lib/filePreview";
import { resolveMarkdownMediaPreview, retargetMarkdownMediaPreview } from "../../lib/markdownMedia";
import type { MediaVideoPreviewSource } from "../../lib/videoPreviewSource";

type OpenedMediaPreview =
  | { readonly kind: "video"; readonly source: MediaVideoPreviewSource }
  | { readonly kind: "audio"; readonly source: FilePreviewSource };

const STORED_UPLOAD = /(?:^|[\\/])userdata[\\/]attachments[\\/]([^/\\.]+)\.[a-z0-9]+$/iu;

/**
 * The upload a tool opened, by where the host stores it or by its own name. A path in a folder is
 * never taken for an upload because the names happen to agree.
 */
function openedUpload(
  { path, ordinal = Infinity }: OpenedMedia,
  feed: ReadonlyArray<ThreadFeedEntry>,
): ChatFileAttachment | null {
  const storedId = STORED_UPLOAD.exec(path)?.[1];
  if (storedId === undefined && /[\\/]/u.test(path)) return null;
  const uploads = feed.flatMap((entry) =>
    entry.type === "message" &&
    entry.message.role === "user" &&
    (entry.message.projectedItem?.item.ordinal ?? 0) <= ordinal
      ? entry.message.attachments
      : [],
  );
  const upload = uploads.findLast(
    (file): file is ChatFileAttachment =>
      file.type === "file" && (storedId === undefined ? file.name === path : file.id === storedId),
  );
  return upload ?? null;
}

/** Where to load an image a tool opened, and the file its menu acts on. */
export function openedImage(
  path: string,
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspaceRoot: string | null | undefined;
  },
) {
  const image = resolveViewedImageAsset(path, input);
  if (!image) return null;
  const { resource, alt } = image;
  if (resource._tag === "attachment") {
    const mimeType =
      mediaMimeTypeFromExtension(alt.slice(alt.lastIndexOf("."))) ?? "application/octet-stream";
    return {
      ...image,
      actionsSource: { environmentId: input.environmentId, name: alt, mimeType, resource },
    };
  }
  const file =
    resource._tag === "media-file"
      ? resolveMarkdownMediaPreview(viewedImageMarkdownSource(path), { ...input, imageEmbed: true })
          ?.source.actionsSource
      : undefined;
  return {
    ...image,
    actionsSource: file && "resource" in file ? { ...file, resource } : undefined,
  };
}

/** Where to play a video or sound a tool opened, or null when nothing here can. */
export function openedMediaPreview(
  file: OpenedMedia,
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspaceRoot: string | null | undefined;
    readonly feed: ReadonlyArray<ThreadFeedEntry>;
  },
): OpenedMediaPreview | null {
  const { environmentId } = input;
  const upload = openedUpload(file, input.feed);
  if (upload) {
    // The sound of a video plays from the video.
    const mimeType =
      videoMimeType(upload) ??
      (file.kind === "audio" && inlineFilePreviewKind(upload) === "audio" ? upload.mimeType : null);
    if (!mimeType) return null;
    const { name } = upload;
    const resource = {
      _tag: "attachment" as const,
      attachmentId: upload.id,
      fileName: name,
      mimeType,
    };
    const source = {
      name,
      mimeType,
      environmentId,
      resource,
      actionsSource: { name, mimeType, environmentId, resource },
    };
    return file.kind === "video"
      ? { kind: "video", source: { type: "media", ...source } }
      : { kind: "audio", source: { kind: "document", ...source } };
  }
  if (STORED_UPLOAD.test(file.path)) return null;
  // Markdown never links into the home folder. The host expands the path a tool reported.
  const home = /^~[/\\]/u.test(file.path);
  const found = resolveMarkdownMediaPreview(
    viewedImageMarkdownSource(home ? file.path.slice(1) : file.path),
    { ...input, imageEmbed: true },
  );
  const media =
    home && found ? retargetMarkdownMediaPreview(found, file.path, input.workspaceRoot) : found;
  if (file.kind === "video") return media?.kind === "video" ? media : null;
  if (media?.kind === "audio") return { kind: "audio", source: media.source };
  if (media?.kind !== "video" || !("resource" in media.source)) return null;
  const { name, mimeType, resource, actionsSource } = media.source;
  return {
    kind: "audio",
    source: { kind: "document", name, mimeType, environmentId, resource, actionsSource },
  };
}
