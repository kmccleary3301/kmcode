import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  MAX_THREAD_PINNED_LINK_TITLE_LENGTH,
  normalizePinnedThreadLinkTitle,
  normalizePinnedThreadUrl,
  ThreadPinnedLink,
  ThreadPinnedLinkTitle,
} from "./threadPinnedLink.ts";

describe("threadPinnedLink contracts", () => {
  it("canonicalizes safe http(s) URLs and rejects unsafe or oversized inputs", () => {
    expect(normalizePinnedThreadUrl("HTTPS://Example.com:443/old/../docs?a=1#intro")).toBe(
      "https://example.com/docs?a=1#intro",
    );
    expect(normalizePinnedThreadUrl("http://localhost:8407/dashboard")).toBe(
      "http://localhost:8407/dashboard",
    );
    for (const bad of [
      null,
      {},
      "file:///etc/hosts",
      "javascript:alert(1)",
      "data:text/html,x",
      "//relative",
      "http:example.com",
      "http:///host",
      "http://a\\b",
      "http://a\nb",
      "https://user:password@example.com",
      `https://a/${"x".repeat(2048)}`,
    ]) {
      expect(normalizePinnedThreadUrl(bad)).toBeNull();
    }
  });

  it("normalizes and bounds link titles cleanly", () => {
    expect(normalizePinnedThreadLinkTitle("  Heads vs.\n  MLP\tTrend  ")).toBe(
      "Heads vs. MLP Trend",
    );
    expect(normalizePinnedThreadLinkTitle("   \n\t  ")).toBeNull();
    expect(normalizePinnedThreadLinkTitle(null)).toBeNull();
    const long = "a".repeat(MAX_THREAD_PINNED_LINK_TITLE_LENGTH + 40);
    expect(normalizePinnedThreadLinkTitle(long)).toHaveLength(MAX_THREAD_PINNED_LINK_TITLE_LENGTH);
    const astral = normalizePinnedThreadLinkTitle("😀".repeat(101));
    expect(astral).toBe("😀".repeat(100));
    expect(astral).toHaveLength(MAX_THREAD_PINNED_LINK_TITLE_LENGTH);
    expect(Schema.decodeUnknownSync(ThreadPinnedLinkTitle)(astral)).toBe(astral);
  });

  it("decodes valid ThreadPinnedLink values and rejects invalid URLs", () => {
    const decode = Schema.decodeUnknownSync(ThreadPinnedLink);
    expect(
      decode({
        url: "https://preview.example.com/experiment/",
        title: "Heads vs. MLP Trend by Depth",
        source: "agent",
        pinnedAt: "2026-11-27T13:00:00.000Z",
      }),
    ).toEqual({
      url: "https://preview.example.com/experiment/",
      title: "Heads vs. MLP Trend by Depth",
      source: "agent",
      pinnedAt: "2026-11-27T13:00:00.000Z",
    });

    expect(() =>
      decode({
        url: "javascript:alert(1)",
        source: "agent",
        pinnedAt: "2026-11-27T13:00:00.000Z",
      }),
    ).toThrow();
  });
});
