// @vitest-environment jsdom

import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { OpenPreviewMutation } from "~/browser/openFileInPreview";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { pinThreadLink, unpinThreadLink } from "~/pinnedThreadLinks";
import { resetPreviewStateForTests } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { ThreadLinksPanel } from "./ThreadLinksPanel";

const threadRef = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("thread-1"),
};
const first = "https://example.test/one";
const second = "https://example.test/two";
const openPreview = vi.fn<OpenPreviewMutation>();
let root: Root;
let container: HTMLDivElement;

function panel() {
  return selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
}

async function render(browserAvailable = true) {
  await act(() =>
    root.render(
      <ThreadLinksPanel
        threadRef={threadRef}
        browserAvailable={browserAvailable}
        openPreview={openPreview}
      />,
    ),
  );
}

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.getAttribute("aria-label") === label,
  );
  if (!button) throw new Error(`Button not found: ${label}`);
  await act(async () => button.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, browserLinkTarget: "system" });
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {} });
  container = document.createElement("div");
  root = createRoot(container);
  openPreview.mockReset().mockImplementation(async ({ input }) =>
    AsyncResult.success({
      threadId: input.threadId,
      tabId: input.url === first ? "one" : "two",
      navStatus: { _tag: "Loading" as const, url: input.url ?? "", title: "" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-06-11T23:00:00.000Z",
    }),
  );
});

afterEach(async () => {
  await act(() => root.unmount());
  unpinThreadLink(threadRef, first);
  unpinThreadLink(threadRef, second);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("thread Links panel", () => {
  it("opens only on click, keeps files and other URLs, and reuses an existing tab", async () => {
    const store = useRightPanelStore.getState();
    store.openFile(threadRef, "source.ts");
    store.open(threadRef, "links");
    pinThreadLink(threadRef, first);
    pinThreadLink(threadRef, second);
    await render();
    expect(openPreview).not.toHaveBeenCalled();

    await click(`Open in panel: ${first}`);
    await click(`Open in panel: ${second}`);
    await click(`Open in panel: ${first}`);
    expect(openPreview).toHaveBeenCalledTimes(2);
    expect(panel().activeSurfaceId).toBe("browser:one");
    expect(panel().surfaces.map((tab) => tab.id)).toEqual([
      "file:source.ts",
      "links",
      "browser:one",
      "browser:two",
    ]);

    store.closeSurface(threadRef, "browser:one");
    store.closeSurface(threadRef, "links");
    await act(() => root.render(null));
    store.open(threadRef, "links");
    await render();
    expect(container.textContent).toContain(first);
    await click(`Unpin ${first}`);
    expect(container.textContent).not.toContain(first);
    await click(`Unpin ${second}`);
    expect(container.textContent).toContain("No pinned links yet");
    expect(panel().surfaces.map((tab) => tab.id)).toContain("browser:two");
  });

  it.each([true, false])(
    "offers an explicit external fallback (preview available: %s)",
    async (available) => {
      const openExternal = vi.spyOn(window, "open").mockReturnValue(null);
      pinThreadLink(threadRef, first);
      openPreview.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("unavailable"))));
      await render(available);
      if (available) await click(`Open in panel: ${first}`);
      expect(openPreview).toHaveBeenCalledTimes(available ? 1 : 0);
      expect(openExternal).not.toHaveBeenCalled();
      await click(`Open in external browser: ${first}`);
      expect(openExternal).toHaveBeenCalledWith(first, "_blank", "noopener,noreferrer");
      expect(panel().surfaces).toEqual([]);
    },
  );
});
