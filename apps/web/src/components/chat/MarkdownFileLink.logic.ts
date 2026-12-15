import type { EnvironmentId } from "@t3tools/contracts";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";

import type { MarkdownFileLinkMeta } from "../../markdown-links";
import type { RemoteOpenMode } from "../../remoteOpen";

export function canUseMarkdownFileShellActions(
  environmentId: EnvironmentId | null,
  remoteOpenMode: RemoteOpenMode,
  isRemoteOpenResolved: boolean,
): boolean {
  return environmentId !== null && isRemoteOpenResolved && remoteOpenMode === "local-exec";
}

export function canUseMarkdownFileHostActions(
  canOperateHost: boolean,
  environmentId: EnvironmentId | null,
  remoteOpenMode: RemoteOpenMode,
  isRemoteOpenResolved: boolean,
): boolean {
  return (
    canOperateHost &&
    canUseMarkdownFileShellActions(environmentId, remoteOpenMode, isRemoteOpenResolved)
  );
}

export type MarkdownFileContextMenuAction =
  | "preview-media"
  | "open"
  | "open-in-browser"
  | "reveal"
  | "download"
  | "copy-relative"
  | "copy-full";

export function markdownFileContextMenuActions(input: {
  readonly canOpenMedia: boolean;
  readonly canOpen: boolean;
  readonly canOpenInBrowser: boolean;
  readonly canReveal: boolean;
  readonly canDownload: boolean;
}): ReadonlyArray<MarkdownFileContextMenuAction> {
  const actions: MarkdownFileContextMenuAction[] = [];
  if (input.canOpenMedia) actions.push("preview-media");
  if (input.canOpen) actions.push("open");
  if (input.canOpenInBrowser) actions.push("open-in-browser");
  if (input.canReveal) actions.push("reveal");
  if (input.canDownload) actions.push("download");
  actions.push("copy-relative", "copy-full");
  return actions;
}

export function hasMarkdownFilePrimaryAction(input: {
  canOpenInEditor: boolean;
  canOpenInBrowser: boolean;
  canOpenInPanel: boolean;
  canOpenMedia?: boolean;
}): boolean {
  return (
    input.canOpenInEditor ||
    input.canOpenInBrowser ||
    input.canOpenInPanel ||
    input.canOpenMedia === true
  );
}

export function markdownFileCopyMenuItems({
  targetPath,
  workspaceRelativePath,
}: Pick<MarkdownFileLinkMeta, "targetPath" | "workspaceRelativePath">) {
  const items = [
    {
      id: "copy-full",
      label: m(msg("Copy full path")),
      value: targetPath,
      title: m(msg("Full path")),
    },
  ];
  if (workspaceRelativePath !== null) {
    const position = targetPath.slice(splitFilePathPosition(targetPath).path.length);
    items.unshift({
      id: "copy-relative",
      label: m(msg("Copy relative path")),
      value: `${workspaceRelativePath}${position}`,
      title: m(msg("Relative path")),
    });
  }
  return items;
}

export function shouldUseMarkdownFileBrowserPrimaryAction(input: {
  canOpenInEditor: boolean;
  canOpenInBrowser: boolean;
  canOpenInPanel: boolean;
}): boolean {
  return input.canOpenInBrowser && !input.canOpenInEditor && !input.canOpenInPanel;
}
