import {
  type EnvironmentId,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleLegacyThreadMigrationPayload,
  type ServerLifecycleWelcomePayload,
  type ServerLifecycleStreamReadyEvent,
  type ServerSelfUpdateProgressEvent,
  type ServerSelfUpdateResult,
  type ServerHostHealthSnapshot,
  applyWorkflowRunsUpdate,
  type UsageSummary,
  type UsageSummaryInput,
  type WorkflowRunsSnapshot,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  KEYBINDINGS_DEFAULTS_DIGEST,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
  createRuntimeCommand,
  scheduleAtomCommandEffect,
} from "./runtime.ts";
import type { ConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import * as Persistence from "../platform/persistence.ts";
import { runCachePersistence } from "./cachePersistence.ts";
import { workflowRunRefreshKey } from "../workflows.ts";
import {
  isRpcClientError,
  request,
  runStream,
  subscribe,
  subscribeDynamicWithSession,
  type EnvironmentRpcInput,
} from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { followStreamInEnvironment } from "./runtime.ts";
import type { EnvironmentHostHealthObservation } from "../connection/presentation.ts";
import {
  applyServerConfigProjection,
  type ServerConfigProjection,
  withoutEnvironmentThemes,
} from "./serverConfigProjection.ts";

// Exported server state includes this type in its inferred public return type.
export type { ServerConfigProjection } from "./serverConfigProjection.ts";

export function diagnosticsHistorySinceTimestamp(
  previous: Option.Option<{
    readonly windowMs: number;
    readonly bucketMs: number;
    readonly retainedSampleCount: number;
    readonly buckets: ReadonlyArray<{ readonly startedAt: DateTime.Utc }>;
  }>,
  input: { readonly sinceTimestamp?: number | undefined },
): number | undefined {
  if (input.sinceTimestamp !== undefined || Option.isNone(previous)) {
    return undefined;
  }
  const prev = previous.value;
  // A failed native read returns zero-filled buckets with no samples. Request full history next
  // so recovered samples backfill those buckets instead of only the incremental tail.
  if (
    !(prev.retainedSampleCount > 0) ||
    !Array.isArray(prev.buckets) ||
    prev.buckets.length === 0 ||
    typeof prev.windowMs !== "number" ||
    typeof prev.bucketMs !== "number"
  ) {
    return undefined;
  }
  const lastBucket = prev.buckets[prev.buckets.length - 1];
  if (lastBucket === undefined || !DateTime.isDateTime(lastBucket.startedAt)) {
    return undefined;
  }
  const ms = DateTime.toEpochMillis(lastBucket.startedAt);
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined;
}

function alignedDiagnosticsBucketStart(ms: number, bucketMs: number): number {
  return Math.floor(ms / bucketMs) * bucketMs;
}

export function mergeIncrementalDiagnosticsBuckets<
  Bucket extends { readonly startedAt: DateTime.Utc; readonly endedAt: DateTime.Utc },
>(
  previous: Option.Option<{
    readonly windowMs: number;
    readonly bucketMs: number;
    readonly buckets: ReadonlyArray<Bucket>;
  }>,
  incoming: {
    readonly readAt: DateTime.Utc;
    readonly windowMs: number;
    readonly bucketMs: number;
    readonly buckets: ReadonlyArray<Bucket>;
    readonly incremental?: boolean | undefined;
  },
): ReadonlyArray<Bucket> | null {
  if (
    incoming.incremental !== true ||
    Option.isNone(previous) ||
    !Array.isArray(previous.value.buckets) ||
    !Array.isArray(incoming.buckets) ||
    !DateTime.isDateTime(incoming.readAt) ||
    typeof incoming.windowMs !== "number" ||
    typeof incoming.bucketMs !== "number" ||
    incoming.bucketMs <= 0
  ) {
    return null;
  }
  const prev = previous.value;
  if (prev.windowMs !== incoming.windowMs || prev.bucketMs !== incoming.bucketMs) {
    return null;
  }
  const readAtMs = DateTime.toEpochMillis(incoming.readAt);
  const windowStartMs = readAtMs - incoming.windowMs;
  const bucketMs = incoming.bucketMs;

  const mergedBySlot = new Map<number, Bucket>();
  for (const bucket of incoming.buckets) {
    if (!DateTime.isDateTime(bucket.startedAt) || !DateTime.isDateTime(bucket.endedAt)) {
      return null;
    }
    const startMs = DateTime.toEpochMillis(bucket.startedAt);
    const endMs = DateTime.toEpochMillis(bucket.endedAt);
    if (startMs < windowStartMs || endMs <= startMs || endMs > readAtMs) {
      return null;
    }
    mergedBySlot.set(alignedDiagnosticsBucketStart(startMs, bucketMs), bucket);
  }

  // Only retain prior buckets fully inside [windowStartMs, readAtMs]; any bucket starting before
  // windowStartMs holds expired samples and must come recomputed from `incoming` (or a full read).
  for (const bucket of prev.buckets) {
    if (!DateTime.isDateTime(bucket.startedAt) || !DateTime.isDateTime(bucket.endedAt)) {
      continue;
    }
    const startMs = DateTime.toEpochMillis(bucket.startedAt);
    const endMs = DateTime.toEpochMillis(bucket.endedAt);
    if (startMs < windowStartMs || endMs <= startMs || endMs > readAtMs) {
      continue;
    }
    const slot = alignedDiagnosticsBucketStart(startMs, bucketMs);
    if (!mergedBySlot.has(slot)) {
      mergedBySlot.set(slot, bucket);
    }
  }

  const merged = [...mergedBySlot.values()].sort(
    (left, right) =>
      DateTime.toEpochMillis(left.startedAt) - DateTime.toEpochMillis(right.startedAt),
  );
  if (merged.length === 0) {
    return null;
  }
  if (
    DateTime.toEpochMillis(merged[0]!.startedAt) !== windowStartMs ||
    DateTime.toEpochMillis(merged[merged.length - 1]!.endedAt) !== readAtMs
  ) {
    return null;
  }
  for (let index = 1; index < merged.length; index += 1) {
    if (
      DateTime.toEpochMillis(merged[index - 1]!.endedAt) !==
      DateTime.toEpochMillis(merged[index]!.startedAt)
    ) {
      return null;
    }
  }
  return merged;
}

export function hydrateUsageSummary(reply: UsageSummary, base: UsageSummary | null): UsageSummary {
  if (
    reply.notModified !== true ||
    base === null ||
    reply.revision === undefined ||
    base.revision !== reply.revision
  ) {
    return reply;
  }
  const hydrated = { ...reply, buckets: base.buckets };
  delete hydrated.notModified;
  return hydrated;
}

export type ServerUpdateStage = "downloading" | "installing" | "resuming";

export type ServerUpdateState =
  | { readonly status: "idle" }
  | {
      readonly status: "running";
      readonly stage: ServerUpdateStage;
      readonly fromVersion: string;
      readonly targetVersion: string;
    }
  | {
      readonly status: "failed";
      readonly stage: ServerUpdateStage;
      readonly fromVersion: string;
      readonly targetVersion: string;
      readonly message: string;
    };

export interface ServerUpdateTarget {
  readonly environmentId: EnvironmentId;
  readonly input: EnvironmentRpcInput<typeof WS_METHODS.serverUpdateServer>;
}

const IDLE_SERVER_UPDATE_STATE: ServerUpdateState = { status: "idle" };
const EMPTY_SERVER_UPDATE_STATE_ATOM = Atom.make<ServerUpdateState>(IDLE_SERVER_UPDATE_STATE).pipe(
  Atom.withLabel("environment-data:server:update-state:empty"),
);
/** Shared with the outdated-host update, which reports through the same state. */
export const serverUpdateStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<ServerUpdateState>(IDLE_SERVER_UPDATE_STATE).pipe(
    Atom.withLabel(`environment-data:server:update-state:${environmentId}`),
  ),
);

