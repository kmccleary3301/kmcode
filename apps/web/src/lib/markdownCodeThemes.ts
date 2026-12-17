import { getResolvedOrResolveTheme, type DiffsTheme } from "@pierre/diffs";
import type { CodeHighlightTheme } from "@stream-mdx/core";
import type { ThemeSyntax } from "@t3tools/shared/themePalettes";
import { useSyncExternalStore } from "react";

import {
  getAppliedThemeSyntax,
  subscribeToThemeSyntax,
  type ThemeAppearance,
} from "../themePalette";
import { DIFF_THEME_NAMES, fnv1a32 } from "./diffRendering";
import { READABLE_LIGHT_THEME_NAME, readableOnLightCode } from "./readableSyntaxTheme";

type TextmateTheme = NonNullable<DiffsTheme["textmate"]>;
type TextmateRule = TextmateTheme["settings"][number];

const SYNTAX_CAPTURE_SCOPES: Readonly<Record<string, ReadonlyArray<string>>> = {
  comment: ["comment"],
  string: ["string"],
  "string.escape": ["constant.character.escape"],
  "string.regex": ["string.regexp"],
  number: ["constant.numeric"],
  boolean: ["constant.language.boolean", "constant.language"],
  constant: ["variable.other.constant", "constant"],
  keyword: ["keyword.control", "keyword", "storage"],
  "keyword.declaration": ["storage.type", "storage"],
  "keyword.import": ["keyword.control.import"],
  operator: ["keyword.operator"],
  function: ["entity.name.function", "support.function"],
  type: ["entity.name.type", "entity.name.class", "support.type"],
  variable: ["variable.other.readwrite", "variable"],
  "variable.parameter": ["variable.parameter"],
  "variable.special": ["variable.language"],
  property: ["variable.other.property", "support.type.property-name"],
  punctuation: ["punctuation"],
  tag: ["entity.name.tag"],
  attribute: ["entity.other.attribute-name"],
  namespace: ["entity.name.namespace"],
  title: ["markup.heading"],
  emphasis: ["markup.italic"],
  "emphasis.strong": ["markup.bold"],
  link_uri: ["markup.underline.link"],
  "text.literal": ["markup.inline.raw"],
  "diff.plus": ["markup.inserted"],
  "diff.minus": ["markup.deleted"],
};

const FALLBACK_CODE_THEMES = {
  light: "github-light",
  dark: "github-dark",
} satisfies Record<ThemeAppearance, CodeHighlightTheme>;

const resolvedMarkdownCodeThemes = new Map<string, TextmateTheme>();
const pendingMarkdownCodeThemes = new Map<string, Promise<void>>();
const markdownCodeThemeListeners = new Set<() => void>();

function notifyMarkdownCodeThemeListeners(): void {
  for (const listener of markdownCodeThemeListeners) listener();
}

function subscribeToMarkdownCodeThemes(listener: () => void): () => void {
  markdownCodeThemeListeners.add(listener);
  const unsubscribeThemeSyntax = subscribeToThemeSyntax(listener);
  return () => {
    markdownCodeThemeListeners.delete(listener);
    unsubscribeThemeSyntax();
  };
}

function syntaxThemeName(appearance: ThemeAppearance, syntax: ThemeSyntax): string {
  return `t3-syntax-${appearance}-${fnv1a32(JSON.stringify(syntax)).toString(36)}`;
}

function readableRule(rule: TextmateRule): TextmateRule {
  const foreground = rule.settings.foreground;
  return typeof foreground === "string"
    ? { ...rule, settings: { ...rule.settings, foreground: readableOnLightCode(foreground) } }
    : rule;
}

function syntaxFontStyle(style: ThemeSyntax[string]): string | undefined {
  if (style === undefined) return undefined;
  const fontStyles: string[] = [];
  if (style.font_style === "italic") fontStyles.push("italic");
  if (style.font_weight === 700) fontStyles.push("bold");
  if (fontStyles.length > 0) return fontStyles.join(" ");
  return style.font_style === "normal" || style.font_weight === 400 ? "" : undefined;
}

function syntaxRules(syntax: ThemeSyntax): TextmateRule[] {
  return Object.entries(syntax).flatMap(([capture, style]): TextmateRule[] => {
    const scopes = SYNTAX_CAPTURE_SCOPES[capture];
    if (scopes === undefined) return [];
    const fontStyle = syntaxFontStyle(style);
    if (style.color === undefined && fontStyle === undefined) return [];
    return [
      {
        scope: [...scopes],
        settings: {
          ...(style.color === undefined ? {} : { foreground: style.color }),
          ...(fontStyle === undefined ? {} : { fontStyle }),
        },
      },
    ];
  });
}

