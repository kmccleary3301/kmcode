import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, stubGlobal, type Screen } from "../../test/render";
import "../index.css";

import { getPinnedThreadLinks, unpinThreadLink } from "../pinnedThreadLinks";
import { dismissContextMenu } from "../contextMenuFallback";
import { useRightPanelStore } from "../rightPanelStore";
import { TranscriptLinkScope } from "./chat/TranscriptLinkScope";
import ChatMarkdown from "./ChatMarkdownStream";

const threadRef = {
  environmentId: EnvironmentId.make("markdown-permissions"),
  threadId: ThreadId.make("markdown-permissions-thread"),
};
const reviewUrl = "https://github.com/example/repo/pull/42";

async function renderMarkdown(element: ReactNode) {
  const registry = AtomRegistry.make();
  const worker = stubGlobal("Worker", undefined);
  try {
    const screen = await render(
      <RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>,
    );
    return {
      ...screen,
      async [Symbol.asyncDispose]() {
        try {
          await screen[Symbol.asyncDispose]();
        } finally {
          registry.dispose();
          worker[Symbol.dispose]();
        }
      },
    };
  } catch (error) {
    registry.dispose();
    worker[Symbol.dispose]();
    throw error;
  }
}

async function waitForMarkdown(screen: Screen, expectedText: string) {
  await vi.waitFor(() => {
    if (screen.container.querySelector("[data-markdown-error]")) {
      throw new Error("ChatMarkdown compilation failed");
    }
    expect(screen.container.querySelector("[data-markdown-pending]")).toBeNull();
    expect(screen.container.querySelector('[data-t3-part="markdown"]')?.textContent).toContain(
      expectedText,
    );
  });
}

function markdownLink(screen: Screen): HTMLAnchorElement {
  const anchor = screen.container.querySelector<HTMLAnchorElement>("a[href]");
  if (anchor === null) throw new Error("Markdown link not rendered");
  return anchor;
}

async function openContextMenu(screen: Screen) {
  await act(() => {
    markdownLink(screen).dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
}

function dismissContextMenuOnDispose() {
  return {
    [Symbol.dispose]() {
      dismissContextMenu(false);
    },
  };
}

it("keeps file preview and copying available without host-operation access", async () => {
  using _dismissMenu = dismissContextMenuOnDispose();
  using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await using screen = await renderMarkdown(
    <ChatMarkdown cwd={undefined} text="[Readme](/work/docs/readme.md)" threadRef={threadRef} />,
  );
  await waitForMarkdown(screen, "Readme");

  await userEvent.click(markdownLink(screen));
  expect(openFile).toHaveBeenCalledWith(threadRef, "/work/docs/readme.md", undefined);

  await openContextMenu(screen);
  await page.getByRole("menuitem", { name: "Copy full path" }).click();
  await vi.waitFor(() => expect(copy).toHaveBeenCalledWith("/work/docs/readme.md"));
});

it("persists a local pinned link in the real transcript scope", async () => {
  unpinThreadLink(threadRef, reviewUrl);
  using _cleanup = {
    [Symbol.dispose]() {
      unpinThreadLink(threadRef, reviewUrl);
    },
  };
  using _dismissMenu = dismissContextMenuOnDispose();
  await using screen = await renderMarkdown(
    <TranscriptLinkScope threadRef={threadRef}>
      <ChatMarkdown cwd={undefined} text={`[Review](${reviewUrl})`} threadRef={threadRef} />
    </TranscriptLinkScope>,
  );
  await waitForMarkdown(screen, "Review");

  await openContextMenu(screen);
  await page.getByRole("menuitem", { name: "Pin to thread links" }).click();
  await vi.waitFor(() => expect(getPinnedThreadLinks(threadRef)).toContain(reviewUrl));
});
