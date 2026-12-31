import { describe, expect, it } from "vite-plus/test";

import { getMobileThemeVariables, themeColorToNativeColor } from "../../lib/mobileTheme";
import { apertureEmbedTheme, apertureVizThemeForMobileTheme } from "./apertureEmbedTheme";

describe("mobile Aperture theme", () => {
  it("follows the paired KM theme and sends native-safe palette colors", () => {
    const variables = getMobileThemeVariables("t3-code", "dark");
    const theme = apertureEmbedTheme({
      appearance: "dark",
      variables,
      themeId: "t3-code",
      override: undefined,
    });

    expect(apertureVizThemeForMobileTheme("t3-code", "dark")).toBe("km-code-dark");
    expect(theme.vizTheme).toBe("km-code-dark");
    expect(theme.colors?.page).toBe(themeColorToNativeColor(variables["--color-screen"]));
    expect(theme.tokens["--plot-page"]).toBe(themeColorToNativeColor(variables["--color-screen"]));
  });

  it("keeps an agent-selected Aperture theme instead of replacing it with the host palette", () => {
    const theme = apertureEmbedTheme({
      appearance: "light",
      variables: getMobileThemeVariables("t3-code", "light"),
      themeId: "t3-code",
      override: "paper",
    });

    expect(theme).toEqual({ appearance: "light", vizTheme: "paper", tokens: {} });
  });
});
