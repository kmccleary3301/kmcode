import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import { useCallback, useState } from "react";

import type { Project } from "../../types";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type ProjectTrackedFolder = NonNullable<Project["trackedFolders"]>[number];

export function ProjectRepositoriesSettings({
  environmentLabel,
  workspaceRoot,
  trackedFolders,
  disabled,
  onSave,
}: {
  environmentLabel: string;
  workspaceRoot: string;
  trackedFolders: Project["trackedFolders"];
  disabled: boolean;
  onSave: (folders: ReadonlyArray<{ path: string; name: string }>) => Promise<boolean>;
}) {
  const [repositoryPath, setRepositoryPath] = useState("");
  const [saving, setSaving] = useState(false);
  const folders = trackedFolders ?? [];
  const manualFolders = folders.filter((folder) => folder.discovered !== true);

  const save = useCallback(
    async (folders: ReadonlyArray<ProjectTrackedFolder>) => {
      if (saving || disabled) return false;
      setSaving(true);
      try {
        return await onSave(folders.map(({ path, name }) => ({ path, name })));
      } finally {
        setSaving(false);
      }
    },
    [disabled, onSave, saving],
  );

  const addRepository = useCallback(async () => {
    const path = repositoryPath.trim();
    if (!path || folders.some((folder) => folder.path === path)) return;

    const added = await save([...manualFolders, { path, name: inferProjectTitleFromPath(path) }]);
    if (added) setRepositoryPath("");
  }, [folders, manualFolders, repositoryPath, save]);

  return (
    <SettingsSection title="Repositories">
      <p className="px-3 py-2 text-sm text-muted-foreground sm:px-4">
        Repository paths are stored for {environmentLabel} only ({workspaceRoot}). Discovered
        repositories cannot be removed here.
      </p>
      {folders.map((folder) => (
        <SettingsRow
          key={folder.path}
          title={folder.name}
          description={folder.path}
          control={
            folder.discovered === true ? (
              <span className="text-xs text-muted-foreground">Discovered</span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || saving}
                aria-label={`Remove repository ${folder.path}`}
                onClick={() =>
                  void save(manualFolders.filter((candidate) => candidate.path !== folder.path))
                }
              >
                Remove
              </Button>
            )
          }
        />
      ))}
      {folders.length === 0 ? (
        <p className="px-3 py-2 text-sm text-muted-foreground sm:px-4">
          No repositories are tracked for this project.
        </p>
      ) : null}
      <SettingsRow
        title="Add repository"
        description="Enter an absolute path on this environment."
        control={
          <form
            className="flex w-full items-center gap-2 sm:w-auto"
            onSubmit={(event) => {
              event.preventDefault();
              void addRepository();
            }}
          >
            <Input
              size="sm"
              className="w-full sm:w-64"
              aria-label="Repository path"
              placeholder="/path/to/repository"
              value={repositoryPath}
              disabled={disabled || saving}
              onChange={(event) => setRepositoryPath(event.currentTarget.value)}
            />
            <Button size="sm" type="submit" disabled={disabled || saving || !repositoryPath.trim()}>
              Add repository
            </Button>
          </form>
        }
      />
    </SettingsSection>
  );
}
