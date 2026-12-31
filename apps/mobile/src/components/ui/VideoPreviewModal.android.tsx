import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { videoMimeType } from "@t3tools/shared/video";
import { useGT, useMessages } from "gt-react-native";

import { useLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import type { AttachPreviewFile } from "../../lib/mediaActionsSource";
import { videoPreviewKey } from "../../lib/previewPresentation";
import {
  mediaVideoPreviewUri,
  mediaVideoThumbnailKey,
  type LocalVideoPreviewSource,
  type MediaVideoPreviewSource,
  type VideoPreviewSource,
} from "../../lib/videoPreviewSource";
import { useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { usePreparedConnection } from "../../state/session";
import { VideoViewer } from "./VideoViewer";

export type { VideoPreviewSource } from "../../lib/videoPreviewSource";

function MediaPreview(props: {
  readonly source: MediaVideoPreviewSource;
  readonly onRequestClose: () => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const gt = useGT();
  const { source } = props;
  const environmentId = "environmentId" in source ? source.environmentId : null;
  const resource = "resource" in source ? source.resource : null;
  const connection = usePreparedConnection(environmentId);
  const asset = useAssetUrlState(environmentId, resource);
  const refreshAssetUrl = useRefreshAssetUrl(environmentId, resource);
  const uri = mediaVideoPreviewUri(source, asset._tag === "Success" ? asset.url : null);
  const unavailable =
    uri === null &&
    environmentId !== null &&
    (connection._tag === "None" || asset._tag === "Failure");
  const denied = asset._tag === "Failure" && asset.reason === "missing-file-access";
  return (
    <VideoViewer
      name={source.name}
      thumbnailKey={mediaVideoThumbnailKey(source)}
      uri={uri}
      resolvePlaybackUri={
        resource === null
          ? undefined
          : async () => mediaVideoPreviewUri(source, await refreshAssetUrl())
      }
      unavailable={
        !unavailable
          ? null
          : denied
            ? gt`This connection cannot read host files. Pair again with a new link to view it.`
            : gt`Video unavailable`
      }
      sourceIdentifier={source.sourceIdentifier}
      actionsSource={source.actionsSource}
      onAttachFile={props.onAttachFile}
      onRequestClose={props.onRequestClose}
    />
  );
}

function LocalPreview(props: {
  readonly source: LocalVideoPreviewSource;
  readonly onRequestClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { attachment, sourceIdentifier } = props.source;
  const { uri, error } = useLocalAttachmentPreview(attachment);
  const mimeType = videoMimeType(attachment) ?? attachment.mimeType;
  return (
    <VideoViewer
      name={attachment.name}
      thumbnailKey={`local:${attachment.id}`}
      uri={uri}
      unavailable={
        error ? errorDisplayMessage(error, messages) || gt`Could not load this video.` : null
      }
      sourceIdentifier={sourceIdentifier}
      actionsSource={uri === null ? undefined : { name: attachment.name, mimeType, uri }}
      onRequestClose={props.onRequestClose}
    />
  );
}

export function VideoPreviewModal(props: {
  readonly source: VideoPreviewSource | null;
  readonly onRequestClose: () => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const { source } = props;
  if (source === null) return null;
  return source.type === "local" ? (
    <LocalPreview
      key={videoPreviewKey(source)}
      source={source}
      onRequestClose={props.onRequestClose}
    />
  ) : (
    <MediaPreview
      key={videoPreviewKey(source)}
      source={source}
      onRequestClose={props.onRequestClose}
      onAttachFile={props.onAttachFile}
    />
  );
}
