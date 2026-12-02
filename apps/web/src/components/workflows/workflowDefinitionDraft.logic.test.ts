import { describe, expect, it } from "vite-plus/test";

import { workflowDefinitionDiskChange } from "./workflowDefinitionDraft.logic";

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
