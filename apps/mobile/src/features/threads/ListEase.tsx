import type { LaunchSend } from "./send-presentation";
import type { ReactNode, Ref } from "react";

export interface ListEaseProps {
  /**
   * Changes as a card comes or goes over the composer, or the running step opens or closes; null
   * until the list has landed.
   */
  readonly cue: string | null;
  /** The first message holds the top while the thread is short, so new rows move nothing. */
  readonly pinned: boolean;
  readonly following: boolean;
  readonly topInset: number;
  readonly launchSend: Ref<LaunchSend>;
  readonly children: ReactNode;
}

/** On Android, glides the list to its new end when a card or a running step takes or gives back room. */
export function ListEase(props: ListEaseProps) {
  return props.children;
}
