import { describe, expect, it } from "vite-plus/test";

import { parseNativeTerminalFallback } from "./toolPresentation.ts";

describe("native terminal fallback metadata", () => {
  it("parses and trims valid fallback markers", () => {
    expect(
      parseNativeTerminalFallback({
        runtime: "omp",
        providerInstanceId: " omp-main ",
        feature: " setTitle ",
      }),
    ).toEqual({
      runtime: "omp",
      providerInstanceId: "omp-main",
      feature: "setTitle",
    });
  });

  it.each([
    null,
    { runtime: "unknown", providerInstanceId: "omp-main", feature: "setTitle" },
    { runtime: "omp", providerInstanceId: "  ", feature: "setTitle" },
    { runtime: "omp", providerInstanceId: "omp\nmain", feature: "setTitle" },
    { runtime: "omp", providerInstanceId: "omp-main", feature: "" },
    { runtime: "omp", providerInstanceId: "omp-main", feature: "x".repeat(257) },
  ])("rejects malformed or unsafe fallback markers: %j", (marker) => {
    expect(parseNativeTerminalFallback(marker)).toBeUndefined();
  });
});
