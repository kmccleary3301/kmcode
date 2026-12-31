import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useMemo } from "react";
import { Platform, View } from "react-native";
import { AppText } from "../../../../components/ui/AppText";
import { SymbolView } from "../../../../components/ui/AppSymbol";
import { cn } from "../../../../lib/cn";
import { PressScale } from "../../../../components/ui/PressScale";
import { SegmentedControl } from "../../../../components/ui/SegmentedControl";
import {
  MOBILE_THEME_OPTIONS,
  type MobileThemeAppearance,
  type MobileThemeId,
} from "../../../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../../../lib/mobileThemeVariables";
import { materialYouPaletteToMobileThemeVariables } from "../../../../lib/materialYouTheme";
import { useAppearancePreferences, useMobilePresentation } from "../AppearancePreferencesProvider";

const themes = [...MOBILE_THEME_OPTIONS].sort(
  (a, b) => Number(b.id === "parchment") - Number(a.id === "parchment"),
);

function ThemeSample({
  id,
  label,
  mode,
}: {
  readonly id: MobileThemeId;
  readonly label: string;
  readonly mode: MobileThemeAppearance;
}) {
  const gt = useGT();
  const {
    themeIds,
    isReady,
    setThemeIdForAppearance,
    systemColorPalettes,
    messageFontFamily,
    monoFontFamily,
  } = useAppearancePreferences();
  const { radius } = useMobilePresentation();
  const palette = id === "material-you" ? systemColorPalettes?.[mode] : undefined;
  const colors = useMemo(() => {
    const base = getMobileThemeRuntimeVariables(id, mode, Platform.OS);
    return palette ? materialYouPaletteToMobileThemeVariables(palette, mode, base) : base;
  }, [id, mode, palette]);
  const selected = themeIds[mode] === id;
  return (
    <PressScale
      accessibilityRole="button"
      disabled={!isReady}
      accessibilityState={{ selected, disabled: !isReady }}
      accessibilityLabel={
        mode === "light" ? gt`${{ theme: label }} light theme` : gt`${{ theme: label }} dark theme`
      }
      onPress={() => {
        if (!selected) void Haptics.selectionAsync().catch(() => undefined);
        setThemeIdForAppearance(mode, id);
      }}
      className="min-w-0 flex-1 gap-1.5"
      contentClassName="min-w-0 flex-1 gap-1.5"
    >
      <View
        className={cn("border-2 p-0.5", selected ? "border-primary" : "border-transparent")}
        style={{ borderRadius: radius + 4 }}
      >
        <View
          className="gap-2 overflow-hidden border border-border-subtle p-2.5"
          style={{ backgroundColor: colors["--color-screen"], borderRadius: radius }}
        >
          <View
            className="self-end rounded-xl px-2.5 py-1"
            style={{ backgroundColor: colors["--color-user-bubble"] }}
          >
            <AppText
              maxFontSizeMultiplier={1.2}
              style={{ color: colors["--color-user-bubble-foreground"], fontSize: 12 }}
            >{gt`Run tests`}</AppText>
          </View>
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="terminal" size={11} tintColor={colors["--color-foreground-muted"]} />
            <AppText
              style={{
                color: colors["--color-foreground-muted"],
                fontFamily: monoFontFamily,
                fontSize: 11,
              }}
              maxFontSizeMultiplier={1.2}
            >
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- This is a terminal command inside the appearance preview, not UI copy. */}
              pnpm test
            </AppText>
          </View>
          <AppText
            style={{
              color: colors["--color-foreground"],
              fontFamily: messageFontFamily,
              fontSize: 15,
              lineHeight: 21,
            }}
            maxFontSizeMultiplier={1.2}
          >{gt`All tests passed.`}</AppText>
          <View
            className="mt-1 h-7 flex-row items-center justify-end rounded-full p-1"
            style={{
              backgroundColor: colors["--color-raised"],
              boxShadow: `0 1px 2px ${colors["--color-raised-shadow"]}, 0 3px 8px ${colors["--color-raised-shadow"]}`,
            }}
          >
            <View
              className="size-5 rounded-full"
              style={{ backgroundColor: colors["--color-primary"] }}
            />
          </View>
        </View>
      </View>
      <View className="flex-row items-center justify-center gap-1.5">
        {selected ? (
          <SymbolView
            name="checkmark.circle.fill"
            size={16}
            tintColorClassName="accent-primary-text"
          />
        ) : null}
        <AppText
          className={selected ? "font-t3-medium text-primary-text" : "text-foreground-muted"}
          textRole="label"
        >
          {mode === "light" ? gt`Light` : gt`Dark`}
        </AppText>
      </View>
    </PressScale>
  );
}

export function ThemeAppearanceSection() {
  const gt = useGT();
  const {
    isReady,
    setThemeIdForBothAppearances,
    setThemeMode,
    themeIds,
    themeMode,
    systemColorsAvailable,
  } = useAppearancePreferences();
  const names: Partial<Record<MobileThemeId, string>> = {
    grove: gt({ context: "color theme name" })`Grove`,
    ocean: gt({ context: "color theme name" })`Ocean`,
    ember: gt({ context: "color theme name" })`Ember`,
    iris: gt({ context: "color theme name" })`Iris`,
  };
  return (
    <View className="gap-4">
      <View className="gap-2" pointerEvents={isReady ? "auto" : "none"}>
        <AppText
          textRole="footnote"
          className="px-2 font-t3-medium text-foreground-muted"
        >{gt`Color scheme`}</AppText>
        <SegmentedControl
          options={[
            { value: "system", label: gt`System` },
            { value: "light", label: gt`Light` },
            { value: "dark", label: gt`Dark` },
          ]}
          selected={themeMode}
          onSelect={setThemeMode}
        />
      </View>
      {themes
        .filter(({ id }) => id !== "material-you" || systemColorsAvailable)
        .map(({ id, label }) => {
          const name = names[id] ?? label;
          const both = id === themeIds.dark && id === themeIds.light;
          return (
            <View key={id}>
              <PressScale
                contentClassName="min-h-12 flex-row items-center justify-between gap-2 rounded-lg px-2"
                accessibilityLabel={gt`${{ theme: name }} theme`}
                accessibilityHint={gt`Sets both light and dark appearances`}
                accessibilityRole="button"
                accessibilityState={{ disabled: !isReady, selected: both }}
                disabled={!isReady}
                onPress={() => {
                  if (!both) void Haptics.selectionAsync().catch(() => undefined);
                  setThemeIdForBothAppearances(id);
                }}
              >
                <AppText textRole="body" className="shrink font-t3-medium">
                  {name}
                </AppText>
                <AppText
                  textRole="label"
                  className={both ? "text-foreground-muted" : "text-primary-text"}
                >
                  {both ? gt`Both selected` : gt`Use both`}
                </AppText>
              </PressScale>
              <View className="flex-row gap-2">
                <ThemeSample id={id} label={name} mode="light" />
                <ThemeSample id={id} label={name} mode="dark" />
              </View>
            </View>
          );
        })}
    </View>
  );
}
