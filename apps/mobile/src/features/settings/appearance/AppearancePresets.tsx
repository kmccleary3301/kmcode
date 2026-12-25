import { MotionStage, FADE_IN, FADE_OUT } from "../../../components/ui/Motion";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { Appearance, Platform, View } from "react-native";
import { AppText } from "../../../components/ui/AppText";
import { RaisedSurface } from "../../../components/ui/RaisedSurface";
import { confirm, prompt } from "../../../components/ui/Dialog";
import { IconButton } from "../../../components/ui/IconButton";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { builtInLooks, sameLook, type Look } from "../../../lib/appearancePresets";
import { messageFontFamilies } from "../../../lib/fontFamilies";
import { getMobileThemeRuntimeVariables } from "../../../lib/mobileThemeVariables";
import { changeLook } from "../../../native/lookChange";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsRow } from "../components/SettingsRow";
import { SettingsSection } from "../components/SettingsSection";
import {
  hasAnthropicFonts,
  useAppearancePreferences,
  useMobilePresentation,
} from "./AppearancePreferencesProvider";

const looks = builtInLooks(hasAnthropicFonts);

export function useAppearancePresets() {
  const gt = useGT();
  const settings = useAtomValue(mobilePreferencesAtom);
  const prefs = AsyncResult.isSuccess(settings) ? settings.value : null;
  const {
    appearance,
    themeIds,
    themeMode,
    fontId,
    messageFontId,
    monoFontId,
    density,
    motion,
    transcriptStyle,
  } = useAppearancePreferences();
  const current: Look = {
    themeMode,
    lightThemeId: themeIds.light,
    darkThemeId: themeIds.dark,
    fontId,
    messageFontId,
    monoFontId,
    density,
    motion,
    transcriptStyle,
    baseFontSize: appearance.baseFontSize,
    codeFontSize: appearance.isCodeFontSizeCustom ? appearance.codeFontSize : null,
    terminalFontSize: appearance.isTerminalFontSizeCustom ? appearance.terminalFontSize : null,
    codeWordBreak: appearance.codeWordBreak,
  };
  const builtIns = [
    {
      name: "Parchment",
      look: looks.parchment,
      detail: hasAnthropicFonts ? gt`Anthropic Serif · Generous` : gt`Serif · Generous`,
    },
    {
      name: gt`Minimal dark`,
      look: looks.minimal,
      detail: hasAnthropicFonts ? gt`Anthropic Sans · Balanced` : gt`System · Balanced`,
    },
    {
      name: gt`Terminal`,
      look: looks.terminal,
      detail: hasAnthropicFonts ? gt`Anthropic Mono · Compact` : gt`Meslo · Compact`,
    },
  ];
  const saved = prefs?.savedLooks ?? [];
  const active =
    saved.find((item) => sameLook(current, item.look)) ??
    builtIns.find((item) => sameLook(current, item.look));
  return { builtIns, saved, current, active, previous: prefs?.previousLook, ready: !!prefs };
}

export function ReadingSample() {
  const gt = useGT();
  const { appearance, messageFontFamily, monoFontFamily, transcriptStyle } =
    useAppearancePreferences();
  const { radius, rowPadding } = useMobilePresentation();
  const { baseFontSize, codeFontSize } = appearance;
  return (
    <MotionStage
      phase={`${messageFontFamily}:${monoFontFamily}:${transcriptStyle}:${baseFontSize}:${codeFontSize}:${rowPadding}`}
    >
      <RaisedSurface
        className="px-4"
        style={{ borderRadius: radius, paddingVertical: rowPadding + 4, gap: rowPadding }}
      >
        <View className="self-end rounded-xl bg-subtle px-3 py-2">
          <AppText textRole="footnote" className="font-t3-medium">{gt`What changed?`}</AppText>
        </View>
        <AppText
          style={{
            fontFamily: messageFontFamily,
            fontSize: baseFontSize,
            lineHeight: Math.round(baseFontSize * 1.48),
          }}
        >
          {gt`The editor now saves your draft when you switch tabs.`}
        </AppText>
        <AppText
          className="text-primary-text"
          style={{
            fontFamily: monoFontFamily,
            fontSize: codeFontSize,
            lineHeight: Math.ceil(codeFontSize * 1.5),
          }}
        >
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- This is sample command and code text inside an appearance preview, not UI copy. */}
          {transcriptStyle === "terminal" ? "$ pnpm test drafts" : "await saveDraft(text);"}
        </AppText>
      </RaisedSurface>
    </MotionStage>
  );
}

