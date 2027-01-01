import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import { viewedImageMarkdownSource } from "@t3tools/client-runtime/work-log/presentation";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { videoMimeType } from "@t3tools/shared/video";

import { useQuietThreadProjection } from "../../state/entities";
import { ChatMarkdownAssetImage, ChatMarkdownVideo } from "./ChatMarkdownMedia";

function watchedVideoSource(
  path: string,
  threadId: ThreadId,
  workspaceRoot: string | undefined,
  items: readonly ThreadStructureTurnItem[],
  ordinal: number,
) {
  const stored = /(?:^|[\\/])userdata[\\/]attachments[\\/]([^/\\.]+)\.([a-z0-9]+)$/i.exec(path);
  // A bare original name can refer to an upload. Never redirect a workspace
  // path to an attachment just because their basenames happen to agree.
  if (stored || !/[\\/]/.test(path)) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item?.type !== "user_message" || item.ordinal > ordinal) continue;
      for (const file of item.attachments ?? []) {
        if (file.type !== "file" || (stored ? file.id !== stored[1] : file.name !== path)) continue;
        const mimeType = videoMimeType(file);
        if (!mimeType || ("downloadable" in file && file.downloadable === false)) return null;
        return {
          alt: file.name,
          resource: {
            _tag: "attachment" as const,
            attachmentId: file.id,
            fileName: file.name,
            mimeType,
          },
        };
      }
    }
  }
  if (stored) return null;
  const source = resolveMediaSource(viewedImageMarkdownSource(path), { threadId, workspaceRoot });
  return source?.access === "environment" && source.kind === "video"
    ? { alt: source.name, resource: source.resource }
    : null;
}

export function WatchedVideo(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  ordinal: number;
  workspaceRoot: string | undefined;
  path: string | undefined;
}) {
  const thread = useQuietThreadProjection(scopeThreadRef(props.environmentId, props.threadId));
  const source =
    props.path &&
    watchedVideoSource(
      props.path,
      props.threadId,
      props.workspaceRoot,
      thread?.projection.turnItems ?? [],
      props.ordinal,
    );
  return source ? (
    <ChatMarkdownAssetImage
      kind="video"
      environmentId={props.environmentId}
      workspaceRoot={props.workspaceRoot}
      {...source}
    />
  ) : (
    <ChatMarkdownVideo src={null} sourceFailed alt={props.path ?? ""} copyMarkdown={undefined} />
  );
}
