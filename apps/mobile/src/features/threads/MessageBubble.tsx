import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated from "react-native-reanimated";

import { MOBILE_TRANSITION } from "../../lib/easing";

export interface MessageBubbleProps {
  readonly messageId: string;
  readonly kind?: "text" | "draft" | "photo" | "media" | "files" | "queue" | "tile";
  readonly ordinal?: number;
  readonly color: string | undefined;
  readonly cornerRadius: number;
  /** No agent has the message yet. It is muted until one does. */
  readonly waiting?: boolean;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}

/** A user message's bubble. On Android the composer's text travels into it on send. */
export function MessageBubble(props: MessageBubbleProps) {
  return (
    <Animated.View
      style={[
        {
          backgroundColor: props.color,
          borderRadius: props.cornerRadius,
          opacity: props.waiting ? 0.55 : 1,
          transitionProperty: "opacity",
          transitionDuration: 460,
          transitionTimingFunction: MOBILE_TRANSITION.arrive,
        },
        props.style,
      ]}
    >
      {props.children}
    </Animated.View>
  );
}
