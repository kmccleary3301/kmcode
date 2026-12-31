import {
  flattenThemeColor,
  isDarkThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeVariables,
} from "../../../lib/mobileTheme";

// A dark page swallows the native shadow, so the fill alone has to lift the pill off the page
// and off the cards it floats over.
function floatingContainerColor(colors: MobileThemeVariables) {
  const screen = colors["--color-screen"];
  const fill = flattenThemeColor(colors["--color-raised"], screen);
  if (!isDarkThemeColor(screen)) return fill;
  return themeColorWithContrast(
    fill,
    [screen, flattenThemeColor(colors["--color-grouped-card"], screen)],
    1.25,
  );
}

export function androidWorkspaceNavigationColors(
  colors: MobileThemeVariables,
  rail: boolean,
  floating = false,
) {
  const screen = colors["--color-screen"];
  const header = flattenThemeColor(colors["--color-header"], screen);
  const containerColor = rail
    ? header
    : floating
      ? floatingContainerColor(colors)
      : flattenThemeColor(themeColorWithAlpha(colors["--color-header-foreground"], 0.05), header);
  // The floating bar marks its tab with a quiet fill; the icon's own tone says the rest.
  // On a dark bar the fill has to be the lighter of the two, or the tab reads as a hole.
  const indicatorColor = floating
    ? isDarkThemeColor(screen)
      ? themeColorWithContrast(containerColor, containerColor, 1.25)
      : themeColorWithContrast(
          flattenThemeColor(colors["--color-subtle"], containerColor),
          containerColor,
          1.15,
        )
    : themeColorWithContrast(
        flattenThemeColor(colors["--color-secondary"], containerColor),
        containerColor,
        1.5,
      );
  return {
    containerColor,
    indicatorColor,
    selectedColor: themeColorWithContrast(
      flattenThemeColor(
        colors[floating ? "--color-foreground" : "--color-secondary-foreground"],
        indicatorColor,
      ),
      [indicatorColor, containerColor],
    ),
    unselectedColor: floating
      ? themeColorWithContrast(
          flattenThemeColor(colors["--color-foreground-muted"], containerColor),
          containerColor,
        )
      : flattenThemeColor(colors["--color-header-foreground"], containerColor),
  };
}
