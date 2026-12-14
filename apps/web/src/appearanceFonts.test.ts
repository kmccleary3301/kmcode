import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { DEFAULT_SANS_FONT_STACK, resolveDefaultFamilyLabel } from "./appearanceFonts";

describe("resolveDefaultFamilyLabel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names a bundled font face before it has finished loading", () => {
    vi.stubGlobal("document", {
      fonts: [{ family: '"Inter Variable"', status: "unloaded" }],
    });

    expect(resolveDefaultFamilyLabel(DEFAULT_SANS_FONT_STACK)).toBe("Inter Variable");
  });

  it("does not name a bundled face that failed to load", () => {
    vi.stubGlobal("document", {
      fonts: [{ family: "Inter Variable", status: "error" }],
    });

    expect(resolveDefaultFamilyLabel('"Inter Variable", sans-serif')).toBeNull();
  });
});
