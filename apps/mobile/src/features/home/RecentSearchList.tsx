import { useGT } from "gt-react-native";
import {
  I18nManager,
  Platform,
  type Insets,
  type StyleProp,
  type ViewStyle,
  View,
} from "react-native";

import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { FADE_IN, FADE_OUT } from "../../components/ui/Motion";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { PressScale } from "../../components/ui/PressScale";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useThreadSearchHistory } from "./useThreadSearchHistory";

export function RecentSearchList(props: {
  readonly active: boolean;
  readonly onSelect: (query: string) => void;
  readonly surface?: "screen" | "drawer";
  readonly contentInset?: Insets;
  readonly contentInsetAdjustmentBehavior?: "automatic" | "never";
  readonly contentContainerStyle?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  const { queries, clear } = useThreadSearchHistory();

  const horizontalPadding = Platform.OS === "ios" && props.surface !== "drawer" ? 30 : 20;
  // Android paints the drawer with the screen color, so only other drawers need thread-hover.
  const interactionClassName =
    props.surface === "drawer" && Platform.OS !== "android" ? "bg-thread-hover" : "bg-row-hover";

  return (
    <LayoutAnimationConfig skipEntering>
      {props.active && queries.length > 0 ? (
        <Animated.View
          entering={FADE_IN}
          exiting={FADE_OUT}
          accessibilityViewIsModal
          className={cn(
            "absolute inset-0 z-10",
            props.surface === "drawer" ? "bg-drawer" : "bg-screen",
          )}
        >
          <NativeScrollView
            style={{ flex: 1 }}
            accessibilityLabel={gt`Recent searches`}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="none"
            showsVerticalScrollIndicator={false}
            contentInsetAdjustmentBehavior={props.contentInsetAdjustmentBehavior}
            contentInset={props.contentInset}
            contentContainerStyle={props.contentContainerStyle}
          >
            {queries.map((query) => (
              <RowPressable
                key={query}
                accessibilityRole="button"
                accessibilityLabel={query}
                onPress={() => props.onSelect(query)}
                interactionClassName={interactionClassName}
                className="min-h-12 flex-row items-center gap-3"
                style={{ paddingHorizontal: horizontalPadding }}
              >
                <AppText
                  numberOfLines={1}
                  className={cn(
                    "flex-1 text-base",
                    props.surface === "drawer" ? "text-drawer-foreground" : "text-foreground",
                  )}
                >
                  {query}
                </AppText>
                <View
                  style={{
                    opacity: 0.6,
                    ...(I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined),
                  }}
                >
                  <SymbolView
                    name="arrow.up.left"
                    size={Platform.OS === "ios" ? 14 : 16}
                    tintColorClassName="accent-icon"
                  />
                </View>
              </RowPressable>
            ))}
            <View style={{ marginTop: 8, paddingHorizontal: horizontalPadding }}>
              <PressScale
                accessibilityRole="button"
                onPress={clear}
                hitSlop={{ top: 8, bottom: 12, left: 8, right: 16 }}
                className="self-start"
                contentClassName="py-1.5"
              >
                <AppText
                  textRole="footnote"
                  className={
                    props.surface === "drawer"
                      ? "text-drawer-foreground-muted"
                      : "text-foreground-muted"
                  }
                >
                  {gt`Clear search history`}
                </AppText>
              </PressScale>
            </View>
          </NativeScrollView>
        </Animated.View>
      ) : null}
    </LayoutAnimationConfig>
  );
}
