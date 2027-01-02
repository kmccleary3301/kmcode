import { describe, expect, it } from "vite-plus/test";

import { toolOutputText } from "./ompPaneModel";

const picture = { type: "image", mimeType: "image/png", sizeBytes: 80056 };

describe("toolOutputText", () => {
  it("never prints a picture as JSON", () => {
    expect(toolOutputText({ content: [picture] })).toBeNull();
    expect(toolOutputText([{ type: "text", text: "Saved a.png" }, picture])).toBe("Saved a.png");
  });
});
