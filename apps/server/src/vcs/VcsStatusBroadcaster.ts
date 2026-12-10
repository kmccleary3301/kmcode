import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import type {
  GitManagerServiceError,
  VcsStatusInput,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  VcsStatusResult,
  VcsStatusStreamEvent,
  VcsStatusSubscriptionInput,
} from "@t3tools/contracts";
import { mergeGitStatusParts } from "@t3tools/shared/git";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";

const DEFAULT_VCS_STATUS_REFRESH_INTERVAL = Duration.seconds(30);
const VCS_STATUS_REFRESH_FAILURE_BASE_DELAY = Duration.seconds(30);
const VCS_STATUS_REFRESH_FAILURE_MAX_DELAY = Duration.minutes(15);
const MAX_FAILURE_DIAGNOSTIC_VALUES = 8;
const MAX_FAILURE_DIAGNOSTIC_VALUE_LENGTH = 128;
const GIT_INIT_PROBE_INTERVAL = Duration.millis(100);
const GIT_INIT_PROBE_RETRY = 50;
const MAX_PENDING_CHANGES = 16;

function boundedDiagnosticValue(value: string): string {
  return value.slice(0, MAX_FAILURE_DIAGNOSTIC_VALUE_LENGTH);
}

function diagnosticValueTag(value: unknown): string {
  try {
    if (
      typeof value === "object" &&
      value !== null &&
      "_tag" in value &&
      typeof value._tag === "string"
    ) {
      return boundedDiagnosticValue(value._tag);
    }
    if (value instanceof Error) {
      return boundedDiagnosticValue(value.name);
    }
    return typeof value;
  } catch {
    return "Uninspectable";
  }
}

function diagnosticFailureOperation(value: unknown): string | undefined {
  try {
    if (
      typeof value === "object" &&
      value !== null &&
      "operation" in value &&
      typeof value.operation === "string"
    ) {
      return boundedDiagnosticValue(value.operation);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function addUniqueDiagnosticValue(values: Array<string>, value: string | undefined): void {
  if (
    value !== undefined &&
    values.length < MAX_FAILURE_DIAGNOSTIC_VALUES &&
    !values.includes(value)
  ) {
    values.push(value);
  }
}

export function remoteRefreshFailureDiagnostics(cause: Cause.Cause<unknown>) {
  const failureTags: Array<string> = [];
  const failureOperations: Array<string> = [];
  const defectTags: Array<string> = [];
  let failureCount = 0;
  let defectCount = 0;
  let interruptionCount = 0;

  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) {
      failureCount += 1;
      addUniqueDiagnosticValue(failureTags, diagnosticValueTag(reason.error));
      addUniqueDiagnosticValue(failureOperations, diagnosticFailureOperation(reason.error));
      continue;
    }
    if (Cause.isDieReason(reason)) {
      defectCount += 1;
      addUniqueDiagnosticValue(defectTags, diagnosticValueTag(reason.defect));
      continue;
    }
    interruptionCount += 1;
  }

  return {
    reasonCount: cause.reasons.length,
    failureCount,
    failureTags,
    failureOperations,
    defectCount,
    defectTags,
    interruptionCount,
  };
}

interface VcsStatusChange {
  readonly cwd: string;
  readonly revision: number;
  readonly event: VcsStatusStreamEvent;
}

interface PendingChanges<C, S> {
  readonly recent: ReadonlyArray<C>;
  readonly droppedRevision: number;
  readonly latest: S;
}

// Each subscription is drained into a one-slot buffer from the stream's first pull, before the
// reader takes `first`, so a connection that stops reading keeps a bounded backlog. A reader
// that keeps up gets every change; one more than MAX_PENDING_CHANGES behind gets `catchUp`.
const withBoundedBacklog = <C extends { readonly revision: number }, S, A>(
  changes: Stream.Stream<C>,
  options: {
    readonly first: ReadonlyArray<A>;
    readonly sinceRevision: number;
    readonly initial: S;
    readonly apply: (latest: S, change: C) => S;
    readonly toEvent: (change: C) => A;
    readonly catchUp: (latest: S) => ReadonlyArray<A>;
  },
): Stream.Stream<A> =>
  changes.pipe(
    Stream.scan(
      (): PendingChanges<C, S> => ({ recent: [], droppedRevision: 0, latest: options.initial }),
      (pending, change) => {
        const recent = [...pending.recent, change];
        const dropped = recent.length > MAX_PENDING_CHANGES ? recent.shift() : undefined;
        return {
          recent,
          droppedRevision: dropped?.revision ?? pending.droppedRevision,
          latest: options.apply(pending.latest, change),
        };
      },
    ),
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.mapAccum(
      (): number | null => null,
      (previousRevision, pending) => {
        const sentRevision = previousRevision ?? options.sinceRevision;
        const unsent =
          pending.droppedRevision > sentRevision
            ? options.catchUp(pending.latest)
            : pending.recent
                .filter((change) => change.revision > sentRevision)
                .map(options.toEvent);
        return [
          Math.max(sentRevision, pending.recent.at(-1)?.revision ?? sentRevision),
          previousRevision === null ? [...options.first, ...unsent] : unsent,
        ] as const;
      },
    ),
  );

interface CachedValue<T> {
  readonly fingerprint: string;
  readonly value: T;
}

interface CachedRemoteStatus extends CachedValue<VcsStatusRemoteResult | null> {
  readonly branch: string | null;
}

interface CachedVcsStatus {
  readonly local: CachedValue<VcsStatusLocalResult> | null;
  readonly remote: CachedRemoteStatus | null;
}

interface ActiveRemotePoller {
  readonly fiber: Fiber.Fiber<void, never>;
  readonly subscriberCount: number;
  readonly demandCwds: Ref.Ref<ReadonlyMap<string, number>>;
}

interface ActiveGitInitWatcher {
  readonly fiber: Fiber.Fiber<void, never>;
  readonly ready: Deferred.Deferred<void>;
  readonly subscriberCount: number;
}

interface StreamStatusOptions {
  readonly automaticRemoteRefreshInterval?: Effect.Effect<Duration.Duration, never>;
}

export class VcsAutoPullPolicy extends Context.Reference<{
  readonly isEnabled: (cwd: string) => Effect.Effect<boolean, never>;
}>("t3/vcs/VcsAutoPullPolicy", {
  defaultValue: () => ({ isEnabled: () => Effect.succeed(false) }),
}) {}

export const layerAutoPullPolicy = Layer.effect(
  VcsAutoPullPolicy,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return {
      isEnabled: Effect.fn("VcsAutoPullPolicy.isEnabled")(
        function* (cwd: string) {
          const project = yield* projects.findActiveByWorkspaceRoot(cwd);
          if (project._tag === "None") return false;
          const settings = yield* serverSettings.getSettings;
          return resolveProjectSettings(settings, project.value.projectId).settings.defaultAutoPull;
        },
        Effect.orElseSucceed(() => false),
      ),
    };
  }),
);

