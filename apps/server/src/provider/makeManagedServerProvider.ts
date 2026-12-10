import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  type ServerProvider,
  ServerSettingsError,
} from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import { withoutParentSpan } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { applyUsageLimitsUpdate, resolveUsageLimitsAfterProbe } from "./providerUsageLimits.ts";
import type { ServerProviderShape } from "./ServerProvider.ts";

interface ProviderSnapshotState {
  readonly snapshot: ServerProvider;
  readonly enrichmentGeneration: number;
  // False while an explicit refresh holds publication for its one-shot enrichment.
  readonly published: boolean;
}

// Bounds `provider.refresh` so a stalled enrichment cannot wedge callers indefinitely.
const ENRICHMENT_REFRESH_TIMEOUT = Duration.seconds(25);

function withUsageLimits(
  snapshot: ServerProvider,
  usageLimits: ServerProvider["usageLimits"],
): ServerProvider {
  if (snapshot.usageLimits === usageLimits) {
    return snapshot;
  }
  const { usageLimits: _previous, ...rest } = snapshot;
  return usageLimits ? { ...rest, usageLimits } : rest;
}

/**
 * Under heavy host IO stall, CLI `--version` probes (e.g. `omp --version`) can
 * exceed their timeout even though the installed provider is healthy. Retaining
 * the last known good snapshot on a transient probe timeout avoids flipping a
 * working provider to an error banner while still surfacing uninstalls, bad
 * versions, non-zero exits, or setting changes immediately.
 */
export function shouldRetainSnapshotOnTransientTimeout(
  previous: ServerProvider,
  next: ServerProvider,
): boolean {
  const previousHealthy =
    previous.enabled &&
    previous.installed &&
    (previous.status === "ready" || (previous.status === "warning" && previous.version !== null));
  const nextIsProbeTimeout =
    next.enabled &&
    next.installed &&
    next.status === "error" &&
    next.version === null &&
    next.message !== undefined &&
    next.message.toLowerCase().includes("timed out");
  const previousCheckedAt = Date.parse(previous.checkedAt);
  const nextCheckedAt = Date.parse(next.checkedAt);
  const timeoutWithinGrace =
    Number.isFinite(previousCheckedAt) &&
    Number.isFinite(nextCheckedAt) &&
    nextCheckedAt >= previousCheckedAt &&
    nextCheckedAt - previousCheckedAt <=
      Duration.toMillis(DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL);
  return previousHealthy && nextIsProbeTimeout && timeoutWithinGrace;
}

function keepKnownLatestVersion(previous: ServerProvider, probed: ServerProvider): ServerProvider {
  const known = previous.versionAdvisory;
  return probed.enabled &&
    probed.installed &&
    known?.latestVersion &&
    !probed.versionAdvisory?.latestVersion &&
    known.currentVersion === probed.version
    ? { ...probed, versionAdvisory: known }
    : probed;
}