export class ServerUpdateResumeTimeoutError extends Schema.TaggedError<ServerUpdateResumeTimeoutError>()(
  "ServerUpdateResumeTimeoutError",
  {
    environmentId: Schema.String,
    targetVersion: Schema.String,
  },
) {
  override get message(): string {
    return `Could not confirm that the server resumed on t3@${this.targetVersion}. Reconnect to check the update outcome.`;
  }
}

export class ServerUpdateProgressIncompleteError extends Schema.TaggedError<ServerUpdateProgressIncompleteError>()(
  "ServerUpdateProgressIncompleteError",
  {
    targetVersion: Schema.String,
  },
) {
  override get message(): string {
    return `The t3@${this.targetVersion} update ended before the server accepted the restart.`;
  }
}

export class ServerUpdateTerminalError extends Schema.TaggedError<ServerUpdateTerminalError>()(
  "ServerUpdateTerminalError",
  {
    targetVersion: Schema.String,
    status: Schema.Literals(["committed", "rolled-back", "failed"]),
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.reason ?? `The t3@${this.targetVersion} update ${this.status}.`;
  }
}

// Covers the 120-second trial deadline and a final restart of the previous
// version when the trial rolls back.
const SERVER_UPDATE_RESUME_TIMEOUT = Duration.minutes(4);

export function matchesServerUpdateReadyEvent(
  result: ServerSelfUpdateResult,
  event: ServerLifecycleStreamReadyEvent,
): boolean {
  return result.updateId === undefined
    ? event.payload.environment.serverVersion === result.targetVersion
    : event.payload.updateOutcome?.id === result.updateId;
}

export function matchesServerUpdateResumeEvent(
  result: ServerSelfUpdateResult,
  event: ServerLifecycleStreamReadyEvent,
): boolean {
  return (
    (result.method === "desktop-app" && result.desktopUpdateToken !== undefined) ||
    matchesServerUpdateReadyEvent(result, event)
  );
}

export function validateServerUpdateReadyEvent(
  result: ServerSelfUpdateResult,
  event: ServerLifecycleStreamReadyEvent,
): Effect.Effect<void, ServerUpdateTerminalError> {
  if (result.updateId === undefined) return Effect.void;
  const outcome = event.payload.updateOutcome;
  if (
    outcome?.id === result.updateId &&
    outcome.status === "committed" &&
    outcome.targetVersion === result.targetVersion &&
    event.payload.environment.serverVersion === result.targetVersion
  ) {
    return Effect.void;
  }
  return Effect.fail(
    new ServerUpdateTerminalError({
      targetVersion: result.targetVersion,
      status: outcome?.status ?? "failed",
      reason:
        outcome?.reason ??
        "The service launcher resumed without committing the requested server version.",
    }),
  );
}

/**
 * Keeps reconnect attempts ~1s apart for the whole update restart.
 *
 * A restart takes the server down for ~15 seconds, but the supervisor's normal
 * backoff assumes an unexpected failure and doubles its delay after each failed
 * attempt, so a 15-second restart can be observed as a ~30-second "Resuming".
 * Nudging on every backoff entry (not just the first)
 * holds the retry cadence flat until the server answers again. The sleep before
 * each nudge is the pacer: a connection that fails instantly re-enters backoff
 * immediately and would otherwise spin a tight retry loop.
 *
 * A newly restarted server can also reject the first environment credential.
 * Authentication blocks need the same paced retry during this known restart;
 * permission and configuration failures remain blocked.
 *
 * Callers fork this as a child of the update command so it is interrupted as
 * soon as the update settles, whether it succeeds, fails, or times out.
 */
export function nudgeReconnectDuringUpdateRestart(input: {
  readonly stateChanges: Stream.Stream<
    {
      readonly phase: string;
      readonly lastFailure?: { readonly reason: string } | null;
    },
    unknown
  >;
  readonly retryNow: Effect.Effect<void>;
  readonly interval?: Duration.Duration;
}): Effect.Effect<void> {
  return input.stateChanges.pipe(
    Stream.filter(
      (state) =>
        state.phase === "backoff" ||
        (state.phase === "blocked" && state.lastFailure?.reason === "authentication"),
    ),
    Stream.runForEach(() =>
      Effect.sleep(input.interval ?? Duration.seconds(1)).pipe(Effect.andThen(input.retryNow)),
    ),
    Effect.timeoutOption(SERVER_UPDATE_RESUME_TIMEOUT),
    Effect.ignore,
  );
}

export function waitForNextEnvironmentReconnect<E>(
  stateChanges: Stream.Stream<{ readonly phase: string }, E>,
): Effect.Effect<void, E> {
  return stateChanges.pipe(
    Stream.dropWhile((state) => state.phase === "connected"),
    Stream.filter((state) => state.phase === "connected"),
    Stream.runHead,
    Effect.asVoid,
  );
}

export const runDesktopCommitWithReconnectObserver = Effect.fn(
  "runDesktopCommitWithReconnectObserver",
)(function* <EState, ECommit>(
  stateChanges: Stream.Stream<{ readonly phase: string }, EState>,
  commit: Effect.Effect<void, ECommit>,
) {
  const armed = yield* Deferred.make<void>();
  const reconnected = yield* Deferred.make<void>();
  const observer = yield* stateChanges.pipe(
    Stream.tap(() => Deferred.succeed(armed, undefined)),
    waitForNextEnvironmentReconnect,
    Effect.andThen(Deferred.succeed(reconnected, undefined)),
    Effect.forkChild,
  );
  yield* Deferred.await(armed);
  const commitExit = yield* commit.pipe(Effect.exit);
  if (Exit.isSuccess(commitExit)) {
    yield* Fiber.interrupt(observer);
    return;
  }
  if (!isLegacyUpdateHandoffLoss(commitExit.cause)) {
    yield* Fiber.interrupt(observer);
    return yield* Effect.failCause(commitExit.cause);
  }
  yield* Deferred.await(reconnected).pipe(Effect.timeout(SERVER_UPDATE_RESUME_TIMEOUT));
  return yield* Effect.failCause(commitExit.cause);
});

export const waitForDesktopUpdateTarget = Effect.fn("waitForDesktopUpdateTarget")(function* <
  EReady,
  ECommit,
>(
  targetVersion: string,
  nextReady: Effect.Effect<ServerLifecycleStreamReadyEvent, EReady>,
  retryCommit: Effect.Effect<void, ECommit>,
  maxCommitAttempts = 3,
): Effect.fn.Return<ServerLifecycleStreamReadyEvent, EReady | ECommit | ServerUpdateTerminalError> {
  for (let attempt = 1; attempt <= maxCommitAttempts; attempt += 1) {
    const ready = yield* nextReady;
    if (ready.payload.environment.serverVersion === targetVersion) return ready;
    if (attempt === maxCommitAttempts) break;
    const retryExit = yield* retryCommit.pipe(Effect.exit);
    if (Exit.isSuccess(retryExit)) break;
    if (!isLegacyUpdateHandoffLoss(retryExit.cause)) {
      return yield* Effect.failCause(retryExit.cause);
    }
  }
  return yield* new ServerUpdateTerminalError({
    targetVersion,
    status: "failed",
    reason: "The desktop app resumed without installing the prepared update.",
  });
});

