import { EnvironmentId, type ProjectEntry } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { dismissContextMenu } from "~/contextMenuFallback";
import { render } from "../../../test/render";
import FileBrowserPanel from "./FileBrowserPanel";

const entries: readonly ProjectEntry[] = [
  { path: "src", kind: "directory" },
  { path: "README.md", kind: "file" },
  { path: "notes.txt", kind: "file" },
];
const directory: {
  entries: readonly ProjectEntry[];
  load: () => Promise<void>;
  refresh: () => void;
  revalidate: (directoryPath: string) => void;
  ready: boolean;
  error: null;
  isPending: boolean;
  loadingDirectories: ReadonlySet<string>;
} = {
  entries,
  load: () => Promise.resolve(),
  refresh: () => {},
  revalidate: () => {},
  ready: true,
  error: null,
  isPending: false,
  loadingDirectories: new Set(),
};
const pathSearch = {
  entries: [],
  isPending: false,
  error: null,
  truncated: false,
  refresh: () => {},
};

vi.mock("./useDirectoryEntries", () => ({ useDirectoryEntries: () => directory }));
vi.mock("~/state/queries", () => ({ useProjectPathSearch: () => pathSearch }));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
const downloadFile = vi.fn();
vi.mock("./useFileDownload", () => ({ useFileDownload: () => downloadFile }));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({
  useWorkspaceMutationRefresh: () => {},
}));

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

async function openRowMenu(path: string) {
  await vi.waitFor(() => expect(findTreeRow(path)).not.toBeNull());
  findTreeRow(path)!.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 2,
    }),
  );
}

describe("FileBrowserPanel file actions", () => {
  it("copies absolute paths while keeping Copy mention available", async () => {
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />,
    );
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };
    using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

    await openRowMenu("src/");
    await userEvent.click(page.getByRole("menuitem", { name: "Copy path", exact: true }));
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("/repo/src"));

    await openRowMenu("README.md");
    await userEvent.click(page.getByRole("menuitem", { name: "Copy path", exact: true }));
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("/repo/README.md"));

    await openRowMenu("README.md");
    await userEvent.click(page.getByRole("menuitem", { name: "Copy mention", exact: true }));
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("[README.md](README.md)"));
  });

  it("offers Open preview only for markdown files and opens the selected file", async () => {
    const onOpenFilePreview = vi.fn();
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        onOpenFilePreview={onOpenFilePreview}
        workspaceMutationId={null}
      />,
    );
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };
    const action = page.getByRole("menuitem", { name: "Open preview", exact: true });

    await openRowMenu("src/");
    await expect.element(action).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await openRowMenu("notes.txt");
    await expect.element(action).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await openRowMenu("README.md");
    await userEvent.click(action);
    expect(onOpenFilePreview).toHaveBeenCalledWith("README.md");
  });
});