export function remoteRefreshFailureDelay(
  consecutiveFailures: number,
  configuredInterval: Duration.Duration,
) {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const backoffMs =
    Duration.toMillis(VCS_STATUS_REFRESH_FAILURE_BASE_DELAY) * Math.pow(2, exponent);
  const cappedBackoff = Duration.min(
    Duration.millis(backoffMs),
    VCS_STATUS_REFRESH_FAILURE_MAX_DELAY,
  );
  return Duration.max(configuredInterval, cappedBackoff);
}

export class VcsStatusBroadcaster extends Context.Service<
  VcsStatusBroadcaster,
  {
    readonly getStatus: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    readonly refreshLocalStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
    readonly refreshStatus: (cwd: string) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    /**
     * Refresh a loaded cwd after a turn if background policy allows it.
     * GitManager retries missing PRs for the current branch and keeps known
     * PRs and failed lookup backoff cached. This does not fetch Git remotes.
     */
    readonly refreshPullRequestStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
    readonly streamStatus: (
      input: VcsStatusSubscriptionInput,
      options?: StreamStatusOptions,
    ) => Stream.Stream<VcsStatusStreamEvent, GitManagerServiceError>;
  }
>()("t3/vcs/VcsStatusBroadcaster") {}

function fingerprintStatusPart(status: unknown): string {
  return JSON.stringify(status);
}

function workingTreeFilesDigest(
  files: ReadonlyArray<VcsStatusLocalResult["workingTree"]["files"][number]>,
): string {
  const bytes = new TextEncoder().encode(
    JSON.stringify(files.map((file) => [file.path, file.insertions, file.deletions])),
  );
  // Four independent 32-bit FNV-1a lanes give a deterministic 128-bit hex digest without Node crypto.
  let h0 = 0x811c9dc5;
  let h1 = 0x050c5d1f;
  let h2 = 0x3b8c9d43;
  let h3 = 0x9e3779b1;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    h0 = Math.imul(h0 ^ b, 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ ((b + i) & 0xff), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((b ^ 0xa5) & 0xff), 0x01000193) >>> 0;
    h3 = Math.imul(h3 ^ (((b << 3) | (b >>> 5)) & 0xff), 0x01000193) >>> 0;
  }
  return [h0, h1, h2, h3].map((lane) => lane.toString(16).padStart(8, "0")).join("");
}

function projectLocalStatusForSubscriber(
  local: VcsStatusLocalResult,
  omitWorkingTreeFiles: boolean,
): VcsStatusLocalResult {
  if (!omitWorkingTreeFiles) return local;
  const { files } = local.workingTree;
  return {
    ...local,
    workingTree: {
      ...local.workingTree,
      files: [],
      filesOmitted: true,
      fileCount: files.length,
      ...(files.length === 0 ? {} : { filesDigest: workingTreeFilesDigest(files) }),
    },
  };
}

function projectStatusEventForSubscriber(
  event: VcsStatusStreamEvent,
  omitWorkingTreeFiles: boolean,
): VcsStatusStreamEvent {
  if (!omitWorkingTreeFiles) return event;
  switch (event._tag) {
    case "snapshot":
      return {
        ...event,
        local: projectLocalStatusForSubscriber(event.local, true),
      };
    case "localUpdated":
      return {
        ...event,
        local: projectLocalStatusForSubscriber(event.local, true),
      };
    case "remoteUpdated":
      return event;
  }
}