function PresetSwatch({ look }: { readonly look: Look }) {
  const mode = look.themeMode === "light" ? "light" : "dark";
  const colors = getMobileThemeRuntimeVariables(
    mode === "light" ? look.lightThemeId : look.darkThemeId,
    mode,
    Platform.OS,
  );
  const { regular: fontFamily } = messageFontFamilies(
    look.messageFontId,
    look.fontId,
    look.monoFontId,
  );
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      className="h-16 w-14 justify-between overflow-hidden rounded-xl border border-border-subtle p-1.5"
      style={{ backgroundColor: colors["--color-screen"] }}
    >
      <View
        className="h-2 w-6 self-end rounded-full"
        style={{ backgroundColor: colors["--color-user-bubble"] }}
      />
      <AppText
        maxFontSizeMultiplier={1.15}
        style={{ color: colors["--color-foreground"], fontSize: 17, lineHeight: 21, fontFamily }}
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- These are typography samples inside an appearance preview, not UI copy. */}
        {look.transcriptStyle === "terminal" ? ">_" : "Aa"}
      </AppText>
      <View
        className="h-3 flex-row items-center justify-end rounded-full px-0.5"
        style={{ backgroundColor: colors["--color-raised"] }}
      >
        <View
          className="size-2 rounded-full"
          style={{ backgroundColor: colors["--color-primary"] }}
        />
      </View>
    </View>
  );
}

export function AppearancePresets() {
  const gt = useGT();
  const { builtIns, saved, current, active, previous, ready } = useAppearancePresets();
  const save = useAtomCommand(saveMobilePreferences);
  function apply(look: Look, restoring = false) {
    if (sameLook(current, look)) return;
    void changeLook(() => applyLook(look, restoring), current.motion);
  }
  function applyLook(look: Look, restoring: boolean) {
    if (look.themeMode === "system" && current.themeMode !== "system")
      Appearance.setColorScheme("unspecified");
    const dark =
      look.themeMode === "system"
        ? Appearance.getColorScheme() === "dark"
        : look.themeMode === "dark";
    void save({
      ...look,
      themeId: dark ? look.darkThemeId : look.lightThemeId,
      previousLook: restoring ? null : current,
    });
  }
  function saveCurrent() {
    void prompt({
      title: gt`Save preset`,
      placeholder: gt`Preset name`,
      initialValue: "",
      confirmText: gt`Save`,
      onConfirm: (text) => {
        const name = text.trim();
        if (!name) return;
        const store = () =>
          void save({
            transform: (prefs) => ({
              savedLooks: [
                { name, look: current },
                ...(prefs.savedLooks ?? []).filter((item) => item.name !== name),
              ],
            }),
          });
        if (saved.some((item) => item.name === name)) {
          void confirm({
            title: gt`Replace “${name}”?`,
            confirmText: gt`Replace`,
            onConfirm: store,
          });
        } else store();
      },
    });
  }
  return (
    <>
      <ReadingSample />
      <SettingsSection separated>
        {builtIns.map((item) => (
          <ListChoiceRow
            key={item.name}
            leading={<PresetSwatch look={item.look} />}
            label={item.name}
            description={item.detail}
            selected={sameLook(current, item.look)}
            disabled={!ready}
            onPress={() => apply(item.look)}
          />
        ))}
      </SettingsSection>
      <LayoutAnimationConfig skipEntering>
        <SettingsSection title={gt`My presets`} separated>
          {saved.map(({ name, look }) => (
            <Animated.View
              key={name}
              entering={FADE_IN}
              exiting={FADE_OUT}
              className="flex-row items-center pr-2"
            >
              <View className="min-w-0 flex-1">
                <ListChoiceRow
                  leading={<PresetSwatch look={look} />}
                  label={name}
                  selected={active?.look === look}
                  onPress={() => apply(look)}
                />
              </View>
              <IconButton
                icon="trash"
                accessibilityLabel={gt`Delete ${name}`}
                onPress={() =>
                  void confirm({
                    title: gt`Delete “${name}”?`,
                    destructive: true,
                    confirmText: gt`Delete`,
                    onConfirm: () =>
                      void save({
                        transform: (prefs) => ({
                          savedLooks: prefs.savedLooks?.filter((item) => item.name !== name) ?? [],
                        }),
                      }),
                  })
                }
              />
            </Animated.View>
          ))}
          <SettingsRow
            icon="plus"
            label={gt`Save current settings`}
            disabled={!ready}
            onPress={saveCurrent}
          />
          {previous && !sameLook(current, previous) ? (
            <SettingsRow
              icon="arrow.uturn.backward"
              label={gt`Restore previous settings`}
              onPress={() => apply(previous, true)}
            />
          ) : null}
        </SettingsSection>
      </LayoutAnimationConfig>
    </>
  );
}
