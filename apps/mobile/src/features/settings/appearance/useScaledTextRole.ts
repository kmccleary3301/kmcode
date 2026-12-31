import { Platform, useWindowDimensions } from "react-native";

import { resolveComposerTextRole, resolveScaledTextRole } from "../../../lib/appearancePreferences";
import { MOBILE_TYPOGRAPHY } from "../../../lib/typography";
import { useAppearancePreferences } from "./AppearancePreferencesProvider";

export interface ScaledTextRole {
  readonly fontSize: number;
  readonly lineHeight: number;
}

/** Avoid CSS-variable subscriptions so palette-only setTheme calls remain native-only. */
export function useScaledTextRole(role: keyof typeof MOBILE_TYPOGRAPHY): ScaledTextRole {
  const { appearance } = useAppearancePreferences();
  return resolveScaledTextRole(role, appearance.baseFontSize);
}

const NATIVE_FONT_WEIGHTS = { regular: "400", medium: "500", bold: "700" } as const;

/**
 * Text drawn by Compose. It never sees the CSS variables that give React Native text the chosen
 * font, so the font goes in by name.
 */
export function useNativeTextStyle(
  role: keyof typeof MOBILE_TYPOGRAPHY,
  weight: keyof typeof NATIVE_FONT_WEIGHTS = "regular",
) {
  const { fontFamilies, fontId } = useAppearancePreferences();
  return {
    ...useScaledTextRole(role),
    letterSpacing: 0,
    // Compose ignores the weight of a family passed by name, and the system font has one name.
    ...(fontId === "system"
      ? { fontWeight: NATIVE_FONT_WEIGHTS[weight] }
      : { fontFamily: fontFamilies[weight] }),
  };
}

export function useComposerTextRole(): ScaledTextRole {
  const body = useScaledTextRole("body");
  const { fontScale } = useWindowDimensions();
  return resolveComposerTextRole(body, fontScale, Platform.OS);
}
