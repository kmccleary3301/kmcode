import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { MOBILE_THEME_IDS } from "./mobileTheme";
import { TRANSCRIPT_STYLES } from "./transcriptStyle";

export const MessageFont = Schema.Literals([
  "inherit",
  "code",
  "serif",
  "anthropic-sans",
  "anthropic-serif",
  "anthropic-mono",
]);
export type MessageFont = typeof MessageFont.Type;
export const Density = Schema.Literals(["compact", "balanced", "generous"]);
export type Density = typeof Density.Type;
export const InterfaceMotion = Schema.Literals(["immediate", "crisp", "gentle"]);
export type InterfaceMotion = typeof InterfaceMotion.Type;

const ThemeId = Schema.Literals(MOBILE_THEME_IDS);
// Only appearance fields belong here. Applying a saved look must never roll back unrelated settings.
const Look = Schema.Struct({
  themeMode: Schema.Literals(["system", "light", "dark"]),
  lightThemeId: ThemeId,
  darkThemeId: ThemeId,
  fontId: Schema.Literals(["system", "dm-sans", "anthropic-sans", "anthropic-serif"]),
  messageFontId: MessageFont,
  monoFontId: Schema.Literals(["system", "meslo", "anthropic-mono"]),
  baseFontSize: Schema.Finite,
  terminalFontSize: Schema.NullOr(Schema.Finite),
  codeFontSize: Schema.NullOr(Schema.Finite),
  codeWordBreak: Schema.Boolean,
  transcriptStyle: Schema.Literals(TRANSCRIPT_STYLES),
  density: Density,
  motion: InterfaceMotion,
});
export type Look = typeof Look.Type;
export const SavedLook = Schema.Struct({ name: Schema.NonEmptyString, look: Look });
export type SavedLook = typeof SavedLook.Type;
export const decodeSavedLook = Schema.decodeUnknownOption(SavedLook);
export const decodeLook = Schema.decodeUnknownOption(Look);
export const sameLook = (a: Look, b: Look) => Equal.equals(a, b);

export function builtInLooks(privateFonts: boolean) {
  const minimal: Look = {
    themeMode: "dark",
    lightThemeId: "t3-code",
    darkThemeId: "t3-code",
    fontId: privateFonts ? "anthropic-sans" : "system",
    messageFontId: privateFonts ? "anthropic-sans" : "inherit",
    monoFontId: privateFonts ? "anthropic-mono" : "meslo",
    baseFontSize: 16,
    terminalFontSize: null,
    codeFontSize: null,
    codeWordBreak: false,
    transcriptStyle: "minimal",
    density: "balanced",
    motion: "crisp",
  };
  return {
    parchment: {
      ...minimal,
      themeMode: "light",
      lightThemeId: "parchment",
      darkThemeId: "parchment",
      messageFontId: privateFonts ? "anthropic-serif" : "serif",
      baseFontSize: 17,
      transcriptStyle: "minimal-plus",
      density: "generous",
      motion: "gentle",
    },
    minimal,
    terminal: {
      ...minimal,
      messageFontId: privateFonts ? "anthropic-mono" : "code",
      baseFontSize: 14,
      terminalFontSize: 11,
      transcriptStyle: "terminal",
      density: "compact",
      motion: "immediate",
    },
  } satisfies Record<string, Look>;
}
