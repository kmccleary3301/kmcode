import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveViewedImageAsset } from "@t3tools/client-runtime/work-log/presentation";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { fileDisplayName } from "@t3tools/shared/path";
import type { ToolMediaKind } from "@t3tools/shared/toolMedia";

import { useQuietThreadProjection } from "../../state/entities";
import { InlineAudioPreview } from "../files/InlineAudioPreview";
import {
  ChatMarkdownAssetImage,
  ChatMarkdownImageFallback,
  ChatMarkdownVideo,
} from "./ChatMarkdownMedia";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { openedMediaSource } from "./openedMediaSource";

interface ToolMediaBodyProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly ordinal: number;
  readonly workspaceRoot: string | undefined;
  readonly path: string | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}

/** The file a step opened, in place of the text and bytes its tool gave the model. */
export function ToolMediaBody({ kind, ...props }: ToolMediaBodyProps & { kind: ToolMediaKind }) {
  switch (kind) {
    case "image":
      return <ViewedImageBody {...props} />;
    case "video":
    case "audio":
      return <PlayedMediaBody kind={kind} {...props} />;
  }
}

function ViewedImageBody(props: ToolMediaBodyProps) {
  const image = props.path === undefined ? null : resolveViewedImageAsset(props.path, props);
  return image ? (
    <ChatMarkdownAssetImage
      environmentId={props.environmentId}
      resource={image.resource}
      alt={image.alt}
      srcFragment={image.srcFragment}
      workspaceRoot={props.workspaceRoot}
      maxHeightRem={20}
      onImageExpand={props.onImageExpand}
    />
  ) : (
    <ChatMarkdownImageFallback alt={props.path ? fileDisplayName(props.path) : ""} />
  );
}

function PlayedMediaBody({ kind, ...props }: ToolMediaBodyProps & { kind: "video" | "audio" }) {
  const { path, environmentId, threadId, workspaceRoot, ordinal } = props;
  const thread = useQuietThreadProjection(scopeThreadRef(environmentId, threadId));
  const items = thread?.projection.turnItems ?? [];
  const source = path
    ? openedMediaSource(kind, path, { threadId, workspaceRoot, items, ordinal })
    : null;
  if (kind === "audio") {
    return source ? (
      <InlineAudioPreview
        name={source.alt}
        environmentId={environmentId}
        resource={source.resource}
      />
    ) : (
      <ChatMarkdownImageFallback kind="audio" alt={path ? fileDisplayName(path) : ""} />
    );
  }
  return source ? (
    <ChatMarkdownAssetImage
      kind="video"
      environmentId={environmentId}
      workspaceRoot={workspaceRoot}
      {...source}
    />
  ) : (
    <ChatMarkdownVideo src={null} sourceFailed alt={path ?? ""} copyMarkdown={undefined} />
  );
}
