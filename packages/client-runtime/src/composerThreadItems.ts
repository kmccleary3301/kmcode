import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { isScratchProject } from "./state/projects.ts";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

const COMPOSER_THREAD_RESULT_LIMIT = 5;

import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";

export type ComposerProjectCandidate = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "title" | "workspaceRoot"
>;

interface ComposerProjectItem {
  readonly id: string;
  readonly type: "path";
  readonly path: string;
  readonly label: string;
  readonly description: string;
}

export function matchComposerProjectItems(input: {
  projects: ReadonlyArray<ComposerProjectCandidate>;
  environmentId: EnvironmentId;
  scratchWorkspaceRoot: string | null | undefined;
  query: string;
}): ComposerProjectItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  return input.projects
    .filter(
      (project) =>
        project.environmentId === input.environmentId &&
        !isScratchProject(project, input.scratchWorkspaceRoot) &&
        (foldSearchQuery(project.title).includes(query) ||
          foldSearchQuery(project.workspaceRoot).includes(query)),
    )
    .slice(0, 5)
    .map((project) => ({
      id: `project:${project.environmentId}:${project.id}`,
      type: "path",
      path: project.workspaceRoot,
      label: project.title,
      description: project.workspaceRoot,
    }));
}

export interface ComposerThreadCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly lineage?: EnvironmentThreadShell["lineage"] | undefined;
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
  readonly handoff?: EnvironmentThreadShell["handoff"] | undefined;
}

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
}

/**
 * Threads the `@` picker offers next to file paths. The agent can only read threads on its
 * own server, so candidates stay within the composer's environment. A query is required:
 * bare `@` stays a file picker.
 */
export function matchComposerThreadItems(input: {
  shells: ReadonlyArray<ComposerThreadCandidate>;
  environmentId: EnvironmentId;
  excludeThreadId: ThreadId | null;
  query: string;
}): ComposerThreadItem[] {
  const query = input.query.trim().toLowerCase();
  if (query.length === 0) return [];
  return input.shells
    .filter(
      (shell) =>
        shell.environmentId === input.environmentId &&
        shell.id !== input.excludeThreadId &&
        shell.archivedAt === null &&
        shell.handoff?.state !== "departed" &&
        shell.delegatedFrom == null &&
        (shell.lineage === undefined ||
          (shell.lineage.relationshipToParent !== "subagent" &&
            shell.lineage.workflowStep !== true)) &&
        shell.title.toLowerCase().includes(query),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, COMPOSER_THREAD_RESULT_LIMIT)
    .map((shell) => ({
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread",
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: "Thread",
    }));
}
