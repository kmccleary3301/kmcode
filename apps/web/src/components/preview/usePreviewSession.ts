"use client";

import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type PreviewEvent,
  type PreviewListResult,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  applyPreviewServerEvent,
  previewStateAtom,
  readThreadPreviewState,
  reconcilePreviewServerSessions,
} from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";

class PreviewSessionThreadKeyParseError extends Schema.TaggedError<PreviewSessionThreadKeyParseError>()(
  "PreviewSessionThreadKeyParseError",
  { threadKey: Schema.String },
) {
  override get message(): string {
    return `Invalid scoped preview thread key: ${this.threadKey}`;
  }
}

export const PREVIEW_SESSION_SYNC_IDLE_TTL_MS = 5 * 60_000;

export function createPreviewSessionSyncAtom<EList = unknown, EEvents = unknown>(deps: {
  readonly list: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId };
  }) => Atom.Atom<AsyncResult.AsyncResult<PreviewListResult, EList>>;
  readonly events: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<AsyncResult.AsyncResult<PreviewEvent, EEvents>>;
  readonly idleTtlMs?: number;
}) {
  const idleTtlMs = deps.idleTtlMs ?? PREVIEW_SESSION_SYNC_IDLE_TTL_MS;
  return Atom.family((threadKey: string) => {
    const threadRef = parseScopedThreadKey(threadKey);
    if (threadRef === null) {
      throw new PreviewSessionThreadKeyParseError({ threadKey });
    }

    const sessionsAtom = deps.list({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    const eventsAtom = deps.events({
      environmentId: threadRef.environmentId,
      input: {},
    });

    return Atom.make((get) => {
      let disposed = false;
      let reconciled = false;
      let eventsVersion = 0;

      const reconcileSessions = (result: Atom.Type<typeof sessionsAtom>) => {
        if (result.waiting || !AsyncResult.isSuccess(result)) return;
        reconcilePreviewServerSessions(threadRef, result.value);
        if (!readThreadPreviewState(threadRef).listLoaded) {
          // An event overtook the first list. Retry the authoritative baseline;
          // do not declare a partial event-only index ready for surface cleanup.
          queueMicrotask(() => {
            if (!disposed) get.refresh(sessionsAtom);
          });
        }
      };

      const applyLatestEvent = (result: Atom.Type<typeof eventsAtom>) => {
        if (!AsyncResult.isSuccess(result) || result.value.threadId !== threadRef.threadId) return;
        const currentEpoch = readThreadPreviewState(threadRef).serverEpoch;
        if (currentEpoch !== null && currentEpoch !== result.value.serverEpoch) {
          get.refresh(sessionsAtom);
          return;
        }
        applyPreviewServerEvent(threadRef, result.value);
      };

      get.addFinalizer(() => {
        disposed = true;
      });
      const initialEvent = get.once(eventsAtom);
      get.subscribe(sessionsAtom, (result) => {
        reconciled = true;
        reconcileSessions(result);
      });
      get.subscribe(eventsAtom, (result) => {
        eventsVersion += 1;
        applyLatestEvent(result);
      });
      get.mount(sessionsAtom);
      get.mount(eventsAtom);
      queueMicrotask(() => {
        if (disposed) return;
        if (!reconciled) reconcileSessions(get.once(sessionsAtom));
        if (eventsVersion === 0) applyLatestEvent(initialEvent);
      });
    }).pipe(Atom.setIdleTTL(idleTtlMs), Atom.withLabel(`preview:session-sync:${threadKey}`));
  });
}

const previewSessionSyncAtom = createPreviewSessionSyncAtom(previewEnvironment);

export function usePreviewSession(threadRef: ScopedThreadRef): void {
  useAtomValue(previewSessionSyncAtom(scopedThreadKey(threadRef)));
}

// Discover background tabs without listing every thread at startup. Keep each
// sync while the thread has tabs so later events still arrive while chat is
// absent, then release it so closed previews stop costing a list and a fan-out.
const desktopHostedPreviewSyncAtom = Atom.family((environmentId: EnvironmentId) => {
  const eventsAtom = previewEnvironment.events({ environmentId, input: {} });
  return Atom.make((get) => {
    const releaseByThreadId = new Map<string, () => void>();
    get.addFinalizer(() => {
      for (const release of releaseByThreadId.values()) release();
    });
    get.subscribe(
      eventsAtom,
      (result) => {
        if (!AsyncResult.isSuccess(result) || result.value.type === "closed") return;
        const threadId = result.value.threadId;
        if (releaseByThreadId.has(threadId)) return;
        const threadRef: ScopedThreadRef = {
          environmentId,
          threadId: ThreadId.make(threadId),
        };
        const threadKey = scopedThreadKey(threadRef);
        const unmount = get.registry.mount(previewSessionSyncAtom(threadKey));
        let hadSessions = false;
        let unwatch: () => void = () => undefined;
        const release = () => {
          unwatch();
          unmount();
          releaseByThreadId.delete(threadId);
        };
        unwatch = get.registry.subscribe(
          previewStateAtom(threadKey),
          (state) => {
            if (Object.keys(state.sessions).length > 0) hadSessions = true;
            else if (hadSessions && state.suppressedTabIds.size === 0) release();
          },
          { immediate: true },
        );
        releaseByThreadId.set(threadId, release);
      },
      { immediate: true },
    );
  }).pipe(
    Atom.setIdleTTL(1_000),
    Atom.withLabel(`preview:desktop-hosted-session-sync:${environmentId}`),
  );
});

export function useDesktopHostedPreviewSessions(environmentId: EnvironmentId): void {
  useAtomValue(desktopHostedPreviewSyncAtom(environmentId));
}
