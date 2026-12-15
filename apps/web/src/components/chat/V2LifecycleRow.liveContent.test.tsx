import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SubagentLiveContentPreview } from "./V2LifecycleRow";

describe("SubagentLiveContentPreview", () => {
  it("renders live assistant content on the subagent card", () => {
    const markup = renderToStaticMarkup(
      <SubagentLiveContentPreview
        content={{ kind: "assistant", text: "Checking the parser branch", truncated: false }}
      />,
    );

    expect(markup).toContain('data-subagent-live-content=""');
    expect(markup).toContain("Checking the parser branch");
  });

  it("keeps tool content out of the assistant excerpt", () => {
    const markup = renderToStaticMarkup(
      <SubagentLiveContentPreview content={{ kind: "tool", text: "Read parser.ts" }} />,
    );

    expect(markup).toBe("");
  });
});
