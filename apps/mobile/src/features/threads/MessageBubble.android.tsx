import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import { processColor, type StyleProp, type ViewStyle } from "react-native";

import type { MessageBubbleProps } from "./MessageBubble";

const NativeMessageBubble = requireNativeView<{
  readonly messageId: string;
  readonly sentAt: number;
  readonly bubbleColor: number;
  readonly cornerRadius: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}>("T3MessageBubble");

export function MessageBubble(props: MessageBubbleProps) {
  const color = processColor(props.color);
  return (
    <NativeMessageBubble
      messageId={props.messageId}
      sentAt={Date.parse(props.sentAt)}
      bubbleColor={typeof color === "number" ? color : 0}
      cornerRadius={props.cornerRadius}
      style={props.style}
    >
      {props.children}
    </NativeMessageBubble>
  );
}
