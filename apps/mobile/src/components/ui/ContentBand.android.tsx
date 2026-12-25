import { RaisedSurface } from "./RaisedSurface";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { cn } from "../../lib/cn";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText as Text } from "./AppText";
import { WAIT_IN } from "./Motion";
import type { ContentBandProps, ContentStatusProps } from "./ContentBand.types";
export type { ContentBandProps, ContentStatusProps } from "./ContentBand.types";

/** A rounded card floating in the content's margin. */
export function ContentBand(props: ContentBandProps) {
  return (
    <RaisedSurface
      className={cn(
        "m-2 px-4",
        props.spacing === "roomy" ? "gap-3 py-4" : "py-3",
        props.tone === "warning" && "bg-warning",
      )}
    >
      {props.children}
    </RaisedSurface>
  );
}

/** Material centers an empty state in the space it has. */
export function ContentStatus(props: ContentStatusProps) {
  if (props.loading) {
    return (
      <View className="items-center gap-3 px-4 py-6">
        <AppActivityIndicator size="small" />
        <Animated.View entering={WAIT_IN}>
          <Text className="text-xs text-foreground-muted">{props.detail}</Text>
        </Animated.View>
      </View>
    );
  }
  return (
    <View className="items-center px-6 py-5">
      {props.title ? (
        <Text className="text-sm font-t3-medium text-foreground">{props.title}</Text>
      ) : null}
      <Text className="mt-2 text-center text-xs leading-normal text-foreground-muted">
        {props.detail}
      </Text>
    </View>
  );
}

export const contentStatusContainerStyle = { flexGrow: 1, justifyContent: "center" } as const;
