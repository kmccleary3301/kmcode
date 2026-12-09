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
const added = "https://docs.example.test/metrics";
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

async function clickByText(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === text,
  );
  if (!button) throw new Error(`Button with text not found: ${text}`);
  await act(async () => button.click());
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, browserLinkTarget: "system" });
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {} });
  container = document.createElement("div");
  document.body.append(container);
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
  container.remove();
  unpinThreadLink(threadRef, first);
  unpinThreadLink(threadRef, second);
  unpinThreadLink(threadRef, added);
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
    expect(container.textContent).toContain("example.test/one");
    await click(`Unpin ${first}`);
    expect(container.textContent).not.toContain("example.test/one");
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

  it("supports inline pinning with validation, copying, and popping out externally", async () => {
    const openExternal = vi.spyOn(window, "open").mockReturnValue(null);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    await render(true);
    expect(container.textContent).toContain("No pinned links yet");

    // Open the inline pin form from the empty state.
    await clickByText("Pin link");
    const urlInput = container.querySelector<HTMLInputElement>('input[aria-label="Link URL"]');
    expect(urlInput).not.toBeNull();

    // Invalid scheme shows inline alert and refuses to pin.
    await act(async () => {
      setInputValue(urlInput!, "javascript:alert(1)");
    });
    await clickByText("Pin");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("http or https");

    // Bare domain coerces cleanly to https:// and pins the link.
    await act(async () => {
      setInputValue(urlInput!, "docs.example.test/metrics");
    });
    await clickByText("Pin");
    expect(container.textContent).toContain("docs.example.test/metrics");

    // Copy quick action copies the canonical URL.
    await click(`Copy ${added}`);
    expect(writeText).toHaveBeenCalledWith(added);

    // Pop-out quick action opens externally even when preview is available.
    await click(`Pop out ${added}`);
    expect(openExternal).toHaveBeenCalledWith(added, "_blank", "noopener,noreferrer");
  });
});
