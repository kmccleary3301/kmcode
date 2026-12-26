import type { ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

export interface MessageBubbleProps {
  readonly messageId: string;
  readonly kind?: "text" | "draft" | "photo" | "media" | "queue" | "tile";
  readonly ordinal?: number;
  readonly color: string | undefined;
  readonly cornerRadius: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}

/** A user message's bubble. On Android the composer's text travels into it on send. */
export function MessageBubble(props: MessageBubbleProps) {
  return (
    <View style={[{ backgroundColor: props.color, borderRadius: props.cornerRadius }, props.style]}>
      {props.children}
    </View>
  );
}
