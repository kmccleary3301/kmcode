import type { ThemeAppearance, ThemeColors, ThemeDefinition } from "@t3tools/shared/themePalettes";

import { applyThemeColorPreview } from "../themePalette";

export interface EmbedTheme {
  readonly appearance: ThemeAppearance;
  readonly colors: ThemeColors;
  readonly syntax?: ThemeDefinition["syntax"];
  readonly css?: string;
}

/**
 * The page's theme is applied the way the theme editor shows a draft: over the stored theme, which
 * then leaves it alone.
 */
export const applyEmbedTheme = ({ appearance, colors, css, syntax }: EmbedTheme): void =>
  applyThemeColorPreview(colors, appearance, syntax, css);
