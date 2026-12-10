import type {
  ApplicationStoredEvent,
  OrchestrationProjectShell,
  OrchestrationV2ArchivedShellStreamItem,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellPatch,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import {
  OrchestrationProjectShell as ProjectShellSchema,
  OrchestrationV2ThreadShell as ThreadShellSchema,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import type { ShellChanges } from "./ShellChangeLog.ts";

const SHELL_RESUME_MAX_GAP = 1_000;
const SHELL_REPLAY_PAYLOAD_BUDGET_BYTES = 8 * 1024 * 1024;

/**
 * How a shell resume catches up from a cursor: replay the events through `throughSequence`, read
 * the current rows of what changed through it, or take a snapshot.
 */
export type ShellResumePlan =
  | { readonly kind: "snapshot" }
  | { readonly kind: "events"; readonly throughSequence: number }
  | ({ readonly kind: "changes" } & ShellChanges);

/**
 * Plans a shell resume from a cursor: uses persisted event replay within budget, falls back to the
 * in-memory change log past event/byte caps, and falls back to a full snapshot otherwise.
 */
export const planShellResume = Effect.fnUntraced(function* (
  events: Pick<
    OrchestrationEventStore.OrchestrationEventStore["Service"],
    "getReplayStats" | "prunedThroughSequence" | "shellChangesAfter"
  >,
  afterSequence: number,
  headSequence: number,
) {
  if (afterSequence === headSequence) {
    return { kind: "events", throughSequence: headSequence } satisfies ShellResumePlan;
  }
  const replayGap = headSequence - afterSequence;
  if (replayGap < 0) return { kind: "snapshot" } satisfies ShellResumePlan;
  if (afterSequence < (yield* events.prunedThroughSequence)) {
    return { kind: "snapshot" } satisfies ShellResumePlan;
  }
  if (replayGap <= SHELL_RESUME_MAX_GAP) {
    const stats = yield* events.getReplayStats({ afterSequence, throughSequence: headSequence });
    if (stats.rawPayloadBytes <= SHELL_REPLAY_PAYLOAD_BUDGET_BYTES) {
      return { kind: "events", throughSequence: headSequence } satisfies ShellResumePlan;
    }
    yield* Effect.logDebug("orchestration replay over its payload budget", {
      afterSequence,
      headSequence,
      replayGap,
      eventCount: stats.eventCount,
      payloadBytes: stats.rawPayloadBytes,
      payloadBudgetBytes: SHELL_REPLAY_PAYLOAD_BUDGET_BYTES,
    });
  }
  const changes = yield* events.shellChangesAfter(afterSequence);
  return changes === undefined || changes.throughSequence < headSequence
    ? ({ kind: "snapshot" } satisfies ShellResumePlan)
    : ({ kind: "changes", ...changes } satisfies ShellResumePlan);
});

/** Build the regular navigation shell without duplicating the archive dataset. */
export function buildActiveShellSnapshot(input: {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly threads: OrchestrationV2ThreadShellSnapshot;
  readonly snapshotSequence: number;
}): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: input.threads.schemaVersion,
    snapshotSequence: input.snapshotSequence,
    projects: input.projects,
    threads: input.threads.threads,
    archivedThreads: [],
  };
}

export type ShellApplicationEvent =
  | Pick<
      Extract<ApplicationStoredEvent, { readonly aggregateKind: "project" }>,
      "aggregateKind" | "aggregateId" | "type" | "sequence"
    >
  | {
      readonly sequence: number;
      readonly event: Pick<OrchestrationV2StoredEvent["event"], "threadId">;
    };

/** Shell updates refetch an aggregate; drop transcript bodies before retaining an event. */
export function toShellApplicationEvent(stored: ApplicationStoredEvent): ShellApplicationEvent {
  return "aggregateKind" in stored
    ? {
        aggregateKind: stored.aggregateKind,
        aggregateId: stored.aggregateId,
        type: stored.type,
        sequence: stored.sequence,
      }
    : { sequence: stored.sequence, event: { threadId: stored.event.threadId } };
}

