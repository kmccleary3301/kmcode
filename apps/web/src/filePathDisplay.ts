import {
  stripSlashPrefixedWindowsDrive,
  isHostPath,
  isWindowsAbsolutePath,
} from "@t3tools/shared/path";
import { formatFilePathPosition, splitFilePathPosition } from "@t3tools/shared/fileLinks";

function normalizePathSeparators(path: string): string {
  return path.replaceAll("\\", "/");
}

function stripRelativePrefixes(path: string): string {
  return path.replace(/^\.\/+/, "").replace(/^\/+/, "");
}

const URL_SCHEME = /^[a-z][a-z0-9+.-]+:\/\//iu;

/**
 * The file a step worked on, as its line names it: from the workspace when inside it, from `~`
 * when in the home folder, and a web address without its scheme.
 */
export function formatStepPath(path: string, workspaceRoot: string | undefined): string {
  if (URL_SCHEME.test(path))
    return path.replace(/^https?:\/\/(?:www\.)?/iu, "").replace(/\/$/u, "");
  const root = workspaceRoot?.replace(/[\\/]+$/u, "");
  if (root && path.startsWith(root) && /^[\\/]./u.test(path.slice(root.length))) {
    return path.slice(root.length + 1);
  }
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/u, "~").replace(/^\.\//u, "");
}

export function formatWorkspaceRelativePath(
  pathWithPosition: string,
  workspaceRoot: string | undefined,
): string {
  if (URL_SCHEME.test(pathWithPosition)) return pathWithPosition;
  const position = splitFilePathPosition(pathWithPosition);
  // A POSIX file name may contain `\`, so only Windows roots fold it into a separator.
  const windows =
    !workspaceRoot ||
    isWindowsAbsolutePath(stripSlashPrefixedWindowsDrive(workspaceRoot)) ||
    workspaceRoot.startsWith("//");
  const normalize = (path: string) =>
    windows ? stripSlashPrefixedWindowsDrive(normalizePathSeparators(path)) : path;
  const normalizedPath = normalize(position.path);

  let displayPath = normalizedPath;
  if (workspaceRoot) {
    const normalizedWorkspaceRoot = normalize(workspaceRoot).replace(/\/+$/, "");
    const workspaceLabel = normalizedWorkspaceRoot.split("/").pop() ?? "";
    const pathForCompare = windows ? normalizedPath.toLowerCase() : normalizedPath;
    const workspaceForCompare = windows
      ? normalizedWorkspaceRoot.toLowerCase()
      : normalizedWorkspaceRoot;
    const workspaceWithSeparator = `${workspaceForCompare}/`;
    const workspaceLabelWithSeparator = `${windows ? workspaceLabel.toLowerCase() : workspaceLabel}/`;

    if (pathForCompare === workspaceForCompare) {
      displayPath = workspaceLabel;
    } else if (pathForCompare.startsWith(workspaceWithSeparator)) {
      const relativeSuffix = normalizedPath.slice(normalizedWorkspaceRoot.length + 1);
      displayPath = `${workspaceLabel}/${relativeSuffix}`;
    } else if (!isHostPath(normalizedPath)) {
      const relativePath = stripRelativePrefixes(normalizedPath);
      displayPath = pathForCompare.startsWith(workspaceLabelWithSeparator)
        ? normalizedPath
        : `${workspaceLabel}/${relativePath}`;
    }
  }

  return formatFilePathPosition({ ...position, path: displayPath });
}