export function serverUpdateStateForProgressEvent(
  fromVersion: string,
  targetVersion: string,
  event: ServerSelfUpdateProgressEvent,
): Extract<ServerUpdateState, { status: "running" }> {
  return {
    status: "running",
    stage: event.type === "complete" ? "resuming" : event.stage,
    fromVersion,
    targetVersion,
  };
}

export function serverUpdateStateForServerVersion(
  state: ServerUpdateState,
  serverVersion: string | null,
): ServerUpdateState {
  return state.status === "idle" ||
    state.status === "running" ||
    serverVersion === null ||
    state.fromVersion === serverVersion
    ? state
    : IDLE_SERVER_UPDATE_STATE;
}

export function serverUpdateFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Server update failed.";
}

function isRpcSocketError(error: unknown): boolean {
  if (!isRpcClientError(error)) {
    return false;
  }
  switch (error.reason._tag) {
    case "SocketReadError":
    case "SocketWriteError":
    case "SocketCloseError":
      return true;
    default:
      return false;
  }
}

export function isLegacyUpdateHandoffLoss(cause: Cause.Cause<unknown>): boolean {
  if (Cause.hasInterruptsOnly(cause)) {
    return true;
  }
  return (
    cause.reasons.length > 0 &&
    cause.reasons.every((reason) => Cause.isFailReason(reason) && isRpcSocketError(reason.error))
  );
}

export function resolveServerUpdateProgressResult<E>(
  targetVersion: string,
  terminal: Option.Option<ServerSelfUpdateResult>,
  streamExit: Exit.Exit<void, E>,
  accepted?: ServerSelfUpdateResult,
): Effect.Effect<ServerSelfUpdateResult, E | ServerUpdateProgressIncompleteError> {
  if (
    Option.isSome(terminal) &&
    (Exit.isSuccess(streamExit) || isLegacyUpdateHandoffLoss(streamExit.cause))
  ) {
    return Effect.succeed(terminal.value);
  }
  if (Exit.isFailure(streamExit)) {
    if (accepted !== undefined && isLegacyUpdateHandoffLoss(streamExit.cause)) {
      return Effect.succeed(accepted);
    }
    return Effect.failCause(streamExit.cause);
  }
  return Effect.fail(new ServerUpdateProgressIncompleteError({ targetVersion }));
}

const cachedConfigSnapshotEvent = (config: ServerConfig): ServerConfigStreamEvent => ({
  version: 1,
  type: "snapshot",
  config,
});

export interface ServerConfigSubscriptionOptions {
  readonly keybindingsOverridesOnly?: boolean;
  readonly sparseSettings?: boolean;
  readonly environmentThemes?: boolean | ((target: ConnectionTarget) => boolean);
  readonly usageLimitSources?: boolean;
  readonly hostPressure?: boolean;
  readonly usageLimitsCommand?: boolean;
  readonly providerStatusDeltas?: boolean;
  readonly modelCapabilityProfiles?: boolean;
}

export const makeEnvironmentServerConfigState = Effect.fn("EnvironmentServerConfigState.make")(
  function* (subscription: ServerConfigSubscriptionOptions) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const cache = yield* Persistence.EnvironmentCacheStore;
    const environmentId = supervisor.target.environmentId;
    const cachedConfig = yield* cache.loadServerConfig(environmentId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not load cached server configuration.").pipe(
          Effect.annotateLogs({
            environmentId,
            ...safeErrorLogAttributes(error),
          }),
          Effect.as(Option.none<ServerConfig>()),
        ),
      ),
    );
    const state = yield* SubscriptionRef.make<Option.Option<ServerConfigProjection>>(
      // Stripped on load as well as on save: a cache written by an earlier
      // build can still carry published themes.
      Option.map(cachedConfig, (cached) => ({
        config: withoutEnvironmentThemes(cached),
        latestEvent: cachedConfigSnapshotEvent(withoutEnvironmentThemes(cached)),
        source: "cache" as const,
      })),
    );
    const persistence = yield* Queue.sliding<ServerConfig>(1);
    const pendingPersistence = yield* Ref.make<Option.Option<ServerConfig>>(Option.none());

    const persist = Effect.fn("EnvironmentServerConfigState.persist")(function* (
      config: ServerConfig,
    ) {
      return yield* cache.saveServerConfig(environmentId, withoutEnvironmentThemes(config)).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Could not persist cached server configuration.").pipe(
            Effect.annotateLogs({
              environmentId,
              ...safeErrorLogAttributes(error),
            }),
            Effect.as(false),
          ),
        ),
      );
    });

    const persistPending = Effect.fn("EnvironmentServerConfigState.persistPending")(function* (
      config: ServerConfig,
    ) {
      if (!(yield* persist(config))) {
        return;
      }
      yield* Ref.update(pendingPersistence, (pending) =>
        Option.isSome(pending) && pending.value === config ? Option.none() : pending,
      );
    });

    yield* Effect.addFinalizer(() =>
      Ref.get(pendingPersistence).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (config) => persist(config).pipe(Effect.asVoid),
          }),
        ),
      ),
    );

    yield* runCachePersistence(persistence, persistPending).pipe(Effect.forkScoped);

    const environmentThemes =
      typeof subscription.environmentThemes === "function"
        ? subscription.environmentThemes(supervisor.target)
        : subscription.environmentThemes === true;
    yield* subscribe(WS_METHODS.subscribeServerConfig, {
      ...(subscription.keybindingsOverridesOnly === true
        ? {
            keybindingsOverridesOnly: true,
            keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
          }
        : {}),
      ...(subscription.sparseSettings === true
        ? {
            sparseSettings: true,
            settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
          }
        : {}),
      ...(environmentThemes ? { environmentThemes: true } : {}),
      ...(subscription.usageLimitSources === true ? { usageLimitSources: true } : {}),
      ...(subscription.hostPressure === true ? { hostPressure: true } : {}),
      ...(subscription.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
      ...(subscription.providerStatusDeltas === true ? { providerStatusDeltas: true } : {}),
      ...(subscription.modelCapabilityProfiles === true ? { modelCapabilityProfiles: true } : {}),
    }).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const next = applyServerConfigProjection(yield* SubscriptionRef.get(state), event);
          if (Option.isNone(next)) {
            return;
          }
          yield* Ref.set(pendingPersistence, Option.some(next.value.config));
          yield* SubscriptionRef.set(state, next);
          yield* Queue.offer(persistence, next.value.config);
        }),
      ),
      Effect.forkScoped,
    );

    return state;
  },
);

function serverConfigStateChanges(
  environmentId: EnvironmentId,
  subscription: ServerConfigSubscriptionOptions,
) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentServerConfigState(subscription).pipe(
        Effect.map((state) =>
          SubscriptionRef.changes(state).pipe(
            Stream.filterMap((projection) =>
              Option.match(projection, {
                onNone: () => Result.failVoid,
                onSome: (value) => Result.succeed(value),
              }),
            ),
          ),
        ),
      ),
    ),
  );
}

export interface EnvironmentServerWelcomeState {
  readonly currentSession: RpcSession | null;
  readonly welcomeSession: RpcSession | null;
  readonly welcome: ServerLifecycleWelcomePayload | null;
}

interface EnvironmentServerLifecycleState extends EnvironmentServerWelcomeState {
  readonly legacyThreadMigration: Option.Option<ServerLifecycleLegacyThreadMigrationPayload>;
}

const EMPTY_SERVER_LIFECYCLE_STATE: EnvironmentServerLifecycleState = {
  currentSession: null,
  welcomeSession: null,
  welcome: null,
  legacyThreadMigration: Option.none(),
};

