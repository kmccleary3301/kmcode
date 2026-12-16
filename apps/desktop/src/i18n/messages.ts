import { resolveLocale } from "@t3tools/client-runtime/locales";
import { parseProductProfile, rebrandUpstreamProductText } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { initializeGT, m as resolveMessage, setLocale, type Msg } from "gt-i18n";

import * as ElectronApp from "../electron/ElectronApp.ts";

declare const __T3CODE_BUILD_PRODUCT_PROFILE__: string | undefined;

const buildProductProfile = parseProductProfile(
  typeof __T3CODE_BUILD_PRODUCT_PROFILE__ === "string"
    ? __T3CODE_BUILD_PRODUCT_PROFILE__
    : undefined,
);

/**
 * `m` resolves a `msg()` message in the active UI language at call time. Pass numbers as strings
 * so nothing reformats them (a PID of 12345 would print "12,345"). `onLocaleChange` runs its
 * listener after each switch to a different UI language. Import both from here, not from
 * gt-i18n: this module sets GT up, so English renders before a language is applied.
 */
export function m(message: string | Msg, values?: Record<string, unknown>): string;
export function m<T extends null | undefined>(message: T, values?: Record<string, unknown>): T;
export function m(
  message: string | Msg | null | undefined,
  values?: Record<string, unknown>,
): string | null | undefined {
  const text = resolveMessage(message, values);
  // KM: message source keeps upstream's name so GT's runtime hash still finds its translation.
  return typeof text === "string" ? rebrandUpstreamProductText(text, buildProductProfile) : text;
}
export { onLocaleChange } from "gt-i18n";

const DEFAULT_LOCALE = "en";

// English is the source text and loads nothing. Keep the keys in step with gt.config.json.
const CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  de: () => import("./translations/de.json", { with: { type: "json" } }),
  es: () => import("./translations/es.json", { with: { type: "json" } }),
  fr: () => import("./translations/fr.json", { with: { type: "json" } }),
  ja: () => import("./translations/ja.json", { with: { type: "json" } }),
  ko: () => import("./translations/ko.json", { with: { type: "json" } }),
  pl: () => import("./translations/pl.json", { with: { type: "json" } }),
  "pt-BR": () => import("./translations/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("./translations/ru.json", { with: { type: "json" } }),
  sv: () => import("./translations/sv.json", { with: { type: "json" } }),
  zh: () => import("./translations/zh.json", { with: { type: "json" } }),
};
const SUPPORTED_LOCALES = [DEFAULT_LOCALE, ...Object.keys(CATALOGS)];

// Sets GT up before it returns its promise, which only waits for the starting locale's catalog.
void initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: SUPPORTED_LOCALES,
  loadTranslations: async (locale) => (await CATALOGS[locale]!()).default,
});

/** Activates the saved `language` client setting; "system" follows the OS language order. */
export const applyLanguage = Effect.fn("desktop.i18n.applyLanguage")(function* (language: string) {
  const electronApp = yield* ElectronApp.ElectronApp;
  const locale = resolveLocale(
    language,
    yield* electronApp.preferredSystemLanguages,
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
  // GT keeps the latest of two overlapping switches and only notifies listeners of a change.
  yield* Effect.promise(() => setLocale(locale));
});
