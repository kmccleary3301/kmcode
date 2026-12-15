import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  mergeLegacyAppearanceTypography,
  parseLegacyAppearanceImport,
} from "./LegacyAppearanceImport.ts";
import { kmAppearanceStateFixture } from "./__fixtures__/km-appearance-state.fixture.ts";

describe("legacy KM appearance import", () => {
  it("converts the v1 state fixture into upstream theme preferences and custom themes", () => {
    const imported = parseLegacyAppearanceImport(JSON.stringify(kmAppearanceStateFixture));

    assert.ok(imported);
    assert.equal(imported.complete, true);
    assert.equal(imported.localStorageItems["t3code:theme"], "parchment");
    assert.equal(imported.localStorageItems["t3code:theme-appearance-mode"], "light");
    assert.equal(imported.localStorageItems["t3code:km-appearance-imported:v1"], "1");
    const importedThemes = imported.localStorageItems["t3code:themes:v1"];
    assert.ok(importedThemes);
    assert.ok(importedThemes.includes('"id":"km-code"'));
    assert.ok(!importedThemes.includes('"id":"parchment"'));
    assert.equal(imported.typographyPreference?.code, "Andale Mono");
  });

  it("imports legacy fonts only where current client settings are still default", () => {
    const imported = parseLegacyAppearanceImport(JSON.stringify(kmAppearanceStateFixture));
    assert.ok(imported);

    const defaults = mergeLegacyAppearanceTypography(
      DEFAULT_CLIENT_SETTINGS,
      imported.typographyPreference,
    );
    assert.equal(defaults.settings.fontFamilyCode, "Andale Mono");
    assert.equal(defaults.changed, true);

    const existing = mergeLegacyAppearanceTypography(
      { ...DEFAULT_CLIENT_SETTINGS, fontFamilyCode: "Consolas" },
      imported.typographyPreference,
    );
    assert.equal(existing.settings.fontFamilyCode, "Consolas");
    assert.equal(existing.changed, false);
  });

  it("leaves an unrecognized storage schema untouched", () => {
    assert.equal(parseLegacyAppearanceImport(JSON.stringify({ schema: "other" })), null);
  });
});