/** Keep only the newest shell-relevant event per project/thread aggregate. */
export function coalesceShellApplicationEvents<A extends ShellApplicationEvent>(
  events: ReadonlyArray<A>,
): ReadonlyArray<A> {
  const latestByAggregate = new Map<string, A>();
  for (const stored of events) {
    const key =
      "aggregateKind" in stored
        ? `project:${stored.aggregateId}`
        : `thread:${stored.event.threadId}`;
    latestByAggregate.set(key, stored);
  }
  return Array.from(latestByAggregate.values()).sort(
    (left, right) => left.sequence - right.sequence,
  );
}

/**
 * Emit the initial shell prefix strictly first, then merge the post-prefix
 * tail with enrichment refreshes. Prevents a newer marked enrichment from
 * landing before the unmarked authoritative initial snapshot.
 */
export function composeShellStreamWithEnrichment<A, E, R, A2, E2, R2, A3, E3, R3>(input: {
  readonly initial: Stream.Stream<A, E, R>;
  readonly tail: Stream.Stream<A2, E2, R2>;
  readonly enrichment: Stream.Stream<A3, E3, R3>;
}): Stream.Stream<A | A2 | A3, E | E2 | E3, R | R2 | R3> {
  return Stream.concat(input.initial, Stream.merge(input.tail, input.enrichment));
}

const sameProjects = Schema.toEquivalence(Schema.Array(ProjectShellSchema));

/** Drop repeated metadata refreshes within one subscription, preserving resolution progress. */
export function dedupeShellEnrichment<E, R>(
  stream: Stream.Stream<OrchestrationV2ShellStreamItem, E, R>,
): Stream.Stream<OrchestrationV2ShellStreamItem, E, R> {
  return Stream.suspend(() => {
    let previous:
      | {
          readonly projects: ReadonlyArray<OrchestrationProjectShell>;
          readonly roots: ReadonlySet<string>;
        }
      | undefined;
    return stream.pipe(
      Stream.filter((item) => {
        if (item.kind !== "snapshot") {
          // A project delta may change which projects/identities a later refresh repairs.
          if (item.kind === "project.updated" || item.kind === "project.removed")
            previous = undefined;
          return true;
        }
        if (
          item.resolvedRepositoryIdentityRoots === undefined ||
          item.snapshot.threads.length > 0 ||
          item.snapshot.archivedThreads.length > 0
        ) {
          previous = undefined;
          return true;
        }
        const roots = new Set(item.resolvedRepositoryIdentityRoots);
        const prior = previous;
        if (
          prior !== undefined &&
          roots.size === prior.roots.size &&
          [...roots].every((root) => prior.roots.has(root)) &&
          sameProjects(prior.projects, item.snapshot.projects)
        )
          return false;
        previous = { projects: item.snapshot.projects, roots };
        return true;
      }),
    );
  });
}

/** Build a shell snapshot stream item for a batched enrichment completion. */
export function shellStreamItemFromEnrichmentRefresh(input: {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly changes: ReadonlyArray<{ readonly workspaceRoot: string }>;
}): Extract<OrchestrationV2ShellStreamItem, { readonly kind: "snapshot" }> {
  const resolvedRepositoryIdentityRoots = [
    ...new Set(input.changes.map((change) => change.workspaceRoot)),
  ];
  return {
    kind: "snapshot",
    snapshot: {
      ...input.snapshot,
      projects: input.snapshot.projects.filter((project) =>
        resolvedRepositoryIdentityRoots.includes(project.workspaceRoot),
      ),
      threads: [],
      archivedThreads: [],
    },
    resolvedRepositoryIdentityRoots,
  };
}

function enrichmentSnapshotItem(
  snapshot: OrchestrationV2ShellSnapshot,
  roots: ReadonlyArray<string>,
): Extract<OrchestrationV2ShellStreamItem, { readonly kind: "snapshot" }> {
  const uniqueRoots = [...new Set(roots)];
  return {
    kind: "snapshot",
    snapshot: {
      ...snapshot,
      projects: snapshot.projects.filter((project) => uniqueRoots.includes(project.workspaceRoot)),
      threads: [],
      archivedThreads: [],
    },
    resolvedRepositoryIdentityRoots: uniqueRoots,
  };
}

