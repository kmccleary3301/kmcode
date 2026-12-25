import { Platform } from "react-native";
import type { MessageFont } from "./appearancePresets";

export type MobileFontId = "system" | "dm-sans" | "anthropic-sans" | "anthropic-serif";
export type MobileMonoFontId = "system" | "meslo" | "anthropic-mono";

export interface MobileFontFamilies {
  readonly regular: string;
  readonly medium: string;
  readonly semibold: string;
  readonly bold: string;
}

const SYSTEM_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif";
// Android drops weights below 700 for system families, so semibold needs Roboto's named medium face.
const SYSTEM_SEMIBOLD_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif-medium";
const SYSTEM_MONO_FAMILY = Platform.OS === "ios" ? "ui-monospace" : "monospace";

const SYSTEM_SERIF_FAMILY = Platform.OS === "ios" ? "Georgia" : "serif";

export function messageSerifFamily(fontId: MobileFontId) {
  return fontId === "anthropic-sans" || fontId === "anthropic-serif"
    ? MOBILE_FONT_FAMILIES["anthropic-serif"].regular
    : SYSTEM_SERIF_FAMILY;
}

// A system family has one name for every weight, so text picks its weight with fontWeight;
// MesloLGS NF does too (app.config.ts maps its weights). Keep bundled names aligned with app.config.ts.
export const MOBILE_FONT_FAMILIES: Readonly<Record<MobileFontId, MobileFontFamilies>> = {
  system: {
    regular: SYSTEM_FAMILY,
    medium: SYSTEM_FAMILY,
    semibold: SYSTEM_SEMIBOLD_FAMILY,
    bold: SYSTEM_FAMILY,
  },
  "anthropic-sans": {
    regular: "AnthropicSans-Regular",
    medium: "AnthropicSans-Medium",
    semibold: "AnthropicSans-SemiBold",
    bold: "AnthropicSans-Bold",
  },
  "anthropic-serif": {
    regular: "AnthropicSerif-Regular",
    medium: "AnthropicSerif-Medium",
    semibold: "AnthropicSerif-SemiBold",
    bold: "AnthropicSerif-Bold",
  },
  "dm-sans": {
    regular: "DMSans-Regular",
    medium: "DMSans-Medium",
    semibold: "DMSans-Bold",
    bold: "DMSans-Bold",
  },
};

export const MOBILE_MONO_FONT_FAMILIES: Readonly<Record<MobileMonoFontId, string>> = {
  system: SYSTEM_MONO_FAMILY,
  meslo: "MesloLGS-NF-Regular",
  "anthropic-mono": "AnthropicMono-Regular",
};

export function messageFontFamilies(
  id: MessageFont,
  app: MobileFontId,
  code: MobileMonoFontId,
): Pick<MobileFontFamilies, "regular" | "bold"> {
  if (id === "inherit") return MOBILE_FONT_FAMILIES[app];
  if (id === "code" || id === "anthropic-mono") {
    const mono = id === "code" ? code : id;
    const regular = MOBILE_MONO_FONT_FAMILIES[mono];
    return { regular, bold: mono === "anthropic-mono" ? "AnthropicMono-Bold" : regular };
  }
  if (id === "serif") {
    const regular = messageSerifFamily(app);
    return regular === SYSTEM_SERIF_FAMILY
      ? { regular, bold: regular }
      : MOBILE_FONT_FAMILIES["anthropic-serif"];
  }
  return MOBILE_FONT_FAMILIES[id];
}

export const DEFAULT_MOBILE_FONT_ID: MobileFontId = Platform.OS === "ios" ? "system" : "dm-sans";
export const DEFAULT_MOBILE_MONO_FONT_ID: MobileMonoFontId = "system";

export function resolveMobileFontId(
  value: MobileFontId | undefined,
  hasAnthropic: boolean,
): MobileFontId {
  if (!hasAnthropic && (value === "anthropic-sans" || value === "anthropic-serif")) {
    return DEFAULT_MOBILE_FONT_ID;
  }
  return value ?? DEFAULT_MOBILE_FONT_ID;
}

export function resolveMobileMonoFontId(
  value: MobileMonoFontId | undefined,
  hasAnthropic: boolean,
): MobileMonoFontId {
  if (!hasAnthropic && value === "anthropic-mono") return DEFAULT_MOBILE_MONO_FONT_ID;
  return value ?? DEFAULT_MOBILE_MONO_FONT_ID;
}

export function resolveFontFamilyVariables(
  fontId: MobileFontId,
  monoFontId: MobileMonoFontId,
): Record<string, string> {
  const families = MOBILE_FONT_FAMILIES[fontId];
  return {
    "--font-sans": families.regular,
    "--font-medium": families.medium,
    "--t3-font-semibold": families.semibold,
    "--font-bold": families.bold,
    "--font-mono": MOBILE_MONO_FONT_FAMILIES[monoFontId],
  };
}
