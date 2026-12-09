import { WS_METHODS } from "@t3tools/contracts";
import { withRelayClientTracing } from "@t3tools/shared/relayTracing";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";

import type { ConnectionCatalogEntry, ConnectionRoute } from "./catalog.ts";
import type { ConnectionPersistenceError } from "../platform/persistence.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  type ConnectionAttemptError,
  type ConnectionTarget,
  ConnectionTransientError,
  type NetworkStatus,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./model.ts";
import * as RpcSession from "../rpc/session.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import { NETWORK_BLOCKING_HINT } from "../errors/network.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import { connectionRouteId, connectionRoutes, entryWithLabel, entryWithRoutes } from "./routes.ts";

const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 300_000;
const CONNECTION_ESTABLISHMENT_TIMEOUT = "15 seconds";
const establishmentTimeout = Duration.fromInputUnsafe(CONNECTION_ESTABLISHMENT_TIMEOUT);
// How long a live session has to answer a probe. Every probe has someone
// waiting on the answer: a return to the app, a wake from sleep, an explicit
// retry, or a network change, and a dead socket only shows itself by timing out.
const CONNECTION_PROBE_TIMEOUT = "3 seconds";
// A socket that died while the app was suspended gives no close event, and
// waiting for its probe to time out costs seconds. A mobile resume whose probe
// is still unanswered this long connects a replacement beside the socket, and
// whichever answers first wins. A healthy LAN or tailnet socket answers sooner.
const RESUME_REPLACEMENT_AFTER = "150 millis";
// Pooled HTTP connections usually died with the socket, and a request on one
// stalls until it times out. Before a replacement connects, host checks start
// this far apart, each taking one such connection. The first answer drops the
// stalled ones, so the connect's own requests open fresh connections.
const RESUME_HOST_CHECK_EVERY = Duration.millis(300);
const RESUME_HOST_CHECKS = 3;
const RESUME_HOST_CHECK_LIMIT = "1 second";
const BACKOFF_RESET_AFTER_MS = 30_000;
// While connected over a fallback route, how often to look for a better one.
// Network changes and returning to the app also trigger a check.
const BETTER_ROUTE_CHECK_INTERVAL_MS = 60_000;
// Each check of a dead route can wait out the full probe timeout, so a route
// that keeps failing is checked half as often each time, until the network changes.
const SILENT_ROUTE_BACKOFF_MAX_MS = 1_800_000;
// A better route that answered a check but then failed to connect is not
// tried again for this long, so a flaky LAN cannot bounce the connection.
const BETTER_ROUTE_COOLDOWN_MS = 300_000;
const LEARNED_ROUTE_SAVE_RETRY_DELAY_MS = 1_000;
const HTTP_ORIGIN_CHECK_COOLDOWN_MS = 5_000;
// Server config discovery runs sequential 5s timeouts (editors -> file manager), so wait past both.
const HTTP_ORIGIN_CONFIG_REFRESH_TIMEOUT = "15 seconds";

interface SupervisorIntent {
  readonly desired: boolean;
  readonly network: NetworkStatus;
}

type SupervisorSignal =
  | { readonly _tag: "ConnectRequested" }
  | { readonly _tag: "DisconnectRequested" }
  | { readonly _tag: "RetryRequested" }
  | { readonly _tag: "NetworkChanged"; readonly network: NetworkStatus }
  | { readonly _tag: "Wakeup"; readonly reason: ConnectionWakeups.ConnectionWakeup }
  | { readonly _tag: "BetterRouteAvailable"; readonly routeId: string };

interface PendingRetryTrace {
  readonly previousAttempt: Tracer.Span;
  readonly failureCount: number;
  readonly delayMs: number;
  readonly reason: ConnectionAttemptError["reason"];
}

// Every reader of these refs, every environment query among them, wakes on each publish, and
// an attempt reports a stage or lease it already holds. Only a change is published.
function setIfChanged<A>(
  ref: SubscriptionRef.SubscriptionRef<A>,
  next: A,
  same: (current: A, next: A) => boolean,
) {
  return SubscriptionRef.updateSome(ref, (current) =>
    same(current, next) ? Option.none() : Option.some(next),
  );
}

const sameConnectionState = (current: SupervisorConnectionState, next: SupervisorConnectionState) =>
  (Object.keys(next) as Array<keyof SupervisorConnectionState>).every((key) =>
    Object.is(current[key], next[key]),
  );

const setLease = <A>(
  ref: SubscriptionRef.SubscriptionRef<Option.Option<A>>,
  next: Option.Option<A>,
) =>
  setIfChanged(
    ref,
    next,
    (current, value) => Option.getOrUndefined(current) === Option.getOrUndefined(value),
  );

interface TracedAttemptFailure {
  readonly error: ConnectionAttemptError;
  readonly attemptSpan: Option.Option<Tracer.Span>;
}

type ReportedEndpoint = {
  readonly kind?: string;
  readonly httpBaseUrl: string;
};

type ConnectedLease = ConnectionDriver.EnvironmentConnectionLease & {
  readonly activeRoute: ConnectionRoute | undefined;
  readonly generation: number;
  readonly applyReportedEndpoints?: (
    reported: ReadonlyArray<ReportedEndpoint>,
  ) => Effect.Effect<void>;
};

type AttemptOutcome =
  | {
      readonly _tag: "Interrupted";
      readonly established: boolean;
      readonly stable: boolean;
      readonly resetRetry: boolean;
    }
  | {
      readonly _tag: "Failure";
      readonly established: boolean;
      readonly stable: boolean;
      readonly failure: TracedAttemptFailure;
    };

interface EstablishedLease {
  readonly attemptSpan: Option.Option<Tracer.Span>;
  readonly lease: ConnectionDriver.EnvironmentConnectionLease;
}

// A session connecting or connected beside the live one. Whoever takes the
// fiber closes the scope.
type Replacement = Fiber.Fiber<
  EstablishedLease & { readonly scope: Scope.Closeable },
  TracedAttemptFailure
>;

type EstablishmentEvent =
  | {
      readonly _tag: "Completed";
      readonly exit: Exit.Exit<EstablishedLease, TracedAttemptFailure>;
    }
  | { readonly _tag: "Interrupted"; readonly resetRetry: boolean }
  | { readonly _tag: "TimedOut" };