/**
 * Initial subscribe frames: always emit the unmarked authoritative snapshot,
 * then a same-sequence enrichment frame only when some roots resolved to null
 * so clients clear a stale cached identity.
 */
export function shellStreamItemsFromInitialSnapshot(input: {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
}): ReadonlyArray<Extract<OrchestrationV2ShellStreamItem, { readonly kind: "snapshot" }>> {
  const authoritative = {
    kind: "snapshot" as const,
    snapshot: input.snapshot,
  };
  if (input.resolvedRepositoryIdentityRoots.length === 0) {
    return [authoritative];
  }
  const hasResolvedIdentity = (root: string) => {
    let matched = false;
    for (const project of input.snapshot.projects) {
      if (project.workspaceRoot !== root) continue;
      matched = true;
      if (project.repositoryIdentity == null) return false;
    }
    return matched;
  };
  const rootsToConfirmNull = [...new Set(input.resolvedRepositoryIdentityRoots)].filter(
    (root) => !hasResolvedIdentity(root),
  );
  if (rootsToConfirmNull.length === 0) {
    return [authoritative];
  }
  return [authoritative, enrichmentSnapshotItem(input.snapshot, rootsToConfirmNull)];
}

/** Resume after HTTP/cache hydration with metadata only, never another full shell body. */
export function shellStreamItemsFromResumeSnapshot(input: {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
}): ReadonlyArray<Extract<OrchestrationV2ShellStreamItem, { readonly kind: "snapshot" }>> {
  if (input.resolvedRepositoryIdentityRoots.length === 0) {
    return [];
  }
  return [enrichmentSnapshotItem(input.snapshot, input.resolvedRepositoryIdentityRoots)];
}

const sameThreadShell = Schema.toEquivalence(ThreadShellSchema);

/** How long an unchanged thread shell may go unsent on a live subscription. */
const UNCHANGED_THREAD_SHELL_RESEND_MS = 5_000;
const MAX_SHELL_PATCH_FIELDS = 12;
const MAX_TRACKED_SHELL_THREADS = 2_048;

function shellValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  if (DateTime.isDateTime(left) && DateTime.isDateTime(right)) {
    return DateTime.toEpochMillis(left) === DateTime.toEpochMillis(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index++) {
      if (!shellValuesEqual(left[index], right[index])) return false;
    }
    return true;
  }
  const leftObj = left as Readonly<Record<string, unknown>>;
  const rightObj = right as Readonly<Record<string, unknown>>;
  let leftCount = 0;
  for (const key of Object.keys(leftObj)) {
    if (leftObj[key] === undefined) continue;
    leftCount++;
    if (!shellValuesEqual(leftObj[key], rightObj[key])) return false;
  }
  let rightCount = 0;
  for (const key of Object.keys(rightObj)) {
    if (rightObj[key] !== undefined) rightCount++;
  }
  return leftCount === rightCount;
}

/**
 * Computes a sparse field patch between two versions of the same thread shell, or `null` when
 * a key became undefined or too many fields changed (calling for a full `thread.updated` row).
 */
export function diffThreadShell(
  previous: OrchestrationV2ThreadShell,
  next: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadShellPatch | null {
  if (previous.id !== next.id) return null;
  const prevRecord = previous as Readonly<Record<string, unknown>>;
  const nextRecord = next as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(prevRecord)) {
    if (key === "id") continue;
    if (prevRecord[key] !== undefined && nextRecord[key] === undefined) return null;
  }
  const patch: Record<string, unknown> = {};
  let changed = 0;
  for (const key of Object.keys(nextRecord)) {
    if (key === "id") continue;
    const nextValue = nextRecord[key];
    if (nextValue === undefined) continue;
    if (shellValuesEqual(prevRecord[key], nextValue)) continue;
    changed++;
    if (changed > MAX_SHELL_PATCH_FIELDS) return null;
    patch[key] = nextValue;
  }
  return patch as OrchestrationV2ThreadShellPatch;
}

interface TrackedShellEntry {
  readonly thread: OrchestrationV2ThreadShell;
  readonly sentAt: number;
}

