import { codeThemeOverride } from "../lib/syntaxHighlighting";
import { useClientSettings } from "./useSettings";

export function useCodeThemeOverride() {
  const preference = useClientSettings((settings) => settings.codeTheme);
  return codeThemeOverride(preference);
}
