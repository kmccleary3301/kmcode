import {
  flattenThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeVariables,
} from "../../lib/mobileTheme";
import type { SegmentedControlProps } from "./SegmentedControl.types";

export function segmentedControlColors(
  colors: MobileThemeVariables,
  appearance: MobileThemeAppearance,
  variant: SegmentedControlProps<string>["variant"],
) {
  const card = variant === "card";
  const trackColor =
    card && appearance === "dark"
      ? colors["--color-screen"]
      : flattenThemeColor(
          themeColorWithAlpha(colors["--color-foreground"], 0.07),
          colors[card ? "--color-grouped-card" : "--color-screen"],
        );
  // A dark raised surface nearly equals the track, and a shadow cannot lift the selection there.
  const selectedColor = colors[appearance === "dark" ? "--color-secondary" : "--color-raised"];
  return {
    trackColor,
    selectedColor,
    selectedTextColor: themeColorWithContrast(colors["--color-foreground"], selectedColor),
    mutedColor: themeColorWithContrast(colors["--color-foreground-muted"], trackColor),
  };
}
