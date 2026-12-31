import {
  PAGE_SPEED,
  pageTransitionsEnabled,
  readPageSpeed,
  readPageTransitions,
  type PageTransitions,
} from "../../layout/workspace/page-transitions";
import { setNativePageMotion } from "../../layout/workspace/page-input";
import { useReduceMotionEnabled } from "../../../lib/appState";
import {
  createContext,
  startTransition,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from "react";
import { AppState, Appearance, Platform, useColorScheme } from "react-native";

import Constants from "expo-constants";
import { manufacturer } from "expo-device";
import {
  resolveAndroidNavigationStyle,
  type AndroidNavigationStyle,
} from "../../../lib/androidNavigationStyle";

import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { ScopedTheme, ScopedVariables, Uniwind } from "uniwind";

import {
  resolveAppearance,
  resolveAppearancePreferences,
  type ResolvedAppearance,
} from "../../../lib/appearancePreferences";
import {
  MOBILE_FONT_FAMILIES,
  MOBILE_MONO_FONT_FAMILIES,
  messageFontFamilies,
  resolveMobileFontId,
  resolveMobileMonoFontId,
  type MobileFontFamilies,
  type MobileFontId,
  type MobileMonoFontId,
} from "../../../lib/fontFamilies";
import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { Preferences } from "../../../persistence/mobile-preferences";
import {
  DEFAULT_THINKING_ICON,
  type ThinkingIconStyle,
} from "@t3tools/client-runtime/activityIcons";
import type { TranscriptStyle } from "../../../lib/transcriptStyle";
import type { MessageFont, Density, InterfaceMotion } from "../../../lib/appearancePresets";
import { mobileDesign } from "../../../lib/mobileDesign";
import { changeLook, lookCommitted } from "../../../native/lookChange";
import {
  isSystemColorsAvailable,
  readSystemColorPalettes,
  type MaterialYouPalettes,
} from "../../../lib/materialYouPalette";
import { materialYouPaletteToMobileThemeVariables } from "../../../lib/materialYouTheme";
import { getMobileThemeRuntimeVariables } from "../../../lib/mobileThemeVariables";
import type { MobileThemeVariables } from "../../../lib/mobileTheme";
import {
  createMobileThemePairPatch,
  createMobileThemeSelectionPatch,
  normalizeMobileThemeMode,
  resolveMobileThemeIds,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeIds,
  type MobileThemeMode,
} from "../../../lib/mobileTheme";
import {
  createMobileThemeRuntimeOperations,
  getMobileUniwindThemeName,
  type MobileThemeRuntimeState,
} from "../../../lib/mobileThemeRuntime";

interface AppearancePreferencesContextValue {
  readonly appearance: ResolvedAppearance;
  readonly themeId: MobileThemeId;
  readonly themeIds: MobileThemeIds;
  readonly themeMode: MobileThemeMode;
  readonly androidNavigationStyle: AndroidNavigationStyle;
  readonly setAndroidNavigationStyle: (value: AndroidNavigationStyle) => void;
  readonly themeAppearance: MobileThemeAppearance;
  readonly systemColorsAvailable: boolean;
  readonly systemColorsActive: boolean;
  readonly themeVariables: MobileThemeVariables;
  readonly themeVariablesByAppearance: Readonly<
    Record<MobileThemeAppearance, MobileThemeVariables>
  >;
  readonly systemColorPalettes: ReturnType<typeof readSystemColorPalettes>;
  readonly isReady: boolean;
  readonly setThemeIdForAppearance: (
    appearance: MobileThemeAppearance,
    value: MobileThemeId,
  ) => void;
  readonly setThemeIdForBothAppearances: (value: MobileThemeId) => void;
  readonly setThemeMode: (value: MobileThemeMode) => void;
  readonly setBaseFontSize: (value: number) => void;
  readonly fontId: MobileFontId;
  readonly fontFamilies: MobileFontFamilies;
  readonly setFontId: (value: MobileFontId) => void;
  readonly messageFontId: MessageFont;
  readonly messageFontFamily: string;
  readonly messageBoldFontFamily: string;
  readonly setMessageFontId: (value: MessageFont) => void;
  readonly density: Density;
  readonly motion: InterfaceMotion;
  readonly pageTransitions: PageTransitions;
  readonly pageSpeed: number;
  readonly monoFontId: MobileMonoFontId;
  readonly monoFontFamily: string;
  readonly setMonoFontId: (value: MobileMonoFontId) => void;
  readonly setTerminalFontSize: (value: number | null) => void;
  readonly setCodeFontSize: (value: number | null) => void;
  readonly setCodeWordBreak: (value: boolean) => void;
  readonly mathRenderingEnabled: boolean;
  readonly setMathRenderingEnabled: (value: boolean) => void;
  readonly transcriptStyle: TranscriptStyle;
  readonly setTranscriptStyle: (value: TranscriptStyle) => void;
  readonly thinkingIcon: ThinkingIconStyle;
  readonly setThinkingIcon: (value: ThinkingIconStyle) => void;
}

const AppearancePreferencesContext = createContext<AppearancePreferencesContextValue | null>(null);

const presentationSizes = {
  compact: { radius: 10, rowPadding: mobileDesign.space.sm },
  balanced: { radius: 14, rowPadding: mobileDesign.space.md },
  generous: { radius: mobileDesign.radius.lg, rowPadding: 15 },
};
const durations = {
  immediate: 0,
  crisp: mobileDesign.motion.release,
  gentle: mobileDesign.motion.disclose,
};

function presentation(
  density: Density,
  motion: InterfaceMotion,
  animatePages = false,
  pageSpeed: number = PAGE_SPEED.normal,
) {
  return {
    density,
    motion,
    animatePages,
    /** How long a page change takes against its times at normal speed. */
    pageLength: PAGE_SPEED.normal / pageSpeed,
    ...presentationSizes[density],
    duration: durations[motion],
  };
}

const PresentationContext = createContext(presentation("balanced", "crisp"));

export function useMobilePresentation() {
  return use(PresentationContext);
}

function storedPreferencesOf<E>(result: AsyncResult.AsyncResult<Preferences, E>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

/**
 * Material You palettes follow the system wallpaper, which can change while the
 * app is in the background.
 */
const systemColorPalettesAtom = Atom.make((get): MaterialYouPalettes | null => {
  const initial = readSystemColorPalettes();
  if (!isSystemColorsAvailable) return initial;
  let current = initial;
  const refresh = () => {
    const next = readSystemColorPalettes();
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    current = next;
    get.setSelf(next);
  };
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  const focusSubscription = AppState.addEventListener("focus", refresh);
  get.addFinalizer(() => {
    subscription.remove();
    focusSubscription.remove();
  });
  return initial;
}).pipe(Atom.withLabel("mobile:system-color-palettes"));

function resolveThemeVariablesByAppearance(
  themeIds: MobileThemeIds,
  palettes: MaterialYouPalettes | null,
): Readonly<Record<MobileThemeAppearance, MobileThemeVariables>> {
  const resolve = (appearance: MobileThemeAppearance) => {
    const base = getMobileThemeRuntimeVariables(themeIds[appearance], appearance, Platform.OS);
    return themeIds[appearance] === "material-you" && palettes
      ? materialYouPaletteToMobileThemeVariables(palettes[appearance], appearance, base)
      : base;
  };
  return { light: resolve("light"), dark: resolve("dark") };
}

/** The appearance whose theme is on screen, read from the native scheme. */
export function resolveThemeAppearance(stored: Preferences | null): MobileThemeAppearance {
  const themeMode = normalizeMobileThemeMode(stored?.themeMode);
  if (themeMode !== "system") return themeMode;
  return Appearance.getColorScheme() === "dark" ? "dark" : "light";
}

export const hasAnthropicFonts = Constants.expoConfig?.extra?.anthropicFonts === true;

function runtimeStateFor(stored: Preferences | null): MobileThemeRuntimeState {
  return {
    baseFontSize: resolveAppearancePreferences(stored).baseFontSize,
    fontId: resolveMobileFontId(stored?.fontId, hasAnthropicFonts),
    monoFontId: resolveMobileMonoFontId(stored?.monoFontId, hasAnthropicFonts),
    themeMode: normalizeMobileThemeMode(stored?.themeMode),
    themeAppearance: resolveThemeAppearance(stored),
  };
}

const themeRuntimeStateAtom = Atom.make((get) =>
  runtimeStateFor(storedPreferencesOf(get(mobilePreferencesAtom))),
).pipe(
  Atom.withEquality(
    (left: MobileThemeRuntimeState, right: MobileThemeRuntimeState) =>
      left.baseFontSize === right.baseFontSize &&
      left.fontId === right.fontId &&
      left.monoFontId === right.monoFontId &&
      left.themeMode === right.themeMode &&
      left.themeAppearance === right.themeAppearance,
  ),
);

// Native appearance and Uniwind text variables are process-global, so the
// last applied state is too. Setters apply ahead of the preference write so the
// first frame after a change already uses it; the atom subscription then sees
// no difference.
let appliedRuntimeState: MobileThemeRuntimeState | null = null;

function applyThemeRuntime(next: MobileThemeRuntimeState) {
  for (const operation of createMobileThemeRuntimeOperations(appliedRuntimeState, next)) {
    if (operation.kind === "update-text-variables") {
      Uniwind.updateCSSVariables(operation.themeName, operation.variables);
      continue;
    }
    if (operation.kind === "set-appearance-mode") {
      Appearance.setColorScheme(
        operation.themeMode === "system" ? "unspecified" : operation.appearance,
      );
    }
  }
  appliedRuntimeState = next;
}

function currentRuntimeState() {
  return appliedRuntimeState ?? appAtomRegistry.get(themeRuntimeStateAtom);
}

/**
 * App-lifetime: applies theme preferences to the native runtime and holds the
 * system palette listeners. Holding them here instead of `keepAlive` lets the
 * fast-refresh disposer release the replaced module's AppState listeners.
 */
export function installAppearanceRuntime(): () => void {
  const unsubscribeRuntime = appAtomRegistry.subscribe(themeRuntimeStateAtom, applyThemeRuntime, {
    immediate: true,
  });
  const releasePalettes = appAtomRegistry.mount(systemColorPalettesAtom);
  return () => {
    unsubscribeRuntime();
    releasePalettes();
  };
}

export function AppearancePreferencesProvider(props: { readonly children: ReactNode }) {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const systemColorScheme = useColorScheme() === "dark" ? "dark" : "light";
  const storedPreferences = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value
    : null;
  const preferences = useMemo(
    () => resolveAppearancePreferences(storedPreferences),
    [storedPreferences],
  );
  const androidNavigationStyle = resolveAndroidNavigationStyle(
    storedPreferences?.androidNavigationStyle,
    manufacturer,
    process.env.EXPO_PUBLIC_T3_FLOATING_TABS === "1",
  );
  const themeMode = normalizeMobileThemeMode(storedPreferences?.themeMode);
  const themeAppearance = themeMode === "system" ? systemColorScheme : themeMode;
  const resolvedThemeIds = resolveMobileThemeIds(storedPreferences ?? {});
  const themeIds = useMemo<MobileThemeIds>(
    () => ({ light: resolvedThemeIds.light, dark: resolvedThemeIds.dark }),
    [resolvedThemeIds.dark, resolvedThemeIds.light],
  );
  const themeId = themeIds[themeAppearance];
  const systemColorsActive = themeId === "material-you" && isSystemColorsAvailable;
  const systemColorPalettes = useAtomValue(systemColorPalettesAtom);
  const themeVariablesByAppearance = resolveThemeVariablesByAppearance(
    themeIds,
    systemColorPalettes,
  );
  const themeVariables = themeVariablesByAppearance[themeAppearance];
  const activeThemeName = getMobileUniwindThemeName(themeId, themeAppearance);
  const { baseFontSize, codeFontSize, codeWordBreak, terminalFontSize } = preferences;
  const appearance = useMemo(
    () => resolveAppearance({ baseFontSize, codeFontSize, codeWordBreak, terminalFontSize }),
    [baseFontSize, codeFontSize, codeWordBreak, terminalFontSize],
  );
  const isReady = AsyncResult.isSuccess(preferencesResult);
  const motion = storedPreferences?.motion ?? "crisp";
  const updatePreferences = (patch: Partial<Preferences>) => {
    startTransition(() => {
      void savePreferences(patch);
    });
  };

  const updateThemePreferences = (patch: Partial<Preferences>) => {
    void savePreferences(patch);
  };

  const setThemeIdForAppearance = (appearance: MobileThemeAppearance, value: MobileThemeId) => {
    // Read at call time: a second pick before the next render must build on
    // the first one's optimistic write.
    void changeLook(() => {
      const selected = resolveMobileThemeIds(
        storedPreferencesOf(appAtomRegistry.get(mobilePreferencesAtom)) ?? {},
      );
      updateThemePreferences(
        createMobileThemeSelectionPatch(selected, themeAppearance, appearance, value),
      );
    }, motion);
  };

  const setThemeIdForBothAppearances = (value: MobileThemeId) => {
    void changeLook(() => updateThemePreferences(createMobileThemePairPatch(value)), motion);
  };

  const applyThemeMode = (value: MobileThemeMode) => {
    const current = currentRuntimeState();

    // Clear forced appearance before publishing System so useColorScheme batches the system palette into the preference commit.
    if (value === "system") {
      Appearance.setColorScheme("unspecified");
    }
    const nextAppearance =
      value === "system" ? (Appearance.getColorScheme() === "dark" ? "dark" : "light") : value;
    const next = {
      ...current,
      themeAppearance: nextAppearance,
      themeMode: value,
    };

    if (value === "system") {
      appliedRuntimeState = next;
    } else {
      applyThemeRuntime(next);
    }
    updateThemePreferences({ themeMode: value });
  };
  const setThemeMode = (value: MobileThemeMode) =>
    void changeLook(() => applyThemeMode(value), motion);

  const setAndroidNavigationStyle = (value: AndroidNavigationStyle) =>
    updatePreferences({ androidNavigationStyle: value });

  const setBaseFontSize = (value: number) => {
    void changeLook(() => {
      applyThemeRuntime({ ...currentRuntimeState(), baseFontSize: value });
      updatePreferences({ baseFontSize: value });
    }, motion);
  };

  const fontId = resolveMobileFontId(storedPreferences?.fontId, hasAnthropicFonts);
  const setFontId = (value: MobileFontId) => {
    void changeLook(() => {
      applyThemeRuntime({ ...currentRuntimeState(), fontId: value });
      updatePreferences({ fontId: value });
    }, motion);
  };

  const monoFontId = resolveMobileMonoFontId(storedPreferences?.monoFontId, hasAnthropicFonts);
  const setMonoFontId = (value: MobileMonoFontId) => {
    void changeLook(() => {
      applyThemeRuntime({ ...currentRuntimeState(), monoFontId: value });
      updatePreferences({ monoFontId: value });
    }, motion);
  };

  const setTerminalFontSize = (value: number | null) => {
    updatePreferences({ terminalFontSize: value });
  };

  const setCodeFontSize = (value: number | null) => {
    updatePreferences({ codeFontSize: value });
  };

  const setCodeWordBreak = (value: boolean) => {
    updatePreferences({ codeWordBreak: value });
  };

  const density = storedPreferences?.density ?? "balanced";
  const pageTransitions = readPageTransitions(storedPreferences?.pageTransitions);
  const reduced = useReduceMotionEnabled();
  const animatePages = pageTransitionsEnabled(isReady, reduced, motion, pageTransitions);
  const pageSpeed = readPageSpeed(storedPreferences?.pageSpeed);
  const layout = useMemo(
    () => presentation(density, motion, animatePages, pageSpeed),
    [density, motion, animatePages, pageSpeed],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native sheets and pops consult the policy before the next screen mounts
  useLayoutEffect(
    () => setNativePageMotion(animatePages, layout.pageLength),
    [animatePages, layout.pageLength],
  );
  const transcriptStyle = storedPreferences?.transcriptStyle ?? "minimal";
  const preferredMessageFont =
    storedPreferences?.messageFontId ??
    (transcriptStyle === "terminal"
      ? "code"
      : storedPreferences?.serifMessages
        ? "serif"
        : "inherit");
  const messageFontId =
    !hasAnthropicFonts && preferredMessageFont.startsWith("anthropic-")
      ? preferredMessageFont === "anthropic-mono"
        ? "code"
        : "inherit"
      : preferredMessageFont;
  const { regular: messageFontFamily, bold: messageBoldFontFamily } = messageFontFamilies(
    messageFontId,
    fontId,
    monoFontId,
  );
  const setMessageFontId = (value: MessageFont) =>
    void changeLook(() => updatePreferences({ messageFontId: value }), motion);
  const mathRenderingEnabled = storedPreferences?.mathRenderingEnabled ?? true;
  const setMathRenderingEnabled = (value: boolean) =>
    updatePreferences({ mathRenderingEnabled: value });
  const setTranscriptStyle = (value: TranscriptStyle) =>
    updatePreferences({ transcriptStyle: value });
  const thinkingIcon = storedPreferences?.thinkingIcon ?? DEFAULT_THINKING_ICON;
  const setThinkingIcon = (value: ThinkingIconStyle) => updatePreferences({ thinkingIcon: value });

  const value = useMemo(
    (): AppearancePreferencesContextValue => ({
      appearance,
      themeId,
      themeIds,
      themeMode,
      androidNavigationStyle,
      setAndroidNavigationStyle,
      themeAppearance,
      systemColorsAvailable: isSystemColorsAvailable,
      systemColorsActive,
      themeVariables,
      themeVariablesByAppearance,
      systemColorPalettes,
      isReady,
      setThemeIdForAppearance,
      setThemeIdForBothAppearances,
      setThemeMode,
      setBaseFontSize,
      fontId,
      fontFamilies: MOBILE_FONT_FAMILIES[fontId],
      setFontId,
      messageFontId,
      messageFontFamily,
      messageBoldFontFamily,
      setMessageFontId,
      density,
      motion,
      pageTransitions,
      pageSpeed,
      monoFontId,
      monoFontFamily: MOBILE_MONO_FONT_FAMILIES[monoFontId],
      setMonoFontId,
      setTerminalFontSize,
      setCodeFontSize,
      setCodeWordBreak,
      mathRenderingEnabled,
      setMathRenderingEnabled,
      transcriptStyle,
      setTranscriptStyle,
      thinkingIcon,
      setThinkingIcon,
    }),
    [
      appearance,
      themeId,
      themeIds,
      themeMode,
      androidNavigationStyle,
      setAndroidNavigationStyle,
      themeAppearance,
      systemColorsActive,
      themeVariables,
      themeVariablesByAppearance,
      systemColorPalettes,
      isReady,
      setThemeIdForAppearance,
      setThemeIdForBothAppearances,
      setThemeMode,
      setBaseFontSize,
      fontId,
      setFontId,
      messageFontId,
      messageFontFamily,
      messageBoldFontFamily,
      setMessageFontId,
      density,
      motion,
      pageTransitions,
      pageSpeed,
      monoFontId,
      setMonoFontId,
      setTerminalFontSize,
      setCodeFontSize,
      setCodeWordBreak,
      mathRenderingEnabled,
      setMathRenderingEnabled,
      transcriptStyle,
      setTranscriptStyle,
      thinkingIcon,
      setThinkingIcon,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases the native screen cover after the new appearance commits.
  useEffect(lookCommitted, [value]);

  return (
    <AppearancePreferencesContext.Provider value={value}>
      <ScopedTheme theme={activeThemeName}>
        <ScopedVariables variables={themeVariables}>
          <PresentationContext value={layout}>{props.children}</PresentationContext>
        </ScopedVariables>
      </ScopedTheme>
    </AppearancePreferencesContext.Provider>
  );
}

export function useAppearancePreferences(): AppearancePreferencesContextValue {
  const context = use(AppearancePreferencesContext);
  if (!context) {
    throw new Error("useAppearancePreferences must be used within AppearancePreferencesProvider");
  }
  return context;
}

export function useAndroidFloatingTabs() {
  const { androidNavigationStyle } = useAppearancePreferences();
  return Platform.OS === "android" && androidNavigationStyle === "one-ui";
}
