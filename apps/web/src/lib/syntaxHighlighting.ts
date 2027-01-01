import "@t3tools/client-runtime/highlighting-extensions";
import {
  getResolvedOrResolveTheme,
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

import vscodeHighContrast from "../../../../assets/themes-buffet/vscode-default-high-contrast.tmTheme.json" with { type: "json" };

import { appearanceSyntaxPalette, parseVsCodeThemeFile } from "../vscodeThemeImport";
import {
  DIFF_THEME_NAMES,
  resolveDiffThemeName,
  setActiveAppearanceDiffTheme,
} from "./diffRendering";

const highContrastThemeName = "vscode-default-high-contrast";
export const VS_CODE_HIGH_CONTRAST: typeof vscodeHighContrast & {
  name: typeof highContrastThemeName;
  type: "dark";
} = {
  ...vscodeHighContrast,
  name: highContrastThemeName,
  type: "dark",
};
const highContrastSyntax = parseVsCodeThemeFile(vscodeHighContrast).syntax?.dark ?? {};

const highContrastOptions: { theme: string; themeType: "dark" } = {
  theme: VS_CODE_HIGH_CONTRAST.name,
  themeType: VS_CODE_HIGH_CONTRAST.type,
};
const registeredCodeThemeNames = new Set<string>();
const registeredNormalizedSyntaxThemeNames = new Set<string>();
let activeNormalizedSyntaxThemeName: string | null = null;
let activeNormalizedSyntaxThemeKey: string | null = null;
const syntaxThemeNames = [...Object.values(DIFF_THEME_NAMES), VS_CODE_HIGH_CONTRAST.name];

/**
 * Highlights' hand-written WASM lexers tokenize large files 10-40x faster than
 * Shiki and never backtrack like Shiki's JS regex engine. Only one highlighter
 * type can be active per thread, so every creation site must pass this value.
 */
export const PREFERRED_HIGHLIGHTER: HighlighterTypes = "highlights";

const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

function registerHighContrastCodeTheme(): void {
  if (registeredCodeThemeNames.has(highContrastThemeName)) return;
  registerCustomTheme(highContrastThemeName, () => Promise.resolve(VS_CODE_HIGH_CONTRAST));
  registerCustomTheme(
    highContrastThemeName,
    async () => {
      const base = await getResolvedOrResolveTheme(DIFF_THEME_NAMES.dark, "highlights");
      if (!base.zed) {
        throw new Error(`${DIFF_THEME_NAMES.dark} has no Highlights palette`);
      }
      return {
        ...base.zed,
        name: highContrastThemeName,
        style: {
          ...base.zed.style,
          "editor.background": vscodeHighContrast.colors["editor.background"],
          "editor.foreground": vscodeHighContrast.colors["editor.foreground"],
          syntax: highContrastSyntax,
        },
      };
    },
    "zed",
  );
  registeredCodeThemeNames.add(highContrastThemeName);
}

/** Register the code-only palette once; "app" keeps the appearance theme behavior unchanged. */
export function codeThemeOverride(preference: ClientSettings["codeTheme"]) {
  if (preference === highContrastThemeName) {
    registerHighContrastCodeTheme();
    return highContrastOptions;
  }
  if (preference === "dark") {
    return {
      theme: resolveDiffThemeName("dark"),
      themeType: "dark" as const,
    };
  }
  return undefined;
}

function syntaxThemeRegistration(name: string, variant: NormalizedAppearanceVariant) {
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
    : DIFF_THEME_NAMES[variant.appearance];
  if (activeNormalizedSyntaxThemeKey === key && activeNormalizedSyntaxThemeName === name) {
    return name;
  }
  if (hasTokenColors && !registeredNormalizedSyntaxThemeNames.has(name)) {
    registerCustomTheme(name, () => Promise.resolve(syntaxThemeRegistration(name, variant)));
    registerCustomTheme(
      name,
      async () => {
        const base = await getResolvedOrResolveTheme(
          DIFF_THEME_NAMES[variant.appearance],
          "highlights",
        );
        if (!base.zed) {
          throw new Error(`${DIFF_THEME_NAMES[variant.appearance]} has no Highlights palette`);
        }
        return {
          ...base.zed,
          name,
          style: {
            ...base.zed.style,
            "editor.background": variant.diff.background,
            "editor.foreground": variant.diff.foreground,
            syntax: {
              ...base.zed.style.syntax,
              ...appearanceSyntaxPalette(variant.syntax),
            },
          },
        };
      },
      "zed",
    );
    registeredNormalizedSyntaxThemeNames.add(name);
  }
  activeNormalizedSyntaxThemeKey = key;
  activeNormalizedSyntaxThemeName = name;
  highlighterPromiseCache.clear();
  setActiveAppearanceDiffTheme(name);
  return name;
}

export function clearNormalizedSyntaxTheme(): void {
  activeNormalizedSyntaxThemeKey = null;
  activeNormalizedSyntaxThemeName = null;
  highlighterPromiseCache.clear();
  setActiveAppearanceDiffTheme(null);
}

export function getSyntaxHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  registerHighContrastCodeTheme();
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = getSharedHighlighter({
    // Load the code-only option with the palettes used by app appearance themes.
    themes: syntaxThemeNames,
    langs: [language as SupportedLanguages],
    preferredHighlighter: PREFERRED_HIGHLIGHTER,
  }).catch((error) => {
    if (language === "text") {
      highlighterPromiseCache.delete(language);
      throw error;
    }
    return getSyntaxHighlighterPromise("text");
  });
  highlighterPromiseCache.set(language, promise);
  return promise;
}
