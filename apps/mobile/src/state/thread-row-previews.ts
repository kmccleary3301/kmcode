import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadRunWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useCallback, useSyncExternalStore } from "react";

import type * as MobileDatabase from "../persistence/mobile-database";

const CACHE_KIND = "thread-preview";
const CACHE_SCHEMA_VERSION = 1;
const MAX_SOURCE_LENGTH = 2_000;
const MAX_TEXT_LENGTH = 200;

/** The first line of a thread's newest reply, kept so a list row can show it without the thread. */
export interface ThreadRowPreview {
  readonly text: string;
  readonly runId: RunId | null;
  /** When the server built the page this came from, in epoch milliseconds. */
  readonly asOf: number;
}

const StoredThreadRowPreview = Schema.fromJsonString(
  Schema.Struct({
    environmentId: EnvironmentId,
    threadId: ThreadId,
    text: Schema.String,
    runId: Schema.NullOr(RunId),
    asOf: Schema.Number,
  }),
);
const decodeStored = Schema.decodeUnknownOption(StoredThreadRowPreview);
const encodeStored = Schema.encodeSync(StoredThreadRowPreview);

const previews = new Map<string, ThreadRowPreview>();
const listeners = new Map<string, Set<() => void>>();
let database: MobileDatabase.MobileDatabase["Service"] | undefined;

function setPreview(key: string, preview: ThreadRowPreview) {
  const current = previews.get(key);
  if (current && current.asOf > preview.asOf) return false;
  if (current?.text === preview.text && current.runId === preview.runId) {
    if (current.asOf === preview.asOf) return false;
  }
  previews.set(key, preview);
  for (const listener of listeners.get(key) ?? []) listener();
  return true;
}

export function firstPlainLine(markdown: string): string {
  const source = markdown
    .slice(0, MAX_SOURCE_LENGTH)
    // A reply that opens with code says nothing readable in one line; the prose after it does.
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, " ");
  for (const raw of source.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\*\*|__|~~/g, "")
      .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,:;!?])/g, "$1$2")
      .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (/[\p{L}\p{N}]/u.test(line)) return line.slice(0, MAX_TEXT_LENGTH);
  }
  return "";
}

export function threadRowPreviewFromSnapshot(
  snapshot: OrchestrationV2ThreadDetailSnapshot,
): ThreadRowPreview | null {
  let newest: (typeof snapshot.projection.messages)[number] | null = null;
  for (const message of snapshot.projection.messages) {
    if (message.role !== "assistant" || message.text.trim() === "") continue;
    if (newest === null || !DateTime.isLessThan(message.createdAt, newest.createdAt)) {
      newest = message;
    }
  }
  const text = newest === null ? "" : firstPlainLine(newest.text);
  if (newest === null || text === "") return null;
  return {
    text,
    runId: newest.runId,
    asOf: DateTime.toEpochMillis(snapshot.projection.updatedAt),
  };
}

/** Reads the stored lines once, then keeps new ones in the same database. */
export const attachThreadRowPreviews = Effect.fn("ThreadRowPreviews.attach")(function* (
  service: MobileDatabase.MobileDatabase["Service"],
) {
  database = service;
  const payloads = yield* service
    .listCache(CACHE_KIND)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const payload of payloads) {
    const stored = Option.getOrUndefined(decodeStored(payload));
    if (stored) setPreview(threadKey(stored), stored);
  }
});

export const recordThreadRowPreview = Effect.fn("ThreadRowPreviews.record")(function* (
  environmentId: EnvironmentId,
  snapshot: OrchestrationV2ThreadDetailSnapshot,
) {
  const preview = threadRowPreviewFromSnapshot(snapshot);
  if (preview === null) return;
  const threadId = snapshot.projection.thread.id;
  if (!setPreview(threadKey({ environmentId, threadId }), preview)) return;
  yield* (
    database?.saveCache(
      environmentId,
      CACHE_KIND,
      threadId,
      CACHE_SCHEMA_VERSION,
      encodeStored({ environmentId, threadId, ...preview }),
    ) ?? Effect.void
  ).pipe(Effect.ignore);
});

