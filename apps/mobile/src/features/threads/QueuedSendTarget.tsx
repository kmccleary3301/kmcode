import type { ReactNode } from "react";

export interface QueuedSendTargetProps {
  /** The message on its way into the queue, if one was just sent. */
  readonly message: { readonly messageId: string; readonly createdAt: string } | undefined;
  readonly children: ReactNode;
}

/** The queue's button. On Android the composer's text travels into it when a message is queued. */
export function QueuedSendTarget(props: QueuedSendTargetProps) {
  return props.children;
}
