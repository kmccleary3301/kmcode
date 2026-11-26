import {
  getSharedHighlighter,
  registerCustomTheme,
  type DiffsHighlighter,
  type HighlighterTypes,
  type SupportedLanguages,
} from "@pierre/diffs";
import type { ClientSettings } from "@t3tools/contracts/settings";
import {
  hashNormalizedAppearanceProfile,
  type NormalizedAppearanceProfile,
  type NormalizedAppearanceVariant,
} from "@t3tools/shared/appearance";
import vscodeHighContrast from "../../../../assets/themes-buffet/vscode-default-high-contrast.tmTheme.json";
import { setActiveAppearanceDiffTheme } from "./diffRendering";

/**
 * Always highlight with the Oniguruma WASM engine — the JS regex engine can
 * backtrack catastrophically and hang the tokenizing thread. The shared
 * highlighter is a first-caller-wins singleton, so every creation site must
 * pass this value.
 */
export const PREFERRED_HIGHLIGHTER: HighlighterTypes = "shiki-wasm";

const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();
const registeredSyntaxThemeNames = new Set<string>();
let activeSyntaxThemeName: string | null = null;
let activeSyntaxThemeKey: string | null = null;
/** Bundled palettes for themes that define no syntax token colors. */
const FALLBACK_SYNTAX_THEME_NAMES = {
  light: "github-light",
  dark: "github-dark",
} as const;

export const VS_CODE_HIGH_CONTRAST = {
  ...vscodeHighContrast,
  name: "vscode-default-high-contrast",
  type: "dark",
} as const;

const highContrastOptions = {
  theme: VS_CODE_HIGH_CONTRAST.name,
  themeType: VS_CODE_HIGH_CONTRAST.type,
} as const;

/** Pierre resolves the registration on the main thread and forwards it to its workers. */
export function codeThemeOverride(preference: ClientSettings["codeTheme"]) {
  if (preference !== VS_CODE_HIGH_CONTRAST.name) return undefined;
  if (!registeredSyntaxThemeNames.has(preference)) {
    registerCustomTheme(preference, () => Promise.resolve(VS_CODE_HIGH_CONTRAST));
    registeredSyntaxThemeNames.add(preference);
  }
  return highContrastOptions;
}

export function syntaxThemeRegistration(name: string, variant: NormalizedAppearanceVariant) {
  return {
    name,
    type: variant.appearance,
    colors: {
      "editor.background": variant.diff.background,
      "editor.foreground": variant.diff.foreground,
    },
    tokenColors: variant.syntax.tokens.map((token) => ({
      scope: [...token.scopes],
      settings: {
        foreground: token.foreground,
        ...(token.background === undefined ? {} : { background: token.background }),
        ...(token.fontStyle.length === 0 ? {} : { fontStyle: token.fontStyle.join(" ") }),
      },
    })),
  };
}
export function registerNormalizedSyntaxTheme(
  profile: NormalizedAppearanceProfile,
  variant: NormalizedAppearanceVariant,
): string {
  const profileHash = hashNormalizedAppearanceProfile(profile);
  const key = `${profileHash}:${variant.id}`;
  const hasTokenColors = variant.syntax.tokens.length > 0;
  const name = hasTokenColors
    ? `t3-appearance-${profileHash.slice(0, 16)}-${variant.id}`
    : FALLBACK_SYNTAX_THEME_NAMES[variant.appearance];
  if (activeSyntaxThemeKey === key && activeSyntaxThemeName === name) return name;
  if (hasTokenColors && !registeredSyntaxThemeNames.has(name)) {
    registerCustomTheme(name, () => Promise.resolve(syntaxThemeRegistration(name, variant)));
    registeredSyntaxThemeNames.add(name);
  }
  activeSyntaxThemeKey = key;
  activeSyntaxThemeName = name;
  highlighterPromiseCache.clear();
  setActiveAppearanceDiffTheme(name);
  return name;
}

export function clearNormalizedSyntaxTheme(): void {
  activeSyntaxThemeKey = null;
  activeSyntaxThemeName = null;
  highlighterPromiseCache.clear();
  setActiveAppearanceDiffTheme(null);
}

export function activeSyntaxTheme(fallback: string): string {
  return activeSyntaxThemeName ?? fallback;
}

export function getSyntaxHighlighterPromise(
  language: string,
  themeName = activeSyntaxTheme("pierre-dark"),
): Promise<DiffsHighlighter> {
  const cacheKey = `${themeName}:${language}`;
  const cached = highlighterPromiseCache.get(cacheKey);
  if (cached) return cached;

  const promise = getSharedHighlighter({
    themes: [themeName],
    langs: [language as SupportedLanguages],
    preferredHighlighter: PREFERRED_HIGHLIGHTER,
  }).catch((error) => {
    if (language === "text") {
      highlighterPromiseCache.delete(cacheKey);
      throw error;
    }
    return getSyntaxHighlighterPromise("text", themeName);
  });
  highlighterPromiseCache.set(cacheKey, promise);
  return promise;
}
