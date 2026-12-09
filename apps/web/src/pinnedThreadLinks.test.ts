import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage, type StateStorage } from "./lib/storage";
import {
  formatPinnedLinkDisplay,
  getPinnedThreadLinks,
  mergePinnedThreadLinks,
  normalizePinnedThreadUrl,
  pinThreadLink,
  unpinThreadLink,
} from "./pinnedThreadLinks";

const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("one") };
const storageKey = 't3code:pinned-thread-links:v1:["local","one"]';
let storage: StateStorage;

beforeEach(() => {
  storage = createMemoryStorage();
  vi.stubGlobal("window", { localStorage: storage });
});
afterEach(() => vi.unstubAllGlobals());

describe("pinned thread links", () => {
  it("canonicalizes once, preserves query and fragment, and isolates environments and threads", async () => {
    const otherEnv = { ...thread, environmentId: EnvironmentId.make("remote") };
    const otherThread = { ...thread, threadId: ThreadId.make("two") };
    const raw = "HTTPS://Example.com:443/old/../docs?a=1#intro";
    const url = "https://example.com/docs?a=1#intro";
    pinThreadLink(thread, raw);
    pinThreadLink(thread, url);
    expect(getPinnedThreadLinks(thread)).toEqual([url]);
    expect(getPinnedThreadLinks(otherEnv)).toEqual([]);
    expect(getPinnedThreadLinks(otherThread)).toEqual([]);
    pinThreadLink(otherEnv, raw);
    unpinThreadLink(thread, raw);
    // Reload the module against the same storage, as a fresh app window would.
    vi.resetModules();
    const reloaded = await import("./pinnedThreadLinks");
    expect(reloaded.getPinnedThreadLinks(thread)).toEqual([]);
    expect(reloaded.getPinnedThreadLinks(otherEnv)).toEqual([url]);
  });

  it("rejects non-web, oversized, ambiguous, and credential-bearing destinations", () => {
    for (const raw of [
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
      `https://a/${"表".repeat(300)}`,
    ]) {
      expect(normalizePinnedThreadUrl(raw)).toBeNull();
    }
    expect(normalizePinnedThreadUrl("http://localhost:3000/a")).toBe("http://localhost:3000/a");
  });

  it("validates saved data before exposing it to preview", () => {
    const urls = [null, "file:///secret", "HTTP://EXAMPLE.COM:80", "http://example.com/", {}];
    storage.setItem(storageKey, JSON.stringify(urls));
    expect(getPinnedThreadLinks(thread)).toEqual(["http://example.com/"]);
    storage.setItem(storageKey, "broken JSON");
    expect(getPinnedThreadLinks(thread)).toEqual([]);
    expect(() => pinThreadLink(thread, "https://example.com")).toThrow();
    expect(storage.getItem(storageKey)).toBe("broken JSON");
  });

  it("refuses an extra URL without evicting pins from this or any other thread", () => {
    for (let i = 0; i < 32; i++) pinThreadLink(thread, `https://example.com/${i}`);
    const pins = getPinnedThreadLinks(thread);
    expect(pins).toHaveLength(32);
    expect(() => pinThreadLink(thread, "https://example.com/extra")).toThrow(/Unpin one/);
    for (let i = 0; i < 40; i++) {
      pinThreadLink({ ...thread, threadId: ThreadId.make(`other-${i}`) }, "https://example.com");
    }
    expect(getPinnedThreadLinks(thread)).toEqual(pins);
    unpinThreadLink(thread, pins[0]!);
    pinThreadLink(thread, "https://example.com/extra");
    expect(getPinnedThreadLinks(thread)[0]).toBe("https://example.com/extra");
  });

  it("reports a quota failure and preserves the original pins", () => {
    pinThreadLink(thread, "https://example.com/original");
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("Quota exceeded");
    });
    expect(() => pinThreadLink(thread, "https://example.com/more")).toThrow(/Local storage/);
    expect(getPinnedThreadLinks(thread)).toEqual(["https://example.com/original"]);
  });

  it("merges server and local links with server entries taking precedence", () => {
    const merged = mergePinnedThreadLinks(
      [
        {
          url: "https://wandb.ai/team/qwen",
          title: "Qwen Eval Dashboard",
          source: "agent",
          pinnedAt: "2026-11-27T05:00:00.000Z",
        },
      ],
      ["HTTPS://WANDB.AI/team/qwen", "https://example.test/local-only"],
    );
    expect(merged).toEqual([
      {
        url: "https://wandb.ai/team/qwen",
        title: "Qwen Eval Dashboard",
        source: "agent",
        pinnedAt: "2026-11-27T05:00:00.000Z",
        storage: "server",
      },
      {
        url: "https://example.test/local-only",
        title: null,
        source: "local",
        pinnedAt: null,
        storage: "local",
      },
    ]);
  });

  it("formats display primary/secondary lines cleanly for titled and untitled URLs", () => {
    expect(formatPinnedLinkDisplay("https://wandb.ai/team/qwen?run=1", "Qwen Metrics")).toEqual({
      primary: "Qwen Metrics",
      secondary: "wandb.ai/team/qwen?run=1",
      host: "wandb.ai",
      hasExplicitTitle: true,
    });
    expect(formatPinnedLinkDisplay("https://example.test/docs/", null)).toEqual({
      primary: "example.test/docs",
      secondary: "example.test",
      host: "example.test",
      hasExplicitTitle: false,
    });
    expect(
      formatPinnedLinkDisplay("http://localhost:3000/app", "http://localhost:3000/app"),
    ).toEqual({
      primary: "http://localhost:3000/app",
      secondary: "localhost:3000",
      host: "localhost:3000",
      hasExplicitTitle: false,
    });
  });
});
