import {
  OrchestrationV2ThreadShell,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShellPatch,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const sameThreadShell = Schema.toEquivalence(OrchestrationV2ThreadShell);

function upsertById<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) return [...items, item];
  return items.map((candidate, candidateIndex) => (candidateIndex === index ? item : candidate));
}

function retainRepositoryIdentity(
  previous: OrchestrationProjectShell | undefined,
  next: OrchestrationProjectShell,
): OrchestrationProjectShell {
  if (
    next.repositoryIdentity == null &&
    previous?.repositoryIdentity != null &&
    previous.workspaceRoot === next.workspaceRoot
  ) {
    return { ...next, repositoryIdentity: previous.repositoryIdentity };
  }
  return next;
}

export interface MergeShellSnapshotOptions {
  /**
   * Metadata-only enrichment refresh: structure and sequence never change;
   * listed roots accept identity exactly (including null).
   * Omit this options object for authoritative HTTP/initial WebSocket snapshots.
   */
  readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
}

/**
 * Merge an incoming full shell snapshot into prior client state.
 *
 * Authoritative snapshots (no options) replace structure and sequence even when
 * lower than cache, while retaining a prior non-null identity when the candidate
 * is still unresolved/null for the same root.
 *
 * Enrichment snapshots (options present) only patch repository identity for
 * matching current projects. They never replace projects, threads, archives,
 * or sequence, regardless of the incoming snapshot sequence.
 */
export function mergeShellSnapshotProjects(
  previous: OrchestrationV2ShellSnapshot | null | undefined,
  next: OrchestrationV2ShellSnapshot,
  options?: MergeShellSnapshotOptions,
): OrchestrationV2ShellSnapshot {
  if (previous === null || previous === undefined) {
    return next;
  }

  const isEnrichment = options !== undefined;
  const resolvedRootSet = isEnrichment ? new Set(options.resolvedRepositoryIdentityRoots) : null;

  if (isEnrichment) {
    const nextById = new Map(next.projects.map((project) => [project.id, project] as const));
    return {
      ...previous,
      projects: previous.projects.map((project) => {
        const candidate = nextById.get(project.id);
        if (candidate === undefined || candidate.workspaceRoot !== project.workspaceRoot) {
          return project;
        }
        if (resolvedRootSet?.has(project.workspaceRoot) === true) {
          return { ...project, repositoryIdentity: candidate.repositoryIdentity };
        }
        if (project.repositoryIdentity == null && candidate.repositoryIdentity != null) {
          return { ...project, repositoryIdentity: candidate.repositoryIdentity };
        }
        return project;
      }),
    };
  }

  const previousById = new Map(previous.projects.map((project) => [project.id, project] as const));
  return {
    ...next,
    projects: next.projects.map((project) => {
      const prior = previousById.get(project.id);
      if (resolvedRootSet?.has(project.workspaceRoot) === true) {
        return project;
      }
      return retainRepositoryIdentity(prior, project);
    }),
  };
}

export type ShellStreamEvent = Extract<
  OrchestrationV2ShellStreamItem,
  { readonly sequence: number }
>;

export function applyShellStreamThreadPatch(
  existing: OrchestrationV2ThreadShell,
  patch: OrchestrationV2ThreadShellPatch,
): OrchestrationV2ThreadShell {
  let next: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    next ??= { ...existing };
    next[key] = value;
  }
  if (next === undefined) return existing;
  const patched = next as OrchestrationV2ThreadShell;
  return sameThreadShell(existing, patched) ? existing : patched;
}

/** Applies one committed V2 shell delta while preserving active/archive exclusivity. */
export function applyShellStreamEvent(
  snapshot: OrchestrationV2ShellSnapshot,
  event: ShellStreamEvent,
): OrchestrationV2ShellSnapshot {
  if (event.sequence <= snapshot.snapshotSequence) return snapshot;

  switch (event.kind) {
    case "cursor":
      return { ...snapshot, snapshotSequence: event.sequence };
    case "project.updated": {
      // Enrichment is async. A project mutation can land with null
      // repositoryIdentity while an earlier snapshot already resolved it.
      // Keep the prior identity for the same workspace root so multi-env
      // grouping does not split until a full snapshot refresh arrives.
      const previous = snapshot.projects.find((project) => project.id === event.project.id);
      const project = retainRepositoryIdentity(previous, event.project);
      return {
        ...snapshot,
        projects: upsertById(snapshot.projects, project),
        snapshotSequence: event.sequence,
      };
    }
    case "project.removed":
      return {
        ...snapshot,
        projects: snapshot.projects.filter((project) => project.id !== event.projectId),
        snapshotSequence: event.sequence,
      };
    case "thread.updated": {
      // An unchanged shell keeps its object and the list, so subscribers that
      // compare by reference skip the update. Only the cursor moves.
      const existing =
        event.location === "active"
          ? snapshot.threads.find((thread) => thread.id === event.thread.id)
          : undefined;
      if (existing !== undefined && sameThreadShell(existing, event.thread)) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      const withoutThread = (threads: OrchestrationV2ShellSnapshot["threads"]) =>
        threads.filter((thread) => thread.id !== event.thread.id);
      return {
        ...snapshot,
        threads:
          event.location === "active"
            ? upsertById(snapshot.threads, event.thread)
            : withoutThread(snapshot.threads),
        // The archive has its own bounded query/subscription. Older servers may
        // still send archive-located deltas here; remove them from the normal
        // shell instead of growing its persisted cache again.
        archivedThreads: withoutThread(snapshot.archivedThreads),
        snapshotSequence: event.sequence,
      };
    }
    case "thread.patched": {
      if (event.location !== "active") {
        const withoutThread = (threads: OrchestrationV2ShellSnapshot["threads"]) =>
          threads.filter((thread) => thread.id !== event.threadId);
        return {
          ...snapshot,
          threads: withoutThread(snapshot.threads),
          archivedThreads: withoutThread(snapshot.archivedThreads),
          snapshotSequence: event.sequence,
        };
      }
      const existing = snapshot.threads.find((thread) => thread.id === event.threadId);
      if (existing === undefined) return snapshot;
      const patched = applyShellStreamThreadPatch(existing, event.patch);
      if (patched === existing) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      return {
        ...snapshot,
        threads: upsertById(snapshot.threads, patched),
        archivedThreads: snapshot.archivedThreads.filter((thread) => thread.id !== event.threadId),
        snapshotSequence: event.sequence,
      };
    }
    case "thread.removed":
      return {
        ...snapshot,
        threads: snapshot.threads.filter((thread) => thread.id !== event.threadId),
        archivedThreads: snapshot.archivedThreads.filter((thread) => thread.id !== event.threadId),
        snapshotSequence: event.sequence,
      };
    default:
      return snapshot;
  }
}

