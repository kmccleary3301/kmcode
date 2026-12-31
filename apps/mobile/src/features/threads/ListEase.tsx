import type { LaunchSend, LeaveForEnd } from "./send-presentation";
import type { ReactNode, Ref } from "react";

export interface ListEaseProps {
  /**
   * Changes as a card comes or goes over the composer, or the running step opens or closes; null
   * until the list has landed.
   */
  readonly cue: string | null;
  readonly openingInset: number;
  readonly openingOffset: number;
  /** Goes up each time live rows take the place of the ones the page opened or came back with. */
  readonly replacements: number;
  /** The list looks for a message. The page it leaves stays on screen until it is there. */
  readonly jumping: boolean;
  /** The view whose top is where the transcript ends, above the composer and what stands on it. */
  readonly feedEdge: number;
  /** The first message holds the top while the thread is short, so new rows move nothing. */
  readonly reservingReply: boolean;
  readonly pinned: boolean;
  readonly following: boolean;
  readonly topInset: number;
  /** An empty feed has its own heading and needs no replacement rows. */
  readonly barColor: string | null;
  /** The ground the rows lie on. */
  readonly pageColor: string;
  readonly placedScale: number;
  readonly launchSend: Ref<LaunchSend>;
  readonly leaveForEnd: Ref<LeaveForEnd>;
  readonly children: ReactNode;
}

/** On Android, glides the list to its new end when a card or a running step takes or gives back room. */
export function ListEase(props: ListEaseProps) {
  return props.children;
}