export const makeManagedServerProvider = Effect.fn("makeManagedServerProvider")(function* <
  Settings,
>(input: {
  readonly resolveMaintenance: ServerProviderShape["resolveMaintenance"];
  readonly getSettings: Effect.Effect<Settings, ServerSettingsError>;
  readonly streamSettings: Stream.Stream<Settings>;
  readonly haveSettingsChanged: (previous: Settings, next: Settings) => boolean;
  readonly initialSnapshot: (settings: Settings) => Effect.Effect<ServerProvider>;
  readonly checkProvider: Effect.Effect<ServerProvider, ServerSettingsError>;
  readonly invalidateUsageCache?: Effect.Effect<void>;
  readonly enrichSnapshot?: (input: {
    readonly settings: Settings;
    readonly snapshot: ServerProvider;
    readonly getSnapshot: Effect.Effect<ServerProvider>;
    readonly publishSnapshot: (snapshot: ServerProvider) => Effect.Effect<void>;
    /**
     * Releases explicit `refresh` callers waiting for this enrichment pass without exiting the
     * fiber. Use when `enrichSnapshot` also keeps a long-lived stream open after initial work.
     */
    readonly signalEnriched: Effect.Effect<void>;
  }) => Effect.Effect<void>;
  /**
   * Set true when `enrichSnapshot` performs bounded one-shot work (such as version-advisory
   * lookup) that explicit `refresh` callers should wait for before publishing.
   */
  readonly awaitEnrichmentOnRefresh?: boolean;
  readonly refreshInterval?: Duration.Input;
  readonly refreshOnInterval?: boolean;
  readonly checkProviderOnSettingsChange?: (previous: Settings, next: Settings) => boolean;
}): Effect.fn.Return<
  ServerProviderShape,
  ServerSettingsError,
  Scope.Scope | BackgroundPolicy.BackgroundPolicy | ServerSettings.ServerSettingsService
> {
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const refreshSemaphore = yield* Semaphore.make(1);
  const usageRefreshQueued = yield* Ref.make<symbol | null>(null);
  const changesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<ServerProvider>(),
    PubSub.shutdown,
  );
  const initialSettings = yield* input.getSettings;
  const initialSnapshot = yield* input.initialSnapshot(initialSettings);
  const snapshotStateRef = yield* Ref.make<ProviderSnapshotState>({
    snapshot: initialSnapshot,
    enrichmentGeneration: 0,
    published: true,
  });
  const settingsRef = yield* Ref.make(initialSettings);
  const enrichmentFiberRef = yield* Ref.make<Fiber.Fiber<void, unknown> | null>(null);
  const enrichmentBarrierRef = yield* Ref.make<{
    readonly generation: number;
    readonly done: Deferred.Deferred<void>;
  } | null>(null);
  const scope = yield* Effect.scope;
  const awaitEnrichmentOnRefresh =
    input.enrichSnapshot !== undefined && input.awaitEnrichmentOnRefresh === true;

  const publishPendingSnapshot = (generation: number) =>
    Ref.modify(snapshotStateRef, (state) =>
      state.enrichmentGeneration === generation && !state.published
        ? ([state.snapshot, { ...state, published: true }] as const)
        : ([null, state] as const),
    ).pipe(
      Effect.flatMap((snapshot) =>
        snapshot === null ? Effect.void : PubSub.publish(changesPubSub, snapshot),
      ),
    );

  const publishEnrichedSnapshot = Effect.fn("publishEnrichedSnapshot")(function* (
    generation: number,
    nextSnapshot: ServerProvider,
  ): Effect.fn.Return<void> {
    const snapshotToPublish = yield* Ref.modify(snapshotStateRef, (state) => {
      if (state.enrichmentGeneration !== generation) {
        return [null, state] as const;
      }
      // Enrichment derives from the snapshot it was handed; a runtime usage
      // update that landed since must not be reverted by it.
      const merged = withUsageLimits(nextSnapshot, state.snapshot.usageLimits);
      if (state.published && Equal.equals(state.snapshot, merged)) {
        return [null, state] as const;
      }
      return [merged, { ...state, snapshot: merged, published: true }] as const;
    });
    if (snapshotToPublish === null) {
      return;
    }
    yield* PubSub.publish(changesPubSub, snapshotToPublish);
  });

  const restartSnapshotEnrichment = Effect.fn("restartSnapshotEnrichment")(function* (
    settings: Settings,
    snapshot: ServerProvider,
    generation: number,
  ): Effect.fn.Return<void> {
    const barrier =
      input.enrichSnapshot && snapshot.enabled
        ? { generation, done: yield* Deferred.make<void>() }
        : null;
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const previousBarrier = yield* Ref.getAndSet(enrichmentBarrierRef, barrier);
        const releasePrevious =
          previousBarrier === null
            ? Effect.void
            : Deferred.succeed(previousBarrier.done, undefined).pipe(Effect.asVoid);
        const previousFiber = yield* Ref.getAndSet(enrichmentFiberRef, null);
        if (previousFiber) {
          yield* restore(Fiber.interrupt(previousFiber).pipe(Effect.ignore)).pipe(
            Effect.ensuring(releasePrevious),
          );
        } else {
          yield* releasePrevious;
        }

        if (!input.enrichSnapshot) {
          return;
        }

        const releaseBarrier =
          barrier === null
            ? Effect.void
            : Deferred.succeed(barrier.done, undefined).pipe(Effect.asVoid);
        const signalEnriched = publishPendingSnapshot(generation).pipe(
          Effect.andThen(releaseBarrier),
        );

        const fiber = yield* input
          .enrichSnapshot({
            settings,
            snapshot,
            getSnapshot: Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot)),
            publishSnapshot: (nextSnapshot) => publishEnrichedSnapshot(generation, nextSnapshot),
            signalEnriched,
          })
          .pipe(
            Effect.ignoreCause({ log: true }),
            Effect.ensuring(signalEnriched),
            Effect.forkIn(scope),
          );

        yield* Ref.set(enrichmentFiberRef, fiber);
      }),
    );
  });

  const applySnapshotBase = Effect.fn("applySnapshot")(function* (
    nextSettings: Settings,
    options?: { readonly forceRefresh?: boolean; readonly deferPublish?: boolean },
  ): Effect.fn.Return<ServerProvider, ServerSettingsError> {
    const forceRefresh = options?.forceRefresh === true;
    const previousSettings = yield* Ref.get(settingsRef);
    const settingsChanged = input.haveSettingsChanged(previousSettings, nextSettings);
    if (!forceRefresh && !settingsChanged) {
      yield* Ref.set(settingsRef, nextSettings);
      return yield* Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot));
    }

    if (
      !forceRefresh &&
      input.checkProviderOnSettingsChange?.(previousSettings, nextSettings) === false
    ) {
      const state = yield* Ref.get(snapshotStateRef);
      const nextGeneration = state.enrichmentGeneration + 1;
      yield* Ref.set(snapshotStateRef, {
        ...state,
        enrichmentGeneration: nextGeneration,
      });
      yield* Ref.set(settingsRef, nextSettings);
      yield* restartSnapshotEnrichment(nextSettings, state.snapshot, nextGeneration);
      return state.snapshot;
    }

    const probedSnapshot = yield* input.checkProvider;
    if (!settingsChanged) {
      const currentState = yield* Ref.get(snapshotStateRef);
      if (shouldRetainSnapshotOnTransientTimeout(currentState.snapshot, probedSnapshot)) {
        yield* Effect.logWarning(
          "Provider health check timed out; retaining last known good status.",
          {
            provider: currentState.snapshot.driver,
            instanceId: currentState.snapshot.instanceId,
            version: currentState.snapshot.version,
            message: probedSnapshot.message,
          },
        );
        yield* Ref.set(settingsRef, nextSettings);
        if (!currentState.published) {
          yield* publishPendingSnapshot(currentState.enrichmentGeneration);
        }
        return yield* Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot));
      }
    }
    const deferPublish =
      options?.deferPublish === true &&
      input.enrichSnapshot !== undefined &&
      probedSnapshot.enabled;
    const nextSnapshot = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const { snapshot, generation } = yield* Ref.modify(snapshotStateRef, (state) => {
          const nextGeneration = input.enrichSnapshot
            ? state.enrichmentGeneration + 1
            : state.enrichmentGeneration;
          const usageSnapshot = withUsageLimits(
            probedSnapshot,
            resolveUsageLimitsAfterProbe({
              published: state.snapshot.usageLimits,
              probed: probedSnapshot.usageLimits,
            }),
          );
          const next = input.enrichSnapshot
            ? keepKnownLatestVersion(state.snapshot, usageSnapshot)
            : usageSnapshot;
          return [
            { snapshot: next, generation: nextGeneration },
            {
              snapshot: next,
              enrichmentGeneration: nextGeneration,
              published: !deferPublish,
            },
          ] as const;
        });
        yield* Ref.set(settingsRef, nextSettings);
        if (!deferPublish) {
          yield* PubSub.publish(changesPubSub, snapshot);
        }
        yield* restore(restartSnapshotEnrichment(nextSettings, snapshot, generation)).pipe(
          Effect.onInterrupt(() => publishPendingSnapshot(generation)),
        );
        return snapshot;
      }),
    );
    return nextSnapshot;
  });
  const applySnapshot = (
    nextSettings: Settings,
    options?: { readonly forceRefresh?: boolean; readonly deferPublish?: boolean },
  ): Effect.Effect<ServerProvider, ServerSettingsError> =>
    refreshSemaphore.withPermits(1)(applySnapshotBase(nextSettings, options));

  /**
   * Runtime usage updates arrive between probes. They patch only
   * `usageLimits` on whatever snapshot is published and leave the enrichment
   * generation alone, so an in-flight enrichment still lands.
   */
  const applyUsageLimits: ServerProviderShape["applyUsageLimits"] = (update) =>
    Effect.gen(function* () {
      const snapshotToPublish = yield* Ref.modify(snapshotStateRef, (state) => {
        const usageLimits = applyUsageLimitsUpdate({
          previous: state.snapshot.usageLimits,
          update,
          checkedAt: update.checkedAt,
        });
        // `applyUsageLimitsUpdate` hands back the same object when nothing
        // moved, which is the common case for Codex's per-tick notification.
        if (usageLimits === state.snapshot.usageLimits) {
          return [null, state] as const;
        }
        const snapshot = withUsageLimits(state.snapshot, usageLimits);
        return [state.published ? snapshot : null, { ...state, snapshot }] as const;
      });
      if (snapshotToPublish !== null) {
        yield* PubSub.publish(changesPubSub, snapshotToPublish);
      }
    });

  const awaitEnrichment = Effect.fn("ManagedServerProvider.awaitEnrichment")(function* () {
    while (true) {
      const barrier = yield* Ref.get(enrichmentBarrierRef);
      if (barrier === null) return;
      const completed = yield* Deferred.await(barrier.done).pipe(
        Effect.timeoutOption(ENRICHMENT_REFRESH_TIMEOUT),
      );
      const current = yield* Ref.get(enrichmentBarrierRef);
      if (Option.isNone(completed)) {
        // Only publish if this exact generation is still active; if a newer refresh already
        // replaced it, wait on the replacement with its own deadline instead of flushing its probe.
        if (current !== barrier) continue;
        yield* publishPendingSnapshot(barrier.generation);
        return;
      }
      if (current === barrier) return;
    }
  });

  const refreshSnapshot = Effect.fn("refreshSnapshot")(function* (): Effect.fn.Return<
    ServerProvider,
    ServerSettingsError
  > {
    const nextSettings = yield* input.getSettings;
    const probed = yield* applySnapshot(nextSettings, {
      forceRefresh: true,
      deferPublish: awaitEnrichmentOnRefresh,
    });
    if (!awaitEnrichmentOnRefresh) {
      return probed;
    }
    yield* awaitEnrichment();
    return yield* Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot));
  });
  const refreshUsage = Effect.fn("ManagedServerProvider.refreshUsage")(
    function* (): Effect.fn.Return<void, ServerSettingsError> {
      const { snapshot } = yield* Ref.get(snapshotStateRef);
      if (
        !snapshot.enabled ||
        !snapshot.usageLimits ||
        snapshot.usageLimits.unavailable?.reason === "unsupported"
      )
        return;
      // A refresh already in flight may have read cached usage, so one refresh waits behind it.
      const claim = Symbol();
      const release = Ref.update(usageRefreshQueued, (queued) =>
        queued === claim ? null : queued,
      );
      yield* Effect.uninterruptibleMask((restore) =>
        Ref.modify(usageRefreshQueued, (queued) => [queued !== null, queued ?? claim]).pipe(
          Effect.flatMap((held) =>
            held
              ? Effect.void
              : restore(
                  refreshSemaphore.withPermits(1)(
                    release.pipe(
                      Effect.andThen(input.invalidateUsageCache ?? Effect.void),
                      Effect.andThen(input.getSettings),
                      Effect.flatMap((settings) =>
                        applySnapshotBase(settings, { forceRefresh: true }),
                      ),
                    ),
                  ),
                ).pipe(Effect.onInterrupt(() => release)),
          ),
        ),
      );
    },
  );

  const hasProviderStatusDemand = Effect.gen(function* () {
    const state = yield* Ref.get(snapshotStateRef);
    const instanceId = state.snapshot.instanceId;
    const [genericDemand, instanceDemand] = yield* Effect.all([
      backgroundPolicy.shouldRunScopeWork({ type: "provider-status" }),
      backgroundPolicy.shouldRunScopeWork({ type: "provider-status", instanceId }),
    ]);
    return genericDemand || instanceDemand;
  });

  const getRefreshInterval =
    input.refreshInterval !== undefined
      ? Effect.succeed(input.refreshInterval)
      : serverSettings.getSettings.pipe(
          Effect.map(
            (settings) =>
              resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
          ),
          Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
        );

  const refreshIntervalChanges = yield* Queue.sliding<void>(1);
  if (input.refreshInterval === undefined) {
    const serverSettingsChanges = yield* serverSettings.subscribeChanges;
    yield* serverSettingsChanges.pipe(
      Stream.map((settings) =>
        Duration.toMillis(
          resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
        ),
      ),
      Stream.changes,
      Stream.runForEach(() => Queue.offer(refreshIntervalChanges, undefined).pipe(Effect.asVoid)),
      withoutParentSpan,
      Effect.forkScoped,
    );
  }

  yield* Stream.runForEach(input.streamSettings, (nextSettings) =>
    Effect.asVoid(applySnapshot(nextSettings)).pipe(Effect.ignoreCause({ log: true })),
  ).pipe(withoutParentSpan, Effect.forkScoped);

  yield* Effect.forever(
    getRefreshInterval.pipe(
      Effect.flatMap((refreshInterval) =>
        // @effect-diagnostics-next-line raceFirstWithSleepToTimeout:off - races the interval against a settings-change signal, not a timeout
        Effect.raceFirst(
          Effect.sleep(
            Duration.toMillis(Duration.fromInputUnsafe(refreshInterval)) <= 0
              ? "60 seconds"
              : refreshInterval,
          ).pipe(Effect.as(true)),
          Queue.take(refreshIntervalChanges).pipe(Effect.as(false)),
        ).pipe(
          Effect.flatMap((intervalElapsed) =>
            input.refreshOnInterval !== false &&
            intervalElapsed &&
            Duration.toMillis(Duration.fromInputUnsafe(refreshInterval)) > 0
              ? hasProviderStatusDemand.pipe(
                  Effect.flatMap((shouldRefresh) =>
                    shouldRefresh ? refreshSnapshot().pipe(Effect.asVoid) : Effect.void,
                  ),
                )
              : Effect.void,
          ),
        ),
      ),
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(
    // Runs for the provider's lifetime; under this span every check would join one endless trace.
    withoutParentSpan,
    Effect.forkScoped,
  );

  yield* applySnapshot(initialSettings, { forceRefresh: true }).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  return {
    resolveMaintenance: input.resolveMaintenance,
    getSnapshot: Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot)),
    refresh: input
      .resolveMaintenance({ fresh: true })
      .pipe(Effect.andThen(refreshSnapshot), Effect.tapError(Effect.logError), Effect.orDie),
    refreshUsage: () => refreshUsage(),
    applyUsageLimits,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
  } satisfies ServerProviderShape;
});
