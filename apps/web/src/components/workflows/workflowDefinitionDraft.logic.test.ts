import { describe, expect, it } from "vite-plus/test";

import { isSaveChord, workflowDefinitionDiskChange } from "./workflowDefinitionDraft.logic";

describe("workflow definition disk changes", () => {
  it("follows a changed file while the editor is clean", () => {
    expect(
      workflowDefinitionDiskChange({ baseline: "before", edited: "before", disk: "after" }),
    ).toBe("follow");
  });

  it("warns before a disk change can replace a dirty draft", () => {
    expect(
      workflowDefinitionDiskChange({ baseline: "before", edited: "my draft", disk: "other edit" }),
    ).toBe("conflict");
  });

  it("clears a conflict when the file returns to the editor baseline", () => {
    expect(
      workflowDefinitionDiskChange({ baseline: "before", edited: "my draft", disk: "before" }),
    ).toBe("unchanged");
  });
});

describe("workflow definition save shortcut", () => {
  const chord = (overrides: Partial<Parameters<typeof isSaveChord>[0]>) => ({
    key: "s",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  });

  it("matches Cmd+S on macOS and Ctrl+S elsewhere", () => {
    expect(isSaveChord(chord({ metaKey: true }), true)).toBe(true);
    expect(isSaveChord(chord({ key: "S", metaKey: true }), true)).toBe(true);
    expect(isSaveChord(chord({ ctrlKey: true }), true)).toBe(false);
    expect(isSaveChord(chord({ ctrlKey: true }), false)).toBe(true);
    expect(isSaveChord(chord({ metaKey: true }), false)).toBe(false);
  });

  it("rejects extra modifiers and other keys", () => {
    expect(isSaveChord(chord({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isSaveChord(chord({ metaKey: true, altKey: true }), true)).toBe(false);
    expect(isSaveChord(chord({ metaKey: true, ctrlKey: true }), true)).toBe(false);
    expect(isSaveChord(chord({ key: "a", metaKey: true }), true)).toBe(false);
  });
});
