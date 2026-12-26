import {
  pageTransitionsEnabled,
  readPageTransitions,
} from "../features/layout/workspace/page-transitions";
import { expect, it } from "vite-plus/test";
import { readTranscriptStyle } from "../lib/transcriptStyle";

it("accepts the stored Minimal+ identifier, not its localized label or an unknown style", () => {
  expect(readTranscriptStyle("minimal-plus")).toBe("minimal-plus");
  expect(readTranscriptStyle("Minimal+")).toBeUndefined();
  expect(readTranscriptStyle("future-style")).toBeUndefined();
  expect(readTranscriptStyle(["terminal"])).toBeUndefined();
  expect(readTranscriptStyle(undefined)).toBeUndefined();
});

it("defaults old and unknown choices to Smooth while honoring stronger motion settings", () => {
  expect(readPageTransitions(undefined)).toBe("smooth");
  expect(readPageTransitions("Smooth")).toBe("smooth");
  expect(readPageTransitions(["instant"])).toBe("smooth");
  expect(readPageTransitions("instant")).toBe("instant");
  expect(pageTransitionsEnabled(false, false, "crisp", "smooth")).toBe(false);
  expect(pageTransitionsEnabled(true, true, "gentle", "smooth")).toBe(false);
  expect(pageTransitionsEnabled(true, false, "immediate", "smooth")).toBe(false);
  expect(pageTransitionsEnabled(true, false, "gentle", "instant")).toBe(false);
  expect(pageTransitionsEnabled(true, false, "crisp", "smooth")).toBe(true);
});
