import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  PeerLinkClientPairingResult,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { deriveRunlessWorkStartedAt, deriveThreadRuntime } from "./state/threadExecution.ts";
import {
  EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
  nextEarlierHistoryContinuationBudget,
  type EarlierHistoryContinuationBudget,
} from "./state/threadHistoryMerge.ts";
import {
  applyThreadHistoryPage,
  applyThreadStreamItem,
  initialThreadStreamState,
  prependThreadHistory,
  type ThreadStreamState,
} from "./state/threadStream.ts";

/** A thread on a linked environment, read through the environment that holds the link. */
export interface LinkedThreadTarget {
  readonly viaEnvironmentId: EnvironmentId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly title: string | null;
}

export type LinkedThreadOpen = "direct" | "linked" | "unavailable";

/** Prefer the client's own connection; otherwise use a link that can read the thread. */
export function resolveLinkedThreadOpen(input: {
  readonly environmentId: EnvironmentId;
  readonly viaEnvironmentId: EnvironmentId;
  readonly own: { readonly connected: boolean } | undefined;
  readonly linked: boolean;
}): LinkedThreadOpen {
  if (input.environmentId === input.viaEnvironmentId) return "direct";
  if (input.own?.connected === true) return "direct";
  if (input.linked) return "linked";
  return input.own === undefined ? "unavailable" : "direct";
}

export type LinkedEnvironmentConnection =
  | { readonly type: "connected" }
  | { readonly type: "unreachable"; readonly label: string }
  | { readonly type: "manual"; readonly label: string; readonly host: string | null };

/** Asks an existing link to pair this client, trying only direct addresses it already knows. */
export async function connectLinkedEnvironment(options: {
  readonly label: string;
  readonly requestPairing: () => Promise<PeerLinkClientPairingResult | null>;
  readonly reaches: (host: string) => Promise<boolean>;
  readonly pair: (input: {
    readonly host: string;
    readonly pairingCode: string;
  }) => Promise<boolean>;
}): Promise<LinkedEnvironmentConnection> {
  const pairing = await options.requestPairing();
  if (pairing === null) return { type: "manual", label: options.label, host: null };
  const { label, urls } = pairing;
  const probes = urls.map((url) =>
    options.reaches(url).then(
      (reached) => (reached ? url : null),
      () => null,
    ),
  );
  let host: string | null = null;
  for (const probe of probes) {
    host = await probe;
    if (host !== null) break;
  }
  if (pairing.type === "unsupported")
    return { type: "manual", label, host: host ?? urls[0] ?? null };
  if (host === null) return { type: "unreachable", label };
  return (await options.pair({ host, pairingCode: pairing.credential }))
    ? { type: "connected" }
    : { type: "manual", label, host };
}

const hasStringField = <K extends string>(value: unknown, key: K): value is Record<K, string> =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, key) === "string";

const isLinkedThreadUnreachable = (error: unknown): boolean =>
  hasStringField(error, "_tag") &&
  error._tag === "PeerLinkThreadReadError" &&
  hasStringField(error, "reason") &&
  error.reason === "unreachable";

export interface LinkedThreadFailure {
  readonly title: string;
  readonly detail: string;
  readonly retryable: boolean;
}

/** A failed read in the user's words, using the server label once it answers with one. */
export function linkedThreadFailure(
  error: unknown,
  names: { readonly via: string; readonly label: string },
): LinkedThreadFailure {
  const via = names.via;
  const serverMessage = hasStringField(error, "message") ? error.message : "";
  if (!hasStringField(error, "_tag") || error._tag !== "PeerLinkThreadReadError") {
    return {
      title: `Could not read this thread through ${via}`,
      detail: serverMessage || `${via} may need an update before it can read linked threads.`,
      retryable: true,
    };
  }
  const retryable = isLinkedThreadUnreachable(error);
  const errorLabel = Reflect.get(error, "label");
  const label = typeof errorLabel === "string" ? errorLabel : names.label;
  const reason = hasStringField(error, "reason") ? error.reason : "";
  switch (reason) {
    case "disabled":
      return {
        title: `Linked environments is off on ${via}`,
        detail: `Turn it on in ${via}'s Settings → Connections to read threads on the machines it links to.`,
        retryable,
      };
    case "unknown_link":
      return {
        title: `${via} is no longer linked to ${label}`,
        detail: `Link it again in ${via}'s Settings → Connections to read its threads from here.`,
        retryable,
      };
    case "expired":
      return {
        title: `The link from ${via} to ${label} expired`,
        detail: `Link it again in ${via}'s Settings → Connections with a new pairing code.`,
        retryable,
      };
    case "rejected":
      return {
        title: `${label} refused the read`,
        detail: serverMessage,
        retryable,
      };
    case "thread_not_found":
      return {
        title: `This thread is no longer on ${label}`,
        detail: "It may have been deleted there.",
        retryable,
      };
    case "incompatible":
      return {
        title: `${label} needs an update`,
        detail: serverMessage,
        retryable,
      };
    default:
      return {
        title: `${label} is not answering ${via}`,
        detail: serverMessage,
        retryable,
      };
  }
}

