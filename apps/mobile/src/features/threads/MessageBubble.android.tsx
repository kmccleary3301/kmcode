import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import { processColor, type StyleProp, type ViewStyle } from "react-native";

import type { MessageBubbleProps } from "./MessageBubble";

const NativeMessageBubble = requireNativeView<{
  readonly messageId: string;
  readonly kind: string;
  readonly ordinal: number;
  readonly bubbleColor: number;
  readonly cornerRadius: number;
  readonly waiting: boolean;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}>("T3MessageBubble");

export function MessageBubble(props: MessageBubbleProps) {
  const color = processColor(props.color);
  return (
    <NativeMessageBubble
      messageId={props.messageId}
      kind={props.kind ?? "text"}
      ordinal={props.ordinal ?? 0}
      bubbleColor={typeof color === "number" ? color : 0}
      cornerRadius={props.cornerRadius}
      waiting={props.waiting ?? false}
      style={props.style}
    >
      {props.children}
    </NativeMessageBubble>
  );
}
