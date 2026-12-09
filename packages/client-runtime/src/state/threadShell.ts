import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentThreadShell } from "./models.ts";
import { presentThreadShell, threadRuntimeIsActive } from "./models.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import {
  arrayElementsEqual,
  parseProjectRefCollectionKey,
  parseThreadKey,
  projectRefCollectionKey,
  threadKey,
  threadRefsEqual,
} from "./entities.ts";
import { sameData } from "./sameData.ts";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = Object.freeze([]);
const EMPTY_SCOPED_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_THREAD_INDEX: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> = new Map();
const EMPTY_THREAD_REFS_BY_PROJECT: ReadonlyMap<
  ProjectId,
  ReadonlyArray<ScopedThreadRef>
> = new Map();

// Quiet shells hold through recorded opens (which only rank search, read from live
// shells) and, while a run streams, through timestamps, item counts and latest message.
// Only the zero crossing of the counts says whether a running thread has started. Once
// the run stops every other field counts again, so snooze wakes and failure times update.
export function sameQuietThreadShell(
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
): boolean {
  if (previous === next) return true;
  if (previous.environmentId !== next.environmentId) {
    return false;
  }
  const before = previous.source;
  const after = next.source;
  if (!threadRuntimeIsActive(next.runtime)) {
    return sameData({ ...before, opens: after.opens }, after);
  }
  return (
    before.itemCount > 0 === after.itemCount > 0 &&
    before.visibleItemCount > 0 === after.visibleItemCount > 0 &&
    sameData(
      {
        ...before,
        opens: after.opens,
        updatedAt: after.updatedAt,
        itemCount: after.itemCount,
        visibleItemCount: after.visibleItemCount,
        latestVisibleMessage: after.latestVisibleMessage,
      },
      after,
    )
  );
}

function retainQuietShells(
  previous: ReadonlyArray<EnvironmentThreadShell>,
  next: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (previous.length === 0) return next;
  let previousByKey: Map<string, EnvironmentThreadShell> | undefined;
  let retained: EnvironmentThreadShell[] | undefined;
  for (let index = 0; index < next.length; index += 1) {
    const shell = next[index]!;
    let held = previous[index];
    if (held === undefined || held.id !== shell.id || held.environmentId !== shell.environmentId) {
      if (previousByKey === undefined) {
        previousByKey = new Map(
          previous.map((item) => [
            threadKey({ environmentId: item.environmentId, threadId: item.id }),
            item,
          ]),
        );
      }
      held = previousByKey.get(
        threadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      );
    }
    const candidate =
      held !== undefined && held !== shell && sameQuietThreadShell(held, shell) ? held : shell;
    if (candidate !== shell) {
      retained ??= next.slice(0, index);
    }
    retained?.push(candidate);
  }
  const result = retained ?? next;
  return arrayElementsEqual(previous, result) ? previous : result;
}

/** Hides a departed source only when its continuation is also listed. */
export function movedThreadCopyKeys(
  threads: Iterable<
    Pick<EnvironmentThreadShell, "environmentId" | "id"> & {
      readonly handoff?: EnvironmentThreadShell["handoff"];
    }
  >,
): ReadonlySet<string> {
  const departed: Array<{ key: string; continuesAs: string }> = [];
  const listed = new Set<string>();
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    listed.add(key);
    if (thread.handoff?.state === "departed") {
      departed.push({
        key,
        continuesAs: threadKey({
          environmentId: thread.handoff.environmentId,
          threadId: thread.handoff.threadId,
        }),
      });
    }
  }

  const hidden = new Set<string>();
  for (const copy of departed) {
    if (listed.has(copy.continuesAs)) hidden.add(copy.key);
  }
  return hidden;
}

