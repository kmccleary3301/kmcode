import { useDiffThemeName } from "../lib/diffRendering";
import { codeThemeOverride } from "../lib/syntaxHighlighting";
import { useClientSettings } from "./useSettings";

export function useCodeThemeOverride() {
  const preference = useClientSettings((settings) => settings.codeTheme);
  const darkDiffThemeName = useDiffThemeName("dark");
  if (preference === "dark") {
    return {
      theme: darkDiffThemeName,
      themeType: "dark" as const,
    };
  }
  return codeThemeOverride(preference);
}
