// @vitest-environment jsdom

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  getPinnedThreadLinks,
  pinThreadLink,
  unpinThreadLink,
  usePinnedThreadLinks,
} from "../../pinnedThreadLinks";
import { TranscriptLinkScope } from "./TranscriptLinkScope";

const { show, openExternal } = vi.hoisted(() => ({ show: vi.fn(), openExternal: vi.fn() }));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({ contextMenu: { show }, shell: { openExternal } }),
}));

it("pins a plain transcript anchor from its nested label and leaves relative links alone", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("one") };
  const url = "https://example.com/source";
  const element = document.createElement("div");
  const root = createRoot(element);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() =>
      root.render(
        <TranscriptLinkScope threadRef={thread}>
          <a href="/docs">Relative</a>
          <a href={url}>
            <span>Source</span>
          </a>
        </TranscriptLinkScope>,
      ),
    );
    const event = () => new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    expect(element.querySelector("a")?.dispatchEvent(event())).toBe(true);
    expect(show).not.toHaveBeenCalled();
    show.mockResolvedValueOnce("pin-link");
    await act(async () => {
      expect(element.querySelector("span")?.dispatchEvent(event())).toBe(false);
    });
    expect(getPinnedThreadLinks(thread)).toEqual([url]);
    expect(openExternal).not.toHaveBeenCalled();
  } finally {
    unpinThreadLink(thread, url);
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("refreshes a mounted pin list after a write in this window or a storage event from another", () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("sync") };
  const key = 't3code:pinned-thread-links:v1:["local","sync"]';
  const url = "https://example.com/shared";
  function List() {
    return <output>{usePinnedThreadLinks(thread).join(",")}</output>;
  }
  const element = document.createElement("div");
  const root = createRoot(element);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() => root.render(<List />));
    act(() => pinThreadLink(thread, url));
    expect(element.textContent).toBe(url);
    act(() => {
      window.localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    expect(element.textContent).toBe("");
  } finally {
    act(() => root.unmount());
    window.localStorage.removeItem(key);
    vi.unstubAllGlobals();
  }
});
