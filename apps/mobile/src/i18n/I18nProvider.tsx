import { resolveLocaleSelection } from "@t3tools/client-runtime/locales";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getNativeLocales, GTProvider, useLocale } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { mobilePreferencesAtom } from "../state/preferences";
import { FormattingLocaleContext } from "./formattingLocale";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

export function useLanguagePreference(): string {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences)
    ? (preferences.value.language ?? DEFAULT_LOCALE)
    : DEFAULT_LOCALE;
}

/** Translates the app into the saved language; "system" follows the device. Mounted once in App. */
export function I18nProvider(props: { readonly children: ReactNode }) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const waiting = AsyncResult.isInitial(preferences);
  const language = AsyncResult.isSuccess(preferences) ? preferences.value.language : undefined;
  const { catalogLocale, formattingLocale } = resolveLocaleSelection(
    language ?? DEFAULT_LOCALE,
    getNativeLocales(),
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
  if (waiting) return <View className="flex-1 bg-screen" />;
  return (
    <GTProvider locale={catalogLocale} fallback={<View className="flex-1 bg-screen" />}>
      <DisplayedLocale catalogLocale={catalogLocale} formattingLocale={formattingLocale}>
        {props.children}
      </DisplayedLocale>
    </GTProvider>
  );
}

// Keep dates in the displayed language while the next catalog loads or if it fails.
function DisplayedLocale(props: {
  readonly catalogLocale: string;
  readonly formattingLocale: string;
  readonly children: ReactNode;
}) {
  const displayedLocale = useLocale();
  const [formattingLocale, setFormattingLocale] = useState(props.formattingLocale);
  if (displayedLocale === props.catalogLocale && formattingLocale !== props.formattingLocale) {
    setFormattingLocale(props.formattingLocale);
  }
  return (
    <FormattingLocaleContext value={formattingLocale}>{props.children}</FormattingLocaleContext>
  );
}
