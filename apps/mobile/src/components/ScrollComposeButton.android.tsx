import { NativeThemeHost } from "./ui/NativeThemeHost.android";
import { Box, ExtendedFloatingActionButton, Icon, Text } from "@expo/ui/jetpack-compose";
import {
  defaultMinSize,
  fillMaxWidth,
  height,
  onSizeChanged,
  size,
} from "@expo/ui/jetpack-compose/modifiers";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { I18nManager, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { SymbolView } from "./ui/AppSymbol";
import { PressScale } from "./ui/PressScale";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { useNativeTextStyle } from "../features/settings/appearance/useScaledTextRole";

/** Keep the animated width and icon positioning entirely inside Compose, not Yoga. */
export function ScrollComposeButton(props: {
  readonly expanded: boolean;
  readonly onPress: () => void;
  readonly size?: number;
  /** A circle beside the floating tabs, which share its height and shape. */
  readonly round?: boolean;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  const { themeVariables: colors } = useAppearancePreferences();
  const typography = useNativeTextStyle("footnote", "medium");
  const { iconSize, fabSize: scaledFabSize } = useAndroidControlSizing();
  const fabSize = props.size ?? scaledFabSize;
  const nativeSize = Math.max(56, fabSize);
  const scale = fabSize / nativeSize;
  const nativeIconSize = Math.round(iconSize / scale);
  const [buttonWidth, setButtonWidth] = useState(nativeSize);
  const rememberWidth = ({ width }: { width: number }) => {
    setButtonWidth((previous) => Math.max(previous, width));
  };
  if (props.round) {
    return (
      <View
        pointerEvents="box-none"
        className={props.className}
        style={[props.style, { height: fabSize }]}
      >
        <PressScale
          onPress={props.onPress}
          accessibilityRole="button"
          accessibilityLabel={gt`New thread`}
          className="absolute"
          style={{ right: 0, bottom: 0, width: fabSize, height: fabSize }}
          contentClassName="flex-1 items-center justify-center rounded-full bg-primary"
          contentStyle={{
            boxShadow: `0 2px 6px ${colors["--color-raised-shadow"]}, 0 10px 28px ${colors["--color-raised-shadow"]}`,
          }}
        >
          <SymbolView
            name="square.and.pencil"
            size={iconSize}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        </PressScale>
      </View>
    );
  }
  return (
    <View
      pointerEvents="box-none"
      className={props.className}
      style={[{ left: 20 }, props.style, { height: fabSize }]}
    >
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={{
          transform: [{ scale }],
          transformOrigin: I18nManager.isRTL ? "top left" : "top right",
        }}
      >
        <NativeThemeHost
          matchContents={{ vertical: true }}
          ignoreSafeAreaKeyboardInsets
          style={{ width: "100%" }}
        >
          <Box modifiers={[fillMaxWidth()]} contentAlignment="centerEnd">
            <ExtendedFloatingActionButton
              expanded={props.expanded}
              containerColor={colors["--color-primary"]}
              modifiers={[
                defaultMinSize({ minWidth: nativeSize }),
                height(nativeSize),
                onSizeChanged(rememberWidth),
              ]}
            >
              <ExtendedFloatingActionButton.Icon>
                <Box modifiers={[size(nativeIconSize, nativeIconSize)]}>
                  <Icon
                    source={require("../../assets/icons/compose.xml")}
                    size={nativeIconSize}
                    tint={colors["--color-primary-foreground"]}
                  />
                </Box>
              </ExtendedFloatingActionButton.Icon>
              <ExtendedFloatingActionButton.Text>
                <Text
                  color={colors["--color-primary-foreground"]}
                  style={{
                    ...typography,
                    fontSize: typography.fontSize / scale,
                    lineHeight: typography.lineHeight / scale,
                  }}
                >
                  {gt`New thread`}
                </Text>
              </ExtendedFloatingActionButton.Text>
            </ExtendedFloatingActionButton>
          </Box>
        </NativeThemeHost>
      </View>
      {/* The visual host is wider than the button; only this target intercepts list touches. */}
      <Pressable
        onPress={props.onPress}
        accessibilityRole="button"
        accessibilityLabel={gt`New thread`}
        android_ripple={{ foreground: true }}
        style={{
          position: "absolute",
          right: 0,
          top: 0,
          bottom: 0,
          width: props.expanded ? buttonWidth * scale : fabSize,
          borderRadius: 16 * scale,
          overflow: "hidden",
        }}
      />
    </View>
  );
}
