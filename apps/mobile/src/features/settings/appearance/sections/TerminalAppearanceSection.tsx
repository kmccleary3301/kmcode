import { useGT } from "gt-react-native";
import { useState } from "react";
import { useFormattingLocale } from "../../../../i18n/formattingLocale";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_SIZE_STEP,
} from "../../../../lib/appearancePreferences";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";
import {
  AppearancePreviewSeparator,
  TerminalAppearancePreview,
} from "../components/AppearancePreviews";
import { FontSizeSliderRow } from "../components/FontSizeSliderRow";

export function TerminalAppearanceSection() {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { isReady, appearance, setTerminalFontSize } = useAppearancePreferences();
  const fontSizeFormat = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const custom = appearance.isTerminalFontSizeCustom;
  const [draft, setDraft] = useState<number | null>(null);
  const previewFontSize = draft ?? appearance.terminalFontSize;

  const handleToggleCustom = (enabled: boolean) => {
    setDraft(null);
    setTerminalFontSize(enabled ? appearance.terminalFontSize : null);
  };

  return (
    <SettingsSection title={gt({ context: "settings section for the terminal" })`Terminal`}>
      <TerminalAppearancePreview fontSize={previewFontSize} />
      <AppearancePreviewSeparator />
      <SettingsSwitchRow
        disabled={!isReady}
        icon="terminal"
        label={gt`Custom font size`}
        onValueChange={handleToggleCustom}
        value={custom}
      />
      {custom ? (
        <FontSizeSliderRow
          disabled={!isReady}
          icon="textformat.size"
          label={gt`Font size`}
          max={MAX_TERMINAL_FONT_SIZE}
          min={MIN_TERMINAL_FONT_SIZE}
          onChange={(size) => {
            setDraft(null);
            setTerminalFontSize(size);
          }}
          onPreview={setDraft}
          step={TERMINAL_FONT_SIZE_STEP}
          value={appearance.terminalFontSize}
          valueLabel={gt`${{ size: fontSizeFormat.format(previewFontSize) }} pt`}
        />
      ) : null}
    </SettingsSection>
  );
}
