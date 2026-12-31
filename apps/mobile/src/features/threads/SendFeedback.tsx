import { useGT } from "gt-react-native";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { MessageBubble, type MessageBubbleProps } from "./MessageBubble";
import { agentAccepted, type SendPresentation } from "./send-presentation";

/** A message in its bubble. One of the reader's own is muted until its agent has it. */
export function SentBubble({
  sends,
  message,
  own,
  undelivered,
  ...bubble
}: Omit<MessageBubbleProps, "messageId" | "waiting"> & {
  readonly sends: SendPresentation;
  readonly message: Parameters<typeof agentAccepted>[0];
  readonly own: boolean;
  readonly undelivered: boolean;
}) {
  const gt = useGT();
  const received = gt`Received by agent`;
  const waiting = useSyncExternalStore(
    sends.subscribe,
    () => own && sends.waits(message, undelivered),
  );
  const accepted = agentAccepted(message);
  const speaks = bubble.kind === undefined || !message.text.trim();
  const waited = useRef(waiting);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The color tells the reader. A screen reader has to be told.
  useLayoutEffect(() => {
    if (waited.current && !waiting && accepted && speaks)
      AccessibilityInfo.announceForAccessibility(received);
    waited.current = waiting;
  }, [accepted, speaks, received, waiting]);
  return <MessageBubble {...bubble} messageId={message.id} waiting={waiting} />;
}
