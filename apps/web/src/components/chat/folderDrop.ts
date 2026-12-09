import type { EnvironmentId, RuntimeMode } from "@t3tools/contracts";

export type FolderDropTarget = "local" | "remote";

export function folderDropTarget(input: {
  localEnvironmentDisabled: boolean;
  environmentId: EnvironmentId;
  primaryEnvironmentId: EnvironmentId | null;
}): FolderDropTarget {
  if (
    input.localEnvironmentDisabled ||
    input.primaryEnvironmentId === null ||
    input.environmentId !== input.primaryEnvironmentId
  ) {
    return "remote";
  }
  return "local";
}

export function resolveLocalFilePath(
  file: File,
  getPathForFile: ((file: File) => string) | undefined,
): string | null {
  const path = getPathForFile?.(file);
  return typeof path === "string" && path.length > 0 ? path : null;
}

export const resolveDroppedFolderPath = resolveLocalFilePath;

export function canFallbackLocalFileToPath(input: {
  readonly runtimeMode: RuntimeMode;
  readonly canInsertComposerText: boolean;
  readonly target: FolderDropTarget;
}): boolean {
  return (
    input.target !== "remote" && input.canInsertComposerText && input.runtimeMode === "full-access"
  );
}