function exitUnlessInterrupted<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<Exit.Exit<A, E>, never, R> {
  return Effect.matchCauseEffect(effect, {
    onFailure: (cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed(Exit.failCause(cause)),
    onSuccess: (value) => Effect.succeed(Exit.succeed(value)),
  });
}

export interface EnvironmentSupervisorOptions {
  readonly initiallyDesired?: boolean;
  /**
   * Saves the direct addresses the server reports once a session is ready and
   * returns the entry with its updated routes, which later attempts use. The
   * live session is left alone: it already works.
   */
  readonly learnRoutes?: (input: {
    readonly activeRoute: ConnectionRoute;
    readonly reported: ReadonlyArray<ReportedEndpoint>;
  }) => Effect.Effect<Option.Option<ConnectionCatalogEntry>>;
  /** Saves the name the connected server reports for itself, as it changes. */
  readonly followLabel?: (
    label: string,
  ) => Effect.Effect<Option.Option<ConnectionCatalogEntry>, ConnectionPersistenceError>;
}

/**
 * Delay before the next attempt after `failureCount` consecutive failures
 * (0 for the first retry). The ceiling doubles from 2s up to 5 minutes, and
 * the delay is a random point in its upper half: never quicker than half the
 * ceiling, and spread out so clients that lost the same server do not all
 * reconnect in the same second. `random` is in [0, 1).
 *
 * The long cap only applies to a connection that keeps failing. Returning to
 * the app, the network coming back, and an explicit retry all skip the wait.
 */
export function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

interface SilentRoute {
  readonly failures: number;
  readonly until: bigint;
}

function backOffSilentRoute(previous: SilentRoute | undefined, now: bigint): SilentRoute {
  const failures = (previous?.failures ?? 0) + 1;
  const delayMs = Math.min(
    SILENT_ROUTE_BACKOFF_MAX_MS,
    BETTER_ROUTE_CHECK_INTERVAL_MS * 2 ** failures,
  );
  return { failures, until: now + BigInt(delayMs) * 1_000_000n };
}

function annotateTarget(target: ConnectionTarget) {
  return Effect.annotateCurrentSpan({
    "environment.id": target.environmentId,
    "environment.label": target.label,
    "environment.target.kind": target._tag,
  });
}

function availableState(intent: SupervisorIntent, generation: number): SupervisorConnectionState {
  return {
    desired: false,
    network: intent.network,
    phase: "available",
    stage: null,
    attempt: 0,
    generation,
    lastFailureConnection: null,
    lastFailure: null,
    retryAt: null,
  };
}

function offlineState(
  intent: SupervisorIntent,
  generation: number,
  attempt: number,
  lastFailure: ConnectionAttemptError | null,
  lastFailureConnection: SupervisorConnectionState["lastFailureConnection"] = null,
): SupervisorConnectionState {
  return {
    desired: true,
    network: intent.network,
    phase: "offline",
    stage: null,
    attempt,
    generation,
    lastFailureConnection,
    lastFailure,
    retryAt: null,
  };
}

function connectingState(
  intent: SupervisorIntent,
  generation: number,
  attempt: number,
  lastFailure: ConnectionAttemptError | null,
  stage: SupervisorConnectionState["stage"] = "preparing",
  lastFailureConnection: SupervisorConnectionState["lastFailureConnection"] = null,
): SupervisorConnectionState {
  return {
    desired: true,
    network: intent.network,
    phase: "connecting",
    stage,
    attempt,
    generation,
    lastFailureConnection,
    lastFailure,
    retryAt: null,
  };
}

function failureFromExit<A>(
  target: ConnectionTarget,
  exit: Exit.Exit<A, TracedAttemptFailure>,
  established: boolean,
  stable: boolean,
): AttemptOutcome {
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
    return { _tag: "Interrupted", established, stable, resetRetry: false };
  }
  const typedFailure = exit.cause.reasons.find(Cause.isFailReason);
  if (typedFailure) {
    return {
      _tag: "Failure",
      established,
      stable,
      failure: typedFailure.error,
    };
  }
  return {
    _tag: "Failure",
    established,
    stable,
    failure: {
      error: new ConnectionTransientError({
        reason: "transport",
        detail: `${target.label} connection failed unexpectedly.`,
      }),
      attemptSpan: Option.none(),
    },
  };
}

