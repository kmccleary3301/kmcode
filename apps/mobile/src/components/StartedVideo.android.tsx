import type { StartedVideoProps } from "./StartedVideo.types";
import { VideoViewer } from "./ui/VideoViewer";

/** The poster stays on the page while the video plays over it. */
export const STARTS_IN_PLACE: boolean = false;

export function StartedVideo(props: StartedVideoProps) {
  return (
    <VideoViewer
      name={props.name}
      thumbnailKey={props.thumbnailKey}
      uri={props.uri}
      resolvePlaybackUri={props.resolvePlaybackUri}
      sourceIdentifier={props.sourceIdentifier}
      actionsSource={props.actionsSource}
      onPlaybackStart={props.onPlaybackStart}
      onRequestClose={props.onClose}
    />
  );
}