function rememberSentThread(
  lastSent: Map<OrchestrationV2ThreadShell["id"], TrackedShellEntry>,
  thread: OrchestrationV2ThreadShell,
  sentAt: number,
): void {
  lastSent.delete(thread.id);
  lastSent.set(thread.id, { thread, sentAt });
  if (lastSent.size > MAX_TRACKED_SHELL_THREADS) {
    const oldest = lastSent.keys().next().value;
    if (oldest !== undefined) lastSent.delete(oldest);
  }
}

interface ShellStreamWireOptions {
  readonly compactShell?: boolean;
  readonly compactIds?: boolean;
  readonly acceptShellDeltas?: boolean;
}

/**
 * Applies opt-in wire compaction (`compactShell`, `compactIds`) and sparse delta delivery
 * (`cursor` heartbeats and `thread.patched` diffs) after slow-client buffering so buffered
 * full rows never drop earlier patch fields.
 */
export function applyShellStreamWireOptions<E, R>(
  stream: Stream.Stream<OrchestrationV2ShellStreamItem, E, R>,
  options: ShellStreamWireOptions,
): Stream.Stream<OrchestrationV2ShellStreamItem, E, R> {
  const compactShell = options.compactShell === true;
  const compactIds = options.compactIds === true;
  const acceptShellDeltas = options.acceptShellDeltas === true;
  if (!compactShell && !compactIds && !acceptShellDeltas) return stream;
  // Transform per chunk so rechunked replay+synchronized batches stay in one RPC frame.
  return stream.pipe(
    Stream.mapAccumArrayEffect(
      () => new Map<OrchestrationV2ThreadShell["id"], TrackedShellEntry>(),
      (lastSent, items) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          const sent: Array<OrchestrationV2ShellStreamItem> = [];
          for (const item of items) {
            switch (item.kind) {
              case "snapshot": {
                if (acceptShellDeltas && item.resolvedRepositoryIdentityRoots === undefined) {
                  lastSent.clear();
                  for (const thread of item.snapshot.threads) {
                    rememberSentThread(lastSent, thread, now);
                  }
                }
                sent.push({
                  ...item,
                  ...(compactShell ? { compactShell: true as const } : {}),
                  ...(compactIds ? { idTable: true as const } : {}),
                });
                break;
              }
              case "project.updated":
                sent.push(compactShell ? { ...item, compactShell: true as const } : item);
                break;
              case "thread.removed":
                lastSent.delete(item.threadId);
                sent.push(item);
                break;
              case "thread.updated": {
                const fullItem = {
                  kind: "thread.updated" as const,
                  sequence: item.sequence,
                  location: item.location,
                  thread: item.thread,
                  ...(compactShell ? { compactShell: true as const } : {}),
                };
                if (item.location !== "active") {
                  lastSent.delete(item.thread.id);
                  sent.push(fullItem);
                  break;
                }
                if (!acceptShellDeltas) {
                  sent.push(fullItem);
                  break;
                }
                const previous = lastSent.get(item.thread.id);
                if (previous !== undefined) {
                  if (
                    now - previous.sentAt < UNCHANGED_THREAD_SHELL_RESEND_MS &&
                    sameThreadShell(
                      { ...item.thread, updatedAt: previous.thread.updatedAt },
                      previous.thread,
                    )
                  ) {
                    break;
                  }
                  const patch = diffThreadShell(previous.thread, item.thread);
                  if (patch !== null) {
                    rememberSentThread(lastSent, item.thread, now);
                    sent.push(
                      Object.keys(patch).length === 0
                        ? { kind: "cursor" as const, sequence: item.sequence }
                        : {
                            kind: "thread.patched" as const,
                            sequence: item.sequence,
                            location: item.location,
                            threadId: item.thread.id,
                            patch,
                          },
                    );
                    break;
                  }
                }
                rememberSentThread(lastSent, item.thread, now);
                sent.push(fullItem);
                break;
              }
              default:
                sent.push(item);
                break;
            }
          }
          return [lastSent, sent] as const;
        }),
    ),
  );
}

