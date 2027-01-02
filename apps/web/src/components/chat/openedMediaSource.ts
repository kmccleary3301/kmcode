import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import {
  homeMediaResource,
  viewedImageMarkdownSource,
} from "@t3tools/client-runtime/work-log/presentation";
import type { AssetResource, ThreadId } from "@t3tools/contracts";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import { fileDisplayName } from "@t3tools/shared/path";
import { videoMimeType } from "@t3tools/shared/video";

interface OpenedMediaSource {
  readonly alt: string;
  readonly resource: Extract<AssetResource, { readonly _tag: "attachment" | "media-file" }>;
}

/** Where to play a video or sound a tool opened at `ordinal`, or null when nothing here can. */
export function openedMediaSource(
  kind: "video" | "audio",
  path: string,
  {
    threadId,
    workspaceRoot,
    items,
    ordinal,
  }: {
    readonly threadId: ThreadId;
    readonly workspaceRoot: string | undefined;
    readonly items: ReadonlyArray<ThreadStructureTurnItem>;
    readonly ordinal: number;
  },
): OpenedMediaSource | null {
  const stored = /(?:^|[\\/])userdata[\\/]attachments[\\/]([^/\\.]+)\.([a-z0-9]+)$/i.exec(path);
  // A bare original name can refer to an upload. Never redirect a workspace
  // path to an attachment just because their basenames happen to agree.
  if (stored || !/[\\/]/.test(path)) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item?.type !== "user_message" || item.ordinal > ordinal) continue;
      for (const file of item.attachments ?? []) {
        if (file.type !== "file" || (stored ? file.id !== stored[1] : file.name !== path)) continue;
        // The sound of a video plays from the video.
        const mimeType =
          videoMimeType(file) ??
          (kind === "audio" && filePreviewKind(file) === "audio" ? file.mimeType : null);
        if (!mimeType || ("downloadable" in file && file.downloadable === false)) return null;
        return {
          alt: file.name,
          resource: {
            _tag: "attachment",
            attachmentId: file.id,
            fileName: file.name,
            mimeType,
          },
        };
      }
    }
  }
  if (stored) return null;
  const home = homeMediaResource(path, threadId);
  if (home) return { alt: fileDisplayName(path), resource: home };
  const href = viewedImageMarkdownSource(path);
  if (kind === "audio") {
    const source = classifyMarkdownImageSource(href, workspaceRoot ?? ".");
    return source._tag === "WorkspaceFile"
      ? {
          alt: fileDisplayName(path),
          resource: { _tag: "media-file", threadId, path: source.path },
        }
      : null;
  }
  const source = resolveMediaSource(href, { threadId, workspaceRoot });
  return source?.access === "environment" && source.kind === "video"
    ? { alt: source.name, resource: source.resource }
    : null;
}
