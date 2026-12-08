import { describe, expect, it } from "vite-plus/test";
import {
  compileResolvedKeybindingRule,
  DEFAULT_RESOLVED_KEYBINDINGS,
  extractKeybindingOverrides,
  KEYBINDINGS_DEFAULTS_DIGEST,
  mergeWithDefaultKeybindings,
} from "./keybindings.ts";

describe("extractKeybindingOverrides", () => {
  it("returns an empty override list when resolved bindings match defaults", () => {
    expect(KEYBINDINGS_DEFAULTS_DIGEST).toMatch(/^[0-9a-f]{16}$/);
    expect(extractKeybindingOverrides(DEFAULT_RESOLVED_KEYBINDINGS)).toEqual([]);
    expect(mergeWithDefaultKeybindings([])).toEqual(DEFAULT_RESOLVED_KEYBINDINGS);
  });

  it("extracts only overridden commands when re-merging preserves precedence", () => {
    const customRule = compileResolvedKeybindingRule({
      key: "mod+alt+k",
      command: "terminal.toggle",
    });
    if (customRule === null) throw new Error("Expected compiled rule");
    const resolved = mergeWithDefaultKeybindings([customRule]);
    const overrides = extractKeybindingOverrides(resolved);
    expect(overrides).toEqual([customRule]);
    expect(mergeWithDefaultKeybindings(overrides)).toEqual(resolved);
  });
});