/**
 * Drop live `thread.updated` deltas whose shell matches the last one this
 * subscription sent, apart from `updatedAt`. Every thread event bumps
 * `updatedAt`, so tool output and streaming text alone used to send the full,
 * otherwise unchanged shell once per batch.
 *
 * A skipped delta leaves the client cursor behind, and a resume replays the
 * events after that cursor. So an unchanged shell is still sent once its last
 * send is `UNCHANGED_THREAD_SHELL_RESEND_MS` old. That bounds both the replay
 * and how stale the client's `updatedAt` can get.
 */
export function skipUnchangedThreadShells<E, R>(
  stream: Stream.Stream<OrchestrationV2ShellStreamItem, E, R>,
): Stream.Stream<OrchestrationV2ShellStreamItem, E, R> {
  return Stream.suspend(() => {
    const lastSent = new Map<
      OrchestrationV2ThreadShell["id"],
      { readonly thread: OrchestrationV2ThreadShell; readonly sentAt: number }
    >();
    return stream.pipe(
      Stream.filterEffect((item) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          if (item.kind === "snapshot") {
            // The client now holds the snapshot's rows, not the ones sent before it.
            if (item.resolvedRepositoryIdentityRoots === undefined) lastSent.clear();
            return true;
          }
          if (item.kind === "thread.removed") {
            lastSent.delete(item.threadId);
            return true;
          }
          if (item.kind !== "thread.updated") return true;
          const previous = lastSent.get(item.thread.id);
          if (
            previous !== undefined &&
            now - previous.sentAt < UNCHANGED_THREAD_SHELL_RESEND_MS &&
            sameThreadShell(
              { ...item.thread, updatedAt: previous.thread.updatedAt },
              previous.thread,
            )
          ) {
            return false;
          }
          lastSent.set(item.thread.id, { thread: item.thread, sentAt: now });
          return true;
        }),
      ),
    );
  });
}

/** Keep only the newest stored event per thread within a coalescing window. */
export function coalesceStoredThreadEvents(
  events: ReadonlyArray<OrchestrationV2StoredEvent>,
): ReadonlyArray<OrchestrationV2StoredEvent> {
  const latestByThreadId = new Map<string, OrchestrationV2StoredEvent>();
  for (const stored of events) {
    latestByThreadId.set(stored.event.threadId, stored);
  }
  return Array.from(latestByThreadId.values()).sort(
    (left, right) => left.sequence - right.sequence,
  );
}

/**
 * Converts a committed event and the affected thread's current shell into one
 * delta. `shell` is null when the thread is deleted or unknown.
 */
export function shellStreamItemFromThreadShell(input: {
  readonly stored: Extract<ShellApplicationEvent, { readonly event: unknown }>;
  readonly shell: OrchestrationV2ThreadShell | null;
}): Exclude<OrchestrationV2ShellStreamItem, { readonly kind: "snapshot" }> {
  if (input.shell !== null) {
    if (input.shell.archivedAt !== null) {
      return {
        kind: "thread.removed",
        sequence: input.stored.sequence,
        location: "active",
        threadId: input.shell.id,
      };
    }
    return {
      kind: "thread.updated",
      sequence: input.stored.sequence,
      location: "active",
      thread: input.shell,
    };
  }

  return {
    kind: "thread.removed",
    sequence: input.stored.sequence,
    location: "active",
    threadId: input.stored.event.threadId,
  };
}

/** Converts a committed event into an archive-only delta when it changes archive membership. */
export function archivedShellStreamItemFromThreadShell(input: {
  readonly stored: OrchestrationV2StoredEvent;
  readonly shell: OrchestrationV2ThreadShell | null;
}): Exclude<OrchestrationV2ArchivedShellStreamItem, { readonly kind: "snapshot" }> | null {
  if (input.shell !== null && input.shell.archivedAt !== null) {
    return {
      kind: "thread.updated",
      sequence: input.stored.sequence,
      thread: input.shell,
    };
  }
  if (
    input.stored.event.type === "thread.unarchived" ||
    (input.stored.event.type === "thread.deleted" && input.stored.event.payload.archivedAt !== null)
  ) {
    return {
      kind: "thread.removed",
      sequence: input.stored.sequence,
      threadId: input.stored.event.threadId,
    };
  }
  return null;
}