export function applyServerWelcomeEvent(
  current: EnvironmentServerWelcomeState,
  session: RpcSession,
  event: {
    readonly type: "welcome" | "ready" | "legacyThreadMigration";
    readonly payload: unknown;
  },
): EnvironmentServerWelcomeState {
  return event.type === "welcome" && current.currentSession === session
    ? {
        ...current,
        welcomeSession: session,
        welcome: event.payload as ServerLifecycleWelcomePayload,
      }
    : current;
}

function applyServerLifecycleEvent(
  current: EnvironmentServerLifecycleState,
  session: RpcSession,
  event: {
    readonly type: "welcome" | "ready" | "legacyThreadMigration";
    readonly payload: unknown;
  },
): EnvironmentServerLifecycleState {
  if (current.currentSession !== session) return current;
  switch (event.type) {
    case "welcome":
      return {
        ...current,
        welcomeSession: session,
        welcome: event.payload as ServerLifecycleWelcomePayload,
      };
    case "ready":
      return current;
    case "legacyThreadMigration":
      return {
        ...current,
        legacyThreadMigration: Option.some(
          event.payload as ServerLifecycleLegacyThreadMigrationPayload,
        ),
      };
  }
}

export function resolveServerWelcomeState(
  state: EnvironmentServerWelcomeState,
): ServerLifecycleWelcomePayload | null {
  return state.currentSession === state.welcomeSession ? state.welcome : null;
}

export const makeEnvironmentServerWelcomeState = Effect.fn("EnvironmentServerLifecycleState.make")(
  function* () {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const initialSession = Option.getOrNull(yield* SubscriptionRef.get(supervisor.session));
    const state = yield* SubscriptionRef.make<EnvironmentServerLifecycleState>({
      ...EMPTY_SERVER_LIFECYCLE_STATE,
      currentSession: initialSession,
    });

    const updateWithCurrentSession = Effect.fn(
      "EnvironmentServerLifecycleState.updateWithCurrentSession",
    )(function* (
      update: (
        current: EnvironmentServerLifecycleState,
        currentSession: RpcSession | null,
      ) => EnvironmentServerLifecycleState,
    ) {
      return yield* SubscriptionRef.modifyEffect(state, (current) =>
        SubscriptionRef.get(supervisor.session).pipe(
          Effect.map(
            (latestSession) =>
              [undefined, update(current, Option.getOrNull(latestSession))] as const,
          ),
        ),
      );
    });

    yield* SubscriptionRef.changes(supervisor.session).pipe(
      Stream.runForEach(() =>
        updateWithCurrentSession((current, currentSession) =>
          current.currentSession === currentSession ? current : { ...current, currentSession },
        ),
      ),
      Effect.forkScoped,
    );

    yield* subscribeDynamicWithSession(
      WS_METHODS.subscribeServerLifecycle,
      Effect.fn("EnvironmentServerLifecycleState.makeSubscribeInput")(function* (session) {
        yield* updateWithCurrentSession((current, currentSession) =>
          currentSession === session
            ? {
                ...current,
                currentSession,
                welcomeSession: session,
                welcome: null,
              }
            : current.currentSession === currentSession
              ? current
              : { ...current, currentSession },
        );
        return {};
      }),
    ).pipe(
      Stream.runForEach(([session, event]) =>
        updateWithCurrentSession((current, currentSession) =>
          applyServerLifecycleEvent(
            current.currentSession === currentSession ? current : { ...current, currentSession },
            session,
            event,
          ),
        ),
      ),
      Effect.forkScoped,
    );

    return state;
  },
);

function serverLifecycleStateChanges(environmentId: EnvironmentId) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentServerWelcomeState().pipe(
        Effect.map((state) =>
          SubscriptionRef.changes(state).pipe(Stream.changesWith((a, b) => a === b)),
        ),
      ),
    ),
  );
}

function mapLifecycleResult<A, E>(
  result: AsyncResult.AsyncResult<EnvironmentServerLifecycleState, E>,
  select: (state: EnvironmentServerLifecycleState) => A | null,
): AsyncResult.AsyncResult<A, E> {
  return AsyncResult.flatMap(result, (state): AsyncResult.AsyncResult<A, E> => {
    const value = select(state);
    if (value === null) return AsyncResult.initial(result.waiting);
    return result._tag === "Success"
      ? AsyncResult.success(value, result)
      : AsyncResult.success(value, { waiting: result.waiting });
  });
}

export function resolveServerConfigValue(
  projection: ServerConfigProjection | null,
  initialConfig: ServerConfig | null,
): ServerConfig | null {
  if (
    projection?.source === "live" &&
    (initialConfig === null ||
      projection.config.environment.serverVersion === initialConfig.environment.serverVersion)
  ) {
    return projection.config;
  }
  return initialConfig ?? projection?.config ?? null;
}

const USAGE_STALE_TIME_MS = 2 * 60_000;
const USAGE_IDLE_TTL_MS = 30 * 60_000;
const USAGE_MAX_STALE_MS = 60_000;