function basenameOf(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

const normalizeCwd = (cwd: string) =>
  Effect.service(FileSystem.FileSystem).pipe(
    Effect.flatMap((fs) => fs.realPath(cwd)),
    Effect.orElseSucceed(() => cwd),
  );

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const autoPullPolicy = yield* VcsAutoPullPolicy;
  const workflow = yield* GitWorkflowService.GitWorkflowService;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const fs = yield* FileSystem.FileSystem;
  const automaticFetchInterval = Effect.succeed(DEFAULT_VCS_STATUS_REFRESH_INTERVAL);
  const changesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<VcsStatusChange>(),
    (pubsub) => PubSub.shutdown(pubsub),
  );
  const broadcasterScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );
  const cacheRef = yield* Ref.make(new Map<string, CachedVcsStatus>());
  // One permit per cwd for remote reads that write the cache. Without it a
  // periodic poll that started before `gh pr create` can finish after the
  // turn-end refresh and overwrite the fresh PR with its stale `pr: null`.
  const remoteWriteLocks = yield* KeyedLock.make<string>();
  const withRemoteWriteLock = <A, E, R>(cwd: string, effect: Effect.Effect<A, E, R>) =>
    remoteWriteLocks.withLock(cwd, effect);
  let statusRevision = 0;
  const pollersRef = yield* SynchronizedRef.make(new Map<string, ActiveRemotePoller>());
  const gitInitWatchersRef = yield* SynchronizedRef.make(new Map<string, ActiveGitInitWatcher>());

  const getCachedStatus = Effect.fn("VcsStatusBroadcaster.getCachedStatus")(function* (
    cwd: string,
  ) {
    return yield* Ref.get(cacheRef).pipe(Effect.map((cache) => cache.get(cwd) ?? null));
  });

  const updateCachedLocalStatus = Effect.fn("VcsStatusBroadcaster.updateCachedLocalStatus")(
    function* (cwd: string, local: VcsStatusLocalResult, options?: { publish?: boolean }) {
      const nextLocal = {
        fingerprint: fingerprintStatusPart(local),
        value: local,
      } satisfies CachedValue<VcsStatusLocalResult>;
      const pendingChanges = yield* Ref.modify(cacheRef, (cache) => {
        const previous = cache.get(cwd) ?? { local: null, remote: null };
        const remote = previous.remote?.branch === local.refName ? previous.remote : null;
        const localChanged = previous.local?.fingerprint !== nextLocal.fingerprint;
        const remoteCleared = previous.remote !== remote;
        const changes: Array<VcsStatusChange> = [];
        if (options?.publish && remoteCleared) {
          changes.push({
            cwd,
            revision: ++statusRevision,
            event: { _tag: "remoteUpdated", remote: null },
          });
        }
        if (options?.publish && localChanged) {
          changes.push({
            cwd,
            revision: ++statusRevision,
            event: { _tag: "localUpdated", local },
          });
        }
        return [changes, new Map(cache).set(cwd, { local: nextLocal, remote })] as const;
      });
      for (const change of pendingChanges) {
        yield* PubSub.publish(changesPubSub, change);
      }
      return local;
    },
  );

  const updateCachedRemoteStatus = Effect.fn("VcsStatusBroadcaster.updateCachedRemoteStatus")(
    function* (cwd: string, remote: CachedRemoteStatus | null, options?: { publish?: boolean }) {
      const [change, value] = yield* Ref.modify(cacheRef, (cache) => {
        const previous = cache.get(cwd) ?? { local: null, remote: null };
        const next = remote?.branch === previous.local?.value.refName ? remote : null;
        const changed = previous.remote?.fingerprint !== next?.fingerprint;
        const nextValue = next?.value ?? null;
        const published: VcsStatusChange | null =
          options?.publish && changed
            ? {
                cwd,
                revision: ++statusRevision,
                event: { _tag: "remoteUpdated", remote: nextValue },
              }
            : null;
        return [
          [published, nextValue],
          new Map(cache).set(cwd, { ...previous, remote: next }),
        ] as const;
      });
      if (change !== null) {
        yield* PubSub.publish(changesPubSub, change);
      }
      return value;
    },
  );

  const loadLocalStatus = Effect.fn("VcsStatusBroadcaster.loadLocalStatus")(function* (
    cwd: string,
  ) {
    const local = yield* workflow.localStatus({ cwd });
    return yield* updateCachedLocalStatus(cwd, local);
  });

  const getOrLoadLocalStatus = Effect.fn("VcsStatusBroadcaster.getOrLoadLocalStatus")(function* (
    cwd: string,
  ) {
    const cached = yield* getCachedStatus(cwd);
    if (cached?.local) {
      return cached.local.value;
    }
    return yield* loadLocalStatus(cwd);
  });
  const getStatusParts = Effect.fn("VcsStatusBroadcaster.getStatusParts")(function* (cwd: string) {
    const cached = yield* getCachedStatus(cwd);
    if (cached?.local) {
      return { local: cached.local.value, remote: cached.remote?.value ?? null };
    }
    return { local: yield* loadLocalStatus(cwd), remote: null };
  });

  const withFileSystem = Effect.provideService(FileSystem.FileSystem, fs);

  const getStatus: VcsStatusBroadcaster["Service"]["getStatus"] = Effect.fn(
    "VcsStatusBroadcaster.getStatus",
  )(function* (input) {
    const cwd = yield* withFileSystem(normalizeCwd(input.cwd));
    const cached = yield* getCachedStatus(cwd);
    if (cached?.local && cached.remote) {
      return mergeGitStatusParts(cached.local.value, cached.remote.value);
    }
    yield* getOrLoadLocalStatus(cwd);
    return yield* withRemoteWriteLock(
      cwd,
      Effect.gen(function* () {
        const latest = yield* getCachedStatus(cwd);
        const refreshUpstream = !Duration.isZero(yield* automaticFetchInterval);
        const remote = latest?.remote ?? (yield* readRemoteStatus(cwd, { refreshUpstream }));
        yield* updateCachedRemoteStatus(cwd, remote);
        const parts = yield* getStatusParts(cwd);
        return mergeGitStatusParts(parts.local, parts.remote);
      }),
    );
  });

  // A refresh that started after a request saw every change that request could mean, so queued
  // callers share it instead of each running git status again.
  const localRefreshLocks = yield* KeyedLock.make<string>();
  const localRefreshRequests = new Map<string, number>();
  const localRefreshResults = new Map<
    string,
    { readonly startedAt: number; readonly local: VcsStatusLocalResult }
  >();
  const refreshLocalStatusCore = Effect.fn("VcsStatusBroadcaster.refreshLocalStatusCore")(
    function* (cwd: string) {
      const requestedAt = (localRefreshRequests.get(cwd) ?? 0) + 1;
      localRefreshRequests.set(cwd, requestedAt);
      return yield* localRefreshLocks.withLock(
        cwd,
        Effect.gen(function* () {
          const shared = localRefreshResults.get(cwd);
          if (shared !== undefined && shared.startedAt >= requestedAt) return shared.local;
          const startedAt = localRefreshRequests.get(cwd) ?? requestedAt;
          yield* workflow.invalidateLocalStatus(cwd);
          const local = yield* workflow.localStatus({ cwd });
          localRefreshResults.set(cwd, { startedAt, local });
          return yield* updateCachedLocalStatus(cwd, local, { publish: true });
        }),
      );
    },
  );

  const refreshLocalStatus: VcsStatusBroadcaster["Service"]["refreshLocalStatus"] = Effect.fn(
    "VcsStatusBroadcaster.refreshLocalStatus",
  )(function* (rawCwd) {
    const cwd = yield* withFileSystem(normalizeCwd(rawCwd));
    return yield* refreshLocalStatusCore(cwd);
  });
  const readRemoteStatus = Effect.fn("VcsStatusBroadcaster.readRemoteStatus")(function* (
    cwd: string,
    options?: Parameters<GitWorkflowService.GitWorkflowService["Service"]["remoteStatus"]>[1],
    invalidateCachedRemoteStatus = false,
    knownBranch?: string | null,
  ) {
    const branch = knownBranch !== undefined ? knownBranch : yield* workflow.currentBranch(cwd);
    if (invalidateCachedRemoteStatus) yield* workflow.invalidateRemoteStatus(cwd);
    const value = yield* workflow.remoteStatus({ cwd }, options);
    const currentBranch = yield* workflow.currentBranch(cwd);
    const cached = yield* getCachedStatus(cwd);
    if (branch !== currentBranch || cached?.local?.value.refName !== currentBranch) {
      yield* refreshLocalStatusCore(cwd);
    }
    return branch === currentBranch
      ? { branch, value, fingerprint: fingerprintStatusPart(value) }
      : null;
  });

  const maybeAutoPull = Effect.fn("VcsStatusBroadcaster.maybeAutoPull")(function* (
    cwd: string,
    remoteRead: CachedRemoteStatus | null,
    policyCwds: ReadonlyArray<string>,
  ) {
    const remote = remoteRead?.value ?? null;
    let pullAttempted = false;
    return yield* Effect.gen(function* () {
      const autoPullEnabled = (yield* Effect.forEach(policyCwds, autoPullPolicy.isEnabled, {
        concurrency: "unbounded",
      })).some(Boolean);
      if (
        remote === null ||
        !remote.hasUpstream ||
        remote.aheadCount > 0 ||
        remote.behindCount <= 0 ||
        !autoPullEnabled
      ) {
        return null;
      }

      yield* workflow.invalidateLocalStatus(cwd);
      const local = yield* workflow.localStatus({ cwd });
      if (
        !local.isRepo ||
        !local.isDefaultRef ||
        local.hasWorkingTreeChanges ||
        local.refName !== remoteRead?.branch
      )
        return null;

      pullAttempted = true;
      yield* workflow.pullCurrentBranch(cwd);
      yield* workflow.invalidateStatus(cwd);
      yield* refreshLocalStatusCore(cwd);
      const refreshedRemote = yield* readRemoteStatus(cwd, { refreshUpstream: false });
      yield* updateCachedRemoteStatus(cwd, refreshedRemote, { publish: true });
      return yield* getStatusParts(cwd);
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Automatic project pull failed", {
            cwd,
            errorTag: error._tag,
          });
          if (!pullAttempted) return null;
          yield* refreshLocalStatusCore(cwd);
          yield* updateCachedRemoteStatus(cwd, remoteRead, { publish: true });
          return yield* getStatusParts(cwd);
        }),
      ),
    );
  });

  const refreshRemoteStatus = Effect.fn("VcsStatusBroadcaster.refreshRemoteStatus")(function* (
    cwd: string,
    options?: {
      readonly refreshUpstream?: boolean;
      readonly policyCwds?: ReadonlyArray<string>;
    },
  ) {
    return yield* withRemoteWriteLock(
      cwd,
      Effect.gen(function* () {
        const previousRemote = (yield* getCachedStatus(cwd))?.remote?.value;
        const remoteRead = yield* readRemoteStatus(
          cwd,
          options?.refreshUpstream === undefined
            ? undefined
            : { refreshUpstream: options.refreshUpstream },
          options?.refreshUpstream !== false,
        );
        const remote = remoteRead?.value ?? null;
        const pulled =
          options?.refreshUpstream === false
            ? null
            : yield* maybeAutoPull(cwd, remoteRead, options?.policyCwds ?? [cwd]);
        if (pulled !== null) return pulled.remote;
        if (
          remote &&
          (!previousRemote ||
            previousRemote.aheadCount !== remote.aheadCount ||
            previousRemote.behindCount !== remote.behindCount ||
            previousRemote.aheadOfDefaultCount !== remote.aheadOfDefaultCount)
        ) {
          yield* refreshLocalStatusCore(cwd);
        }
        return yield* updateCachedRemoteStatus(cwd, remoteRead, { publish: true });
      }),
    );
  });

  // Coalesce overlapping full refreshes per cwd: a refresh started after a caller arrived
  // already reflects any local/remote change visible when that caller asked.
  const fullRefreshRequests = new Map<string, number>();
  const fullRefreshResults = new Map<
    string,
    { readonly startedAt: number; readonly status: VcsStatusResult }
  >();
  const FULL_REFRESH_CACHE_CAPACITY = 512;
  const recordFullRefreshResult = (cwd: string, startedAt: number, status: VcsStatusResult) => {
    fullRefreshResults.delete(cwd);
    if (fullRefreshResults.size >= FULL_REFRESH_CACHE_CAPACITY) {
      const oldest = fullRefreshResults.keys().next().value;
      if (oldest !== undefined) fullRefreshResults.delete(oldest);
    }
    fullRefreshResults.set(cwd, { startedAt, status });
  };

  const refreshStatus: VcsStatusBroadcaster["Service"]["refreshStatus"] = Effect.fn(
    "VcsStatusBroadcaster.refreshStatus",
  )(function* (rawCwd) {
    const cwd = yield* withFileSystem(normalizeCwd(rawCwd));
    const requestedAt = (fullRefreshRequests.get(cwd) ?? 0) + 1;
    fullRefreshRequests.set(cwd, requestedAt);
    const initialLocal = yield* refreshLocalStatusCore(cwd);
    if (!initialLocal.isRepo) {
      yield* updateCachedRemoteStatus(cwd, null, { publish: true });
      const nonRepoStatus = mergeGitStatusParts(initialLocal, null);
      recordFullRefreshResult(cwd, requestedAt, nonRepoStatus);
      return nonRepoStatus;
    }
    return yield* withRemoteWriteLock(
      cwd,
      Effect.gen(function* () {
        const shared = fullRefreshResults.get(cwd);
        if (shared !== undefined && shared.startedAt >= requestedAt) {
          return shared.status;
        }
        const startedAt = fullRefreshRequests.get(cwd) ?? requestedAt;
        const previousRemote = (yield* getCachedStatus(cwd))?.remote?.value;
        const refreshUpstream = !Duration.isZero(yield* automaticFetchInterval);
        yield* workflow.invalidateRemoteStatus(cwd);
        const cachedLocal = (yield* getStatusParts(cwd)).local;
        let remoteRead = yield* readRemoteStatus(
          cwd,
          { refreshUpstream },
          false,
          cachedLocal.refName,
        );
        if (remoteRead === null) {
          const latestLocal = (yield* getStatusParts(cwd)).local;
          if (latestLocal.isRepo && latestLocal.refName !== cachedLocal.refName) {
            remoteRead = yield* readRemoteStatus(
              cwd,
              { refreshUpstream },
              false,
              latestLocal.refName,
            );
          }
        }
        const pulled = refreshUpstream ? yield* maybeAutoPull(cwd, remoteRead, [rawCwd]) : null;
        if (pulled !== null) {
          const pulledStatus = mergeGitStatusParts(pulled.local, pulled.remote);
          recordFullRefreshResult(cwd, startedAt, pulledStatus);
          return pulledStatus;
        }
        const remote = remoteRead?.value ?? null;
        // Local status was already refreshed above; only reread it if upstream fetch moved
        // divergence (which can change branchChanges base totals).
        if (
          remote !== null &&
          (!previousRemote ||
            previousRemote.aheadCount !== remote.aheadCount ||
            previousRemote.behindCount !== remote.behindCount ||
            previousRemote.aheadOfDefaultCount !== remote.aheadOfDefaultCount)
        ) {
          yield* refreshLocalStatusCore(cwd);
        }
        yield* updateCachedRemoteStatus(cwd, remoteRead, { publish: true });
        const parts = yield* getStatusParts(cwd);
        const result = mergeGitStatusParts(parts.local, parts.remote);
        recordFullRefreshResult(cwd, startedAt, result);
        return result;
      }),
    );
  });

  const refreshPullRequestStatus: VcsStatusBroadcaster["Service"]["refreshPullRequestStatus"] =
    Effect.fn("VcsStatusBroadcaster.refreshPullRequestStatus")(function* (rawCwd) {
      const cwd = yield* withFileSystem(normalizeCwd(rawCwd));
      return yield* withRemoteWriteLock(
        cwd,
        Effect.gen(function* () {
          const cached = yield* getCachedStatus(cwd);
          if (!cached?.local || cached.remote?.value === null) return null;
          const poller = (yield* SynchronizedRef.get(pollersRef)).get(cwd);
          const demandCwds = poller ? [...(yield* Ref.get(poller.demandCwds)).keys()] : [rawCwd];
          const shouldRefresh = (yield* Effect.forEach(
            demandCwds,
            (demandCwd) =>
              backgroundPolicy.shouldRunScopeWork({ type: "vcs-status", cwd: demandCwd }),
            { concurrency: "unbounded" },
          )).some(Boolean);
          if (!shouldRefresh) return null;
          const remoteRead = yield* readRemoteStatus(cwd, {
            refreshUpstream: false,
            refreshMissingPullRequest: true,
          });
          return yield* updateCachedRemoteStatus(cwd, remoteRead, { publish: true });
        }),
      );
    });

  const makeRemoteRefreshLoop = (
    cwd: string,
    demandCwdsRef: Ref.Ref<ReadonlyMap<string, number>>,
    automaticRemoteRefreshInterval: Effect.Effect<Duration.Duration, never>,
    refreshImmediately: boolean,
  ) => {
    return Effect.gen(function* () {
      const consecutiveFailuresRef = yield* Ref.make(0);
      const needsInitialRefreshRef = yield* Ref.make(refreshImmediately);
      const refreshRemoteStatusIfEnabled = Effect.gen(function* () {
        const configuredInterval = yield* automaticRemoteRefreshInterval;
        const activeInterval = Duration.isZero(configuredInterval)
          ? DEFAULT_VCS_STATUS_REFRESH_INTERVAL
          : configuredInterval;
        const needsInitialRefresh = yield* Ref.get(needsInitialRefreshRef);
        if (Duration.isZero(configuredInterval) && !needsInitialRefresh) {
          return activeInterval;
        }

        const demandCwds = yield* Ref.get(demandCwdsRef);
        const shouldRun = (yield* Effect.forEach(
          [...demandCwds.keys()],
          (demandCwd) =>
            backgroundPolicy.shouldRunScopeWork({
              type: "vcs-status",
              cwd: demandCwd,
            }),
          { concurrency: "unbounded" },
        )).some(Boolean);
        if (!shouldRun) {
          return activeInterval;
        }

        const exit = yield* refreshRemoteStatus(cwd, {
          refreshUpstream: !Duration.isZero(configuredInterval),
          policyCwds: [...demandCwds.keys()],
        }).pipe(Effect.exit);
        if (Exit.isSuccess(exit)) {
          yield* Ref.set(needsInitialRefreshRef, false);
          yield* Ref.set(consecutiveFailuresRef, 0);
          return activeInterval;
        }

        const interruptionReasons = exit.cause.reasons.filter(Cause.isInterruptReason);
        if (interruptionReasons.length > 0) {
          return yield* Effect.failCause(Cause.fromReasons<never>(interruptionReasons));
        }

        const consecutiveFailures = yield* Ref.updateAndGet(
          consecutiveFailuresRef,
          (count) => count + 1,
        );
        const nextDelay = remoteRefreshFailureDelay(consecutiveFailures, activeInterval);
        yield* Effect.logWarning("VCS remote status refresh failed", {
          cwdLength: cwd.length,
          ...remoteRefreshFailureDiagnostics(exit.cause),
          consecutiveFailures,
          nextDelayMs: Duration.toMillis(nextDelay),
        });
        return nextDelay;
      });

      if (!refreshImmediately) {
        const configuredInterval = yield* automaticRemoteRefreshInterval;
        yield* Effect.sleep(
          Duration.isZero(configuredInterval)
            ? DEFAULT_VCS_STATUS_REFRESH_INTERVAL
            : configuredInterval,
        );
      }

      return yield* refreshRemoteStatusIfEnabled.pipe(
        Effect.repeat(
          Schedule.identity<Duration.Duration>().pipe(
            Schedule.addDelay(({ output: delay }) => Effect.succeed(delay)),
          ),
        ),
        Effect.asVoid,
      );
    });
  };

  const retainRemotePoller = Effect.fn("VcsStatusBroadcaster.retainRemotePoller")(function* (
    cwd: string,
    demandCwd: string,
    automaticRemoteRefreshInterval: Effect.Effect<Duration.Duration, never>,
    refreshImmediately: boolean,
  ) {
    yield* SynchronizedRef.modifyEffect(pollersRef, (activePollers) => {
      const existing = activePollers.get(cwd);
      if (existing) {
        return Ref.update(existing.demandCwds, (demandCwds) => {
          const next = new Map(demandCwds);
          next.set(demandCwd, (next.get(demandCwd) ?? 0) + 1);
          return next;
        }).pipe(
          Effect.map(() => {
            const nextPollers = new Map(activePollers);
            nextPollers.set(cwd, {
              ...existing,
              subscriberCount: existing.subscriberCount + 1,
            });
            return [undefined, nextPollers] as const;
          }),
        );
      }

      return Ref.make<ReadonlyMap<string, number>>(new Map([[demandCwd, 1]])).pipe(
        Effect.flatMap((demandCwds) =>
          makeRemoteRefreshLoop(
            cwd,
            demandCwds,
            automaticRemoteRefreshInterval,
            refreshImmediately,
          ).pipe(
            Effect.forkIn(broadcasterScope),
            Effect.map((fiber) => {
              const nextPollers = new Map(activePollers);
              nextPollers.set(cwd, {
                fiber,
                subscriberCount: 1,
                demandCwds,
              });
              return [undefined, nextPollers] as const;
            }),
          ),
        ),
      );
    });
  });

  const releaseRemotePoller = Effect.fn("VcsStatusBroadcaster.releaseRemotePoller")(function* (
    cwd: string,
    demandCwd: string,
  ) {
    const pollerToInterrupt = yield* SynchronizedRef.modifyEffect(pollersRef, (activePollers) => {
      const existing = activePollers.get(cwd);
      if (!existing) {
        return Effect.succeed([null, activePollers] as const);
      }

      if (existing.subscriberCount > 1) {
        return Ref.update(existing.demandCwds, (demandCwds) => {
          const nextDemandCwds = new Map(demandCwds);
          const count = nextDemandCwds.get(demandCwd) ?? 0;
          if (count <= 1) {
            nextDemandCwds.delete(demandCwd);
          } else {
            nextDemandCwds.set(demandCwd, count - 1);
          }
          return nextDemandCwds;
        }).pipe(
          Effect.as([
            null,
            new Map(activePollers).set(cwd, {
              ...existing,
              subscriberCount: existing.subscriberCount - 1,
            }),
          ] as const),
        );
      }

      return Effect.succeed([
        existing.fiber,
        new Map([...activePollers].filter(([activeCwd]) => activeCwd !== cwd)),
      ] as const);
    });

    if (pollerToInterrupt) {
      yield* Fiber.interrupt(pollerToInterrupt).pipe(Effect.ignore);
    }
  });

  // `git init` in the terminal calls no RPC, so a plain folder waits for its `.git` to appear.
  // Git recognizes the repository only once its HEAD and refs (or reftable/) are written, so each
  // `.git` event probes until Git reports `isRepo: true`, then refreshes and publishes local status.
  const watchGitInit = Effect.fnUntraced(function* (cwd: string, ready: Deferred.Deferred<void>) {
    const gitMarkerPath = cwd.endsWith("/") || cwd.endsWith("\\") ? `${cwd}.git` : `${cwd}/.git`;
    const probeUntilRepo = (times: number) =>
      workflow.invalidateLocalStatus(cwd).pipe(
        Effect.andThen(workflow.localStatus({ cwd })),
        Effect.map((local) => local.isRepo),
        Effect.orElseSucceed(() => false),
        Effect.repeat({
          schedule: Schedule.spaced(GIT_INIT_PROBE_INTERVAL),
          times,
          until: (isRepo) => isRepo,
        }),
      );
    const initialized = yield* Effect.scoped(
      Effect.gen(function* () {
        // Attach the OS watcher before checking `.git` or releasing subscribers so an init
        // right after subscription cannot land between the check and watch registration.
        const watchQueue = yield* fs.watch(cwd).pipe(Stream.toQueue({ capacity: "unbounded" }));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(ready, undefined);
        return yield* Stream.fromQueue(watchQueue).pipe(
          // On Windows a watch can outlive its deleted directory; stop as soon as cwd disappears.
          Stream.takeUntilEffect((event) =>
            event._tag === "Remove"
              ? fs.exists(cwd).pipe(
                  Effect.map((exists) => !exists),
                  Effect.orElseSucceed(() => true),
                )
              : Effect.succeed(false),
          ),
          Stream.filter((event) => basenameOf(event.path) === ".git" && event._tag !== "Remove"),
          Stream.map(() => GIT_INIT_PROBE_RETRY),
          (events) =>
            Stream.merge(
              Stream.fromEffect(
                fs.exists(gitMarkerPath).pipe(
                  Effect.orElseSucceed(() => false),
                  Effect.map((exists) => (exists ? GIT_INIT_PROBE_RETRY : 0)),
                ),
              ).pipe(Stream.filter((times) => times > 0)),
              events,
            ),
          Stream.mapEffect(probeUntilRepo),
          Stream.filter((isRepo) => isRepo),
          Stream.runHead,
          Effect.map(Option.isSome),
        );
      }),
    ).pipe(
      Effect.ensuring(Deferred.succeed(ready, undefined)),
      Effect.catchIf(
        (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (!initialized) return;
    const latest = yield* workflow.invalidateLocalStatus(cwd).pipe(
      Effect.andThen(workflow.localStatus({ cwd })),
      Effect.orElseSucceed(() => null),
    );
    if (latest?.isRepo) {
      yield* refreshLocalStatusCore(cwd).pipe(Effect.ignore);
    }
  });

  const retainGitInitWatcher = Effect.fn("VcsStatusBroadcaster.retainGitInitWatcher")(function* (
    cwd: string,
  ) {
    const ready = yield* SynchronizedRef.modifyEffect(gitInitWatchersRef, (activeWatchers) => {
      const existing = activeWatchers.get(cwd);
      if (existing && existing.fiber.pollUnsafe() === undefined) {
        return Effect.succeed([
          existing.ready,
          new Map(activeWatchers).set(cwd, {
            ...existing,
            subscriberCount: existing.subscriberCount + 1,
          }),
        ] as const);
      }
      return Effect.gen(function* () {
        const nextReady = yield* Deferred.make<void>();
        const fiber = yield* watchGitInit(cwd, nextReady).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("VCS git-init watch failed", {
              cwdLength: cwd.length,
              ...remoteRefreshFailureDiagnostics(cause),
            }),
          ),
          Effect.ensuring(Deferred.succeed(nextReady, undefined)),
          Effect.forkIn(broadcasterScope),
        );
        return [
          nextReady,
          new Map(activeWatchers).set(cwd, {
            fiber,
            ready: nextReady,
            subscriberCount: (existing?.subscriberCount ?? 0) + 1,
          }),
        ] as const;
      });
    });
    yield* Deferred.await(ready);
  });

  const releaseGitInitWatcher = Effect.fn("VcsStatusBroadcaster.releaseGitInitWatcher")(function* (
    cwd: string,
  ) {
    const fiberToInterrupt = yield* SynchronizedRef.modify(gitInitWatchersRef, (activeWatchers) => {
      const existing = activeWatchers.get(cwd);
      if (!existing) {
        return [null, activeWatchers] as const;
      }
      if (existing.subscriberCount > 1) {
        return [
          null,
          new Map(activeWatchers).set(cwd, {
            ...existing,
            subscriberCount: existing.subscriberCount - 1,
          }),
        ] as const;
      }
      return [
        existing.fiber,
        new Map([...activeWatchers].filter(([activeCwd]) => activeCwd !== cwd)),
      ] as const;
    });
    if (fiberToInterrupt) {
      yield* Fiber.interrupt(fiberToInterrupt).pipe(Effect.ignore);
    }
  });

  const streamStatus: VcsStatusBroadcaster["Service"]["streamStatus"] = (input, options) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const cwd = yield* withFileSystem(normalizeCwd(input.cwd));
        const subscription = yield* PubSub.subscribe(changesPubSub);
        const loadedLocal = yield* getOrLoadLocalStatus(cwd);
        // Read the snapshot and the last published revision together: every earlier change is
        // already in this cache, so replaying it could only roll the snapshot back (#49526).
        const [snapshotRevision, cachedStatus] = yield* Ref.modify(cacheRef, (cache) => [
          [statusRevision, cache.get(cwd) ?? null] as const,
          cache,
        ]);
        const initialLocal = cachedStatus?.local?.value ?? loadedLocal;
        const initialRemote = cachedStatus?.remote?.value ?? null;
        const watchForGitInit = !initialLocal.isRepo;
        if (watchForGitInit) {
          yield* retainGitInitWatcher(cwd);
        }
        if (input.includeRemote !== false) {
          yield* retainRemotePoller(
            cwd,
            input.cwd,
            options?.automaticRemoteRefreshInterval ??
              Effect.succeed(DEFAULT_VCS_STATUS_REFRESH_INTERVAL),
            cachedStatus?.remote === null || cachedStatus?.remote === undefined,
          );
        }
        const release = Effect.all(
          [
            input.includeRemote === false
              ? Effect.void
              : releaseRemotePoller(cwd, input.cwd).pipe(Effect.ignore, Effect.asVoid),
            watchForGitInit
              ? releaseGitInitWatcher(cwd).pipe(Effect.ignore, Effect.asVoid)
              : Effect.void,
          ],
          { concurrency: "unbounded", discard: true },
        );

        const omitWorkingTreeFiles = input.omitWorkingTreeFiles === true;
        const initial = { local: initialLocal, remote: initialRemote };
        return withBoundedBacklog(
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.cwd === cwd && change.revision > snapshotRevision),
          ),
          {
            first: [{ _tag: "snapshot", ...initial } satisfies VcsStatusStreamEvent],
            sinceRevision: snapshotRevision,
            initial,
            apply: (latest, { event }) =>
              event._tag === "localUpdated"
                ? { ...latest, local: event.local }
                : event._tag === "remoteUpdated"
                  ? { ...latest, remote: event.remote }
                  : latest,
            toEvent: ({ event }) => event,
            // Cleared first, as a checkout publishes, so no state pairs one branch's local status
            // with another branch's remote (#50772).
            catchUp: ({ local, remote }): ReadonlyArray<VcsStatusStreamEvent> => [
              { _tag: "remoteUpdated", remote: null },
              { _tag: "localUpdated", local },
              ...(remote ? [{ _tag: "remoteUpdated" as const, remote }] : []),
            ],
          },
        ).pipe(
          Stream.map((event) => projectStatusEventForSubscriber(event, omitWorkingTreeFiles)),
          Stream.ensuring(release),
        );
      }),
    );

  return VcsStatusBroadcaster.of({
    getStatus,
    refreshLocalStatus,
    refreshStatus,
    refreshPullRequestStatus,
    streamStatus,
  });
});

export const layer = Layer.effect(VcsStatusBroadcaster, make);
