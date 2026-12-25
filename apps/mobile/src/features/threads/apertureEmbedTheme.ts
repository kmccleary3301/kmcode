import {
  APERTURE_EMBED_THEME_COLOR_ROLES,
  type ApertureEmbedTheme,
  type ApertureEmbedThemeColorRole,
} from "@t3tools/shared/apertureEmbed";

import {
  themeColorToNativeColor,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeVariables,
} from "../../lib/mobileTheme";

const PAIRED_THEME_IDS: Readonly<Record<string, string>> = {
  "t3-code": "km-code",
  "t3-chat": "km-code",
  grove: "grove",
  ocean: "ocean",
  ember: "ember",
  iris: "iris",
};

const COLOR_ROLE_VARIABLES: Readonly<
  Record<ApertureEmbedThemeColorRole, keyof MobileThemeVariables>
> = {
  page: "--color-screen",
  card: "--color-card",
  inset: "--color-thread-canvas",
  raised: "--color-card-alt",
  border: "--color-border",
  borderStrong: "--color-input-border",
  text: "--color-foreground",
  textSecondary: "--color-foreground-secondary",
  textMuted: "--color-foreground-muted",
  textFaint: "--color-foreground-muted",
  accent: "--color-primary",
  warning: "--color-warning",
  danger: "--color-danger",
};

const MOBILE_FONT_STACK = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MOBILE_MONO_STACK = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

export function apertureVizThemeForMobileTheme(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
): string {
  const pairedId = PAIRED_THEME_IDS[themeId];
  if (pairedId !== undefined) return appearance === "dark" ? `${pairedId}-dark` : pairedId;
  return "";
}

export function apertureEmbedTheme(input: {
  readonly appearance: MobileThemeAppearance;
  readonly variables: MobileThemeVariables;
  readonly themeId: MobileThemeId;
  readonly override: string | undefined;
}): ApertureEmbedTheme {
  const { appearance, variables, themeId, override } = input;
  if (override !== undefined) return { appearance, vizTheme: override, tokens: {} };

  const colors: Partial<Record<ApertureEmbedThemeColorRole, string>> = {};
  for (const role of APERTURE_EMBED_THEME_COLOR_ROLES) {
    colors[role] = themeColorToNativeColor(variables[COLOR_ROLE_VARIABLES[role]]);
  }
  return {
    appearance,
    vizTheme: apertureVizThemeForMobileTheme(themeId, appearance),
    colors,
    tokens: {
      "--plot-page": themeColorToNativeColor(variables["--color-screen"]),
      "--plot-font-ui": MOBILE_FONT_STACK,
      "--plot-font-mono": MOBILE_MONO_STACK,
    },
  };
}
