import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { AppText } from "../../../../components/ui/AppText";
import { RadioIndicator } from "../../../../components/ui/RadioIndicator";
import { SegmentedControl } from "../../../../components/ui/SegmentedControl";
import {
  BASE_FONT_SIZE_STEP,
  MAX_BASE_FONT_SIZE,
  MIN_BASE_FONT_SIZE,
} from "../../../../lib/appearancePreferences";
import {
  MOBILE_FONT_FAMILIES,
  MOBILE_MONO_FONT_FAMILIES,
  messageSerifFamily,
} from "../../../../lib/fontFamilies";
import { SettingsSection } from "../../components/SettingsSection";
import { RowPressable } from "../../../../components/ui/RowPressable";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";
import {
  hasAnthropicFonts,
  useAppearancePreferences,
  useMobilePresentation,
} from "../AppearancePreferencesProvider";
import {
  AppearancePreviewSeparator,
  TextAppearancePreview,
} from "../components/AppearancePreviews";
import { FontSizeSliderRow } from "../components/FontSizeSliderRow";

export function TextAppearanceSection() {
  const gt = useGT();
  const {
    isReady,
    appearance,
    setBaseFontSize,
    fontId,
    setFontId,
    monoFontId,
    setMonoFontId,
    messageFontId,
    setMessageFontId,
    mathRenderingEnabled,
    setMathRenderingEnabled,
  } = useAppearancePreferences();
  const [draft, setDraft] = useState<number | null>(null);
  const [scope, setScope] = useState<"app" | "messages" | "code">("app");
  const { rowPadding } = useMobilePresentation();
  const size = draft ?? appearance.baseFontSize;
  const faces = MOBILE_FONT_FAMILIES;
  const mono = MOBILE_MONO_FONT_FAMILIES;
  const choice = (
    id: string,
    label: string,
    fontFamily: string,
    selected: boolean,
    onPress: () => void,
  ) => (
    <RowPressable
      key={id}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled: !isReady }}
      disabled={!isReady}
      onPress={() => {
        if (!selected) void Haptics.selectionAsync().catch(() => undefined);
        onPress();
      }}
      className="min-h-12 flex-row items-center gap-3 px-4"
      style={{ paddingVertical: rowPadding }}
    >
      <AppText className="flex-1 text-lg" style={{ fontFamily }}>
        {label}
      </AppText>
      <RadioIndicator selected={selected} />
    </RowPressable>
  );
  const privateFaces = hasAnthropicFonts
    ? (["anthropic-sans", "anthropic-serif"] as const).map((id) =>
        choice(
          id,
          id === "anthropic-sans" ? "Anthropic Sans" : "Anthropic Serif",
          faces[id].regular,
          scope === "app" ? fontId === id : messageFontId === id,
          () => (scope === "app" ? setFontId(id) : setMessageFontId(id)),
        ),
      )
    : null;
  return (
    <>
      <SettingsSection>
        <TextAppearancePreview fontSize={size} />
        <AppearancePreviewSeparator />
        <FontSizeSliderRow
          disabled={!isReady}
          icon="textformat.size"
          label={gt`Text size`}
          max={MAX_BASE_FONT_SIZE}
          min={MIN_BASE_FONT_SIZE}
          step={BASE_FONT_SIZE_STEP}
          value={appearance.baseFontSize}
          valueLabel={gt`${{ size }} pt`}
          onPreview={setDraft}
          onChange={(value) => {
            setDraft(null);
            setBaseFontSize(value);
          }}
        />
      </SettingsSection>
      <View className="gap-3">
        <SegmentedControl
          options={[
            { value: "app", label: gt`Interface` },
            { value: "messages", label: gt`Messages` },
            { value: "code", label: gt`Code` },
          ]}
          selected={scope}
          onSelect={setScope}
        />
        <SettingsSection
          separated
          footer={
            scope === "code"
              ? gt`Used for code, diffs, and the terminal. Meslo includes Nerd Font symbols.`
              : undefined
          }
        >
          {scope === "app"
            ? [
                choice("system", gt`System`, faces.system.regular, fontId === "system", () =>
                  setFontId("system"),
                ),
                choice("dm-sans", "DM Sans", faces["dm-sans"].regular, fontId === "dm-sans", () =>
                  setFontId("dm-sans"),
                ),
                privateFaces,
              ]
            : scope === "messages"
              ? [
                  choice(
                    "inherit",
                    gt`App font`,
                    faces[fontId].regular,
                    messageFontId === "inherit",
                    () => setMessageFontId("inherit"),
                  ),
                  choice("code", gt`Code font`, mono[monoFontId], messageFontId === "code", () =>
                    setMessageFontId("code"),
                  ),
                  choice(
                    "serif",
                    gt`Serif`,
                    messageSerifFamily(fontId),
                    messageFontId === "serif",
                    () => setMessageFontId("serif"),
                  ),
                  privateFaces,
                  hasAnthropicFonts &&
                    choice(
                      "anthropic-mono",
                      "Anthropic Mono",
                      mono["anthropic-mono"],
                      messageFontId === "anthropic-mono",
                      () => setMessageFontId("anthropic-mono"),
                    ),
                ]
              : [
                  choice(
                    "system",
                    Platform.OS === "ios" ? "SF Mono" : gt`System`,
                    mono.system,
                    monoFontId === "system",
                    () => setMonoFontId("system"),
                  ),
                  choice("meslo", "MesloLGS NF", mono.meslo, monoFontId === "meslo", () =>
                    setMonoFontId("meslo"),
                  ),
                  hasAnthropicFonts &&
                    choice(
                      "anthropic-mono",
                      "Anthropic Mono",
                      mono["anthropic-mono"],
                      monoFontId === "anthropic-mono",
                      () => setMonoFontId("anthropic-mono"),
                    ),
                ]}
        </SettingsSection>
      </View>
      <SettingsSection>
        <SettingsSwitchRow
          disabled={!isReady}
          icon="plusminus"
          label={gt`Render math`}
          value={mathRenderingEnabled}
          onValueChange={setMathRenderingEnabled}
        />
      </SettingsSection>
    </>
  );
}