const WORKING_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** Whether the linked thread has work underway, for the note where its composer would be. */
export function isLinkedThreadWorking(projection: OrchestrationV2ThreadProjection): boolean {
  return (
    WORKING_STATUSES.has(deriveThreadRuntime(projection)?.status ?? "") ||
    deriveRunlessWorkStartedAt(projection) !== null
  );
}

export const LINKED_THREAD_RETRY_MS = 15_000;

type HistoryAnchor = Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">;

interface LinkedHistoryWindow {
  readonly sequence: number;
  readonly cursor: string;
}

interface LinkedHistoryRequest {
  readonly window: LinkedHistoryWindow;
  readonly cursor: string;
  readonly kind: "earlier" | "restore";
  readonly budget: EarlierHistoryContinuationBudget;
}

function includesHistoryAnchor(rows: ReadonlyArray<HistoryAnchor>, anchor: HistoryAnchor): boolean {
  return rows.some(
    (row) =>
      row.sourceThreadId === anchor.sourceThreadId && row.sourceItemId === anchor.sourceItemId,
  );
}

/** A linked thread as its view holds it: the thread's own stream, reduced as any thread's is. */
export interface LinkedThreadView {
  readonly thread: ThreadStreamState;
  readonly error: unknown;
  readonly history: { readonly loading: boolean; readonly failed: boolean };
  readonly loadedHistory: {
    readonly window: LinkedHistoryWindow;
    readonly nextCursor: string | null;
    readonly restoreThrough: HistoryAnchor | null;
  } | null;
  readonly loadEarlier: () => void;
}

/** Retains loaded rows while a reopened stream waits for its next snapshot. */
export const keepLinkedThreadView = (
  kept: LinkedThreadView | null,
  next: LinkedThreadView,
): LinkedThreadView =>
  next.thread.projection !== null || kept === null || kept.thread.projection === null
    ? next
    : {
        ...next,
        thread: { ...kept.thread, historyCursor: null },
        loadedHistory: kept.loadedHistory,
      };