export function createServerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E
  >,
  options: {
    readonly initialConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
    /**
     * Whether this surface renders themes the environment publishes. Mobile
     * keeps its own appearance settings, so it neither asks for the stream nor
     * receives the payload.
     */
    readonly keybindingsOverridesOnly?: boolean;
    readonly sparseSettings?: boolean;
    readonly environmentThemes?: ServerConfigSubscriptionOptions["environmentThemes"];
    /** Whether this surface renders quota from configured usage-limit sources. */
    readonly usageLimitSources?: boolean;
    readonly hostPressure?: boolean;
    readonly usageLimitsCommand?: boolean;
    readonly providerStatusDeltas?: boolean;
    readonly modelCapabilityProfiles?: boolean;
  },
) {
  const configScheduler = createAtomCommandScheduler();
  const nativeSessionScheduler = createAtomCommandScheduler();
  // Updates stay serial end-to-end, but only their handoff phase occupies the config lane.
  const updateScheduler = createAtomCommandScheduler();
  const forcedFreshUsageEnvironments = new Set<EnvironmentId>();
  const configConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const configProjectionFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(
        serverConfigStateChanges(environmentId, {
          ...(options.keybindingsOverridesOnly === true ? { keybindingsOverridesOnly: true } : {}),
          ...(options.sparseSettings === true ? { sparseSettings: true } : {}),
          ...(options.environmentThemes !== undefined
            ? { environmentThemes: options.environmentThemes }
            : {}),
          ...(options.usageLimitSources === true ? { usageLimitSources: true } : {}),
          ...(options.hostPressure === true ? { hostPressure: true } : {}),
          ...(options.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
          ...(options.providerStatusDeltas === true ? { providerStatusDeltas: true } : {}),
          ...(options.modelCapabilityProfiles === true ? { modelCapabilityProfiles: true } : {}),
        }),
      )
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:config-projection:${environmentId}`),
      ),
  );
  const configProjection = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerConfig>;
  }) => configProjectionFamily(target.environmentId);
  const emptyConfigAtom = Atom.make<ServerConfig | null>(null).pipe(
    Atom.withLabel("environment-data:server:config:empty"),
  );
  const configValueAtom = Atom.family((environmentId: EnvironmentId | null) => {
    if (environmentId === null) {
      return emptyConfigAtom;
    }
    return Atom.make((get): ServerConfig | null => {
      const projection = Option.getOrNull(
        AsyncResult.value(get(configProjection({ environmentId, input: {} }))),
      );
      return resolveServerConfigValue(
        projection,
        get(options.initialConfigValueAtom(environmentId)),
      );
    }).pipe(Atom.withLabel(`environment-data:server:config:${environmentId}`));
  });
  const updateStateValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      serverUpdateStateForServerVersion(
        get(serverUpdateStateAtom(environmentId)),
        get(configValueAtom(environmentId))?.environment.serverVersion ?? null,
      ),
    ).pipe(Atom.withLabel(`environment-data:server:update-state-value:${environmentId}`)),
  );
  const updateStateAtom = (environmentId: EnvironmentId | null) =>
    environmentId === null ? EMPTY_SERVER_UPDATE_STATE_ATOM : updateStateValueAtom(environmentId);
  const updateServer = createRuntimeCommand<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E,
    ServerUpdateTarget,
    ServerSelfUpdateResult,
    unknown
  >(runtime, {
    label: "environment-data:server:update-server",
    scheduler: updateScheduler,
    concurrency: configConcurrency,
    execute: (target, atomRegistry) => {
      const stateAtom = serverUpdateStateAtom(target.environmentId);
      let targetVersion = target.input.targetVersion;
      let fromVersion =
        atomRegistry.get(configValueAtom(target.environmentId))?.environment.serverVersion ??
        targetVersion;
      let currentStage: ServerUpdateStage = "downloading";
      let desktopCommitLostTransport = false;
      atomRegistry.set(stateAtom, {
        status: "running",
        stage: currentStage,
        fromVersion,
        targetVersion,
      });

      return Effect.gen(function* () {
        const environmentRegistry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const desktopCommitStarting = yield* Deferred.make<void>();
        const desktopReconnectObserverArmed = yield* Deferred.make<void>();
        const desktopReconnected = yield* Deferred.make<void>();
        yield* Deferred.await(desktopCommitStarting).pipe(
          Effect.andThen(
            environmentRegistry.stateChanges(target.environmentId).pipe(
              Stream.tap(() => Deferred.succeed(desktopReconnectObserverArmed, undefined)),
              Stream.dropWhile((state) => state.phase === "connected"),
              Stream.filter((state) => state.phase === "connected"),
              Stream.runHead,
            ),
          ),
          Effect.andThen(Deferred.succeed(desktopReconnected, undefined)),
          Effect.forkChild,
        );
        const result = yield* scheduleAtomCommandEffect(
          atomRegistry,
          configScheduler,
          configConcurrency,
          target,
          Effect.gen(function* () {
            const currentConfig = atomRegistry.get(configValueAtom(target.environmentId));
            fromVersion = currentConfig?.environment.serverVersion ?? targetVersion;
            atomRegistry.set(stateAtom, {
              status: "running",
              stage: currentStage,
              fromVersion,
              targetVersion,
            });

            const supportsProgress =
              currentConfig?.environment.capabilities.serverSelfUpdateProgress === true;
            const updateResult: ServerSelfUpdateResult = supportsProgress
              ? yield* Effect.gen(function* () {
                  let receivedProgress = false;
                  const terminal = yield* Ref.make<Option.Option<ServerSelfUpdateResult>>(
                    Option.none(),
                  );
                  const streamExit = yield* environmentRegistry
                    .runStream(
                      target.environmentId,
                      runStream(WS_METHODS.serverUpdateServerWithProgress, target.input),
                    )
                    .pipe(
                      Stream.runForEach((event) =>
                        Effect.sync(() => {
                          receivedProgress ||= event.type === "progress";
                          currentStage = event.type === "complete" ? "resuming" : event.stage;
                          atomRegistry.set(
                            stateAtom,
                            serverUpdateStateForProgressEvent(fromVersion, targetVersion, event),
                          );
                        }).pipe(
                          Effect.andThen(
                            event.type === "complete"
                              ? Ref.set(terminal, Option.some(event.result))
                              : Effect.void,
                          ),
                        ),
                      ),
                      Effect.exit,
                    );
                  const selfUpdateMethod = currentConfig?.environment.capabilities.serverSelfUpdate;
                  // Desktop preparation needs its terminal commit token.
                  const accepted =
                    receivedProgress &&
                    (selfUpdateMethod === "boot-service" || selfUpdateMethod === "respawn")
                      ? { targetVersion, method: selfUpdateMethod }
                      : undefined;
                  return yield* resolveServerUpdateProgressResult(
                    targetVersion,
                    yield* Ref.get(terminal),
                    streamExit,
                    accepted,
                  );
                })
              : yield* Effect.gen(function* () {
                  const selfUpdateMethod = currentConfig?.environment.capabilities.serverSelfUpdate;
                  const exit = yield* environmentRegistry
                    .run(target.environmentId, request(WS_METHODS.serverUpdateServer, target.input))
                    .pipe(Effect.exit);
                  if (Exit.isSuccess(exit)) {
                    return exit.value;
                  }
                  if (
                    (selfUpdateMethod === "boot-service" || selfUpdateMethod === "respawn") &&
                    isLegacyUpdateHandoffLoss(exit.cause)
                  ) {
                    // Older servers can tear down the transport before their
                    // unary acknowledgement arrives. Treat only that transport
                    // loss as a handoff, then prove it by waiting for target ready.
                    return { targetVersion, method: selfUpdateMethod };
                  }
                  return yield* Effect.failCause(exit.cause);
                });

            if (
              updateResult.method === "desktop-app" &&
              updateResult.desktopUpdateToken !== undefined
            ) {
              yield* Deferred.succeed(desktopCommitStarting, undefined);
              yield* Deferred.await(desktopReconnectObserverArmed);
              const commitExit = yield* environmentRegistry
                .run(
                  target.environmentId,
                  request(WS_METHODS.serverCommitDesktopUpdate, {
                    requestId: updateResult.desktopUpdateToken,
                  }),
                )
                .pipe(Effect.exit);
              if (Exit.isFailure(commitExit) && !isLegacyUpdateHandoffLoss(commitExit.cause)) {
                return yield* Effect.failCause(commitExit.cause);
              }
              desktopCommitLostTransport = Exit.isFailure(commitExit);
            }

            targetVersion = updateResult.targetVersion;

            currentStage = "resuming";
            atomRegistry.set(stateAtom, {
              status: "running",
              stage: currentStage,
              fromVersion,
              targetVersion,
            });
            return updateResult;
          }),
        );

        // The update restart is intentional and the server stays unreachable
        // for the whole restart, so hold the retry cadence flat instead of
        // letting the supervisor climb its backoff ladder.
        yield* nudgeReconnectDuringUpdateRestart({
          stateChanges: environmentRegistry.stateChanges(target.environmentId),
          retryNow: environmentRegistry.retryNow(target.environmentId),
        }).pipe(Effect.forkChild);

        if (result.method === "desktop-app" && desktopCommitLostTransport) {
          yield* Deferred.await(desktopReconnected).pipe(
            Effect.timeout(SERVER_UPDATE_RESUME_TIMEOUT),
          );
        }

        const waitForReady = environmentRegistry
          .followStream(target.environmentId, subscribe(WS_METHODS.subscribeServerLifecycle, {}))
          .pipe(
            Stream.filter(
              (event): event is ServerLifecycleStreamReadyEvent =>
                event.type === "ready" && matchesServerUpdateResumeEvent(result, event),
            ),
            Stream.runHead,
            Effect.timeoutOption(SERVER_UPDATE_RESUME_TIMEOUT),
            Effect.map(Option.flatten),
          );
        const nextReady = waitForReady.pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                new ServerUpdateResumeTimeoutError({
                  environmentId: target.environmentId,
                  targetVersion,
                }),
              onSome: Effect.succeed,
            }),
          ),
        );
        const desktopUpdateToken = result.desktopUpdateToken;
        const resumed =
          result.method === "desktop-app" && desktopUpdateToken !== undefined
            ? yield* waitForDesktopUpdateTarget(
                result.targetVersion,
                nextReady,
                runDesktopCommitWithReconnectObserver(
                  environmentRegistry.stateChanges(target.environmentId),
                  environmentRegistry
                    .run(
                      target.environmentId,
                      request(WS_METHODS.serverCommitDesktopUpdate, {
                        requestId: desktopUpdateToken,
                      }),
                    )
                    .pipe(Effect.asVoid),
                ),
              )
            : yield* nextReady;
        yield* validateServerUpdateReadyEvent(result, resumed);

        atomRegistry.set(stateAtom, IDLE_SERVER_UPDATE_STATE);
        return result;
      }).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) {
              return;
            }
            if (Cause.hasInterruptsOnly(exit.cause)) {
              atomRegistry.set(stateAtom, IDLE_SERVER_UPDATE_STATE);
              return;
            }
            atomRegistry.set(stateAtom, {
              status: "failed",
              stage: currentStage,
              fromVersion,
              targetVersion,
              message: serverUpdateFailureMessage(Cause.squash(exit.cause)),
            });
          }),
        ),
      );
    },
  });
  const settingsValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.settings ?? null).pipe(
      Atom.withLabel(`environment-data:server:settings:${environmentId}`),
    ),
  );
  /** Whether the environment's Labs -> Thread groups setting is on. Off until its config loads. */
  const threadGroupsEnabledAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(settingsValueAtom(environmentId))?.threadGroupsEnabled === true).pipe(
      Atom.withLabel(`environment-data:server:thread-groups-enabled:${environmentId}`),
    ),
  );
  const usagePricesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const overrides = get(settingsValueAtom(environmentId))?.usagePriceOverrides ?? {};
      // Only changed prices should trigger another transcript scan. Settings
      // snapshots can recreate the same mapping in a different property order.
      return JSON.stringify(
        Object.keys(overrides)
          .sort()
          .map((model) => {
            const price = overrides[model]!;
            return [
              model,
              price.inputCostPerMillionTokens,
              price.outputCostPerMillionTokens,
              price.cacheReadCostPerMillionTokens,
              price.cacheWriteCostPerMillionTokens,
            ];
          }),
      );
    }).pipe(Atom.withLabel(`environment-data:server:usage-prices:${environmentId}`)),
  );
  const usageScanSettingsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      const aliases = settings?.usageModelAliases ?? {};
      return JSON.stringify([
        get(usagePricesAtom(environmentId)),
        Object.keys(aliases)
          .sort()
          .map((model) => [model, aliases[model]]),
        settings?.cursorKeychainUsageEnabled ?? false,
      ]);
    }).pipe(Atom.withLabel(`environment-data:server:usage-scan-settings:${environmentId}`)),
  );
  const providersValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.providers ?? null).pipe(
      Atom.withLabel(`environment-data:server:providers:${environmentId}`),
    ),
  );
  const lifecycleStateFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(serverLifecycleStateChanges(environmentId), {
        initialValue: EMPTY_SERVER_LIFECYCLE_STATE,
      })
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:lifecycle-state:${environmentId}`),
      ),
  );
  const welcomeFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      mapLifecycleResult(get(lifecycleStateFamily(environmentId)), resolveServerWelcomeState),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`environment-data:server:welcome:${environmentId}`),
    ),
  );
  const legacyThreadMigrationFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      mapLifecycleResult(get(lifecycleStateFamily(environmentId)), (state) =>
        Option.getOrNull(state.legacyThreadMigration),
      ),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`environment-data:server:legacy-thread-migration:${environmentId}`),
    ),
  );
  const welcome = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => welcomeFamily(target.environmentId);
  const legacyThreadMigration = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => legacyThreadMigrationFamily(target.environmentId);
  const updateSettings = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:server:update-settings",
    tag: WS_METHODS.serverUpdateSettings,
    scheduler: configScheduler,
    concurrency: configConcurrency,
    execute: (input) => {
      const requestSparse =
        input.sparseResult ?? (options.sparseSettings === true ? true : undefined);
      return request(
        WS_METHODS.serverUpdateSettings,
        requestSparse === true
          ? {
              ...input,
              sparseResult: true,
              settingsDefaultsDigest:
                input.settingsDefaultsDigest ?? SERVER_SETTINGS_DEFAULTS_DIGEST,
            }
          : input,
      );
    },
  });
  const modelRoles = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:model-roles",
    tag: WS_METHODS.providerModelRoles,
    staleTimeMs: 0,
  });

  const hostHealthObservationFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<EnvironmentHostHealthObservation | null>(null).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`environment-data:server:host-health-latest:${environmentId}`),
    ),
  );
  const hostHealthStateFamily = Atom.family((environmentId: EnvironmentId) => {
    const latestObservation = hostHealthObservationFamily(environmentId);
    return runtime
      .atom((get) => {
        const registry = get.registry;
        return followStreamInEnvironment(
          environmentId,
          subscribe(WS_METHODS.serverSubscribeHostHealth, {}).pipe(
            Stream.mapEffect((snapshot) =>
              Clock.currentTimeMillis.pipe(
                Effect.map((receivedAt) => {
                  const previousSnapshot = registry.get(latestObservation)?.snapshot ?? null;
                  const observation = { snapshot, receivedAt, previousSnapshot };
                  registry.set(latestObservation, observation);
                  return observation;
                }),
              ),
            ),
          ),
        );
      })
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:host-health:${environmentId}`),
      );
  });
  const workflowsLive = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:workflows:live",
    subscribe: (input: EnvironmentRpcInput<typeof WS_METHODS.workflowsSubscribe>) =>
      subscribe(WS_METHODS.workflowsSubscribe, { ...input, changes: true }).pipe(
        Stream.mapAccum(
          (): WorkflowRunsSnapshot | undefined => undefined,
          (snapshot, update) => {
            const next = applyWorkflowRunsUpdate(snapshot, update);
            return [next, [next]] as const;
          },
        ),
      ),
  });
  const liveWorkflowSnapshot = (environmentId: EnvironmentId) => {
    const live = workflowsLive({ environmentId, input: {} });
    return (get: Atom.AtomContext) => Option.getOrUndefined(AsyncResult.value(get(live)));
  };
  const workflowDefinitionScheduler = createAtomCommandScheduler();
  const workflowCounts = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:workflows:counts",
    tag: WS_METHODS.workflowsCounts,
    idleTtlMs: 0,
  });
  const workflowsLiveAcross = (environmentIds: ReadonlyArray<EnvironmentId>) =>
    Atom.make((get) =>
      environmentIds.map((environmentId) => ({
        environmentId,
        result: get(workflowsLive({ environmentId, input: {} })),
      })),
    ).pipe(
      Atom.withLabel(
        `environment-data:server:workflows:live-across:${JSON.stringify(environmentIds)}`,
      ),
    );
  const workflowCountsAcross = (environmentIds: ReadonlyArray<EnvironmentId>) =>
    Atom.make((get) =>
      environmentIds.map((environmentId) => ({
        environmentId,
        result: get(workflowCounts({ environmentId, input: {} })),
      })),
    ).pipe(
      Atom.withLabel(
        `environment-data:server:workflows:counts-across:${JSON.stringify(environmentIds)}`,
      ),
    );
  return {
    configValueAtom,
    updateStateAtom,
    settingsValueAtom,
    threadGroupsEnabledAtom,
    providersValueAtom,
    modelRoles,
    setModelRole: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:set-model-role",
      tag: WS_METHODS.providerSetModelRole,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      // A reopened picker reads the cached roles query, not the write result.
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() =>
          registry.refresh(
            modelRoles({
              environmentId,
              input: { providerInstanceId: input.providerInstanceId },
            }),
          ),
        ),
    }),
    nativeSessions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:native-sessions",
      tag: WS_METHODS.serverListNativeSessions,
      staleTimeMs: 0,
    }),
    openNativeSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:open-native-session",
      tag: WS_METHODS.serverOpenNativeSession,
      scheduler: nativeSessionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
    renameNativeSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:rename-native-session",
      tag: WS_METHODS.serverRenameNativeSession,
      scheduler: nativeSessionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
    forkNativeSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:fork-native-session",
      tag: WS_METHODS.serverForkNativeSession,
      scheduler: nativeSessionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
    stopNativeSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:stop-native-session",
      tag: WS_METHODS.serverStopNativeSession,
      scheduler: nativeSessionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
    archiveNativeSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:archive-native-session",
      tag: WS_METHODS.serverArchiveNativeSession,
      scheduler: nativeSessionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
    providerAuthState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:provider:auth-state",
      tag: WS_METHODS.providerAuthSubscribe,
      idleTtlMs: 0,
    }),
    startProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-start",
      tag: WS_METHODS.providerAuthStart,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
    respondProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-respond",
      tag: WS_METHODS.providerAuthRespond,
    }),
    completeProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-complete",
      tag: WS_METHODS.providerAuthComplete,
    }),
    chatGptReconnectProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chatgpt:reconnect-profile",
      tag: WS_METHODS.chatGptReconnectProfile,
    }),
    chatGptImportProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:chatgpt:import-profile",
      tag: WS_METHODS.chatGptImportProfile,
    }),
    chatGptHandoffState: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:chatgpt:handoff",
      sensitiveInput: true,
      // OAuth must not be replayed when the connection recovers.
      subscribe: (input: EnvironmentRpcInput<typeof WS_METHODS.chatGptHandoffSubscribe>) =>
        runStream(WS_METHODS.chatGptHandoffSubscribe, input),
      idleTtlMs: 0,
    }),
    codexAuthCallbackState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:codex:auth-callback",
      tag: WS_METHODS.codexAuthCallbackSubscribe,
      idleTtlMs: 0,
    }),
    cancelProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-cancel",
      tag: WS_METHODS.providerAuthCancel,
    }),
    logoutProviderAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:auth-logout",
      tag: WS_METHODS.providerAuthLogout,
    }),
    providerInstallState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:provider:install-state",
      tag: WS_METHODS.providerInstallSubscribe,
      idleTtlMs: 0,
    }),
    startProviderInstall: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:install-start",
      tag: WS_METHODS.providerInstallStart,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    cancelProviderInstall: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:install-cancel",
      tag: WS_METHODS.providerInstallCancel,
    }),
    removeProviderInstallation: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:provider:install-remove",
      tag: WS_METHODS.providerInstallRemove,
    }),
    traceDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:trace-diagnostics",
      tag: WS_METHODS.serverGetTraceDiagnostics,
    }),
    npmRelease: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:npm-release",
      tag: WS_METHODS.serverGetNpmRelease,
      staleTimeMs: 60_000,
      refreshIntervalMs: 5 * 60_000,
    }),
    processDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-diagnostics",
      tag: WS_METHODS.serverGetProcessDiagnostics,
    }),
    hostResources: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:server:host-resources",
      idleTtlMs: 0,
      staleTimeMs: 5_000,
      execute: (input: EnvironmentRpcInput<typeof WS_METHODS.serverGetHostResources>) =>
        request(WS_METHODS.serverGetHostResources, input).pipe(Effect.timeout("5 seconds")),
    }),
    /** Refreshes only while thread details subscribes to the live gauge. */
    liveHostResources: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:server:live-host-resources",
      idleTtlMs: 0,
      staleTimeMs: 15_000,
      refreshIntervalMs: 15_000,
      execute: (input: EnvironmentRpcInput<typeof WS_METHODS.serverGetHostResources>) =>
        request(WS_METHODS.serverGetHostResources, input).pipe(Effect.timeout("5 seconds")),
    }),
    processResourceHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-resource-history",
      tag: WS_METHODS.serverGetProcessResourceHistory,
      execute: (input, previous) => {
        const sinceTimestamp = diagnosticsHistorySinceTimestamp(previous, input);
        return request(
          WS_METHODS.serverGetProcessResourceHistory,
          sinceTimestamp === undefined ? input : { ...input, sinceTimestamp },
        ).pipe(
          Effect.flatMap((incoming) => {
            if (incoming.incremental !== true) {
              return Effect.succeed(incoming);
            }
            const merged = mergeIncrementalDiagnosticsBuckets(previous, incoming);
            return merged !== null
              ? Effect.succeed({ ...incoming, buckets: merged, incremental: false })
              : request(WS_METHODS.serverGetProcessResourceHistory, input);
          }),
        );
      },
    }),
    scheduledTaskWebhookDeliveries: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:scheduled-task:webhook-deliveries",
      tag: WS_METHODS.scheduledTasksListWebhookDeliveries,
    }),
    scheduledTaskWebhookDelivery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:scheduled-task:webhook-delivery",
      tag: WS_METHODS.scheduledTasksGetWebhookDelivery,
    }),
    /** Live scheduled-task list: snapshot on subscribe, fresh list after every server-side change. */
    scheduledTasksLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:scheduled-tasks:live",
      tag: WS_METHODS.scheduledTasksSubscribe,
    }),
    workflowsLive,
    workflowCounts,
    workflowsLiveAcross,
    workflowCountsAcross,
    workflowRun: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:run",
      tag: WS_METHODS.workflowsGet,
      refreshTrigger: ({ environmentId, input }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => workflowRunRefreshKey(snapshot(get), input.runId));
      },
    }),
    agentMcpServers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:tools:agent-mcp-servers",
      tag: WS_METHODS.toolsAgentMcpServers,
    }),
    workflowDefinition: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:definition",
      tag: WS_METHODS.workflowsGetDefinition,
      refreshTrigger: ({ environmentId }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => snapshot(get)?.definition?.revision);
      },
    }),
    // A cold transcript scan is measured in seconds, so keep results warm
    // across window switches and revisits. Automatic reads allow the server to
    // reuse a recent superset scan; explicit Refresh forces a fresh scan.
    usageSummary: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:usage-summary",
      tag: WS_METHODS.serverGetUsageSummary,
      staleTimeMs: USAGE_STALE_TIME_MS,
      idleTtlMs: USAGE_IDLE_TTL_MS,
      refreshTrigger: ({ environmentId }) => usageScanSettingsAtom(environmentId),
      execute: Effect.fn("serverEnvironment.usageSummary")(function* (
        input: UsageSummaryInput,
        previous: Option.Option<UsageSummary>,
      ) {
        const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        const forced = forcedFreshUsageEnvironments.delete(target.environmentId);
        const { maxStaleMs: requestedMaxStaleMs, ...baseInput } = input;
        const readBaseInput: UsageSummaryInput = forced
          ? baseInput
          : { ...baseInput, maxStaleMs: requestedMaxStaleMs ?? USAGE_MAX_STALE_MS };
        const base = Option.getOrNull(previous);
        const readInput: UsageSummaryInput =
          readBaseInput.ifRevision !== undefined || base?.revision === undefined
            ? readBaseInput
            : { ...readBaseInput, ifRevision: base.revision };
        return hydrateUsageSummary(
          yield* request(WS_METHODS.serverGetUsageSummary, readInput),
          base,
        );
      }),
    }),
    resourceTelemetry: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry",
      tag: WS_METHODS.subscribeResourceTelemetry,
      idleTtlMs: 0,
    }),
    hostHealth: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: EnvironmentRpcInput<typeof WS_METHODS.serverSubscribeHostHealth>;
    }) => hostHealthStateFamily(target.environmentId),
    hostHealthLatest: (environmentId: EnvironmentId) => hostHealthObservationFamily(environmentId),
    resourceTelemetryHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry-history",
      tag: WS_METHODS.serverGetResourceTelemetryHistory,
      staleTimeMs: 5_000,
      execute: (input, previous) => {
        const sinceTimestamp = diagnosticsHistorySinceTimestamp(previous, input);
        return request(
          WS_METHODS.serverGetResourceTelemetryHistory,
          sinceTimestamp === undefined ? input : { ...input, sinceTimestamp },
        ).pipe(
          Effect.flatMap((incoming) => {
            if (incoming.incremental !== true) {
              return Effect.succeed(incoming);
            }
            const merged = mergeIncrementalDiagnosticsBuckets(previous, incoming);
            return merged !== null
              ? Effect.succeed({ ...incoming, buckets: merged, incremental: false })
              : request(WS_METHODS.serverGetResourceTelemetryHistory, input);
          }),
        );
      },
    }),
    searchAcpRegistry: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:acp-registry:search",
      tag: WS_METHODS.serverSearchAcpRegistry,
      // Each submitted search refreshes the server-side registry. Dropping an
      // abandoned query immediately also interrupts stale in-flight requests.
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    configProjection,
    welcome,
    legacyThreadMigration,
    consumeResetCredit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:consume-reset-credit",
      tag: WS_METHODS.providerConsumeResetCredit,
      concurrency: {
        mode: "singleFlight",
        // Both ids are free-form strings; a delimiter could collide.
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
    refreshProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-providers",
      tag: WS_METHODS.serverRefreshProviders,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.instanceId ?? null,
            input.cwd ?? null,
            input.fresh ?? false,
            input.refreshModels ?? false,
          ]),
      },
    }),
    updateProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:update-provider",
      tag: WS_METHODS.serverUpdateProvider,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    updateServer,
    upsertKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:upsert-keybinding",
      tag: WS_METHODS.serverUpsertKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      execute: (input) => {
        const requestOverridesOnly =
          input.overridesOnly ?? (options.keybindingsOverridesOnly === true ? true : undefined);
        return request(
          WS_METHODS.serverUpsertKeybinding,
          requestOverridesOnly === true
            ? {
                ...input,
                overridesOnly: true,
                keybindingsDefaultsDigest:
                  input.keybindingsDefaultsDigest ?? KEYBINDINGS_DEFAULTS_DIGEST,
              }
            : input,
        ).pipe(
          Effect.map((result) =>
            result.overridesOnly === true
              ? {
                  keybindings: mergeWithDefaultKeybindings(result.keybindings),
                  issues: result.issues,
                }
              : result,
          ),
        );
      },
    }),
    removeKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:remove-keybinding",
      tag: WS_METHODS.serverRemoveKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      execute: (input) => {
        const requestOverridesOnly =
          input.overridesOnly ?? (options.keybindingsOverridesOnly === true ? true : undefined);
        return request(
          WS_METHODS.serverRemoveKeybinding,
          requestOverridesOnly === true
            ? {
                ...input,
                overridesOnly: true,
                keybindingsDefaultsDigest:
                  input.keybindingsDefaultsDigest ?? KEYBINDINGS_DEFAULTS_DIGEST,
              }
            : input,
        ).pipe(
          Effect.map((result) =>
            result.overridesOnly === true
              ? {
                  keybindings: mergeWithDefaultKeybindings(result.keybindings),
                  issues: result.issues,
                }
              : result,
          ),
        );
      },
    }),
    updateSettings,
    testApertureConnection: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:aperture:test-connection",
      tag: WS_METHODS.apertureTestConnection,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    // Provider-instance mutations share the settings command and its
    // environment-serial scheduler. The named boundary keeps clients on the
    // atomic map-entry payload instead of rebuilding a stale whole map.
    mutateProviderInstance: updateSettings,
    prepareAcpRegistryAgent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:prepare",
      tag: WS_METHODS.serverPrepareAcpRegistryAgent,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.agentId}`,
      },
    }),
    uninstallAcpRegistryManagedBinary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:uninstall-managed-binary",
      tag: WS_METHODS.serverUninstallAcpRegistryManagedBinary,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.agentId}`,
      },
    }),
    acceptAcpRegistryUrlAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:accept-url-auth",
      tag: WS_METHODS.serverAcceptAcpRegistryUrlAuth,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.elicitationId}`,
      },
    }),
    listAcpRegistrySessions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:list-sessions",
      tag: WS_METHODS.serverListAcpRegistrySessions,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.cursor ?? "first"}`,
      },
    }),
    importAcpRegistrySession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:import-session",
      tag: WS_METHODS.serverImportAcpRegistrySession,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.sessionId}`,
      },
    }),
    deleteAcpRegistrySession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:delete-session",
      tag: WS_METHODS.serverDeleteAcpRegistrySession,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.sessionId}`,
      },
    }),
    listAcpRegistryProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:list-providers",
      tag: WS_METHODS.serverListAcpRegistryProviders,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}`,
      },
    }),
    setAcpRegistryProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:set-provider",
      tag: WS_METHODS.serverSetAcpRegistryProvider,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.providerId}`,
      },
    }),
    disableAcpRegistryProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:disable-provider",
      tag: WS_METHODS.serverDisableAcpRegistryProvider,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.providerId}`,
      },
    }),
    logoutAcpRegistry: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:logout",
      tag: WS_METHODS.serverLogoutAcpRegistry,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.instanceId}`,
      },
    }),
    signalProcess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:signal-process",
      tag: WS_METHODS.serverSignalProcess,
    }),
    upsertScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:upsert",
      tag: WS_METHODS.scheduledTasksUpsert,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    setScheduledTaskEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:set-enabled",
      tag: WS_METHODS.scheduledTasksSetEnabled,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    deleteScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:delete",
      tag: WS_METHODS.scheduledTasksDelete,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Deliberately not on the config lane: run-now blocks until the run is
    // dispatched, and a slow run must not stall settings/keybinding/provider
    // mutations (or other scheduled-task edits) queued behind it.
    runScheduledTaskNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:run-now",
      tag: WS_METHODS.scheduledTasksRunNow,
    }),
    rotateScheduledTaskWebhookToken: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:rotate-webhook-token",
      tag: WS_METHODS.scheduledTasksRotateWebhookToken,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    answerWorkflowQuestion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:answer",
      tag: WS_METHODS.workflowsAnswer,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.runId, input.name]),
      },
    }),
    resumeWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:resume",
      tag: WS_METHODS.workflowsResume,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.runId]),
      },
    }),
    cancelWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:cancel",
      tag: WS_METHODS.workflowsCancel,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.runId]),
      },
    }),
    withdrawWorkflowQuestion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:withdraw",
      tag: WS_METHODS.workflowsWithdraw,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input]),
      },
    }),
    saveWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:save-definition",
      tag: WS_METHODS.workflowsSaveDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.name]),
      },
    }),
    deleteWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:delete-definition",
      tag: WS_METHODS.workflowsDeleteDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.name]),
      },
    }),
    // Off the config lane: answering a card must not queue behind settings
    // edits. One answer per card at a time.
    answerSecretRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:answer-request",
      tag: WS_METHODS.secretsAnswerRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    refreshUsageRates: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-usage-rates",
      tag: WS_METHODS.serverRefreshUsageRates,
      onSettled: ({ environmentId }) =>
        Effect.sync(() => {
          forcedFreshUsageEnvironments.add(environmentId);
        }),
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    retryResourceTelemetry: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:retry-resource-telemetry",
      tag: WS_METHODS.serverRetryResourceTelemetry,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
  };
}
