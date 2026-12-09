// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useSearchQueryHistoryStore } from "./searchQueryHistoryStore";

const STORAGE_KEY = "t3code:thread-search-history:v1";

describe("useSearchQueryHistoryStore", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useSearchQueryHistoryStore.getState().clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    useSearchQueryHistoryStore.getState().clear();
  });

  it("remembers, deduplicates, persists, and clears queries in localStorage", () => {
    useSearchQueryHistoryStore.getState().remember("first query");
    useSearchQueryHistoryStore.getState().remember("second query");
    useSearchQueryHistoryStore.getState().remember("first query");
    expect(useSearchQueryHistoryStore.getState().queries).toEqual(["first query", "second query"]);

    const persisted = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as {
      state?: { queries?: string[] };
    } | null;
    expect(persisted?.state?.queries).toEqual(["first query", "second query"]);

    useSearchQueryHistoryStore.getState().clear();
    expect(useSearchQueryHistoryStore.getState().queries).toEqual([]);
  });

  it("merges cross-tab localStorage updates and tolerates storage write failures", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { queries: ["other tab"] }, version: 0 }),
    );
    useSearchQueryHistoryStore.getState().remember("current tab");
    expect(useSearchQueryHistoryStore.getState().queries).toEqual(["current tab", "other tab"]);

    window.localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent("storage", { key: STORAGE_KEY, storageArea: window.localStorage }),
    );
    expect(useSearchQueryHistoryStore.getState().queries).toEqual([]);

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage is full", "QuotaExceededError");
    });
    useSearchQueryHistoryStore.getState().remember("session only");
    expect(useSearchQueryHistoryStore.getState().queries).toEqual(["session only"]);
  });
});