/** Follows a linked environment thread and retries temporary unreachable reads while preserving it. */
export const followLinkedThread = <E, R, E2, R2>(source: {
  readonly items: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>;
  readonly historyPage: (cursor: string) => Effect.Effect<OrchestrationV2ThreadHistoryPage, E2, R2>;
  readonly previous?: LinkedThreadView | null;
}): Stream.Stream<LinkedThreadView, E, R | R2> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<LinkedHistoryRequest | null>();
      let requested = false;
      let previous = source.previous ?? null;
      let snapshotWindow: LinkedHistoryWindow | null = null;
      const requestPage = (
        window: LinkedHistoryWindow,
        cursor: string,
        kind: LinkedHistoryRequest["kind"],
        budget: EarlierHistoryContinuationBudget = EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET,
      ) => {
        requested = true;
        Queue.offerUnsafe(requests, { window, cursor, kind, budget });
      };
      let view: LinkedThreadView = {
        thread: initialThreadStreamState,
        error: null,
        history: { loading: false, failed: false },
        loadedHistory: null,
        loadEarlier: () => {
          const cursor = view.thread.historyCursor;
          if (requested || snapshotWindow === null || cursor === null) return;
          requestPage(snapshotWindow, cursor, "earlier");
        },
      };
      const show = (patch: Partial<LinkedThreadView>) => {
        view = { ...view, ...patch };
        return view;
      };

      const onItem = (item: OrchestrationV2ThreadStreamItem) => {
        let thread = applyThreadStreamItem(view.thread, item);
        if (item.kind !== "snapshot") return show({ thread, error: null });

        const kept = view.thread.projection === null ? previous : view;
        previous = null;
        const loaded = kept?.loadedHistory;
        const window =
          thread.historyCursor === null
            ? null
            : { sequence: thread.sequence, cursor: thread.historyCursor };
        let loadedHistory: LinkedThreadView["loadedHistory"] = null;
        if (window && kept?.thread.projection && loaded) {
          if (
            kept.thread.sequence === window.sequence &&
            (window.sequence > loaded.window.sequence || window.cursor === loaded.window.cursor)
          ) {
            thread = prependThreadHistory(
              thread,
              {
                items: kept.thread.projection.visibleTurnItems,
                subagents: kept.thread.projection.subagents,
              },
              loaded.nextCursor,
            );
            loadedHistory = { ...loaded, window };
          } else if (window.sequence > kept.thread.sequence) {
            const oldest = loaded.restoreThrough ?? kept.thread.projection.visibleTurnItems[0];
            if (oldest && !includesHistoryAnchor(item.projection.visibleTurnItems, oldest)) {
              const { sourceThreadId, sourceItemId } = oldest;
              loadedHistory = {
                window,
                nextCursor: window.cursor,
                restoreThrough: { sourceThreadId, sourceItemId },
              };
            }
          }
        }

        snapshotWindow = window;
        requested = false;
        if (window && thread.historyCursor !== null && loadedHistory?.restoreThrough) {
          requestPage(window, thread.historyCursor, "restore");
        } else {
          Queue.offerUnsafe(requests, null);
        }
        return show({
          thread,
          loadedHistory,
          history: { loading: requested, failed: false },
          error: null,
        });
      };

      const attempt = (): Stream.Stream<
        | { readonly kind: "item"; readonly item: OrchestrationV2ThreadStreamItem }
        | { readonly kind: "unreachable"; readonly error: E },
        E,
        R
      > =>
        source.items.pipe(
          Stream.map((item) => ({ kind: "item" as const, item })),
          Stream.catch((error) =>
            isLinkedThreadUnreachable(error)
              ? Stream.make({ kind: "unreachable" as const, error }).pipe(
                  Stream.concat(
                    Stream.unwrap(Effect.sleep(LINKED_THREAD_RETRY_MS).pipe(Effect.map(attempt))),
                  ),
                )
              : Stream.fail(error),
          ),
        );

      const earlier = Stream.fromQueue(requests).pipe(
        Stream.switchMap((request) =>
          request === null
            ? Stream.empty
            : Stream.make({ kind: "loading" as const, request }).pipe(
                Stream.concat(
                  Stream.fromEffect(
                    source.historyPage(request.cursor).pipe(
                      Effect.result,
                      Effect.map((page) => ({ kind: "page" as const, request, page })),
                    ),
                  ),
                ),
              ),
        ),
      );

      return Stream.merge(attempt(), earlier, { haltStrategy: "left" }).pipe(
        Stream.filterMap((update) => {
          if (update.kind === "item") return Result.succeed(onItem(update.item));
          if (update.kind === "unreachable") return Result.succeed(show({ error: update.error }));
          const { window, cursor } = update.request;
          if (snapshotWindow !== window || view.thread.historyCursor !== cursor) {
            return Result.failVoid;
          }
          if (update.kind === "loading") {
            return view.history.loading
              ? Result.failVoid
              : Result.succeed(show({ history: { loading: true, failed: false } }));
          }
          requested = false;
          const page = update.page;
          if (
            Result.isFailure(page) ||
            page.success.snapshotSequence < window.sequence ||
            (page.success.hasMoreHistory && page.success.nextCursor === cursor)
          ) {
            return Result.succeed(show({ history: { loading: false, failed: true } }));
          }

          const thread = applyThreadHistoryPage(view.thread, cursor, page.success);
          let restoreThrough = view.loadedHistory?.restoreThrough ?? null;
          const nextCursor = thread.historyCursor;
          if (
            restoreThrough !== null &&
            (nextCursor === null ||
              includesHistoryAnchor(thread.projection?.visibleTurnItems ?? [], restoreThrough))
          ) {
            restoreThrough = null;
          }
          if (restoreThrough !== null && nextCursor !== null) {
            requestPage(window, nextCursor, "restore");
          } else if (
            update.request.kind === "earlier" &&
            nextCursor !== null &&
            nextCursor !== cursor
          ) {
            const nextBudget = nextEarlierHistoryContinuationBudget(
              page.success,
              update.request.budget,
            );
            if (nextBudget !== null) {
              requestPage(window, nextCursor, "earlier", nextBudget);
            }
          }
          return Result.succeed(
            show({
              thread,
              loadedHistory: { window, nextCursor, restoreThrough },
              history: { loading: requested, failed: false },
            }),
          );
        }),
      );
    }),
  );
