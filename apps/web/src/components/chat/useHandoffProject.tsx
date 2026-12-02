import {
  canCreateProjectInEnvironment,
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryName,
} from "@t3tools/client-runtime/operations/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectCloneSnapshot,
  ProjectId,
  ScopedThreadRef,
  ThreadHandoffProjectChoice,
} from "@t3tools/contracts";
import { AuthOrchestrationOperateScope, AuthSourceControlWriteScope } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { newProjectId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironments } from "~/state/environments";
import { environmentProjectClonesAtom } from "~/state/projectClones";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useProject, useProjects, useThreadShell } from "~/state/entities";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

function withoutRemoteUrlCredentials(url: string): string {
  if (!/^https?:\/\//i.test(url)) return url;
  return url.replace(/^(https?:\/\/)[^/?#]*@/i, "$1").replace(/\?[^#]*/, "");
}

function waitForProjectClone(environmentId: EnvironmentId, projectId: ProjectId) {
  return new Promise<ProjectCloneSnapshot | null>((resolve) => {
    const atom = environmentProjectClonesAtom(environmentId);
    let seen = false;
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const finish = (clone: ProjectCloneSnapshot | null) => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      resolve(clone);
    };
    const check = (clones: ReadonlyArray<ProjectCloneSnapshot>) => {
      if (settled) return;
      const clone = clones.find((candidate) => candidate.projectId === projectId);
      if (clone !== undefined) {
        seen = true;
        if (clone.phase !== "running") finish(clone);
      } else if (seen) {
        finish(null);
      }
    };
    unsubscribe = appAtomRegistry.subscribe(atom, check);
    if (settled) unsubscribe();
    else check(appAtomRegistry.get(atom));
  });
}

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  projectChoices?: ReadonlyArray<ThreadHandoffProjectChoice>,
) {
  const thread = useThreadShell(threadRef);
  const source = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const projects = useProjects();
  const { environments } = useEnvironments();
  const targetEnvironment = environments.find(
    (environment) => environment.environmentId === targetId,
  );
  const canWriteSourceControl = useEnvironmentScope(targetId ?? null, AuthSourceControlWriteScope);
  const canCreateProject = useEnvironmentScope(targetId ?? null, AuthOrchestrationOperateScope);
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const [picked, setPicked] = useState<{ environmentId: EnvironmentId; projectId: ProjectId }>();
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const synced = needsProject
    ? projects.filter((project) => project.environmentId === targetId)
    : [];
  const candidates =
    needsProject && projectChoices
      ? [
          ...projectChoices,
          ...synced.filter((project) => !projectChoices.some(({ id }) => id === project.id)),
        ]
      : synced;
  const key = source?.repositoryIdentity?.canonicalKey;
  const matches =
    key && !projectChoices
      ? synced.filter((project) => project.repositoryIdentity?.canonicalKey === key)
      : [];
  const project =
    candidates.find(
      (candidate) => picked?.environmentId === targetId && picked?.projectId === candidate.id,
    ) ?? (matches.length === 1 ? matches[0] : undefined);

  const repositoryUrl = source?.repositoryIdentity?.locator.remoteUrl;
  const remoteUrl = repositoryUrl ? withoutRemoteUrlCredentials(repositoryUrl) : null;
  const canClone =
    needsProject &&
    project === undefined &&
    source !== null &&
    targetId !== undefined &&
    remoteUrl !== null &&
    remoteUrl.length > 0 &&
    canWriteSourceControl &&
    canCreateProject &&
    canCreateProjectInEnvironment(targetEnvironment?.connection.phase) &&
    targetEnvironment?.serverConfig?.environment.capabilities.projectCloneTracking === true;

  const clone = canClone
    ? (onReady: (projectId: ProjectId) => void) => {
        if (
          inFlight.current ||
          targetEnvironment === undefined ||
          source === null ||
          remoteUrl === null
        ) {
          return;
        }
        inFlight.current = true;
        setCloning(true);
        setCloneError(null);
        void (async () => {
          try {
            const projectId = newProjectId();
            const destinationPath = getCloneDestinationPath(
              getAddProjectInitialQuery(
                targetEnvironment.serverConfig?.settings.addProjectBaseDirectory,
              ),
              getCloneDirectoryName(remoteUrl),
            );
            const result = await startProjectClone({
              environmentId: targetId,
              input: {
                projectId,
                title: source.title,
                createdAt: new Date().toISOString(),
                remoteUrl,
                destinationPath,
              },
            });
            if (!mounted.current) return;
            if (result._tag === "Failure") {
              if (!isAtomCommandInterrupted(result)) {
                const error = squashAtomCommandFailure(result);
                setCloneError(
                  error instanceof Error ? error.message : "Could not add this project.",
                );
              }
              return;
            }
            const clone = await waitForProjectClone(targetId, result.value.projectId);
            if (!mounted.current) return;
            if (clone?.phase !== "done") {
              setCloneError(clone?.error ?? "The project clone did not finish.");
              return;
            }
            onReady(result.value.projectId);
          } finally {
            inFlight.current = false;
            if (mounted.current) setCloning(false);
          }
        })();
      }
    : undefined;

  return {
    projectId: project?.id,
    clone,
    cloning,
    error: cloneError,
    picker:
      needsProject && candidates.length > 0 ? (
        <Select
          value={project?.id ?? null}
          disabled={disabled || cloning}
          onValueChange={(projectId) => {
            if (projectId && targetId) setPicked({ environmentId: targetId, projectId });
          }}
        >
          <SelectTrigger size="sm" aria-label="Choose a project">
            <SelectValue>{project?.title ?? "Choose a project"}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.title} · {candidate.workspaceRoot}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null,
  };
}