export function createEnvironmentThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  /** The environment's Thread groups setting. While off (or omitted), its threads read as having no group. */
  readonly threadGroupsEnabledAtom?: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
}) {
  // Point reads and aggregate lists share values without keeping an atom alive
  // for every listed thread. Replaced source objects can be collected.
  const scopedThreads = new WeakMap<
    OrchestrationV2ThreadShell,
    Map<EnvironmentId, EnvironmentThreadShell>
  >();
  const scopedThread = (environmentId: EnvironmentId, thread: OrchestrationV2ThreadShell) => {
    let byEnvironment = scopedThreads.get(thread);
    if (byEnvironment === undefined) {
      byEnvironment = new Map();
      scopedThreads.set(thread, byEnvironment);
    }
    let value = byEnvironment.get(environmentId);
    if (value === undefined) {
      value = presentThreadShell(environmentId, thread);
      byEnvironment.set(environmentId, value);
    }
    return value;
  };

  // One copy for each thread, so rows keep their identity between snapshots.
  const ungrouped = new WeakMap<OrchestrationV2ThreadShell, OrchestrationV2ThreadShell>();
  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<OrchestrationV2ThreadShell> => {
      const threads = get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS;
      if (input.threadGroupsEnabledAtom && get(input.threadGroupsEnabledAtom(environmentId))) {
        return threads;
      }
      if (!threads.some((thread) => thread.group)) return threads;
      return threads.map((thread) => {
        if (!thread.group) return thread;
        let copy = ungrouped.get(thread);
        if (!copy) ungrouped.set(thread, (copy = { ...thread, group: null }));
        return copy;
      });
    }).pipe(Atom.withLabel(`environment-threads:${environmentId}`)),
  );

  const environmentThreadIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (threads.length === 0) {
        return EMPTY_THREAD_INDEX;
      }
      return new Map(threads.map((thread) => [thread.id, thread] as const));
    }).pipe(Atom.withLabel(`environment-thread-index:${environmentId}`)),
  );

  const environmentThreadRefsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ScopedThreadRef> = [];
    return Atom.make((get) => {
      const next = get(environmentThreadsAtom(environmentId)).map((thread) => ({
        environmentId,
        threadId: thread.id,
      }));
      if (threadRefsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-thread-refs:${environmentId}`));
  });

  const environmentThreadRefsByProjectAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<
      ProjectId,
      ReadonlyArray<ScopedThreadRef>
    > = EMPTY_THREAD_REFS_BY_PROJECT;
    return Atom.make((get) => {
      const grouped = new Map<ProjectId, ScopedThreadRef[]>();
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        const refs = grouped.get(thread.projectId);
        const ref = { environmentId, threadId: thread.id };
        if (refs === undefined) {
          grouped.set(thread.projectId, [ref]);
        } else {
          refs.push(ref);
        }
      }
      if (grouped.size === 0) {
        previous = EMPTY_THREAD_REFS_BY_PROJECT;
        return previous;
      }
      const next = new Map<ProjectId, ReadonlyArray<ScopedThreadRef>>();
      for (const [projectId, refs] of grouped) {
        const previousRefs = previous.get(projectId);
        next.set(
          projectId,
          previousRefs !== undefined && threadRefsEqual(previousRefs, refs) ? previousRefs : refs,
        );
      }
      const previousProjectIds = [...previous.keys()];
      if (
        next.size === previous.size &&
        [...next].every(
          ([projectId, refs], index) =>
            previousProjectIds[index] === projectId && previous.get(projectId) === refs,
        )
      ) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-refs-by-project:${environmentId}`));
  });

  const threadShellAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const source = get(environmentThreadIndexAtom(ref.environmentId)).get(ref.threadId) ?? null;
      return source === null ? null : scopedThread(ref.environmentId, source);
    }).pipe(Atom.withLabel(`environment-thread-shell:${key}`));
  });

  // Keeps the previous shell while only recorded opens or (during a run) streaming
  // ticks changed; anything that needs live opens or counts reads threadShellAtom.
  const quietThreadShellAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadShell | null = null;
    return Atom.make((get) => {
      const next = get(threadShellAtomFamily(key));
      if (previous !== null && next !== null && sameQuietThreadShell(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-quiet-thread-shell:${key}`));
  });

  const threadShellsForProjectRefsAtomFamily = Atom.family((key: string) => {
    const projectRefs = parseProjectRefCollectionKey(key);
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const next: EnvironmentThreadShell[] = [];
      const seen = new Set<string>();
      for (const projectRef of projectRefs) {
        const refs =
          get(environmentThreadRefsByProjectAtom(projectRef.environmentId)).get(
            projectRef.projectId,
          ) ?? EMPTY_SCOPED_THREAD_REFS;
        if (refs.length === 0) continue;
        const threads = get(environmentThreadIndexAtom(projectRef.environmentId));
        for (const ref of refs) {
          const key = threadKey(ref);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const thread = threads.get(ref.threadId);
          if (thread !== undefined) {
            next.push(scopedThread(ref.environmentId, thread));
          }
        }
      }
      if (arrayElementsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-shells-for-projects:${key}`));
  });

  let previousThreadRefs: ReadonlyArray<ScopedThreadRef> = [];
  const threadRefsAtom = Atom.make((get) => {
    const refs: ScopedThreadRef[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      refs.push(...get(environmentThreadRefsAtom(environmentId)));
    }
    if (threadRefsEqual(previousThreadRefs, refs)) {
      return previousThreadRefs;
    }
    previousThreadRefs = refs;
    return refs;
  }).pipe(Atom.withLabel("environment-thread-refs"));

  let previousThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const threadShellsAtom = Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        next.push(scopedThread(environmentId, thread));
      }
    }
    if (arrayElementsEqual(previousThreadShells, next)) {
      return previousThreadShells;
    }
    previousThreadShells = next;
    return previousThreadShells;
  }).pipe(Atom.withLabel("environment-thread-shell-list"));

  let previousQuietThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const quietThreadShellsAtom = Atom.make((get) => {
    const next = retainQuietShells(previousQuietThreadShells, get(threadShellsAtom));
    previousQuietThreadShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-quiet-thread-shell-list"));

  // Lists that arrange threads read navigationThreadShellsAtom; search paths read
  // liveNavigationThreadShellsAtom so open recency stays current while searching.
  let previousLiveNavigationShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const liveNavigationThreadShellsAtom = Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        if (thread.archivedAt !== null || thread.lineage.relationshipToParent === "subagent")
          continue;
        next.push(scopedThread(environmentId, thread));
      }
    }
    if (arrayElementsEqual(previousLiveNavigationShells, next)) {
      return previousLiveNavigationShells;
    }
    previousLiveNavigationShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-live-navigation-thread-shells"));

  // Like quietThreadShellAtom, a row keeps its shell through recorded opens and a running
  // thread's streaming ticks, so those leave the array and its lists alone.
  let previousNavigationShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const navigationThreadShellsAtom = Atom.make((get) => {
    const next = retainQuietShells(previousNavigationShells, get(liveNavigationThreadShellsAtom));
    previousNavigationShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-navigation-thread-shells"));

  return {
    environmentThreadsAtom,
    environmentThreadIndexAtom,
    environmentThreadRefsAtom,
    environmentThreadRefsByProjectAtom,
    threadRefsAtom,
    threadShellsAtom,
    quietThreadShellsAtom,
    liveNavigationThreadShellsAtom,
    navigationThreadShellsAtom,
    threadShellsForProjectRefsAtom: (refs: ReadonlyArray<ScopedProjectRef>) =>
      threadShellsForProjectRefsAtomFamily(projectRefCollectionKey(refs)),
    threadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
    quietThreadShellAtom: (ref: ScopedThreadRef) => quietThreadShellAtomFamily(threadKey(ref)),
  };
}
