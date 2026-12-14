import { assert, describe, it } from "@effect/vitest";

import { mergeLegacyAppearanceLocalStorage } from "./LegacyAppearanceLocalStorage.ts";
import { parseLegacyAppearanceImport } from "./LegacyAppearanceImport.ts";
import { kmAppearanceStateFixture } from "./__fixtures__/km-appearance-state.fixture.ts";

const memoryStorage = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

describe("mergeLegacyAppearanceLocalStorage", () => {
  it("adds migrated themes without replacing the current theme or existing themes", () => {
    const imported = parseLegacyAppearanceImport(JSON.stringify(kmAppearanceStateFixture));
    assert.ok(imported);
    const storage = memoryStorage({
      "t3code:theme": "tokyo-night",
      "t3code:themes:v1": JSON.stringify([
        {
          id: "existing",
          label: "Existing",
          appearance: "dark",
          colors: { canvas: "#18181b", text: "#f4f4f5" },
        },
      ]),
    });

    assert.equal(mergeLegacyAppearanceLocalStorage(storage, imported.localStorageItems), true);
    assert.equal(storage.getItem("t3code:theme"), "tokyo-night");
    assert.equal(storage.getItem("t3code:km-appearance-imported:v1"), "1");
    assert.ok(storage.getItem("t3code:themes:v1")?.includes('"id":"existing"'));
    assert.ok(storage.getItem("t3code:themes:v1")?.includes('"id":"km-code"'));
  });
});
