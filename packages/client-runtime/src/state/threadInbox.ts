import { threadRuntimeHasActiveWork } from "./threadExecution.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  activeOrderKeyAt,
  sortActiveThreadsByOrderKey,
  toSortableTimestamp,
} from "./threadSort.ts";

// Working section beta, shared so web and mobile fold and order the inbox the
// same way. Off by default; each client owns its own toggle.

type WorkingThreadInput = Pick<
  EnvironmentThreadShell,
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "interactionMode"
  | "latestRun"
  | "runtime"
>;

/** Threads busy with work that does not need the user fold into the Working
    section: a running run, or one stopped with background work that will wake
    it. Approvals, questions, plan prompts, and failures stay in the inbox. */
export function isThreadWorking(thread: WorkingThreadInput): boolean {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return false;
  if (
    !threadRuntimeHasActiveWork(thread.runtime, thread.latestRun) &&
    thread.runtime?.status !== "idle"
  ) {
    return false;
  }
  // A plan prompt outranks lingering background work: the user has to act on it.
  const run = thread.latestRun;
  const runSettled =
    run !== null &&
    run.status !== "preparing" &&
    run.status !== "queued" &&
    run.status !== "starting" &&
    run.status !== "running" &&
    run.status !== "waiting" &&
    thread.runtime?.activeRunId !== run.runId;
  return !(thread.interactionMode === "plan" && thread.hasActionableProposedPlan && runSettled);
}

type InboxThreadInput = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "createdAt" | "unsettledAt" | "latestRun"
> &
  Partial<Pick<EnvironmentThreadShell, "activeOrderKey" | "activeOrderAt">>;

const ORDER_CLOCK_SKEW_MS = 60_000;

export function inboxThreadSortKey(thread: InboxThreadInput, observedReturnAt?: number): string {
  const returnedAt = Math.max(
    toSortableTimestamp(thread.createdAt) ?? 0,
    toSortableTimestamp(thread.unsettledAt ?? undefined) ?? 0,
    toSortableTimestamp(thread.latestRun?.requestedAt ?? undefined) ?? 0,
    toSortableTimestamp(thread.latestRun?.completedAt ?? undefined) ?? 0,
  );
  const orderedAt = toSortableTimestamp(thread.activeOrderAt ?? undefined);
  // No stamp: saved before Working allowed moves, or by a server too old to stamp. Sort by return.
  // The tracker drops an observed return when it sees a later move, so one still here is newer
  // than the move. Comparing it to the stamp would mix two clocks.
  if (
    thread.activeOrderKey == null ||
    orderedAt === null ||
    returnedAt > orderedAt ||
    observedReturnAt !== undefined
  ) {
    return activeOrderKeyAt(Math.max(returnedAt, observedReturnAt ?? 0));
  }
  // A midpoint above the first row can sort years into the future. A later return must beat it.
  // The margin keeps a drop above a fresh return in place when the two servers' clocks differ.
  const top = activeOrderKeyAt(orderedAt + ORDER_CLOCK_SKEW_MS);
  return thread.activeOrderKey < top ? top : thread.activeOrderKey;
}

/** The inbox lists threads newest first by when each last came back to the
    user, so a thread that leaves the Working section lands on top.
    `observedReturnAt` adds returns the server does not stamp, such as an
    approval request mid-turn or background work ending. */
export function sortInboxThreadsByReturn<T extends InboxThreadInput>(
  threads: readonly T[],
  observedReturnAt?: (thread: T) => number | undefined,
): T[] {
  return sortActiveThreadsByOrderKey(threads, (thread) =>
    inboxThreadSortKey(thread, observedReturnAt?.(thread)),
  );
}

type WorkingSortInput = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "createdAt" | "latestRun" | "latestUserAuthoredMessageAt"
>;

/** The Working section lists threads newest first by the last message the
    user sent. Runs ending and wakes (background results, delegated results,
    PR watches) do not move a row, so the order stays put while agents finish
    and resume. Servers without the authored stamp fall back to the latest
    run's request time. */
export function sortWorkingThreadsBySend<T extends WorkingSortInput>(threads: readonly T[]): T[] {
  const timestamps = new Map(
    threads.map((thread) => [
      thread,
      Math.max(
        toSortableTimestamp(thread.createdAt) ?? 0,
        toSortableTimestamp(
          (thread.latestUserAuthoredMessageAt === undefined
            ? thread.latestRun?.requestedAt
            : thread.latestUserAuthoredMessageAt) ?? undefined,
        ) ?? 0,
      ),
    ]),
  );
  return sortNewestFirst(threads, timestamps);
}

function sortNewestFirst<T extends Pick<EnvironmentThreadShell, "id" | "environmentId">>(
  threads: readonly T[],
  timestamps: ReadonlyMap<T, number>,
): T[] {
  return [...threads].sort(
    (left, right) =>
      timestamps.get(right)! - timestamps.get(left)! ||
      left.id.localeCompare(right.id) ||
      left.environmentId.localeCompare(right.environmentId),
  );
}

/**
 * Remembers when this client saw each thread leave the Working section. Keep
 * one at module scope so the inbox order survives routes that unmount the
 * list. Call `observe` with every thread shell on each list rebuild, or with
 * null to reset while the beta is off. The first call only takes a baseline,
 * so mounting never reshuffles the inbox.
 */
export function createInboxReturnTracker() {
  const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
    `${thread.environmentId}:${thread.id}`;
  let lastWorkingKeys: ReadonlySet<string> | null = null;
  const lastOrderedAt = new Map<string, string | null>();
  const returns = new Map<string, number>();
  return {
    observe(threads: ReadonlyArray<WorkingThreadInput & InboxThreadInput> | null): void {
      if (threads === null) {
        lastWorkingKeys = null;
        lastOrderedAt.clear();
        returns.clear();
        return;
      }
      const working = new Set<string>();
      const present = new Set<string>();
      // The moment this client saw the change is the data; there is no
      // server stamp to read instead.
      // @effect-diagnostics-next-line globalDate:off
      const at = Date.now();
      for (const thread of threads) {
        const key = keyOf(thread);
        present.add(key);
        if (isThreadWorking(thread)) working.add(key);
        else if (lastWorkingKeys?.has(key)) {
          const completedAt = toSortableTimestamp(thread.latestRun?.completedAt ?? undefined);
          returns.set(key, completedAt ?? at);
        }
        // A move seen after the return replaces it, whatever the client and server clocks say.
        const orderedAt = thread.activeOrderAt ?? null;
        if (lastOrderedAt.has(key) && lastOrderedAt.get(key) !== orderedAt) {
          returns.delete(key);
        }
        lastOrderedAt.set(key, orderedAt);
      }
      // Drop deleted threads so the map stays bounded by the live thread list.
      for (const key of returns.keys()) {
        if (!present.has(key)) returns.delete(key);
      }
      for (const key of lastOrderedAt.keys()) {
        if (!present.has(key)) lastOrderedAt.delete(key);
      }
      lastWorkingKeys = working;
    },
    returnedAt: (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
      returns.get(keyOf(thread)),
  };
}
