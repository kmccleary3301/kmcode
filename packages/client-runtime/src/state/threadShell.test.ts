import * as DateTime from "effect/DateTime";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  type OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts";
import { threadKey } from "./entities.ts";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget } from "../connection/model.ts";
import { v2Now, v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { applyShellStreamEvent } from "./shellReducer.ts";
import { createEnvironmentThreadShellAtoms, movedThreadCopyKeys } from "./threadShell.ts";

const environmentId = EnvironmentId.make("environment-v2");
const remoteEnvironmentId = EnvironmentId.make("remote-environment-v2");
const otherProjectId = ProjectId.make("other-project");

function makeHarness(environmentIds: ReadonlyArray<EnvironmentId> = [environmentId]) {
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>(v2ShellSnapshot),
  );
  const threadGroupsEnabledAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(true));
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map(
      environmentIds.map((id) => [
        id,
        {
          target: new PrimaryConnectionTarget({
            environmentId: id,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  });
  return {
    registry: AtomRegistry.make(),
    snapshotAtom,
    catalogValueAtom,
    threadGroupsEnabledAtom,
    threads: createEnvironmentThreadShellAtoms({
      catalogValueAtom,
      snapshotAtom,
      threadGroupsEnabledAtom,
    }),
  };
}

describe("v2 thread shell lists", () => {
  it("reads a machine's threads as ungrouped while its Thread groups setting is off", () => {
    const { registry, threads, snapshotAtom, threadGroupsEnabledAtom } = makeHarness([
      environmentId,
      remoteEnvironmentId,
    ]);
    const group = { id: "launch", name: "Launch week" };
    for (const id of [environmentId, remoteEnvironmentId]) {
      registry.set(snapshotAtom(id), {
        ...v2ShellSnapshot,
        threads: [{ ...v2ThreadShell, group }],
      });
    }
    const remoteRef = { environmentId: remoteEnvironmentId, threadId: v2ThreadShell.id };
    const groups = () =>
      registry.get(threads.threadShellsAtom).map((thread) => thread.group ?? null);

    registry.set(threadGroupsEnabledAtom(remoteEnvironmentId), false);
    expect(groups()).toEqual([group, null]);
    expect(registry.get(threads.threadShellAtom(remoteRef))?.group ?? null).toBeNull();

    registry.set(threadGroupsEnabledAtom(remoteEnvironmentId), true);
    expect(groups()).toEqual([group, group]);
    registry.dispose();
  });

  it("preserves ordered reference arrays when a middle thread changes", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const snapshot = {
      ...v2ShellSnapshot,
      threads: ["a", "b", "c"].map((id) => ({ ...v2ThreadShell, id: ThreadId.make(id) })),
    };
    registry.set(snapshotAtom(environmentId), snapshot);
    const dispose = registry.mount(threads.threadRefsAtom);
    const before = registry.get(threads.threadRefsAtom);
    registry.set(
      snapshotAtom(environmentId),
      applyShellStreamEvent(snapshot, {
        kind: "thread.updated",
        location: "active",
        sequence: 1,
        thread: { ...snapshot.threads[1]!, title: "Updated" },
      }),
    );
    expect(registry.get(threads.threadRefsAtom)).toBe(before);
    dispose();
    registry.dispose();
  });

  it("keeps navigation stable on hidden subagent updates and retains user forks", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const root = v2ThreadShell;
    const child = {
      ...root,
      id: ThreadId.make("child"),
      lineage: {
        ...root.lineage,
        parentThreadId: root.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const fork = {
      ...child,
      id: ThreadId.make("fork"),
      lineage: { ...child.lineage, relationshipToParent: "fork" as const },
    };
    const snapshot = { ...v2ShellSnapshot, threads: [root, child, fork] };
    registry.set(snapshotAtom(environmentId), snapshot);
    const dispose = registry.mount(threads.navigationThreadShellsAtom);
    const before = registry.get(threads.navigationThreadShellsAtom);
    expect(before.map((thread) => thread.id)).toEqual([root.id, fork.id]);
    registry.set(snapshotAtom(environmentId), {
      ...snapshot,
      threads: [root, { ...child, title: "Child streaming" }, fork],
    });
    expect(registry.get(threads.navigationThreadShellsAtom)).toBe(before);
    expect(registry.get(threads.threadShellsAtom)).toHaveLength(3);
    dispose();
    registry.dispose();
  });

  it("keeps subagent questions on their child thread shell", () => {
    const { registry, threads, snapshotAtom } = makeHarness();
    const root = v2ThreadShell;
    const child = {
      ...root,
      id: ThreadId.make("child"),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("subagent-question"),
        kind: "user_input" as const,
        createdAt: root.createdAt,
      },
      lineage: {
        ...root.lineage,
        parentThreadId: root.id,
        relationshipToParent: "subagent" as const,
      },
    };
    registry.set(snapshotAtom(environmentId), {
      ...v2ShellSnapshot,
      threads: [root, child],
    });

    expect(
      registry.get(threads.threadShellAtom({ environmentId, threadId: root.id }))
        ?.hasPendingUserInput,
    ).toBe(false);
    expect(
      registry.get(threads.threadShellAtom({ environmentId, threadId: child.id }))
        ?.hasPendingUserInput,
    ).toBe(true);
    registry.dispose();
  });

  it("leaves switched-off environments out of navigation", () => {
    const { registry, threads, catalogValueAtom } = makeHarness([
      environmentId,
      remoteEnvironmentId,
    ]);
    const dispose = registry.mount(threads.navigationThreadShellsAtom);
    const environmentsOf = () =>
      new Set(registry.get(threads.navigationThreadShellsAtom).map((t) => t.environmentId));
    expect(environmentsOf()).toEqual(new Set([environmentId, remoteEnvironmentId]));

    const setRemoteEnabled = (enabled: boolean) => {
      const catalog = registry.get(catalogValueAtom);
      const entries = new Map(catalog.entries);
      entries.set(remoteEnvironmentId, { ...entries.get(remoteEnvironmentId)!, enabled });
      registry.set(catalogValueAtom, { ...catalog, entries });
    };
    setRemoteEnabled(false);
    expect(environmentsOf()).toEqual(new Set([environmentId]));
    setRemoteEnabled(true);
    expect(environmentsOf()).toEqual(new Set([environmentId, remoteEnvironmentId]));
    dispose();
    registry.dispose();
  });

  it("shares point and list values without retaining an atom for every listed thread", () => {
    const harness = makeHarness();
    const snapshot = {
      ...v2ShellSnapshot,
      threads: Array.from({ length: 200 }, (_, index) => ({
        ...v2ThreadShell,
        id: ThreadId.make(`thread-${index}`),
      })),
    };
    harness.registry.set(harness.snapshotAtom(environmentId), snapshot);
    const listAtom = harness.threads.threadShellsAtom;
    const projectListAtom = harness.threads.threadShellsForProjectRefsAtom([
      { environmentId, projectId: v2ThreadShell.projectId },
    ]);
    const disposeList = harness.registry.mount(listAtom);
    const disposeProjectList = harness.registry.mount(projectListAtom);
    try {
      const before = harness.registry.get(listAtom);
      expect(before).toHaveLength(200);
      expect(harness.registry.get(projectListAtom)).toEqual(before);
      expect(harness.registry.getNodes().size).toBeLessThan(20);
      const firstAtom = harness.threads.threadShellAtom({
        environmentId,
        threadId: snapshot.threads[0]!.id,
      });
      expect(harness.registry.get(firstAtom)).toBe(before[0]);

      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...snapshot,
        snapshotSequence: 1,
        threads: snapshot.threads.map((thread, index) =>
          index === 199 ? { ...thread, title: "Updated last thread" } : thread,
        ),
      });
      const after = harness.registry.get(listAtom);
      expect(after[0]).toBe(before[0]);
      expect(after.at(-1)).not.toBe(before.at(-1));
      expect(after.at(-1)?.title).toBe("Updated last thread");
      expect(harness.registry.get(projectListAtom).at(-1)).toBe(after.at(-1));
      expect(harness.registry.get(firstAtom)).toBe(after[0]);
      expect(harness.registry.getNodes().size).toBeLessThan(20);
    } finally {
      disposeProjectList();
      disposeList();
      harness.registry.dispose();
    }
  });

  it("preserves project memberships on updates and keeps the same thread separate per environment", () => {
    const harness = makeHarness([environmentId, remoteEnvironmentId]);
    const otherThread = {
      ...v2ThreadShell,
      id: ThreadId.make("other-thread"),
      projectId: otherProjectId,
    };
    const snapshot = { ...v2ShellSnapshot, threads: [v2ThreadShell, otherThread] };
    harness.registry.set(harness.snapshotAtom(environmentId), snapshot);
    const membershipAtom = harness.threads.environmentThreadRefsByProjectAtom(environmentId);
    const listAtom = harness.threads.threadShellsForProjectRefsAtom([
      { environmentId: remoteEnvironmentId, projectId: v2ThreadShell.projectId },
      { environmentId, projectId: v2ThreadShell.projectId },
    ]);
    const disposeList = harness.registry.mount(listAtom);
    try {
      const membership = harness.registry.get(membershipAtom);
      const before = harness.registry.get(listAtom);
      expect(before).toHaveLength(2);
      expect(before[0]).not.toBe(before[1]);
      expect(before.map((thread) => thread.environmentId)).toEqual([
        remoteEnvironmentId,
        environmentId,
      ]);

      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...snapshot,
        threads: [v2ThreadShell, { ...otherThread, title: "Changed elsewhere" }],
      });
      expect(harness.registry.get(membershipAtom)).toBe(membership);
      expect(harness.registry.get(listAtom)).toBe(before);

      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...snapshot,
        threads: [{ ...v2ThreadShell, projectId: otherProjectId }, otherThread],
      });
      expect(harness.registry.get(listAtom)).toEqual([before[0]]);
      harness.registry.set(harness.snapshotAtom(remoteEnvironmentId), {
        ...v2ShellSnapshot,
        threads: [],
      });
      expect(harness.registry.get(listAtom)).toEqual([]);
    } finally {
      disposeList();
      harness.registry.dispose();
    }
  });
  it("hides a departed source only when its continuation is listed", () => {
    const sourceThreadId = ThreadId.make("thread-moved-source");
    const destinationThreadId = ThreadId.make("thread-moved-destination");
    const source = {
      environmentId,
      id: sourceThreadId,
      handoff: {
        state: "departed" as const,
        handoffId: "handoff-1",
        environmentId: remoteEnvironmentId,
        label: "Remote",
        threadId: destinationThreadId,
      },
    };
    const destination = { environmentId: remoteEnvironmentId, id: destinationThreadId };

    expect(movedThreadCopyKeys([source])).toEqual(new Set());
    expect(movedThreadCopyKeys([source, destination])).toEqual(
      new Set([threadKey({ environmentId, threadId: sourceThreadId })]),
    );
  });

  it("keeps the navigation list through streaming ticks and follows the run's end", () => {
    const harness = makeHarness();
    const runId = RunId.make("streaming-navigation-run");
    const running: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      itemCount: 1,
      visibleItemCount: 1,
    };
    const idle = { ...v2ThreadShell, id: ThreadId.make("idle-thread") };
    const setThreads = (thread: OrchestrationV2ThreadShell, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads: [idle, thread],
      });
    const at = (seconds: number) => DateTime.add(v2Now, { seconds });
    setThreads(running, 1);
    const listAtom = harness.threads.navigationThreadShellsAtom;
    const dispose = harness.registry.mount(listAtom);
    try {
      const first = harness.registry.get(listAtom);
      expect(first).toHaveLength(2);
      setThreads({ ...running, updatedAt: at(1), itemCount: 4, visibleItemCount: 3 }, 2);
      expect(harness.registry.get(listAtom)).toBe(first);

      setThreads({ ...running, updatedAt: at(2), title: "Renamed" }, 3);
      const renamed = harness.registry.get(listAtom);
      expect(renamed).not.toBe(first);
      expect(renamed[0]).toBe(first[0]);
      expect(renamed[1]?.title).toBe("Renamed");

      setThreads({ ...running, activeRunId: null, status: "completed", updatedAt: at(3) }, 4);
      expect(harness.registry.get(listAtom)[1]?.updatedAt).toBe(DateTime.formatIso(at(3)));
    } finally {
      dispose();
      harness.registry.dispose();
    }
  });

  it("keeps quiet and navigation shells stable through recorded opens while updating live shells", () => {
    const harness = makeHarness();
    const idle: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      status: "idle",
      activeRunId: null,
    };
    const ref = { environmentId, threadId: idle.id };
    const setThread = (thread: OrchestrationV2ThreadShell, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads: [thread],
      });
    setThread(idle, 1);
    const liveAtom = harness.threads.threadShellAtom(ref);
    const quietAtom = harness.threads.quietThreadShellAtom(ref);
    const liveListAtom = harness.threads.threadShellsAtom;
    const quietListAtom = harness.threads.quietThreadShellsAtom;
    const liveNavListAtom = harness.threads.liveNavigationThreadShellsAtom;
    const navListAtom = harness.threads.navigationThreadShellsAtom;
    const dispose = [
      harness.registry.mount(liveAtom),
      harness.registry.mount(quietAtom),
      harness.registry.mount(liveListAtom),
      harness.registry.mount(quietListAtom),
      harness.registry.mount(liveNavListAtom),
      harness.registry.mount(navListAtom),
    ];
    try {
      const quietBefore = harness.registry.get(quietAtom);
      const quietListBefore = harness.registry.get(quietListAtom);
      const navListBefore = harness.registry.get(navListAtom);

      const firstOpen: OrchestrationV2ThreadShell = {
        ...idle,
        opens: { openedAt: 1_000, score: 1, picks: [] },
      };
      setThread(firstOpen, 2);
      expect(harness.registry.get(quietAtom)).toBe(quietBefore);
      expect(harness.registry.get(quietListAtom)).toBe(quietListBefore);
      expect(harness.registry.get(navListAtom)).toBe(navListBefore);
      expect(harness.registry.get(liveAtom)?.opens?.openedAt).toBe(1_000);
      expect(harness.registry.get(liveListAtom)[0]?.opens?.openedAt).toBe(1_000);
      expect(harness.registry.get(liveNavListAtom)[0]?.opens?.openedAt).toBe(1_000);

      const revisit: OrchestrationV2ThreadShell = {
        ...idle,
        opens: {
          openedAt: 2_000,
          score: 1.9,
          picks: [{ query: "perf", at: 2_000 }],
        },
      };
      setThread(revisit, 3);
      expect(harness.registry.get(quietAtom)).toBe(quietBefore);
      expect(harness.registry.get(quietListAtom)).toBe(quietListBefore);
      expect(harness.registry.get(navListAtom)).toBe(navListBefore);
      expect(harness.registry.get(liveAtom)?.opens?.openedAt).toBe(2_000);
      expect(harness.registry.get(liveNavListAtom)[0]?.opens?.openedAt).toBe(2_000);

      const visited = { ...revisit, lastVisitedAt: DateTime.add(v2Now, { seconds: 5 }) };
      setThread(visited, 4);
      expect(harness.registry.get(quietAtom)).not.toBe(quietBefore);
      expect(harness.registry.get(quietListAtom)).not.toBe(quietListBefore);
      expect(harness.registry.get(navListAtom)).not.toBe(navListBefore);

      const renamed = { ...visited, title: "Renamed thread" };
      setThread(renamed, 5);
      expect(harness.registry.get(quietAtom)?.title).toBe("Renamed thread");
      expect(harness.registry.get(quietListAtom)[0]?.title).toBe("Renamed thread");
      expect(harness.registry.get(navListAtom)[0]?.title).toBe("Renamed thread");
    } finally {
      for (const unmount of dispose) unmount();
      harness.registry.dispose();
    }
  });
});
