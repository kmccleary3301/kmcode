import type { MediaActionsSource } from "../lib/mediaActionsSource";

export interface StartedVideoProps {
  readonly name: string;
  readonly thumbnailKey: string;
  readonly uri: string | null;
  readonly resolvePlaybackUri: (() => Promise<string | null>) | undefined;
  /** Where its poster stands, for a player that opens over the page. */
  readonly sourceIdentifier: string;
  readonly actionsSource: MediaActionsSource | undefined;
  readonly paused: boolean;
  readonly visible: boolean;
  readonly onPlaybackStart: (() => void) | undefined;
  readonly onClose: () => void;
}
