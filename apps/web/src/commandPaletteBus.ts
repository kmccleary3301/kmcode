import type {
  EnvironmentId,
  PullRequestLinkedThreadsResult,
  ScopedThreadRef,
} from "@t3tools/contracts";

export interface CommandPaletteLinkedThreads {
  readonly environmentId: EnvironmentId;
  readonly threads: PullRequestLinkedThreadsResult["threads"];
}

export interface WorkspaceFolderPickerTarget {
  readonly thread: ScopedThreadRef;
  readonly mode: "directory" | "project-directory";
}

// Tiny event bus allowing components to programmatically open the command palette
// without owning its React state.
const COMMAND_PALETTE_OPEN_EVENT = "t3code:open-command-palette";
const COMMAND_PALETTE_RETAIN_WORKSPACE_FOLDER_EVENT = "t3code:retain-command-palette-workspace";

export interface CommandPaletteOpenDetail {
  readonly open?: "add-project" | "new-thread-in";
  readonly draftId?: import("./composerDraftStore").DraftId;
  readonly query?: string;
  readonly linkedThreads?: CommandPaletteLinkedThreads;
  readonly workspaceFolder?: WorkspaceFolderPickerTarget;
}

export function openCommandPalette(detail?: CommandPaletteOpenDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(COMMAND_PALETTE_OPEN_EVENT, detail ? { detail } : undefined),
  );
}

export function onOpenCommandPalette(
  listener: (detail: CommandPaletteOpenDetail) => void,
): () => void {
  const handler = (event: Event) => {
    listener((event as CustomEvent<CommandPaletteOpenDetail>).detail ?? {});
  };
  window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, handler);
  return () => window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, handler);
}

export function retainWorkspaceFolderCommandPalette(threadKey: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(COMMAND_PALETTE_RETAIN_WORKSPACE_FOLDER_EVENT, { detail: threadKey }),
  );
}

export function onRetainWorkspaceFolderCommandPalette(
  listener: (threadKey: string | null) => void,
): () => void {
  const handler = (event: Event) => {
    listener((event as CustomEvent<string | null>).detail ?? null);
  };
  window.addEventListener(COMMAND_PALETTE_RETAIN_WORKSPACE_FOLDER_EVENT, handler);
  return () => window.removeEventListener(COMMAND_PALETTE_RETAIN_WORKSPACE_FOLDER_EVENT, handler);
}

/** Read at event time so consumers do not subscribe to transient dialog state. */
export function isCommandPaletteOpen(): boolean {
  return (
    typeof document !== "undefined" && document.querySelector("[data-command-palette]") !== null
  );
}
