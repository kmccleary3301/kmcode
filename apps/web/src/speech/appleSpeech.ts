import { useSyncExternalStore } from "react";

const emptyLocales: readonly string[] = [];
let locales = emptyLocales;
let probe: Promise<void> | undefined;
const listeners = new Set<() => void>();

export function readAppleSpeechLocales(): readonly string[] {
  return locales;
}

export function shouldOfferAppleSpeech(
  bridgeAvailable: boolean,
  availableLocales: readonly string[],
): boolean {
  return bridgeAvailable && availableLocales.length > 0;
}

export function supportsAppleSpeechLocale(available: readonly string[], locale: string): boolean {
  const language = locale.toLowerCase().split("-")[0];
  return available.some((candidate) => candidate.toLowerCase().split("-")[0] === language);
}

export function resolveAppleSpeechLocale(
  available: readonly string[],
  preference: string,
  system: readonly string[],
): string | undefined {
  if (supportsAppleSpeechLocale(available, preference)) return preference;
  const systemMatch = system.find((locale) => supportsAppleSpeechLocale(available, locale));
  return systemMatch ?? available[0];
}

function probeLocales(): void {
  const bridge = window.desktopBridge?.appleSpeech;
  if (locales.length > 0 || probe || !bridge) return;
  probe = bridge
    .supportedLocales()
    .then((value) => {
      if (value.length === 0) return;
      locales = value;
      listeners.forEach((notify) => notify());
    })
    .catch(() => {})
    .finally(() => {
      probe = undefined;
    });
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("focus", probeLocales);
  listeners.add(listener);
  probeLocales();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("focus", probeLocales);
  };
}

/** Apple Speech runs only in the desktop app on macOS 26 or later. */
export function useAppleSpeechLocales(): readonly string[] {
  return useSyncExternalStore(subscribe, readAppleSpeechLocales, () => emptyLocales);
}