export const removeThreadRowPreview = Effect.fn("ThreadRowPreviews.remove")(function* (
  ref: ScopedThreadRef,
) {
  previews.delete(threadKey(ref));
  yield* (database?.removeCache(ref.environmentId, CACHE_KIND, ref.threadId) ?? Effect.void).pipe(
    Effect.ignore,
  );
});

export function useThreadRowPreview(ref: ScopedThreadRef): ThreadRowPreview | null {
  const key = threadKey(ref);
  const subscribe = useCallback(
    (listener: () => void) => {
      const current = listeners.get(key) ?? new Set();
      listeners.set(key, current.add(listener));
      return () => {
        current.delete(listener);
        if (current.size === 0 && listeners.get(key) === current) listeners.delete(key);
      };
    },
    [key],
  );
  return useSyncExternalStore(subscribe, () => previews.get(key) ?? null);
}

type PreviewedThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "latestRun"> &
  Parameters<typeof isThreadRunWorking>[0];

/** The line for a row, or null once the thread has moved on from the page it came from. */
export function currentThreadRowPreviewText(
  thread: {
    readonly latestRun: Pick<
      NonNullable<PreviewedThread["latestRun"]>,
      "runId" | "completedAt"
    > | null;
  },
  preview: ThreadRowPreview | null,
): string | null {
  if (preview === null) return null;
  const run = thread.latestRun;
  if (run === null || preview.runId === run.runId) return preview.text;
  return run.completedAt !== null && preview.asOf >= Date.parse(run.completedAt)
    ? preview.text
    : null;
}

const REFRESH_WORKING_MS = 90_000;
const MAX_WORKING = 3;
const MAX_IDLE = 6;

/**
 * Threads whose line should be fetched while a list shows: the newest working ones, again after
 * `REFRESH_WORKING_MS`, and the newest others that have no current line, once per run.
 */
export function threadsWantingPreview<Thread extends PreviewedThread>(input: {
  readonly threads: ReadonlyArray<Thread>;
  readonly previewOf: (key: string) => ThreadRowPreview | null;
  /** Keyed by thread; `runId` is the latest run when the fetch started. */
  readonly requested: ReadonlyMap<string, { readonly at: number; readonly runId: string | null }>;
  readonly now: number;
}): ReadonlyArray<Thread> {
  const startedAt = (thread: Thread) =>
    thread.latestRun?.startedAt ?? thread.latestRun?.requestedAt ?? "";
  const newest = input.threads
    .filter((thread) => thread.latestRun !== null)
    .sort((left, right) => startedAt(right).localeCompare(startedAt(left)));
  const working = newest.filter(isThreadRunWorking).slice(0, MAX_WORKING);
  const others = newest
    .filter((thread) => !isThreadRunWorking(thread))
    .slice(0, MAX_IDLE)
    .filter((thread) => {
      const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      return currentThreadRowPreviewText(thread, input.previewOf(key)) === null;
    });
  return [...working, ...others].filter((thread) => {
    const request = input.requested.get(
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    if (request === undefined || request.runId !== thread.latestRun?.runId) return true;
    return isThreadRunWorking(thread) && input.now - request.at >= REFRESH_WORKING_MS;
  });
}

/** Fetches missing lines for `threads`, remembering what it asked for. */
export function makeThreadRowPreviewRefresh(save: (ref: ScopedThreadRef) => void) {
  const requested = new Map<string, { readonly at: number; readonly runId: string | null }>();
  return (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const now = Date.now();
    const wanted = threadsWantingPreview({
      threads,
      previewOf: (key) => previews.get(key) ?? null,
      requested,
      now,
    });
    for (const thread of wanted) {
      const ref = { environmentId: thread.environmentId, threadId: thread.id };
      requested.set(threadKey(ref), { at: now, runId: thread.latestRun?.runId ?? null });
      save(ref);
    }
  };
}