function withSyntaxForeground(theme: TextmateTheme, foreground: string): TextmateTheme {
  const settings = theme.settings.map((rule, index) =>
    index === 0 && rule.scope === undefined
      ? { ...rule, settings: { ...rule.settings, foreground } }
      : rule,
  );
  return {
    ...theme,
    fg: foreground,
    colors: { ...theme.colors, foreground, "editor.foreground": foreground },
    settings,
  };
}

export function convertMarkdownCodeTheme(
  name: string,
  appearance: ThemeAppearance,
  base: TextmateTheme,
  syntax?: ThemeSyntax,
): TextmateTheme {
  if (name === READABLE_LIGHT_THEME_NAME) {
    return {
      ...base,
      name: READABLE_LIGHT_THEME_NAME,
      settings: base.settings.map(readableRule),
      ...(base.tokenColors === undefined
        ? {}
        : { tokenColors: base.tokenColors.map(readableRule) }),
    };
  }
  if (name.startsWith("t3-syntax-") && syntax !== undefined) {
    const foreground = syntax.foreground?.color;
    const themedBase = foreground === undefined ? base : withSyntaxForeground(base, foreground);
    return {
      ...themedBase,
      name: syntaxThemeName(appearance, syntax),
      settings: [...themedBase.settings, ...syntaxRules(syntax)],
    };
  }
  return base.name === name ? base : { ...base, name };
}

export async function resolveMarkdownCodeTheme(
  name: string,
  appearance: ThemeAppearance,
  syntax?: ThemeSyntax,
): Promise<TextmateTheme> {
  // Diffs can use one active palette for both modes. StreamMDX validates both slots at INIT.
  if (name.startsWith("t3-appearance-")) {
    const active = await getResolvedOrResolveTheme(name, "shiki-js");
    if (active.textmate?.type === appearance) return active.textmate;
  }
  const baseName = appearance === "light" ? "pierre-light" : "pierre-dark";
  const theme = await getResolvedOrResolveTheme(baseName, "shiki-js");
  if (!theme.textmate) throw new Error(`${baseName} has no TextMate registration`);
  const slotName =
    name === baseName || (name.startsWith("t3-syntax-") && syntax !== undefined)
      ? name
      : DIFF_THEME_NAMES[appearance];
  return convertMarkdownCodeTheme(slotName, appearance, theme.textmate, syntax);
}

function markdownThemeCacheKey(
  name: string,
  appearance: ThemeAppearance,
  syntax: ThemeSyntax | undefined,
): string | undefined {
  if (
    name === READABLE_LIGHT_THEME_NAME ||
    name === "pierre-light" ||
    name === "pierre-dark" ||
    name.startsWith("t3-appearance-")
  ) {
    return `${appearance}:${name}`;
  }
  if (name.startsWith("t3-syntax-") && syntax !== undefined) {
    return syntaxThemeName(appearance, syntax);
  }
  return undefined;
}

function getMarkdownCodeTheme(
  name: string,
  appearance: ThemeAppearance,
  syntax: ThemeSyntax | undefined,
): CodeHighlightTheme {
  const key = markdownThemeCacheKey(name, appearance, syntax);
  if (key === undefined) return FALLBACK_CODE_THEMES[appearance];
  const resolved = resolvedMarkdownCodeThemes.get(key);
  if (resolved !== undefined) return resolved;
  if (!pendingMarkdownCodeThemes.has(key)) {
    const pending = resolveMarkdownCodeTheme(name, appearance, syntax)
      .then((theme) => {
        resolvedMarkdownCodeThemes.set(key, theme);
        notifyMarkdownCodeThemeListeners();
      })
      .catch((cause: unknown) => {
        console.error(`Could not load the ${name} markdown code theme.`, cause);
      })
      .finally(() => pendingMarkdownCodeThemes.delete(key));
    pendingMarkdownCodeThemes.set(key, pending);
  }
  return FALLBACK_CODE_THEMES[appearance];
}

function useMarkdownCodeTheme(name: string, appearance: ThemeAppearance) {
  return useSyncExternalStore(
    subscribeToMarkdownCodeThemes,
    () =>
      getMarkdownCodeTheme(
        name || DIFF_THEME_NAMES[appearance],
        appearance,
        getAppliedThemeSyntax(appearance),
      ),
    () => FALLBACK_CODE_THEMES[appearance],
  );
}

export function useMarkdownCodeThemes(
  lightName: string,
  darkName: string,
): Readonly<{ light: CodeHighlightTheme; dark: CodeHighlightTheme }> {
  const light = useMarkdownCodeTheme(lightName, "light");
  const dark = useMarkdownCodeTheme(darkName, "dark");
  return { light, dark };
}
