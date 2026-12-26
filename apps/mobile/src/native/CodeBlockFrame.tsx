import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { createContext, use, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../components/ui/AppSymbol";
import { PressScale } from "../components/ui/PressScale";
import { themeColorWithAlpha } from "../lib/mobileTheme";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

export const MarkdownImageAvailableWidthContext = createContext(0);

// The thread supplies its measured column to all Markdown blocks. File and PR viewers do not.
export function useMinimalThreadMarkdown() {
  const width = use(MarkdownImageAvailableWidthContext);
  const { transcriptStyle } = useAppearancePreferences();
  return Platform.OS === "android" && width > 0 && transcriptStyle === "minimal";
}

export function threadCodeMetrics(fontSize: number) {
  return { fontSize: (fontSize * 13) / 16, lineHeight: Math.round((fontSize * 19) / 16) };
}

/**
 * The native code block's border and header, for a fence drawn in React once it closes.
 * The block slot already applies the code block's outer margins.
 */
export function CodeBlockFrame(props: {
  readonly label: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const { textStyle } = props;
  const minimal = useMinimalThreadMarkdown();
  return (
    <View
      style={[
        styles.block,
        {
          backgroundColor: textStyle.codeBlockBackgroundColor,
          borderColor: textStyle.dividerColor,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          minimal && { minHeight: 44 },
          { borderBottomColor: themeColorWithAlpha(textStyle.codeColor, 0.2) },
        ]}
      >
        <Text
          style={[
            styles.label,
            minimal && { flexShrink: 1 },
            {
              color: minimal ? textStyle.mutedColor : themeColorWithAlpha(textStyle.codeColor, 0.6),
              fontSize: textStyle.fontSize * 0.9 * 0.85,
            },
          ]}
        >
          {props.label}
        </Text>
        <View style={styles.actions}>{props.actions}</View>
      </View>
      {props.children}
    </View>
  );
}

/** A header icon; `active` draws it at full strength, as the native wrap toggle when on. */
export function CodeBlockHeaderButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly active?: boolean;
  readonly onPress: () => void;
}) {
  const minimal = useMinimalThreadMarkdown();
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={props.label}
      hitSlop={minimal ? 0 : 10}
      className={minimal ? "size-[44px] items-center justify-center" : undefined}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={minimal ? 16 : 14}
        tintColor={
          props.active
            ? props.textStyle.codeColor
            : themeColorWithAlpha(props.textStyle.codeColor, 0.6)
        }
        type="monochrome"
      />
    </PressScale>
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    minHeight: 32,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { fontWeight: "500" },
  actions: { flexDirection: "row", alignItems: "center", gap: 14 },
});
