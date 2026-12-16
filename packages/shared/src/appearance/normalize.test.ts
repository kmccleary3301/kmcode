import { describe, expect, it } from "vite-plus/test";

import { normalizeAppearance } from "./normalize.ts";

describe("appearance normalization", () => {
  it("rejects non-object inputs without throwing", () => {
    const result = normalizeAppearance(null);

    expect(result.status).toBe("failure");
    if (result.status === "failure") expect(result.diagnostic.code).toBe("invalid-manifest");
  });

  it("reports unsupported numeric manifest versions", () => {
    const result = normalizeAppearance({ version: 3 });

    expect(result.status).toBe("failure");
    if (result.status === "failure") expect(result.diagnostic.code).toBe("unsupported-version");
  });
});
