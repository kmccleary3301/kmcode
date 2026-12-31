import { PageTransitionsSection } from "./appearance/sections/PageTransitionsSection";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { MOBILE_THEME_OPTIONS } from "../../lib/mobileTheme";
import { mobileDesign } from "../../lib/mobileDesign";
import { saveMobilePreferences, usageLimitsShowUsedAtom } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useAndroidFloatingTabs,
  useAppearancePreferences,
} from "./appearance/AppearancePreferencesProvider";
import {
  AppearancePresets,
  ReadingSample,
  useAppearancePresets,
} from "./appearance/AppearancePresets";
import { AndroidNavigationAppearanceSection } from "./appearance/sections/AndroidNavigationAppearanceSection";
import { CodeAppearanceSection } from "./appearance/sections/CodeAppearanceSection";
import { TerminalAppearanceSection } from "./appearance/sections/TerminalAppearanceSection";
import { TextAppearanceSection } from "./appearance/sections/TextAppearanceSection";
import { ThemeAppearanceSection } from "./appearance/sections/ThemeAppearanceSection";
import { ToolCallsAppearanceSection } from "./appearance/sections/ToolCallsAppearanceSection";
import { ThinkingIconSection } from "./appearance/sections/ThinkingIconSection";
import { TranscriptAppearanceSection } from "./appearance/sections/TranscriptAppearanceSection";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { pushSettingsPage } from "./settings-navigation";

function AppearancePage({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const floating = useAndroidFloatingTabs();
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-6 px-4 pt-3"
        contentContainerStyle={{
          paddingBottom: insets.bottom + (floating ? 96 : mobileDesign.space.xl),
        }}
      >
        {children}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

export function SettingsAppearanceRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const { active } = useAppearancePresets();
  const { themeId, appearance, transcriptStyle, fontId } = useAppearancePreferences();
  const theme = MOBILE_THEME_OPTIONS.find((item) => item.id === themeId);
  const fonts = {
    system: gt`System`,
    "dm-sans": "DM Sans",
    "anthropic-sans": "Anthropic Sans",
    "anthropic-serif": "Anthropic Serif",
  };
  const styles = {
    minimal: gt`Minimal`,
    "minimal-plus": gt`Minimal +`,
    km: "KM",
    terminal: gt`Terminal`,
  };
  const size = appearance.baseFontSize;
  const face = fonts[fontId];
  return (
    <AppearancePage title={gt`Appearance`}>
      <ReadingSample />
      <SettingsSection separated>
        <SettingsRow
          label={gt`Presets`}
          icon="star"
          value={active?.name ?? gt`Custom`}
          valuePosition="trailing"
          onPress={() => pushSettingsPage(navigation, "SettingsAppearancePresets")}
        />
        <SettingsRow
          label={gt`Themes`}
          icon="paintbrush"
          value={theme?.label}
          valuePosition="trailing"
          onPress={() => pushSettingsPage(navigation, "SettingsAppearanceThemes")}
        />
        <SettingsRow
          label={gt`Typography`}
          icon="textformat.size"
          value={gt`${face} · ${size}`}
          valuePosition="trailing"
          onPress={() => pushSettingsPage(navigation, "SettingsAppearanceText")}
        />
        <SettingsRow
          label={gt`Transcript`}
          icon="bubble.left.and.bubble.right"
          value={styles[transcriptStyle]}
          valuePosition="trailing"
          onPress={() => pushSettingsPage(navigation, "SettingsAppearanceTranscript")}
        />
        <SettingsRow
          label={gt`Code and terminal`}
          icon="terminal"
          onPress={() => pushSettingsPage(navigation, "SettingsAppearanceCode")}
        />
        <SettingsRow
          label={gt`Layout and motion`}
          icon="slider.horizontal.3"
          onPress={() => pushSettingsPage(navigation, "SettingsAppearanceLayout")}
        />
      </SettingsSection>
      <SettingsSection separated>
        <SettingsRow icon="text.alignleft" label={gt`Thread rows`} target="SettingsThreadRows" />
        <SettingsRow
          icon="chart.bar.xaxis"
          label={gt`Widget preview`}
          onPress={() => pushSettingsPage(navigation, "SettingsWidgetPreview")}
        />
        <SettingsSwitchRow
          label={gt`Show usage consumed`}
          subtitle={gt`Fill usage limit bars from 0% to 100% used instead of draining the remaining allowance.`}
          disabled={showUsed === null}
          value={showUsed === true}
          onValueChange={(value) => void save({ usageLimitsShowUsed: value })}
        />
      </SettingsSection>
    </AppearancePage>
  );
}

export function AppearancePresetsPage() {
  const gt = useGT();
  return (
    <AppearancePage title={gt`Presets`}>
      <AppearancePresets />
    </AppearancePage>
  );
}

export function AppearanceThemesPage() {
  const gt = useGT();
  return (
    <AppearancePage title={gt`Themes`}>
      <ThemeAppearanceSection />
    </AppearancePage>
  );
}

export function AppearanceTextPage() {
  const gt = useGT();
  return (
    <AppearancePage title={gt`Typography`}>
      <TextAppearanceSection />
    </AppearancePage>
  );
}

export function AppearanceTranscriptPage() {
  const gt = useGT();
  return (
    <AppearancePage title={gt`Transcript`}>
      <TranscriptAppearanceSection />
      <ThinkingIconSection />
      <ToolCallsAppearanceSection />
    </AppearancePage>
  );
}

export function AppearanceCodePage() {
  const gt = useGT();
  return (
    <AppearancePage title={gt`Code and terminal`}>
      <CodeAppearanceSection />
      <TerminalAppearanceSection />
    </AppearancePage>
  );
}

export function AppearanceLayoutPage() {
  const gt = useGT();
  const { density, motion, isReady } = useAppearancePreferences();
  const save = useAtomCommand(saveMobilePreferences);
  const spacing = [
    ["compact", gt`Compact`],
    ["balanced", gt`Balanced`],
    ["generous", gt`Generous`],
  ] as const;
  const speed = [
    ["immediate", gt`Immediate`],
    ["crisp", gt`Crisp`],
    ["gentle", gt`Gentle`],
  ] as const;
  return (
    <AppearancePage title={gt`Layout and motion`}>
      <SettingsSection separated title={gt`Spacing`}>
        {spacing.map(([id, label]) => (
          <ListChoiceRow
            key={id}
            label={label}
            disabled={!isReady}
            selected={id === density}
            onPress={() => void save({ density: id })}
          />
        ))}
      </SettingsSection>
      <SettingsSection
        separated
        title={gt`Motion`}
        footer={gt`Your device’s reduced motion setting takes priority.`}
      >
        {speed.map(([id, label]) => (
          <ListChoiceRow
            key={id}
            label={label}
            disabled={!isReady}
            selected={id === motion}
            onPress={() => void save({ motion: id })}
          />
        ))}
      </SettingsSection>
      {Platform.OS === "android" ? (
        <>
          <PageTransitionsSection />
          <AndroidNavigationAppearanceSection />
        </>
      ) : null}
    </AppearancePage>
  );
}
