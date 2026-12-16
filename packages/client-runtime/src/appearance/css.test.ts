import { describe, expect, it } from "vite-plus/test";

import {
  AppearanceCssValidationError,
  rewriteAppearancePackageCss,
  validateAppearancePackageCss,
} from "./css.ts";

describe("appearance CSS", () => {
  it("rejects imports with a structured validation error", () => {
    expect(() =>
      validateAppearancePackageCss('@import url("https://example.com/theme.css");'),
    ).toThrow(AppearanceCssValidationError);
  });

  it("rewrites declared package assets to registered URLs", () => {
    const css = rewriteAppearancePackageCss(
      'body { background-image: url("assets/wave.png"); }',
      (path) => `/__appearance/${path}`,
      new Set(["assets/wave.png"]),
    );

    expect(css).toContain("/__appearance/assets/wave.png");
  });
});