export class EnvironmentSupervisor extends Context.Service<
  EnvironmentSupervisor,
  {
    readonly target: ConnectionTarget;
    readonly state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>;
    readonly session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession.RpcSession>>;
    readonly prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>;
    readonly connect: Effect.Effect<void>;
    readonly disconnect: Effect.Effect<void>;
    readonly retryNow: Effect.Effect<void>;
    /** Verifies the live session's HTTP origin and switches to a ready alternate route if it stopped answering. */
    readonly checkHttpOrigin?: Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/connection/supervisor/EnvironmentSupervisor") {}

export const make = Effect.fn("EnvironmentSupervisor.make")(function* (
  entry: ConnectionCatalogEntry,
  options?: EnvironmentSupervisorOptions,
): Effect.fn.Return<
  EnvironmentSupervisor["Service"],
  never,
  | Connectivity.Connectivity
  | ConnectionDriver.ConnectionDriver
  | Scope.Scope
  | ConnectionWakeups.ConnectionWakeups
> {
  const target = entry.target;
  // Relay-specific handling applies when any route is T3 Connect, since the
  // attempt or the live session may be using it.
  const usesRelay = connectionRoutes(entry).some(
    (route) => route.target._tag === "RelayConnectionTarget",
  );
  const setupTimeoutDetail = `${target.label} did not respond during connection setup.${
    usesRelay ? ` ${NETWORK_BLOCKING_HINT}` : ""
  }`;
  yield* annotateTarget(target);

  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const initialIntent: SupervisorIntent = {
    desired: options?.initiallyDesired ?? false,
    network: yield* connectivity.status,
  };
  const intent = yield* Ref.make(initialIntent);
  const signals = yield* Queue.unbounded<SupervisorSignal>();
  const resetRetryState = yield* Ref.make(false);
  // Set while a probe of the live session is running, and kept when it fails
  // or times out: something asked whether the connection still works and it
  // closed or failed before answering, so the follow-up reconnect skips the
  // first backoff rung instead of sleeping.
  const probeUnanswered = yield* Ref.make(false);
  const lastFailureConnectionRef = yield* Ref.make<"before-open" | "open" | null>(null);
  const attemptSocketOpened = yield* Ref.make(false);
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(
    !initialIntent.desired
      ? availableState(initialIntent, 0)
      : initialIntent.network === "offline"
        ? offlineState(initialIntent, 0, 0, null)
        : connectingState(initialIntent, 0, 1, null),
  );
  const session = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(Option.none());
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const activeLease = yield* Ref.make<Option.Option<ConnectedLease>>(Option.none());
  const lastHttpOriginCheck = yield* Ref.make<
    { readonly session: RpcSession.RpcSession; readonly at: bigint } | undefined
  >(undefined);
  // Learned routes arrive while a session is live, so the route list is read
  // fresh by each attempt and check instead of being fixed at creation.
  const currentEntry = yield* Ref.make(entry);
  const currentRoutes = Ref.get(currentEntry).pipe(Effect.map(connectionRoutes));
  // Set when a better route answered while connected over a worse one; the
  // replacement attempt tries it first. Cleared once an attempt starts.
  const preferredRouteId = yield* Ref.make(Option.none<string>());
  // Monotonic deadline per route that answered a check but failed to connect.
  const routeCooldowns = yield* Ref.make<ReadonlyMap<string, bigint>>(new Map());
  // Discard checks started before a network change so their stale failures cannot persist.
  const silentRoutes = yield* Ref.make<{
    readonly generation: number;
    readonly routes: ReadonlyMap<string, SilentRoute>;
  }>({ generation: 0, routes: new Map() });
  const forgetSilentRoutes = Ref.update(silentRoutes, ({ generation }) => ({
    generation: generation + 1,
    routes: new Map<string, SilentRoute>(),
  }));

  const attemptEntry = Effect.gen(function* () {
    const latest = yield* Ref.get(currentEntry);
    const routes = connectionRoutes(latest);
    const preferred = yield* Ref.getAndSet(preferredRouteId, Option.none());
    if (Option.isNone(preferred)) return latest;
    const route = routes.find(
      (candidate) => connectionRouteId(candidate.target) === preferred.value,
    );
    return route === undefined
      ? latest
      : entryWithRoutes(latest, [route, ...routes.filter((candidate) => candidate !== route)]);
  });

  const isLiveLease = (lease: ConnectedLease) =>
    SubscriptionRef.get(session).pipe(
      Effect.map((live) => Option.isSome(live) && live.value === lease.session),
    );

  const makeRouteLearner = Effect.fnUntraced(function* (
    learn: NonNullable<EnvironmentSupervisorOptions["learnRoutes"]>,
    lease: ConnectedLease,
    activeRoute: ConnectionRoute,
  ) {
    const scope = yield* Scope.Scope;
    const lock = yield* Semaphore.make(1);
    let handled: string | undefined;
    let pendingRetry:
      | {
          cancel: Deferred.Deferred<void>;
          fiber: Fiber.Fiber<void>;
          requestUpgrade: boolean;
          requestHttpOriginCheck: boolean;
        }
      | undefined;
    const save = Effect.fnUntraced(function* (
      reported: ReadonlyArray<ReportedEndpoint>,
      fingerprint: string,
      requestUpgrade: boolean,
    ) {
      const updated = yield* learn({ activeRoute, reported }).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      handled = updated === undefined ? undefined : fingerprint;
      if (updated === undefined) return false;
      if (Option.isSome(updated)) {
        if (!(yield* isLiveLease(lease))) return true;
        yield* Ref.set(currentEntry, updated.value);
        if (requestUpgrade) {
          yield* requestBetterRouteCheck(lease);
        }
      }
      return true;
    });
    const applyReport = Effect.fnUntraced(function* (
      reported: ReadonlyArray<ReportedEndpoint>,
      applyOptions: {
        readonly requestUpgrade: boolean;
        readonly requestHttpOriginCheck: boolean;
      },
    ) {
      let retryRequestUpgrade = applyOptions.requestUpgrade;
      let pendingHttpOriginCheck = false;
      if (pendingRetry !== undefined) {
        retryRequestUpgrade = retryRequestUpgrade || pendingRetry.requestUpgrade;
        pendingHttpOriginCheck = pendingRetry.requestHttpOriginCheck;
        // Cancel the delay, or wait for an in-flight save without adopting its interruption.
        yield* Deferred.succeed(pendingRetry.cancel, undefined);
        yield* Fiber.await(pendingRetry.fiber);
        pendingRetry = undefined;
      }
      if (!(yield* isLiveLease(lease))) return;
      const fingerprint = reported
        .map((endpoint) => `${endpoint.kind ?? ""}\0${endpoint.httpBaseUrl}`)
        .join("\n");
      if (fingerprint === handled) {
        if (pendingHttpOriginCheck && !applyOptions.requestHttpOriginCheck) {
          yield* retryHttpOriginCheck(lease);
        }
        return;
      }
      if (yield* save(reported, fingerprint, retryRequestUpgrade)) {
        if (pendingHttpOriginCheck && !applyOptions.requestHttpOriginCheck) {
          yield* retryHttpOriginCheck(lease);
        }
        return;
      }
      const retryRequestHttpOriginCheck =
        applyOptions.requestHttpOriginCheck || pendingHttpOriginCheck;
      const cancel = yield* Deferred.make<void>();
      const fiber = yield* Effect.gen(function* () {
        let delay = LEARNED_ROUTE_SAVE_RETRY_DELAY_MS;
        while (true) {
          const canceled = yield* Deferred.await(cancel).pipe(Effect.timeoutOption(delay));
          if (Option.isSome(canceled)) return;
          if (yield* save(reported, fingerprint, retryRequestUpgrade)) {
            if (retryRequestHttpOriginCheck) {
              yield* retryHttpOriginCheck(lease);
            }
            return;
          }
          delay = Math.min(delay * 2, RETRY_MAX_DELAY_MS);
        }
      }).pipe(Effect.forkIn(scope));
      pendingRetry = {
        cancel,
        fiber,
        requestUpgrade: retryRequestUpgrade,
        requestHttpOriginCheck: retryRequestHttpOriginCheck,
      };
    }, lock.withPermits(1));

    const subscribe = lease.session.subscribeServerConfig({}).pipe(
      Stream.filter((event) => event.type === "snapshot"),
      Stream.map((event) => event.config.directEndpoints),
      Stream.filter((reported) => reported !== undefined),
      Stream.runForEach((reported) =>
        applyReport(reported, { requestUpgrade: true, requestHttpOriginCheck: false }),
      ),
      Effect.ignoreCause({ log: true }),
    );
    const applyNow = (reported: ReadonlyArray<ReportedEndpoint>) =>
      applyReport(reported, { requestUpgrade: false, requestHttpOriginCheck: true });
    return { subscribe, applyNow };
  });

  // Renames arrive as config snapshots on the live session, so they show without a reconnect.
  const followServerLabel = (
    follow: NonNullable<EnvironmentSupervisorOptions["followLabel"]>,
    lease: ConnectionDriver.EnvironmentConnectionLease,
  ) =>
    lease.session.subscribeServerConfig({}).pipe(
      Stream.filter((event) => event.type === "snapshot"),
      Stream.map((event) => event.config.environment.label),
      Stream.changes,
      Stream.runForEach((label) =>
        follow(label).pipe(
          // A failed save retries and never ends the stream, so later renames still apply.
          Effect.retry({ schedule: Schedule.exponential("1 second"), times: 3 }),
          Effect.flatMap((updated) =>
            Option.isNone(updated)
              ? Effect.void
              : SubscriptionRef.get(session).pipe(
                  Effect.flatMap((current) =>
                    // Only the name changed; a route learned meanwhile stays in the latest entry.
                    Option.exists(current, (active) => active === lease.session)
                      ? Ref.update(currentEntry, (latest) => entryWithLabel(latest, label))
                      : Effect.void,
                  ),
                ),
          ),
          Effect.catch((error) =>
            Effect.logWarning("Could not save the environment's new name.", {
              ...safeErrorLogAttributes(error),
            }),
          ),
        ),
      ),
      Effect.ignoreCause({ log: true }),
    );

  const routeIndex = (lease: ConnectedLease) =>
    currentRoutes.pipe(
      Effect.map((routes) =>
        routes.findIndex(
          (route) => connectionRouteId(route.target) === connectionRouteId(lease.prepared.target),
        ),
      ),
    );

  /**
   * Preflights the routes ranked above the one in use and signals the best
   * that would connect. Routes without a cheap check (T3 Connect, SSH) never
   * pass, so they are fallbacks, not destinations.
   */
  const checkBetterRoutes = Effect.fnUntraced(function* (lease: ConnectedLease) {
    const latest = yield* Ref.get(currentEntry);
    const current = yield* routeIndex(lease);
    if (current <= 0) return;
    const now = yield* Clock.monotonicTimeNanos;
    const cooldowns = yield* Ref.get(routeCooldowns);
    const silent = yield* Ref.get(silentRoutes);
    const better = connectionRoutes(latest)
      .slice(0, current)
      .filter((route) => {
        const id = connectionRouteId(route.target);
        return (cooldowns.get(id) ?? 0n) <= now && (silent.routes.get(id)?.until ?? 0n) <= now;
      });
    const results = yield* Effect.forEach(
      better,
      (route: ConnectionRoute) => driver.preflight(latest, route),
      { concurrency: "unbounded" },
    );
    yield* Ref.update(silentRoutes, (previous) => {
      if (previous.generation !== silent.generation) return previous;
      const routes = new Map(previous.routes);
      for (const [position, route] of better.entries()) {
        const id = connectionRouteId(route.target);
        if (results[position] !== "silent") routes.delete(id);
        else routes.set(id, backOffSilentRoute(previous.routes.get(id), now));
      }
      return { generation: previous.generation, routes };
    });
    const index = results.indexOf("ready");
    const chosen = index === -1 ? undefined : better[index];
    if (chosen === undefined) return;
    // The check may outlive the session it was asked about.
    if (!(yield* isLiveLease(lease))) return;
    yield* signal({
      _tag: "BetterRouteAvailable",
      routeId: connectionRouteId(chosen.target),
    });
  });

  const checkHttpOriginForLease = Effect.fnUntraced(function* (lease: ConnectedLease) {
    if (lease.prepared.target._tag === "PrimaryConnectionTarget") return;
    if (!(yield* isLiveLease(lease))) return;
    const now = yield* Clock.monotonicTimeNanos;
    const last = yield* Ref.get(lastHttpOriginCheck);
    if (
      last !== undefined &&
      last.session === lease.session &&
      now - last.at < BigInt(HTTP_ORIGIN_CHECK_COOLDOWN_MS) * 1_000_000n
    ) {
      return;
    }
    yield* Ref.set(lastHttpOriginCheck, { session: lease.session, at: now });
    if ((yield* driver.checkHost(lease.prepared)) !== "silent") return;
    if (!(yield* isLiveLease(lease))) return;

    // A renamed host can keep an open socket alive after its old DNS name stops resolving.
    if (
      lease.applyReportedEndpoints !== undefined &&
      typeof lease.session.client[WS_METHODS.serverGetConfig] === "function"
    ) {
      const refreshed = yield* lease.session.client[WS_METHODS.serverGetConfig]({}).pipe(
        Effect.map((config) => config.directEndpoints),
        Effect.timeoutOption(HTTP_ORIGIN_CONFIG_REFRESH_TIMEOUT),
        Effect.catchCause(() => Effect.succeedNone),
      );
      if (!(yield* isLiveLease(lease))) return;
      if (Option.isSome(refreshed) && refreshed.value !== undefined && refreshed.value.length > 0) {
        yield* lease.applyReportedEndpoints(refreshed.value);
      }
    }

    const latest = yield* Ref.get(currentEntry);
    const activeId = connectionRouteId(lease.prepared.target);
    const checkNow = yield* Clock.monotonicTimeNanos;
    const cooldowns = yield* Ref.get(routeCooldowns);
    const alternates = connectionRoutes(latest).filter((route) => {
      const id = connectionRouteId(route.target);
      return id !== activeId && (cooldowns.get(id) ?? 0n) <= checkNow;
    });
    if (alternates.length === 0) return;
    const results = yield* Effect.forEach(
      alternates,
      (route: ConnectionRoute) => driver.preflight(latest, route),
      { concurrency: "unbounded" },
    );
    if (!(yield* isLiveLease(lease))) return;
    const pickReadyRouteId = () =>
      Ref.get(currentEntry).pipe(
        Effect.map((entry) => {
          const usableIds = new Set(
            connectionRoutes(entry).map((route) => connectionRouteId(route.target)),
          );
          const candidate = alternates.find(
            (route, position) =>
              results[position] === "ready" && usableIds.has(connectionRouteId(route.target)),
          );
          return candidate === undefined ? undefined : connectionRouteId(candidate.target);
        }),
      );
    if ((yield* pickReadyRouteId()) === undefined) return;
    // Recheck after discovery/preflight so a transient DNS blip never closes a recovered origin.
    if ((yield* driver.checkHost(lease.prepared)) !== "silent") return;
    if (!(yield* isLiveLease(lease))) return;
    const readyRouteId = yield* pickReadyRouteId();
    if (readyRouteId === undefined) return;
    yield* signal({
      _tag: "BetterRouteAvailable",
      routeId: readyRouteId,
    });
  });

  // One check at a time; a trigger during a check is dropped, not queued.
  const betterRouteChecks = yield* Queue.dropping<ConnectedLease>(1);
  const httpOriginChecks = yield* Queue.sliding<ConnectedLease>(1);
  const requestBetterRouteCheck = (lease: ConnectedLease) =>
    routeIndex(lease).pipe(
      Effect.flatMap((index) =>
        index > 0 ? Queue.offer(betterRouteChecks, lease).pipe(Effect.asVoid) : Effect.void,
      ),
    );
  const retryHttpOriginCheck = (lease: ConnectedLease) =>
    isLiveLease(lease).pipe(
      Effect.flatMap((live) =>
        live
          ? Ref.update(lastHttpOriginCheck, (last) =>
              last?.session === lease.session ? undefined : last,
            ).pipe(Effect.andThen(Queue.offer(httpOriginChecks, lease)), Effect.asVoid)
          : Effect.void,
      ),
    );

  const clearLease = Effect.all(
    [
      Ref.set(activeLease, Option.none()),
      setLease(session, Option.none()),
      setLease(prepared, Option.none()),
    ],
    { discard: true },
  );

  // These and `reportProgress` are untraced: they run per event inside the attempt's span, and
  // a traced call captures a stack each time.
  const setState = (next: SupervisorConnectionState) =>
    setIfChanged(state, next, sameConnectionState);

  const signal = (next: SupervisorSignal) => Queue.offer(signals, next).pipe(Effect.asVoid);

  const logManagedRelayAccountChange = Effect.logInfo(
    "Managed relay account changed; restarting the environment connection.",
  ).pipe(
    Effect.annotateLogs({
      "environment.id": target.environmentId,
      "environment.label": target.label,
    }),
  );

  const reportProgress = Effect.fnUntraced(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    progress: ConnectionDriver.ConnectionDriverProgress,
  ) {
    if ("prepared" in progress) {
      yield* setLease(prepared, Option.some(progress.prepared));
    }
    if (progress.stage === "synchronizing") {
      yield* Ref.set(attemptSocketOpened, true);
    }
    yield* setState(
      connectingState(
        yield* Ref.get(intent),
        generation,
        attempt,
        lastFailure,
        progress.stage,
        yield* Ref.get(lastFailureConnectionRef),
      ),
    );
  });

  const establishConnection = Effect.fnUntraced(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
  ) {
    return yield* driver.connect(yield* attemptEntry, (progress) =>
      reportProgress(attempt, generation, lastFailure, progress),
    );
  });

  const traceRelayEstablishment = (
    effect: Effect.Effect<
      ConnectionDriver.EnvironmentConnectionLease,
      ConnectionAttemptError,
      Scope.Scope
    >,
    attempt: number,
    generation: number,
    pendingRetry: Option.Option<PendingRetryTrace>,
  ) => {
    const traced = Effect.gen(function* () {
      const attemptSpan = yield* Effect.currentSpan.pipe(Effect.orDie);
      yield* annotateTarget(target);
      yield* Effect.annotateCurrentSpan({
        "connection.attempt": attempt,
        "connection.generation": generation,
        "connection.retry.failure_count": Option.match(pendingRetry, {
          onNone: () => 0,
          onSome: (retry) => retry.failureCount,
        }),
      });
      const lease = yield* effect.pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: Option.some(attemptSpan),
        })),
      );
      return { attemptSpan: Option.some(attemptSpan), lease };
    }).pipe(Effect.withSpan("relay.connection.attempt", { root: true }));

    return Option.match(pendingRetry, {
      onNone: () => traced,
      onSome: (retry) =>
        traced.pipe(
          Effect.linkSpans(retry.previousAttempt, {
            "connection.retry.delay_ms": retry.delayMs,
            "connection.retry.reason": retry.reason,
          }),
        ),
    }).pipe(withRelayClientTracing);
  };

  const traceEstablishment = (
    effect: Effect.Effect<
      ConnectionDriver.EnvironmentConnectionLease,
      ConnectionAttemptError,
      Scope.Scope
    >,
    attempt: number,
    generation: number,
    pendingRetry: Option.Option<PendingRetryTrace>,
  ): Effect.Effect<EstablishedLease, TracedAttemptFailure, Scope.Scope> => {
    if (usesRelay) {
      return traceRelayEstablishment(effect, attempt, generation, pendingRetry);
    }
    return effect.pipe(
      Effect.map((lease) => ({
        attemptSpan: Option.none<Tracer.Span>(),
        lease,
      })),
      Effect.mapError((error): TracedAttemptFailure => ({
        error,
        attemptSpan: Option.none(),
      })),
    );
  };

  const establishTracedConnection = (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
  ) =>
    traceEstablishment(
      establishConnection(attempt, generation, lastFailure),
      attempt,
      generation,
      pendingRetry,
    );

  const supervisorScope = yield* Scope.Scope;
  // Set while a resume probe is unanswered. The next attempt adopts it unless
  // the live socket answers first or the loop parks.
  let replacement: Replacement | undefined;
  // The replacement connected before the live socket answered, so the session
  // on screen stays until the next attempt publishes its successor.
  let replacementReady = false;
  const replacementSocketOpened = yield* Ref.make(false);
  const connectReplacement = Effect.fnUntraced(function* (lease: ConnectedLease) {
    yield* Effect.raceAll(
      Array.from({ length: RESUME_HOST_CHECKS }, (_, turn) =>
        Effect.sleep(Duration.times(RESUME_HOST_CHECK_EVERY, turn)).pipe(
          Effect.andThen(driver.checkHost(lease.prepared)),
          Effect.filterOrFail((check) => check !== "silent"),
        ),
      ),
    ).pipe(Effect.ignore, Effect.timeoutOption(RESUME_HOST_CHECK_LIMIT));
    const scope = yield* Scope.make();
    // Progress is not published, so the live session stays the one on screen.
    const dial = driver.connect(yield* Ref.get(currentEntry), (progress) =>
      progress.stage === "synchronizing" ? Ref.set(replacementSocketOpened, true) : Effect.void,
    );
    return yield* traceEstablishment(dial, 1, lease.generation + 1, Option.none()).pipe(
      Scope.provide(scope),
      Effect.map((established) => ({ ...established, scope })),
      Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, exit))),
    );
  });
  // Uninterruptible: an interrupt between taking the fiber and closing its
  // scope would leave a connected session that nothing owns.
  const closeReplacement = (running: Replacement) =>
    Fiber.interrupt(running).pipe(
      Effect.andThen(Fiber.await(running)),
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit) ? Scope.close(exit.value.scope, Exit.void) : Effect.void,
      ),
      Effect.uninterruptible,
    );
  const keepOrClearLease = Effect.suspend(() => (replacementReady ? Effect.void : clearLease));
  const dropReplacement = Effect.suspend(() => {
    const running = replacement;
    // A lease kept for a handover that will not happen is cleared with it.
    const kept = replacementReady;
    replacement = undefined;
    replacementReady = false;
    return (running === undefined ? Effect.void : closeReplacement(running)).pipe(
      Effect.andThen(kept ? clearLease : Effect.void),
    );
  }).pipe(Effect.uninterruptible);

  const waitForEstablishmentInterrupt = Effect.fnUntraced(function* () {
    for (;;) {
      const next = yield* Queue.take(signals);
      switch (next._tag) {
        case "DisconnectRequested":
        case "RetryRequested":
          return false;
        case "NetworkChanged":
          if (next.network === "offline") {
            return false;
          }
          break;
        case "ConnectRequested":
        case "BetterRouteAvailable":
          break;
        case "Wakeup":
          if (next.reason === "application-active-reconnect") {
            return true;
          }
          if (next.reason === "credentials-changed" && usesRelay) {
            yield* logManagedRelayAccountChange;
            return false;
          }
          break;
      }
    }
  });

  // Signals that end a connected lease whatever its health: "reset" ends it
  // and restarts the retry ladder, "end" ends it, undefined keeps it.
  const isRelayLease = (lease: ConnectionDriver.EnvironmentConnectionLease) =>
    lease.prepared.target._tag === "RelayConnectionTarget";

  const connectedLeaseEnd = Effect.fnUntraced(function* (
    next: SupervisorSignal,
    lease: ConnectionDriver.EnvironmentConnectionLease,
  ) {
    if (next._tag === "DisconnectRequested") {
      return "end" as const;
    }
    if (next._tag === "BetterRouteAvailable") {
      const stillUsable = connectionRoutes(yield* Ref.get(currentEntry)).some(
        (route) => connectionRouteId(route.target) === next.routeId,
      );
      if (!stillUsable) return undefined;
      // Replaced like a long resume: the new attempt prefers the better route
      // and its session takes over the durable subscriptions.
      yield* Ref.set(preferredRouteId, Option.some(next.routeId));
      return "reset" as const;
    }
    if (next._tag !== "Wakeup") {
      return undefined;
    }
    if (next.reason === "application-active-reconnect") {
      // Mobile operating systems often kill a suspended socket without a close
      // event. A probe would show a dead socket as "Resuming" until it times
      // out, so a long background resume replaces the session at once.
      return "reset" as const;
    }
    // Only a session over T3 Connect holds the old account's credential.
    if (next.reason === "credentials-changed" && isRelayLease(lease)) {
      yield* logManagedRelayAccountChange;
      return "end" as const;
    }
    return undefined;
  });

  // Whether a signal questions the live session, so it must answer a probe.
  const questionsConnection = (next: SupervisorSignal): boolean => {
    switch (next._tag) {
      case "RetryRequested":
        return true;
      case "NetworkChanged":
        return next.network === "offline";
      case "Wakeup":
        // A socket opened on the previous network may now be unroutable.
        return (
          next.reason === "application-active" ||
          next.reason === "application-active-probe" ||
          next.reason === "network-changed"
        );
      case "ConnectRequested":
      case "DisconnectRequested":
      case "BetterRouteAvailable":
        return false;
    }
  };

  const isForegroundProbe = (next: SupervisorSignal) =>
    next._tag === "Wakeup" && next.reason === "application-active";

  const isMobileResume = (next: SupervisorSignal) =>
    next._tag === "Wakeup" && next.reason === "application-active-probe";

  // Holds a connected lease until it must end, and returns whether to restart
  // the retry ladder. Returning to the app, an explicit retry, and the network
  // reporting offline all probe the live session instead of replacing it, so a
  // healthy socket is not torn down (the offline report is often wrong, for
  // example for a loopback server). Only a long mobile resume replaces the
  // session without a probe. A failed probe fails this effect, and the
  // supervisor reconnects.
  const monitorConnectedLease = Effect.fnUntraced(function* (lease: ConnectedLease) {
    // A probe answers an explicit retry here, so the retry must not also reset
    // the backoff of a later, unrelated failure.
    const takeSignal = Queue.take(signals).pipe(
      Effect.tap((next) =>
        next._tag === "RetryRequested" ? Ref.set(resetRetryState, false) : Effect.void,
      ),
    );
    // Ticks always run: the check skips the preferred route itself, and the
    // route list can grow while connected (learned routes).
    yield* Stream.tick(Duration.millis(BETTER_ROUTE_CHECK_INTERVAL_MS)).pipe(
      Stream.drop(1),
      Stream.runForEach(() => requestBetterRouteCheck(lease)),
      Effect.forkScoped,
    );
    for (;;) {
      const next = yield* takeSignal;
      const end = yield* connectedLeaseEnd(next, lease);
      if (end !== undefined) {
        return end === "reset";
      }
      // A new network or a return to the app may have brought a better route back.
      if (
        (next._tag === "NetworkChanged" && next.network !== "offline") ||
        (next._tag === "Wakeup" && ConnectionWakeups.resetsRetryBackoff(next.reason))
      ) {
        yield* requestBetterRouteCheck(lease);
      }
      if (!questionsConnection(next)) {
        continue;
      }
      yield* Ref.set(probeUnanswered, true);
      // Scoped to the attempt, so a monitor that ends the attempt does not wait
      // the second a dead socket takes to acknowledge the probe's interrupt.
      let probe = yield* Effect.forkScoped(lease.session.probe);
      // A busy server can miss one foreground probe while the socket is healthy.
      let toleratesMiss = isForegroundProbe(next);
      let replacementDue: Fiber.Fiber<void> | undefined;
      const cancelReplacementDue = Effect.suspend(() => {
        const due = replacementDue;
        replacementDue = undefined;
        return due !== undefined ? Fiber.interrupt(due) : Effect.void;
      });
      const armReplacement = Effect.fnUntraced(function* (signal: SupervisorSignal) {
        if (replacement !== undefined || replacementDue !== undefined) return;
        if (!isMobileResume(signal)) return;
        replacementDue = yield* Effect.forkChild(Effect.sleep(RESUME_REPLACEMENT_AFTER));
      });
      yield* armReplacement(next);
      // Monotonic nanoseconds, so a wall-clock correction cannot move the deadline.
      let deadline =
        (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(CONNECTION_PROBE_TIMEOUT);
      for (;;) {
        const remaining = deadline - (yield* Clock.monotonicTimeNanos);
        const probeEvent = yield* Effect.raceAllFirst([
          Fiber.await(probe).pipe(
            Effect.map((exit) => ({ _tag: "ProbeCompleted" as const, exit })),
          ),
          takeSignal.pipe(Effect.map((signal) => ({ _tag: "Signal" as const, signal }))),
          Effect.sleep(Duration.nanos(remaining > 0n ? remaining : 0n)).pipe(
            Effect.as({ _tag: "TimedOut" as const }),
          ),
          (replacementDue ? Fiber.join(replacementDue) : Effect.never).pipe(
            Effect.as({ _tag: "ReplacementDue" as const }),
          ),
          // A replacement that fails decides nothing: the probe still does.
          (replacement ? Fiber.await(replacement) : Effect.never).pipe(
            Effect.flatMap((exit) =>
              Exit.isSuccess(exit)
                ? Effect.succeed({ _tag: "ReplacementReady" as const })
                : Effect.never,
            ),
          ),
        ]);
        if (probeEvent._tag === "ReplacementDue") {
          replacementDue = undefined;
          yield* Ref.set(replacementSocketOpened, false);
          replacement = yield* connectReplacement(lease).pipe(Effect.forkIn(supervisorScope));
          continue;
        }
        if (probeEvent._tag === "ReplacementReady") {
          yield* cancelReplacementDue;
          replacementReady = true;
          return true;
        }
        if (probeEvent._tag === "TimedOut") {
          if (toleratesMiss) {
            toleratesMiss = false;
            yield* Fiber.interrupt(probe);
            probe = yield* Effect.forkScoped(lease.session.probe);
            deadline =
              (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(CONNECTION_PROBE_TIMEOUT);
            continue;
          }
          yield* cancelReplacementDue;
          return yield* new ConnectionTransientError({
            reason: "timeout",
            detail: `${target.label} did not respond to a connection health check.`,
          });
        }
        if (probeEvent._tag === "ProbeCompleted") {
          yield* cancelReplacementDue;
          if (Exit.isSuccess(probeEvent.exit)) {
            yield* Ref.set(probeUnanswered, false);
            yield* dropReplacement;
          }
          yield* probeEvent.exit;
          break;
        }
        const endDuringProbe = yield* connectedLeaseEnd(probeEvent.signal, lease);
        if (endDuringProbe !== undefined) {
          // The lease ends on request, and a replacement would carry its route and credential.
          yield* cancelReplacementDue;
          yield* dropReplacement;
          return endDuringProbe === "reset";
        }
        yield* armReplacement(probeEvent.signal);
        if (questionsConnection(probeEvent.signal) && !isForegroundProbe(probeEvent.signal)) {
          toleratesMiss = false;
        }
      }
    }
  });

  const runAttempt = Effect.fnUntraced(function* (
    attempt: number,
    generation: number,
    lastFailure: ConnectionAttemptError | null,
    pendingRetry: Option.Option<PendingRetryTrace>,
    ignoreOffline: boolean,
  ) {
    yield* Ref.set(attemptSocketOpened, false);
    const switchingTo = yield* Ref.get(preferredRouteId);
    const pending = replacement;
    const seamless = replacementReady;
    if (pending !== undefined) {
      yield* Effect.addFinalizer(() => closeReplacement(pending));
      replacement = undefined;
      replacementReady = false;
    }
    // One that already failed decides nothing, so this attempt connects afresh.
    const pendingExit = pending?.pollUnsafe();
    const adopting = pendingExit !== undefined && Exit.isFailure(pendingExit) ? undefined : pending;
    if (!seamless) {
      yield* setLease(prepared, Option.none());
      if (adopting !== undefined) {
        yield* setState(
          connectingState(
            yield* Ref.get(intent),
            generation,
            attempt,
            lastFailure,
            "preparing",
            yield* Ref.get(lastFailureConnectionRef),
          ),
        );
      }
    }
    const establishment = yield* Effect.raceAllFirst([
      exitUnlessInterrupted(
        adopting !== undefined
          ? Fiber.join(adopting)
          : establishTracedConnection(attempt, generation, lastFailure, pendingRetry),
      ).pipe(
        Effect.map((exit): EstablishmentEvent => ({
          _tag: "Completed",
          exit,
        })),
      ),
      waitForEstablishmentInterrupt().pipe(
        Effect.map((resetRetry): EstablishmentEvent => ({
          _tag: "Interrupted",
          resetRetry,
        })),
      ),
      // Each route may use the full setup time before the next is tried.
      Effect.sleep(
        Duration.times(establishmentTimeout, connectionRoutes(yield* Ref.get(currentEntry)).length),
      ).pipe(Effect.as<EstablishmentEvent>({ _tag: "TimedOut" })),
    ]);

    if (adopting !== undefined && (yield* Ref.get(replacementSocketOpened))) {
      yield* Ref.set(attemptSocketOpened, true);
    }
    if (establishment._tag === "Interrupted") {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: establishment.resetRetry,
      } satisfies AttemptOutcome;
    }
    if (establishment._tag === "TimedOut") {
      return {
        _tag: "Failure",
        established: false,
        stable: false,
        failure: {
          error: new ConnectionTransientError({
            reason: "timeout",
            detail: setupTimeoutDetail,
          }),
          attemptSpan: Option.none(),
        },
      } satisfies AttemptOutcome;
    }
    if (Exit.isFailure(establishment.exit)) {
      const isUnexpectedDefect =
        !Cause.hasInterruptsOnly(establishment.exit.cause) &&
        !establishment.exit.cause.reasons.some(Cause.isFailReason);
      const outcome = failureFromExit(target, establishment.exit, false, false);
      if (isUnexpectedDefect) {
        const defect = establishment.exit.cause.reasons.find(Cause.isDieReason)?.defect;
        yield* Effect.logError("Connection attempt failed with an unexpected defect.").pipe(
          Effect.annotateLogs({
            "environment.id": target.environmentId,
            "environment.label": target.label,
            "cause.reason_count": establishment.exit.cause.reasons.length,
            ...safeErrorLogAttributes(defect),
          }),
        );
      }
      return outcome;
    }

    const active = establishment.exit.value;
    if (Option.isSome(switchingTo)) {
      const landed = connectionRouteId(active.lease.prepared.target);
      if (landed !== switchingTo.value) {
        const until =
          (yield* Clock.monotonicTimeNanos) + BigInt(BETTER_ROUTE_COOLDOWN_MS) * 1_000_000n;
        yield* Ref.update(routeCooldowns, (current) =>
          new Map(current).set(switchingTo.value, until),
        );
      }
    }
    const currentIntent = yield* Ref.get(intent);
    if (!currentIntent.desired || (currentIntent.network === "offline" && !ignoreOffline)) {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: false,
      } satisfies AttemptOutcome;
    }

    const routes = yield* currentRoutes;
    const activeRouteId = connectionRouteId(active.lease.prepared.target);
    const activeRoute = routes.find((route) => connectionRouteId(route.target) === activeRouteId);
    const baseLease: ConnectedLease = {
      ...active.lease,
      activeRoute,
      generation,
    };
    const learner =
      options?.learnRoutes !== undefined && activeRoute !== undefined
        ? yield* makeRouteLearner(options.learnRoutes, baseLease, activeRoute)
        : undefined;
    const connectedLease: ConnectedLease =
      learner === undefined
        ? baseLease
        : { ...baseLease, applyReportedEndpoints: learner.applyNow };
    const connectedAt = yield* Clock.currentTimeMillis;
    yield* Ref.set(activeLease, Option.some(connectedLease));
    yield* setLease(prepared, Option.some(connectedLease.prepared));
    yield* setLease(session, Option.some(connectedLease.session));
    if (learner !== undefined) {
      yield* learner.subscribe.pipe(Effect.forkScoped);
    }
    if (options?.followLabel !== undefined) {
      yield* followServerLabel(options.followLabel, active.lease).pipe(Effect.forkScoped);
    }
    yield* Ref.set(lastFailureConnectionRef, null);
    yield* setState({
      desired: true,
      network: currentIntent.network,
      phase: "connected",
      stage: null,
      attempt,
      generation,
      lastFailureConnection: null,
      lastFailure: null,
      retryAt: null,
    });

    const connectedExit = yield* Effect.raceFirst(
      active.lease.session.closed.pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: active.attemptSpan,
        })),
      ),
      monitorConnectedLease(connectedLease).pipe(
        Effect.mapError((error): TracedAttemptFailure => ({
          error,
          attemptSpan: active.attemptSpan,
        })),
      ),
    ).pipe(exitUnlessInterrupted);
    const connectedForMs = (yield* Clock.currentTimeMillis) - connectedAt;
    if (Exit.isSuccess(connectedExit)) {
      return {
        _tag: "Interrupted",
        established: true,
        stable: connectedForMs >= BACKOFF_RESET_AFTER_MS,
        resetRetry: connectedExit.value,
      } satisfies AttemptOutcome;
    }
    const outcome = failureFromExit(
      target,
      connectedExit,
      true,
      connectedForMs >= BACKOFF_RESET_AFTER_MS,
    );
    if (outcome._tag === "Failure") {
      // A live session ending is otherwise invisible in the client trace, so
      // record why, and how long it lasted, as its own root span.
      yield* Effect.void.pipe(
        Effect.withSpan("EnvironmentSupervisor.connectionLost", {
          root: true,
          attributes: {
            "environment.id": target.environmentId,
            "environment.label": target.label,
            "environment.target.kind": target._tag,
            "connection.connected_ms": connectedForMs,
            "connection.failure.reason": outcome.failure.error.reason,
            "connection.failure.detail": outcome.failure.error.detail,
          },
        }),
      );
    }
    return outcome;
  }, Effect.ensuring(keepOrClearLease));

  const waitForRetrySignal = Effect.fnUntraced(function* (delayMs: number) {
    yield* dropReplacement;
    // @effect-diagnostics-next-line raceFirstWithSleepToTimeout:off - the sleep is the retry delay (false), not a timeout around the signal loop
    return yield* Effect.raceFirst(
      Effect.sleep(delayMs).pipe(Effect.as(false)),
      Effect.gen(function* () {
        for (;;) {
          const next = yield* Queue.take(signals);
          switch (next._tag) {
            case "Wakeup":
              return ConnectionWakeups.resetsRetryBackoff(next.reason);
            case "ConnectRequested":
            case "DisconnectRequested":
            case "RetryRequested":
            case "NetworkChanged":
              return false;
            case "BetterRouteAvailable":
              break;
          }
        }
      }),
    );
  });

  // A better route only matters to a live session, so idle states ignore it.
  const waitForSignal = dropReplacement.pipe(
    Effect.andThen(Queue.take(signals)),
    Effect.repeat({ while: (next) => next._tag === "BetterRouteAvailable" }),
    Effect.map(
      (next) => next._tag === "Wakeup" && ConnectionWakeups.resetsRetryBackoff(next.reason),
    ),
  );

  const run = Effect.fnUntraced(function* () {
    let failureCount = 0;
    let generation = 0;
    let latestFailure: ConnectionAttemptError | null = null;
    let pendingRetry = Option.none<PendingRetryTrace>();
    const resetRetryLadder = () => {
      failureCount = 0;
      pendingRetry = Option.none();
    };
    // Set after a long resume ends an attempt or a session. The fresh attempt
    // runs even while the network reports offline: the report is often wrong,
    // and the replaced session must not leave the client offline.
    let replacing = false;

    for (;;) {
      if (yield* Ref.getAndSet(resetRetryState, false)) {
        failureCount = 0;
        latestFailure = null;
        pendingRetry = Option.none();
        yield* Ref.set(lastFailureConnectionRef, null);
      }
      const currentIntent = yield* Ref.get(intent);
      if (!currentIntent.desired) {
        resetRetryLadder();
        latestFailure = null;
        yield* Ref.set(lastFailureConnectionRef, null);
        yield* clearLease;
        yield* setState(availableState(currentIntent, generation));
        yield* waitForSignal;
        continue;
      }
      if (currentIntent.network === "offline" && !replacing) {
        yield* clearLease;
        yield* setState(
          offlineState(
            currentIntent,
            generation,
            failureCount + 1,
            latestFailure,
            yield* Ref.get(lastFailureConnectionRef),
          ),
        );
        const applicationActivated = yield* waitForSignal;
        if (applicationActivated) {
          resetRetryLadder();
        }
        continue;
      }

      const attempt = failureCount + 1;
      const nextGeneration = generation + 1;
      const outcome: AttemptOutcome = yield* Effect.acquireUseRelease(
        Scope.make(),
        (scope) =>
          Scope.provide(scope)(
            runAttempt(attempt, nextGeneration, latestFailure, pendingRetry, replacing),
          ),
        (scope, exit) => {
          const close = Scope.close(scope, exit).pipe(
            Effect.catchCause((cause) =>
              Effect.logError("EnvironmentSupervisor failed while releasing attempt scope.").pipe(
                Effect.annotateLogs({
                  "environment.id": target.environmentId,
                  "environment.label": target.label,
                  cause: Cause.pretty(cause),
                }),
              ),
            ),
          );
          // A dead socket takes a second to close, and its replacement need not wait for it.
          // Detached, so the close still finishes when the supervisor ends meanwhile.
          return replacement === undefined
            ? close
            : close.pipe(Effect.forkDetach({ uninterruptible: true }), Effect.asVoid);
        },
      );
      replacing = false;
      // Consumed on every iteration so a stale marker can never leak into a
      // later, unrelated failure.
      const failedProbe = yield* Ref.getAndSet(probeUnanswered, false);
      if (outcome.established) {
        generation = nextGeneration;
        if (outcome.stable) {
          resetRetryLadder();
          latestFailure = null;
        }
      }
      if (outcome._tag === "Interrupted") {
        if (outcome.resetRetry) {
          resetRetryLadder();
          replacing = true;
        }
        continue;
      }

      const attemptSpan: Option.Option<Tracer.Span> = outcome.failure.attemptSpan;
      const error: ConnectionAttemptError = outcome.failure.error;
      latestFailure = error;
      const failureConnection =
        outcome.established || (yield* Ref.get(attemptSocketOpened)) ? "open" : "before-open";
      yield* Ref.set(lastFailureConnectionRef, failureConnection);
      if (error._tag === "ConnectionBlockedError") {
        const blockedIntent = yield* Ref.get(intent);
        yield* setState({
          desired: blockedIntent.desired,
          network: blockedIntent.network,
          phase: "blocked",
          stage: null,
          attempt,
          generation,
          lastFailure: error,
          retryAt: null,
          lastFailureConnection: failureConnection,
        });
        const applicationActivated = yield* waitForSignal;
        if (applicationActivated) {
          resetRetryLadder();
        }
        continue;
      }

      if (failedProbe) {
        // A probe found a dead transport, or the transport closed while a probe
        // waited for an answer (the user returned to the app, asked to retry,
        // or the network changed), so reconnect immediately instead
        // of sleeping the first backoff rung. Only this first attempt skips the
        // ladder; if it fails too, normal backoff resumes.
        resetRetryLadder();
        yield* setState(
          connectingState(
            yield* Ref.get(intent),
            generation,
            1,
            error,
            "preparing",
            failureConnection,
          ),
        );
        continue;
      }

      failureCount += 1;
      const delayMs = retryDelayMs(failureCount - 1, yield* Random.next);
      pendingRetry = Option.map(attemptSpan, (previousAttempt) => ({
        previousAttempt,
        failureCount,
        delayMs,
        reason: error.reason,
      }));
      const failedIntent = yield* Ref.get(intent);
      yield* setState({
        desired: failedIntent.desired,
        network: failedIntent.network,
        phase: "backoff",
        stage: null,
        attempt,
        generation,
        lastFailureConnection: failureConnection,
        lastFailure: error,
        retryAt: (yield* Clock.currentTimeMillis) + delayMs,
      });
      const applicationActivated = yield* waitForRetrySignal(delayMs);
      if (applicationActivated) {
        resetRetryLadder();
      }
    }
  });

  yield* connectivity.changes.pipe(
    Stream.runForEach((network) =>
      Ref.modify(intent, (current) =>
        current.network === network ? [false, current] : ([true, { ...current, network }] as const),
      ).pipe(
        Effect.flatMap((changed) =>
          changed
            ? (network === "offline" ? Effect.void : forgetSilentRoutes).pipe(
                Effect.andThen(signal({ _tag: "NetworkChanged", network })),
              )
            : Effect.void,
        ),
      ),
    ),
    Effect.forkScoped,
  );
  yield* wakeups.changes.pipe(
    Stream.runForEach((reason) =>
      (ConnectionWakeups.resetsRetryBackoff(reason) ? forgetSilentRoutes : Effect.void).pipe(
        Effect.andThen(signal({ _tag: "Wakeup", reason })),
      ),
    ),
    Effect.forkScoped,
  );
  yield* Queue.take(betterRouteChecks).pipe(
    Effect.flatMap(checkBetterRoutes),
    Effect.forever,
    Effect.forkScoped,
  );
  yield* Queue.take(httpOriginChecks).pipe(
    Effect.flatMap(checkHttpOriginForLease),
    Effect.forever,
    Effect.forkScoped,
  );
  yield* run().pipe(Effect.forkScoped);

  const connect = Ref.update(intent, (current) => ({
    ...current,
    desired: true,
  })).pipe(
    Effect.andThen(signal({ _tag: "ConnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.connect"),
  );

  const disconnect = Ref.update(intent, (current) => ({
    ...current,
    desired: false,
  })).pipe(
    Effect.andThen(signal({ _tag: "DisconnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.disconnect"),
  );

  const retryNow = Ref.set(resetRetryState, true).pipe(
    Effect.andThen(signal({ _tag: "RetryRequested" })),
    Effect.withSpan("EnvironmentSupervisor.retryNow"),
  );

  const checkHttpOrigin = Ref.get(activeLease).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (lease) => Queue.offer(httpOriginChecks, lease).pipe(Effect.asVoid),
      }),
    ),
    Effect.withSpan("EnvironmentSupervisor.checkHttpOrigin"),
  );

  yield* Effect.addFinalizer(() =>
    Queue.shutdown(signals).pipe(Effect.andThen(dropReplacement), Effect.andThen(clearLease)),
  );

  return EnvironmentSupervisor.of({
    target,
    state,
    session,
    prepared,
    connect,
    disconnect,
    retryNow,
    checkHttpOrigin,
  });
});
