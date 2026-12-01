import { describe, expect, it } from "vite-plus/test";

import {
  resolveAppleSpeechLocale,
  shouldOfferAppleSpeech,
  supportsAppleSpeechLocale,
} from "./appleSpeech.ts";

describe("Apple Speech locales", () => {
  it("offers dictation only when the desktop bridge reports supported locales", () => {
    expect(shouldOfferAppleSpeech(false, ["en-US"])).toBe(false);
    expect(shouldOfferAppleSpeech(true, [])).toBe(false);
    expect(shouldOfferAppleSpeech(true, ["en-US"])).toBe(true);
  });

  it("matches supported locales by language regardless of region or casing", () => {
    expect(supportsAppleSpeechLocale(["en-US"], "EN-gb")).toBe(true);
    expect(supportsAppleSpeechLocale(["fr-FR"], "de-DE")).toBe(false);
  });

  it("prefers the system locale, then a supported system language, then the first available locale", () => {
    const available = ["en-US", "fr-FR"];

    expect(resolveAppleSpeechLocale(available, "en-US", ["fr-FR"])).toBe("en-US");
    expect(resolveAppleSpeechLocale(available, "ja-JP", ["zh-CN", "fr-CA"])).toBe("fr-CA");
    expect(resolveAppleSpeechLocale(available, "ja-JP", ["zh-CN"])).toBe("en-US");
  });
});
