import { expect, it } from "vite-plus/test";
import { readTranscriptStyle } from "../lib/transcriptStyle";

it("accepts the stored Minimal+ identifier, not its localized label or an unknown style", () => {
  expect(readTranscriptStyle("minimal-plus")).toBe("minimal-plus");
  expect(readTranscriptStyle("Minimal+")).toBeUndefined();
  expect(readTranscriptStyle("future-style")).toBeUndefined();
  expect(readTranscriptStyle(["terminal"])).toBeUndefined();
  expect(readTranscriptStyle(undefined)).toBeUndefined();
});
