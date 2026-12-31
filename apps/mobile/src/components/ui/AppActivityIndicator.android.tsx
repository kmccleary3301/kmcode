import { NativeThemeHost } from "./NativeThemeHost.android";
import { LoadingIndicator } from "@expo/ui/jetpack-compose";
import { size as composeSize } from "@expo/ui/jetpack-compose/modifiers";
import { StyleSheet, View, type ActivityIndicatorProps } from "react-native";
import Animated from "react-native-reanimated";
import { useResolveClassNames, withUniwind } from "uniwind";

import { WAIT_IN } from "./Motion";

function AndroidActivityIndicator({
  animating = true,
  color,
  colorClassName: _colorClassName,
  className: _className,
  hidesWhenStopped: _hidesWhenStopped,
  size = "small",
  style,
  ...viewProps
}: ActivityIndicatorProps) {
  const { color: primaryColor } = useResolveClassNames("text-primary");
  const diameter = typeof size === "number" ? size : size === "large" ? 48 : 20;

  return (
    <View
      accessible={animating}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: animating }}
      {...viewProps}
      style={[styles.container, style]}
    >
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={{ width: diameter, height: diameter }}
      >
        {animating ? (
          <Animated.View entering={WAIT_IN} style={{ flex: 1 }}>
            <NativeThemeHost ignoreSafeAreaKeyboardInsets style={{ flex: 1 }}>
              <LoadingIndicator
                color={color ?? primaryColor}
                modifiers={[composeSize(diameter, diameter)]}
              />
            </NativeThemeHost>
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

export const AppActivityIndicator = withUniwind(AndroidActivityIndicator);

const styles = StyleSheet.create({
  container: { alignItems: "center", justifyContent: "center" },
});
