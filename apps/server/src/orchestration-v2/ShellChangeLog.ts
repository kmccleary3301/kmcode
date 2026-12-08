import type { ApplicationStoredEvent, ThreadId } from "@t3tools/contracts";

import type { ShellApplicationEvent } from "./ShellStream.ts";

// A changed row costs what a snapshot row does. A cursor with more changed aggregates than this
// takes a full snapshot instead of replaying every changed row individually.
const MAX_CHANGED_AGGREGATES = 50;

type ProjectChange = Extract<ShellApplicationEvent, { readonly aggregateKind: "project" }>;

interface ThreadChange {
  readonly threadId: ThreadId;
  readonly sequence: number;
}

type ShellChange = ProjectChange | ThreadChange;

/** The last change of each project and thread after a cursor, oldest first. */
export interface ShellChanges {
  /** Every change through this sequence is listed, so the live tail resumes after it. */
  readonly throughSequence: number;
  readonly changes: ReadonlyArray<ShellChange>;
}

/**
 * The last change of the most recently changed projects and threads. It answers a cursor only
 * when it holds every change after it: commits publish here in sequence order and AUTOINCREMENT
 * leaves no gaps, so a gap, a repeat or an eviction moves its lower bound past that point.
 */
export function makeShellChangeLog(maxChanges = MAX_CHANGED_AGGREGATES) {
  // Ordered by each key's last change, oldest first.
  const changes = new Map<string, ShellChange>();
  let head: number | undefined;
  let coveredAfter = Number.POSITIVE_INFINITY;

  return {
    /** Records committed events in the order they were published. */
    record(events: ReadonlyArray<ApplicationStoredEvent>): void {
      for (const stored of events) {
        if (head === undefined) {
          coveredAfter = stored.sequence - 1;
        } else if (stored.sequence !== head + 1) {
          coveredAfter = Math.max(coveredAfter, stored.sequence - 1, head);
          if (stored.sequence <= head) continue;
        }
        head = stored.sequence;
        const key =
          "aggregateKind" in stored
            ? `project:${stored.aggregateId}`
            : `thread:${stored.event.threadId}`;
        changes.delete(key);
        changes.set(
          key,
          "aggregateKind" in stored
            ? {
                aggregateKind: stored.aggregateKind,
                aggregateId: stored.aggregateId,
                type: stored.type,
                sequence: stored.sequence,
              }
            : {
                threadId: stored.event.threadId,
                sequence: stored.sequence,
              },
        );
        if (changes.size > maxChanges) {
          const oldestEntry = changes.entries().next().value;
          if (oldestEntry !== undefined) {
            const [oldestKey, oldest] = oldestEntry;
            changes.delete(oldestKey);
            coveredAfter = Math.max(coveredAfter, oldest.sequence);
          }
        }
      }
    },

    /** The changes after a cursor, or undefined when the log cannot vouch for every one. */
    changesAfter(afterSequence: number): ShellChanges | undefined {
      if (head === undefined || afterSequence < coveredAfter || afterSequence > head) {
        return undefined;
      }
      const after: Array<ShellChange> = [];
      for (const change of changes.values()) {
        if (change.sequence > afterSequence) after.push(change);
      }
      return { throughSequence: head, changes: after };
    },
  };
}

/**
 * What replaying the events after `afterSequence` would coalesce to: each key's last change,
 * ordered by sequence.
 */
export function shellReplayFromChanges(
  changes: ReadonlyArray<ShellChange>,
  afterSequence: number,
): ReadonlyArray<ShellApplicationEvent> {
  return changes
    .flatMap((change): ReadonlyArray<ShellApplicationEvent> => {
      if ("aggregateKind" in change) return [change];
      if (change.sequence <= afterSequence) return [];
      return [
        {
          sequence: change.sequence,
          event: { threadId: change.threadId },
        },
      ];
    })
    .sort((left, right) => left.sequence - right.sequence);
}