/** Index a collection lazily and materialize it only if a delta changes its rows. */
function batchRows<T extends { readonly id: unknown }>(rows: ReadonlyArray<T>) {
  let byId: Map<T["id"], T> | undefined;
  let changed = false;
  const index = () => {
    if (byId === undefined) {
      byId = new Map();
      for (const row of rows) byId.set(row.id, row);
    }
    return byId;
  };
  return {
    get: (id: T["id"]) => index().get(id),
    set: (row: T) => {
      index().set(row.id, row);
      changed = true;
    },
    remove: (id: T["id"]) => {
      if (index().delete(id)) changed = true;
    },
    finish: () => (changed ? Array.from(index().values()) : rows),
  };
}

/** Apply ordered deltas and report if a patch arrived for a thread absent from the local snapshot. */
export function applyShellStreamEventsWithStatus(
  snapshot: OrchestrationV2ShellSnapshot,
  events: ReadonlyArray<ShellStreamEvent>,
): {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly missingPatchTarget: boolean;
} {
  if (events.length === 1) {
    const event = events[0];
    if (event === undefined) {
      return { snapshot, missingPatchTarget: false };
    }
    if (
      event.kind === "thread.patched" &&
      event.location === "active" &&
      event.sequence > snapshot.snapshotSequence &&
      !snapshot.threads.some((thread) => thread.id === event.threadId)
    ) {
      return { snapshot, missingPatchTarget: true };
    }
    return { snapshot: applyShellStreamEvent(snapshot, event), missingPatchTarget: false };
  }
  const projects = batchRows(snapshot.projects);
  const threads = batchRows(snapshot.threads);
  const archivedThreads = batchRows(snapshot.archivedThreads);
  let sequence = snapshot.snapshotSequence;
  let missingPatchTarget = false;
  for (const event of events) {
    if (event.sequence <= sequence) continue;
    switch (event.kind) {
      case "cursor":
        break;
      case "project.updated":
        projects.set(retainRepositoryIdentity(projects.get(event.project.id), event.project));
        break;
      case "project.removed":
        projects.remove(event.projectId);
        break;
      case "thread.updated": {
        const id = event.thread.id;
        if (event.location === "active") {
          const previous = threads.get(id);
          if (previous === undefined || !sameThreadShell(previous, event.thread)) {
            threads.set(event.thread);
          }
        } else {
          threads.remove(id);
        }
        archivedThreads.remove(id);
        break;
      }
      case "thread.patched": {
        const id = event.threadId;
        if (event.location === "active") {
          const previous = threads.get(id);
          if (previous === undefined) {
            missingPatchTarget = true;
            break;
          }
          const patched = applyShellStreamThreadPatch(previous, event.patch);
          if (patched !== previous) threads.set(patched);
        } else {
          threads.remove(id);
        }
        archivedThreads.remove(id);
        break;
      }
      case "thread.removed":
        threads.remove(event.threadId);
        archivedThreads.remove(event.threadId);
        break;
      default:
        continue;
    }
    if (missingPatchTarget) break;
    sequence = event.sequence;
  }
  if (sequence === snapshot.snapshotSequence) {
    return { snapshot, missingPatchTarget };
  }
  return {
    snapshot: {
      ...snapshot,
      snapshotSequence: sequence,
      projects: projects.finish(),
      threads: threads.finish(),
      archivedThreads: archivedThreads.finish(),
    },
    missingPatchTarget,
  };
}

/** Apply ordered deltas with one index and at most one new array per collection. */
export function applyShellStreamEvents(
  snapshot: OrchestrationV2ShellSnapshot,
  events: ReadonlyArray<ShellStreamEvent>,
): OrchestrationV2ShellSnapshot {
  return applyShellStreamEventsWithStatus(snapshot, events).snapshot;
}
