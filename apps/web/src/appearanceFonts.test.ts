import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { DEFAULT_SANS_FONT_STACK, resolveDefaultFamilyLabel } from "./appearanceFonts";

describe("resolveDefaultFamilyLabel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names a bundled font face before it has finished loading", () => {
    vi.stubGlobal("document", {
      fonts: [{ family: '"Inter"', status: "unloaded" }],
    });

    expect(resolveDefaultFamilyLabel(DEFAULT_SANS_FONT_STACK)).toBeNull();
    expect(resolveDefaultFamilyLabel(`Inter, ${DEFAULT_SANS_FONT_STACK}`)).toBe("Inter");
  });

  it("does not name a bundled face that failed to load", () => {
    vi.stubGlobal("document", {
      fonts: [{ family: "Inter", status: "error" }],
    });

    expect(resolveDefaultFamilyLabel('"Inter", sans-serif')).toBeNull();
  });
});
