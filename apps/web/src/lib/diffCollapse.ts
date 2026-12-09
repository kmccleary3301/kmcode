export function areAllDiffFilesCollapsed(
  fileKeys: ReadonlyArray<string>,
  collapsedFileKeys: ReadonlySet<string>,
): boolean {
  return fileKeys.length > 0 && fileKeys.every((fileKey) => collapsedFileKeys.has(fileKey));
}

export function toggleAllDiffFiles(
  fileKeys: ReadonlyArray<string>,
  collapsedFileKeys: ReadonlySet<string>,
): ReadonlySet<string> {
  return areAllDiffFilesCollapsed(fileKeys, collapsedFileKeys) ? new Set() : new Set(fileKeys);
}

/**
 * The folds a panel shows once the user has changed some: a file that was not there at the last
 * change starts as the default says, not as the files that were there.
 */
export function withNewFilesFolded(
  stored: ReadonlySet<string> | undefined,
  known: ReadonlySet<string> | undefined,
  defaults: ReadonlySet<string>,
): ReadonlySet<string> {
  if (stored === undefined) return defaults;
  const added = [...defaults].filter((fileKey) => !known?.has(fileKey));
  return added.length === 0 ? stored : new Set([...stored, ...added]);
}
