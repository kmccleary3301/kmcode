import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { barColor } from "./UsageLimits";
import { PROVIDER_PRESENTATION } from "./usageProviders";

describe("barColor", () => {
  it("uses each usage provider's chart series color, including Antigravity", () => {
    expect(barColor(ProviderDriverKind.make("codex"))).toBe(PROVIDER_PRESENTATION.codex.color);
    expect(barColor(ProviderDriverKind.make("claudeAgent"))).toBe(
      PROVIDER_PRESENTATION.claude.color,
    );
    expect(barColor(ProviderDriverKind.make("grok"))).toBe(PROVIDER_PRESENTATION.grok.color);
    expect(barColor(ProviderDriverKind.make("cursor"))).toBe(PROVIDER_PRESENTATION.cursor.color);
    expect(barColor(ProviderDriverKind.make("opencode"))).toBe(
      PROVIDER_PRESENTATION.opencode.color,
    );
    expect(barColor(ProviderDriverKind.make("antigravity"))).toBe(
      PROVIDER_PRESENTATION.antigravity.color,
    );
    expect(barColor(ProviderDriverKind.make("unknownDriver"))).toBe("var(--foreground)");
  });
});
