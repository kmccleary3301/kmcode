import { codeThemeOverride } from "../lib/syntaxHighlighting";
import { useClientSettings } from "./useSettings";

/** No override lets the viewer keep its current app or imported appearance theme. */
export function useCodeThemeOverride() {
  const preference = useClientSettings((settings) => settings.codeTheme);
  return codeThemeOverride(preference);
}
