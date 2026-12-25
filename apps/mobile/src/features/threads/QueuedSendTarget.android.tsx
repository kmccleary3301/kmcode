import { requireNativeView } from "expo";
import type { ReactNode } from "react";

import type { QueuedSendTargetProps } from "./QueuedSendTarget";

const NativeSendTarget = requireNativeView<{
  readonly absorbs: boolean;
  readonly messageId: string;
  readonly sentAt: number;
  readonly children: ReactNode;
}>("T3MessageBubble");

export function QueuedSendTarget({ message, children }: QueuedSendTargetProps) {
  return (
    <NativeSendTarget
      absorbs
      messageId={message?.messageId ?? ""}
      sentAt={message === undefined ? 0 : Date.parse(message.createdAt)}
    >
      {children}
    </NativeSendTarget>
  );
}
