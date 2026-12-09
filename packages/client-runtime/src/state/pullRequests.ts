import {
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type PullRequestActor,
  type PullRequestActionInput,
  type PullRequestDetail,
  type PullRequestDiffInput,
  type PullRequestListInput,
  type PullRequestListStatsInput,
  type PullRequestRefreshEvent,
  type PullRequestRefreshRepository,
  type PullRequestRefreshScope,
  type PullRequestRefreshSignal,
  type PullRequestSubscribeRefreshesInput,
  type PullRequestTrace,
  type PullRequestRef,
  type PullRequestMergeMethod,
  PullRequestOperationError,
  type PullRequestSummary,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { canonicalRepositoryKey } from "@t3tools/shared/sourceControl";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentQueryAtomFamily,
} from "./runtime.ts";
import { createPullRequestRouter } from "./pullRequestRouting.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";

export {
  type PullRequestDiffLoadError,
  PullRequestDiffCredentialRejectedError,
} from "./pullRequestDiffHttp.ts";
export * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";

/** @public Required to name the error in consumers' inferred pull request results. */
export class EnvironmentHttpConnectionNotReadyError extends Data.TaggedError(
  "EnvironmentHttpConnectionNotReadyError",
)<{ readonly message: string }> {}

const LINKED_PULL_REQUEST_IDLE_TTL_MS = 5_000;
export const PULL_REQUEST_ACTIVITY_STALE_TIME_MS = 60_000;

/** Keep confirmed edits on the same cached reference regardless of input property order. */
function writableQueryFamily<A, E>(
  family: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) {
  const writable = Atom.family((source: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    Atom.writable(
      (get) => {
        const result = get(source);
        if (result._tag === "Success" && !result.waiting) return result;
        const previous = get.self<AsyncResult.AsyncResult<A, E>>();
        const value = Option.flatMap(previous, AsyncResult.value);
        if (Option.isNone(value)) return result;
        return result._tag === "Failure"
          ? AsyncResult.failureWithPrevious(result.cause, { previous, waiting: result.waiting })
          : AsyncResult.success<A, E>(value.value, result);
      },
      (context, value: AsyncResult.AsyncResult<A, E>) => context.setSelf(value),
      (refresh) => refresh(source),
    ).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  return ({
    environmentId,
    input: { projectId, host, repository, number, allowStale },
  }: Parameters<typeof family>[0]) =>
    writable(
      family({
        environmentId,
        input: {
          projectId,
          ...(host === undefined ? {} : { host }),
          repository,
          number,
          ...(allowStale === undefined ? {} : { allowStale }),
        },
      }),
    );
}

/** Restart pre-mutation reads before patching so they cannot restore stale values. */
function updateCached<A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Writable<AsyncResult.AsyncResult<A, E>>,
  update: (value: A) => A,
  refresh = false,
) {
  if (refresh || registry.get(atom).waiting) registry.refresh(atom);
  registry.update(atom, AsyncResult.map(update));
}

const PULL_REQUEST_REFRESH_LOG_LIMIT = 64;

export interface PullRequestRefreshLog {
  readonly latestRevision: number;
  readonly evictedRevision: number;
  readonly lastSignal: PullRequestRefreshEvent | undefined;
  readonly events: ReadonlyArray<PullRequestRefreshEvent>;
}

export const EMPTY_PULL_REQUEST_REFRESH_LOG: PullRequestRefreshLog = {
  latestRevision: 0,
  evictedRevision: 0,
  lastSignal: undefined,
  events: [],
};

export interface ScopedPullRequestRefreshState {
  readonly scannedRevision: number;
  readonly matchingRevision: number;
}

function normalizePullRequestRefreshSignal(
  signal: PullRequestRefreshSignal,
): PullRequestRefreshEvent {
  return typeof signal === "number" ? { revision: signal } : signal;
}

function samePullRequestRefreshScope(
  left: PullRequestRefreshScope | undefined,
  right: PullRequestRefreshScope | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (left.projectId !== right.projectId) return false;
  const leftProjectIds = left.projectIds;
  const rightProjectIds = right.projectIds;
  if (leftProjectIds !== rightProjectIds) {
    if (
      leftProjectIds === undefined ||
      rightProjectIds === undefined ||
      leftProjectIds.length !== rightProjectIds.length ||
      leftProjectIds.some((id, index) => id !== rightProjectIds[index])
    ) {
      return false;
    }
  }
  const leftRepos = left.repositories;
  const rightRepos = right.repositories;
  if (leftRepos !== rightRepos) {
    if (
      leftRepos === undefined ||
      rightRepos === undefined ||
      leftRepos.length !== rightRepos.length ||
      leftRepos.some(
        (repo, index) =>
          repo.host !== rightRepos[index]?.host ||
          repo.repository !== rightRepos[index]?.repository,
      )
    ) {
      return false;
    }
  }
  const leftRef = left.reference;
  const rightRef = right.reference;
  if (leftRef === rightRef) return true;
  if (leftRef === undefined || rightRef === undefined) return false;
  return (
    leftRef.projectId === rightRef.projectId &&
    leftRef.host === rightRef.host &&
    leftRef.repository === rightRef.repository &&
    leftRef.number === rightRef.number
  );
}

export function appendPullRequestRefreshLog(
  log: PullRequestRefreshLog,
  signal: PullRequestRefreshSignal,
): PullRequestRefreshLog {
  const raw = normalizePullRequestRefreshSignal(signal);
  // Some streams seed revision 0 before the first real refresh; preserve baseline 0 without fabricating revision 1.
  if (raw.revision === 0 && log.lastSignal === undefined && log.latestRevision === 0) {
    return log;
  }
  const previousSignal = log.lastSignal;
  // Quiet reconnect replays the same raw server signal; ignore it so mounted queries do not refetch.
  if (
    previousSignal !== undefined &&
    raw.revision === previousSignal.revision &&
    raw.streamId === previousSignal.streamId &&
    raw.reason === previousSignal.reason &&
    samePullRequestRefreshScope(raw.scope, previousSignal.scope)
  ) {
    return log;
  }
  // An initial signal past revision 1, stream generation change, revision gap, or reset means
  // earlier scopes may have been missed.
  const missedIntermediate =
    previousSignal === undefined
      ? raw.revision > 1
      : raw.streamId !== previousSignal.streamId ||
        raw.revision <= previousSignal.revision ||
        raw.revision > previousSignal.revision + 1;
  const nextRevision = raw.revision > log.latestRevision ? raw.revision : log.latestRevision + 1;
  const recorded: PullRequestRefreshEvent = missedIntermediate
    ? { revision: nextRevision }
    : nextRevision === raw.revision
      ? raw
      : { ...raw, revision: nextRevision };
  if (log.events.length >= PULL_REQUEST_REFRESH_LOG_LIMIT) {
    const dropCount = log.events.length - PULL_REQUEST_REFRESH_LOG_LIMIT + 1;
    const dropped = log.events[dropCount - 1];
    return {
      latestRevision: nextRevision,
      evictedRevision:
        dropped === undefined
          ? log.evictedRevision
          : Math.max(log.evictedRevision, dropped.revision),
      lastSignal: raw,
      events: [...log.events.slice(dropCount), recorded],
    };
  }
  return {
    latestRevision: nextRevision,
    evictedRevision: log.evictedRevision,
    lastSignal: raw,
    events: [...log.events, recorded],
  };
}

export function advanceScopedPullRequestRefreshState(
  previous: ScopedPullRequestRefreshState | undefined,
  log: PullRequestRefreshLog,
  matches: (event: PullRequestRefreshEvent) => boolean,
): ScopedPullRequestRefreshState {
  if (log.latestRevision === 0) {
    return previous ?? { scannedRevision: 0, matchingRevision: 0 };
  }
  if (previous === undefined) {
    let matching = 0;
    for (const event of log.events) {
      if (matches(event)) matching = event.revision;
    }
    return {
      scannedRevision: log.latestRevision,
      matchingRevision: matching === 0 ? log.evictedRevision : matching,
    };
  }
  if (log.latestRevision <= previous.scannedRevision) {
    return previous;
  }
  if (log.evictedRevision > previous.scannedRevision) {
    return {
      scannedRevision: log.latestRevision,
      matchingRevision: log.latestRevision,
    };
  }
  let matching = previous.matchingRevision;
  for (const event of log.events) {
    if (event.revision > previous.scannedRevision && matches(event)) {
      matching = event.revision;
    }
  }
  return {
    scannedRevision: log.latestRevision,
    matchingRevision: matching,
  };
}

function samePullRequestRepository(
  left: Pick<PullRequestRef, "host" | "repository">,
  right: Pick<PullRequestRef, "host" | "repository">,
): boolean {
  const leftRepo = left.repository.toLowerCase();
  const rightRepo = right.repository.toLowerCase();
  const leftHost = left.host?.toLowerCase();
  const rightHost = right.host?.toLowerCase();
  if (
    leftRepo === rightRepo &&
    (leftHost === undefined || rightHost === undefined || leftHost === rightHost)
  ) {
    return true;
  }
  if (leftHost !== undefined && rightHost !== undefined) {
    return (
      canonicalRepositoryKey(`${leftHost}/${leftRepo}`) ===
      canonicalRepositoryKey(`${rightHost}/${rightRepo}`)
    );
  }
  return false;
}

function scopeMatchesRepository(
  repositories: ReadonlyArray<PullRequestRefreshRepository>,
  target: Pick<PullRequestRef, "host" | "repository">,
): boolean {
  return repositories.some((entry) => samePullRequestRepository(entry, target));
}

function scopeMatchesProject(
  scope: PullRequestRefreshScope,
  projectId: ProjectId,
  resolvedProjectId?: ProjectId,
): boolean {
  if (scope.projectIds !== undefined) {
    return (
      scope.projectIds.includes(projectId) ||
      (resolvedProjectId !== undefined && scope.projectIds.includes(resolvedProjectId))
    );
  }
  if (scope.projectId !== undefined) {
    return (
      scope.projectId === projectId ||
      (resolvedProjectId !== undefined && scope.projectId === resolvedProjectId)
    );
  }
  return true;
}

function scopeMatchesUnknownServingHost(
  scope: PullRequestRefreshScope,
  target: Pick<PullRequestRef, "host">,
): boolean {
  if (target.host === undefined) return false;
  if (scope.repositories === undefined || scope.repositories.length === 0) {
    return true;
  }
  const targetHost = target.host.toLowerCase();
  return scope.repositories.some((entry) => entry.host.toLowerCase() === targetHost);
}

export function pullRequestRefreshMatchesRef(
  event: PullRequestRefreshEvent,
  target: PullRequestRef,
  resolvedProjectId?: ProjectId,
): boolean {
  const scope = event.scope;
  if (scope === undefined) return true;
  if (scope.reference !== undefined) {
    if (scope.reference.number !== target.number) return false;
    if (samePullRequestRepository(scope.reference, target)) {
      return true;
    }
    return scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target);
  }
  if (scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target)) {
    return true;
  }
  if (scope.projectIds !== undefined || scope.projectId !== undefined) {
    if (scopeMatchesProject(scope, target.projectId, resolvedProjectId)) {
      return true;
    }
    // Without a known serving project, cross-project reads can route through any same-host checkout.
    if (resolvedProjectId === undefined) {
      return scopeMatchesUnknownServingHost(scope, target);
    }
    return false;
  }
  return true;
}

export function pullRequestRefreshMatchesStack(
  event: PullRequestRefreshEvent,
  target: PullRequestRef,
  resolvedProjectId?: ProjectId,
): boolean {
  const scope = event.scope;
  if (scope === undefined) return true;
  if (scope.reference !== undefined) {
    if (
      samePullRequestRepository(scope.reference, target) ||
      (scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target))
    ) {
      return true;
    }
    if (scope.projectIds !== undefined) {
      return (
        scope.projectIds.includes(target.projectId) ||
        (resolvedProjectId !== undefined && scope.projectIds.includes(resolvedProjectId))
      );
    }
    return (
      scope.reference.projectId === target.projectId ||
      (resolvedProjectId !== undefined && scope.reference.projectId === resolvedProjectId)
    );
  }
  if (scope.repositories !== undefined && scopeMatchesRepository(scope.repositories, target)) {
    return true;
  }
  if (scope.projectIds !== undefined || scope.projectId !== undefined) {
    if (scopeMatchesProject(scope, target.projectId, resolvedProjectId)) {
      return true;
    }
    // Without a known serving project, cross-project reads can route through any same-host checkout.
    if (resolvedProjectId === undefined) {
      return scopeMatchesUnknownServingHost(scope, target);
    }
    return false;
  }
  return true;
}

export function pullRequestRefreshMatchesList(
  event: PullRequestRefreshEvent,
  input: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
): boolean {
  // Plain non-push turns leave server `listingsEpoch` untouched, so re-reading lists only re-transfers cached bytes.
  if (event.reason === "turn") return false;
  const scope = event.scope;
  if (scope === undefined) return true;
  if (input.host !== undefined) {
    const inputHost = input.host.toLowerCase();
    if (scope.repositories !== undefined && scope.repositories.length > 0) {
      if (!scope.repositories.some((repo) => repo.host.toLowerCase() === inputHost)) {
        return false;
      }
    } else if (
      scope.reference?.host !== undefined &&
      scope.reference.host.toLowerCase() !== inputHost
    ) {
      return false;
    }
  }
  if (scope.projectIds !== undefined) {
    if (input.projectId !== undefined && !scope.projectIds.includes(input.projectId)) {
      return false;
    }
    if (
      input.projectIds !== undefined &&
      !input.projectIds.some((id) => scope.projectIds!.includes(id))
    ) {
      return false;
    }
    return true;
  }
  // Without full repository membership from the server, another checkout may share this reference's repo.
  if (scope.reference !== undefined) {
    return true;
  }
  const projectId = scope.projectId;
  if (projectId === undefined) return true;
  if (input.projectId !== undefined && input.projectId !== projectId) {
    return false;
  }
  if (input.projectIds !== undefined && !input.projectIds.includes(projectId)) {
    return false;
  }
  return true;
}

export function pullRequestRefreshMatchesListStats(
  event: PullRequestRefreshEvent,
  input: Pick<PullRequestListStatsInput, "refs">,
  resolveProjectId?: (ref: PullRequestRef) => ProjectId | undefined,
): boolean {
  if (input.refs.length === 0) return false;
  if (event.scope === undefined) return true;
  return input.refs.some((ref) =>
    // listStats only queries each ref's own project checkout, never cross-project host fallback.
    pullRequestRefreshMatchesRef(event, ref, resolveProjectId?.(ref) ?? ref.projectId),
  );
}

type PullRequestRefreshLogFamily = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestSubscribeRefreshesInput;
}) => Atom.Atom<AsyncResult.AsyncResult<PullRequestRefreshLog, unknown>>;

type PullRequestRefreshAtomFamily = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestSubscribeRefreshesInput;
}) => Atom.Atom<AsyncResult.AsyncResult<number, unknown>>;

const refreshLogsByFamily = new WeakMap<object, PullRequestRefreshLogFamily>();
const servingProjectsByFamily = new WeakMap<object, Map<string, ProjectId>>();
const SERVING_PROJECT_CACHE_LIMIT = 512;

function servingProjectsFor(refreshes: PullRequestRefreshAtomFamily): Map<string, ProjectId> {
  let map = servingProjectsByFamily.get(refreshes);
  if (map === undefined) {
    map = new Map<string, ProjectId>();
    servingProjectsByFamily.set(refreshes, map);
  }
  return map;
}

function recordServingProject(
  refreshes: PullRequestRefreshAtomFamily,
  environmentId: EnvironmentId,
  input: PullRequestRef,
  resolvedProjectId: ProjectId | undefined,
): void {
  const map = servingProjectsFor(refreshes);
  const key = refRefreshKey(environmentId, input);
  map.delete(key);
  if (resolvedProjectId === undefined) return;
  map.set(key, resolvedProjectId);
  if (map.size > SERVING_PROJECT_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function refRefreshKey(environmentId: EnvironmentId, input: PullRequestRef): string {
  return JSON.stringify([
    environmentId,
    {
      projectId: input.projectId,
      ...(input.host === undefined ? {} : { host: input.host.toLowerCase() }),
      repository: input.repository.toLowerCase(),
      number: input.number,
    },
  ]);
}

function listRefreshKey(environmentId: EnvironmentId, input: PullRequestListInput): string {
  return JSON.stringify([
    environmentId,
    {
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
      ...(input.host === undefined ? {} : { host: input.host.toLowerCase() }),
    },
  ]);
}

function listStatsRefreshKey(
  environmentId: EnvironmentId,
  input: PullRequestListStatsInput,
): string {
  return JSON.stringify([
    environmentId,
    {
      refs: input.refs.map((ref) => ({
        projectId: ref.projectId,
        ...(ref.host === undefined ? {} : { host: ref.host.toLowerCase() }),
        repository: ref.repository.toLowerCase(),
        number: ref.number,
      })),
    },
  ]);
}

function createScopedRefreshAtom<Input>(
  refreshes: PullRequestRefreshAtomFamily,
  label: string,
  keyOf: (environmentId: EnvironmentId, input: Input) => string,
  matches: (environmentId: EnvironmentId, input: Input, event: PullRequestRefreshEvent) => boolean,
): (target: { readonly environmentId: EnvironmentId; readonly input: Input }) => Atom.Atom<number> {
  const refreshLog = refreshLogsByFamily.get(refreshes);
  if (refreshLog === undefined) {
    const fallback = Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) =>
        AsyncResult.getOrElse(get(refreshes({ environmentId, input: {} })), () => 0),
      ).pipe(Atom.setIdleTTL(5 * 60_000)),
    );
    return ({ environmentId }) => fallback(environmentId);
  }
  const states = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, Input];
    const logAtom = refreshLog({ environmentId, input: { scoped: true } });
    return Atom.make((get): ScopedPullRequestRefreshState => {
      const previous = Option.getOrUndefined(get.self<ScopedPullRequestRefreshState>());
      const result = get(logAtom);
      if (result._tag !== "Success") {
        return previous ?? { scannedRevision: 0, matchingRevision: 0 };
      }
      return advanceScopedPullRequestRefreshState(previous, result.value, (event) =>
        matches(environmentId, input, event),
      );
    }).pipe(Atom.setIdleTTL(5 * 60_000));
  });
  const revisions = Atom.family((key: string) => {
    const stateAtom = states(key);
    return Atom.make((get) => get(stateAtom).matchingRevision).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`${label}:${key}`),
    );
  });
  return (target) => revisions(keyOf(target.environmentId, target.input));
}

function refRefreshTriggerFor(refreshes: PullRequestRefreshAtomFamily) {
  const servingProjects = servingProjectsFor(refreshes);
  return createScopedRefreshAtom<PullRequestRef>(
    refreshes,
    "environment-data:pull-requests:refresh:ref",
    refRefreshKey,
    (environmentId, target, event) =>
      pullRequestRefreshMatchesRef(
        event,
        target,
        servingProjects.get(refRefreshKey(environmentId, target)),
      ),
  );
}

function stackRefreshTriggerFor(refreshes: PullRequestRefreshAtomFamily) {
  const servingProjects = servingProjectsFor(refreshes);
  return createScopedRefreshAtom<PullRequestRef>(
    refreshes,
    "environment-data:pull-requests:refresh:stack",
    refRefreshKey,
    (environmentId, target, event) =>
      pullRequestRefreshMatchesStack(
        event,
        target,
        servingProjects.get(refRefreshKey(environmentId, target)),
      ),
  );
}

function listRefreshTriggerFor(refreshes: PullRequestRefreshAtomFamily) {
  return createScopedRefreshAtom<PullRequestListInput>(
    refreshes,
    "environment-data:pull-requests:refresh:list",
    listRefreshKey,
    (_environmentId, input, event) => pullRequestRefreshMatchesList(event, input),
  );
}

function listStatsRefreshTriggerFor(refreshes: PullRequestRefreshAtomFamily) {
  const servingProjects = servingProjectsFor(refreshes);
  return createScopedRefreshAtom<PullRequestListStatsInput>(
    refreshes,
    "environment-data:pull-requests:refresh:list-stats",
    listStatsRefreshKey,
    (environmentId, input, event) =>
      pullRequestRefreshMatchesListStats(event, input, (ref) =>
        servingProjects.get(refRefreshKey(environmentId, ref)),
      ),
  );
}

function makePullRequestRefreshAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
): PullRequestRefreshAtomFamily {
  const refreshLog = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pull-requests:turn-refreshes",
    tag: WS_METHODS.pullRequestsSubscribeRefreshes,
    transform: (stream) => {
      let log = EMPTY_PULL_REQUEST_REFRESH_LOG;
      return stream.pipe(
        Stream.map((signal) => {
          log = appendPullRequestRefreshLog(log, signal);
          return log;
        }),
      );
    },
  });
  const revisionsByEnvironment = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.map(
        get(refreshLog({ environmentId, input: { scoped: true } })),
        (log) => log.latestRevision,
      ),
    ).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const refreshes: PullRequestRefreshAtomFamily = (target) =>
    revisionsByEnvironment(target.environmentId);
  refreshLogsByFamily.set(refreshes, refreshLog);
  return refreshes;
}

const refreshFamiliesByRuntime = new WeakMap<object, PullRequestRefreshAtomFamily>();

function createPullRequestRefreshAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
): PullRequestRefreshAtomFamily {
  const existing = refreshFamiliesByRuntime.get(runtime);
  if (existing) return existing;
  const refreshes = makePullRequestRefreshAtomFamily(runtime);
  refreshFamiliesByRuntime.set(runtime, refreshes);
  return refreshes;
}

/** Refresh only the live fields a linked thread renders. */
export function createLinkedPullRequestSummaryAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
) {
  const routedRequest = createPullRequestRouter({
    onServingProject: (environmentId, reference, projectId) =>
      recordServingProject(refreshes, environmentId, reference, projectId),
  });
  const refRefreshTrigger = refRefreshTriggerFor(refreshes);
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:linked-summary",
    tag: WS_METHODS.pullRequestsSummary,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsSummary, input),
    staleTimeMs: 60_000,
    refreshIntervalMs: 60_000,
    idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
    refreshTrigger: refRefreshTrigger,
  });
}

/** The host-native stack a pull request belongs to; null where it is not stacked. */
export function createPullRequestStackAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  refreshes = createPullRequestRefreshAtomFamily(runtime),
) {
  const routedRequest = createPullRequestRouter();
  const stackRefreshTrigger = stackRefreshTriggerFor(refreshes);
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pull-requests:stack",
    tag: WS_METHODS.pullRequestsStack,
    execute: (input) => routedRequest(WS_METHODS.pullRequestsStack, input),
    staleTimeMs: 60_000,
    idleTtlMs: LINKED_PULL_REQUEST_IDLE_TTL_MS,
    refreshTrigger: stackRefreshTrigger,
  });
}

export function pullRequestDetailToVcsStatus(
  detail: PullRequestDetail | PullRequestSummary,
): NonNullable<VcsStatusResult["pr"]> {
  return {
    number: detail.number,
    title: detail.title,
    url: detail.url,
    baseRef: detail.baseBranch,
    headRef: detail.headBranch,
    state: detail.state,
    ...(detail.isDraft === true ? { isDraft: true } : {}),
    updatedAt: detail.updatedAt,
  };
}

/**
 * Reopening a PR within a minute reuses detail and activity. Explicit refreshes and
 * turn notifications still revalidate. Mutations run serially per environment: actions on the same
 * pull request are order-sensitive. Confirmed label and reviewer edits update cached state.
 */
export function createPullRequestEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | PullRequestDiffLoader.PullRequestDiffLoader | R,
    E
  >,
) {
  const refreshes = createPullRequestRefreshAtomFamily(runtime);
  const refRefreshTrigger = refRefreshTriggerFor(refreshes);
  const listRefreshTrigger = listRefreshTriggerFor(refreshes);
  const listStatsRefreshTrigger = listStatsRefreshTriggerFor(refreshes);
  const refreshesForRefFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, PullRequestRef];
    const trigger = refRefreshTrigger({ environmentId, input });
    const base = refreshes({ environmentId, input: {} });
    return Atom.make((get) => {
      const revision = get(trigger);
      const current = get(base);
      if (revision === 0) {
        return current._tag === "Failure" ? current : AsyncResult.initial(true);
      }
      return AsyncResult.map(current, () => revision);
    }).pipe(Atom.setIdleTTL(5 * 60_000));
  });
  const refreshesForRef = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestRef;
  }) => refreshesForRefFamily(refRefreshKey(target.environmentId, target.input));
  const commandScheduler = createAtomCommandScheduler();
  const routedRequest = createPullRequestRouter({
    onServingProject: (environmentId, reference, projectId) =>
      recordServingProject(refreshes, environmentId, reference, projectId),
  });
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  const activity = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:activity",
      tag: WS_METHODS.pullRequestsActivity,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsActivity, input),
      staleTimeMs: PULL_REQUEST_ACTIVITY_STALE_TIME_MS,
      refreshTrigger: refRefreshTrigger,
    }),
  );
  const detail = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:detail",
      tag: WS_METHODS.pullRequestsDetail,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsDetail, input),
      staleTimeMs: 60_000,
      refreshTrigger: refRefreshTrigger,
    }),
  );
  const preview = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:preview",
      tag: WS_METHODS.pullRequestsPreview,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsPreview, input),
      staleTimeMs: 60_000,
      refreshTrigger: refRefreshTrigger,
    }),
  );
  const labelCandidates = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:label-candidates",
      tag: WS_METHODS.pullRequestsLabelCandidates,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsLabelCandidates, input),
      staleTimeMs: 60_000,
    }),
  );
  const reviewerCandidates = writableQueryFamily(
    createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:reviewer-candidates",
      tag: WS_METHODS.pullRequestsReviewerCandidates,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReviewerCandidates, input),
      staleTimeMs: 60_000,
    }),
  );
  return {
    refreshes,
    refreshesForRef,
    linkedThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:linked-threads",
      tag: WS_METHODS.pullRequestsLinkedThreads,
      staleTimeMs: 0,
      refreshIntervalMs: 10_000,
      refreshTrigger: refRefreshTrigger,
    }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:list",
      tag: WS_METHODS.pullRequestsList,
      staleTimeMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        input.cursors === undefined ? listRefreshTrigger({ environmentId, input }) : undefined,
    }),
    /**
     * The line counts for rows the listing has already handed over. Its own query because the
     * listing is quicker without them — measured over twelve repositories, ~4.0s against ~7.1s —
     * so the rows arrive first and their stats a moment later. Kept longer than the listing:
     * a change request's size only moves when somebody pushes to it.
     */
    listStats: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:list-stats",
      tag: WS_METHODS.pullRequestsListStats,
      staleTimeMs: 60_000,
      refreshTrigger: listStatsRefreshTrigger,
    }),
    detail,
    preview,
    checks: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:checks",
      tag: WS_METHODS.pullRequestsChecks,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsChecks, input),
      staleTimeMs: 45_000,
      refreshTrigger: refRefreshTrigger,
    }),
    trace: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:trace",
      tag: WS_METHODS.pullRequestsTrace,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsTrace, input),
      staleTimeMs: 15_000,
      refreshTrigger: refRefreshTrigger,
    }),
    activity,
    threadComments: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:thread-comments",
      tag: WS_METHODS.pullRequestsThreadComments,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsThreadComments, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.cursor]),
      },
    }),
    diff: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:diff",
      staleTimeMs: 60_000,
      execute: (input: PullRequestDiffInput) =>
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const loader = yield* PullRequestDiffLoader.PullRequestDiffLoader;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) {
            return yield* new EnvironmentHttpConnectionNotReadyError({
              message: "The environment HTTP connection is not ready.",
            });
          }
          return yield* loader.load(prepared.value, input);
        }),
    }),
    diffFileContents: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:diff-file-contents",
      tag: WS_METHODS.pullRequestsDiffFileContents,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsDiffFileContents, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.projectId,
            input.host?.toLowerCase() ?? null,
            input.repository,
            input.number,
            input.commit ?? null,
            input.changeType,
            input.oldPath,
            input.newPath,
          ]),
      },
    }),
    filesViewed: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pull-requests:files-viewed",
      tag: WS_METHODS.pullRequestsFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsFilesViewed, input),
      staleTimeMs: 15_000,
    }),
    /**
     * One write in flight per change request: the host applies these in order, and a reader
     * ticking down a file list faster than the round trip would otherwise race their own presses.
     */
    setFilesViewed: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-files-viewed",
      tag: WS_METHODS.pullRequestsSetFilesViewed,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetFilesViewed, input),
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.projectId, input.repository, input.number]),
      },
    }),
    runAction: createEnvironmentRpcCommand(runtime, {
      tag: WS_METHODS.pullRequestsRunAction,
      label: "environment-data:pull-requests:run-action",
      // Preparation belongs to the write's lane. Refreshable queries would restart it after
      // every preceding action, and preparing outside the lane could reorder the clicks.
      execute: (
        input: PullRequestActionInput & {
          readonly resolveMergeMethod?: (detail: PullRequestDetail) => PullRequestMergeMethod;
        },
      ) =>
        Effect.gen(function* () {
          const { resolveMergeMethod, ...actionInput } = input;
          let preparedInput = actionInput;
          if (actionInput.action === "merge" && resolveMergeMethod !== undefined) {
            const { projectId, host, repository, number } = actionInput;
            const reference = { projectId, host, repository, number, allowStale: false };
            const detail = yield* routedRequest(WS_METHODS.pullRequestsDetail, reference);
            if (
              detail.state !== "open" ||
              detail.isDraft ||
              !detail.capabilities.actions.includes("merge") ||
              !detail.viewerPermissions.actions.includes("merge")
            ) {
              return yield* new PullRequestOperationError({
                operation: "runAction",
                detail: "This pull request cannot be merged.",
              });
            }
            if (detail.capabilities.stackActions) {
              const stack = yield* routedRequest(WS_METHODS.pullRequestsStack, reference);
              if (stack !== null) {
                return yield* new PullRequestOperationError({
                  operation: "runAction",
                  detail: "Open this pull request to merge its stack.",
                });
              }
            }
            const mergeMethod = yield* Effect.try({
              try: () => resolveMergeMethod(detail),
              catch: (cause) =>
                new PullRequestOperationError({
                  operation: "runAction",
                  detail:
                    cause instanceof Error ? cause.message : "Could not choose a merge method.",
                }),
            });
            preparedInput = { ...actionInput, mergeMethod };
          }
          return yield* routedRequest(WS_METHODS.pullRequestsRunAction, preparedInput);
        }),
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => registry.refresh(preview({ environmentId, input }))),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:update",
      tag: WS_METHODS.pullRequestsUpdate,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdate, input),
      onSuccess: (target, registry) => Effect.sync(() => registry.refresh(preview(target))),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    comment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:comment",
      tag: WS_METHODS.pullRequestsComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    updateComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:update-comment",
      tag: WS_METHODS.pullRequestsUpdateComment,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsUpdateComment, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input: { projectId, host, repository, number } }, registry) =>
        Effect.sync(() =>
          registry.refresh(
            activity({
              environmentId,
              input: { projectId, ...(host === undefined ? {} : { host }), repository, number },
            }),
          ),
        ),
    }),
    submitReview: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:submit-review",
      tag: WS_METHODS.pullRequestsSubmitReview,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSubmitReview, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    replyToThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:reply-to-thread",
      tag: WS_METHODS.pullRequestsReplyToThread,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsReplyToThread, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    /**
     * Its own query rather than part of the detail: the people who may be asked are only wanted
     * once somebody opens the reviewer menu, so this atom is read then and not before. Kept fresh
     * for a minute, because who has access to a repository changes far more slowly than the
     * change request it is being read for.
     */
    reviewerCandidates,
    requestReviewers: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:request-reviewers",
      tag: WS_METHODS.pullRequestsRequestReviewers,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsRequestReviewers, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: (target, registry) =>
        Effect.sync(() => {
          const { reviewers, requested } = target.input;
          const candidatesAtom = reviewerCandidates(target);
          const candidates = Option.getOrNull(AsyncResult.value(registry.get(candidatesAtom)));
          const selected =
            candidates?.candidates.filter((candidate) =>
              reviewers.some(
                (reviewer) => reviewer.id === candidate.id && reviewer.kind === candidate.kind,
              ),
            ) ?? [];
          const missingIdentities = selected.length < reviewers.length;
          updateCached(registry, candidatesAtom, (value) => ({
            ...value,
            candidates: value.candidates.map((candidate) =>
              selected.includes(candidate) ? { ...candidate, isRequested: requested } : candidate,
            ),
          }));
          const selectedLogins = new Set(
            selected.map((candidate) => candidate.login.toLowerCase()),
          );
          const updateReviewers = (
            actors: ReadonlyArray<PullRequestActor>,
            keep = (_actor: PullRequestActor) => false,
          ) =>
            requested
              ? [
                  ...actors,
                  ...selected
                    .filter(
                      (candidate) =>
                        !actors.some(
                          (actor) => actor.login.toLowerCase() === candidate.login.toLowerCase(),
                        ),
                    )
                    .map(({ login, name, avatarUrl }) => ({ login, name, avatarUrl })),
                ]
              : actors.filter(
                  (actor) => !selectedLogins.has(actor.login.toLowerCase()) || keep(actor),
                );
          updateCached(
            registry,
            detail(target),
            (value) => ({
              ...value,
              reviewers: updateReviewers(value.reviewers),
            }),
            missingIdentities,
          );
          updateCached(
            registry,
            activity(target),
            (value) => ({
              ...value,
              reviewers:
                value.reviewers === undefined
                  ? undefined
                  : updateReviewers(value.reviewers, (actor) =>
                      value.comments.some(
                        (comment) =>
                          (comment.kind === "review" || comment.kind === "review-comment") &&
                          comment.author?.login.toLowerCase() === actor.login.toLowerCase(),
                      ),
                    ),
            }),
            missingIdentities,
          );
        }),
    }),
    /** Read when the label menu opens, and kept for a minute, like the reviewer candidates. */
    labelCandidates,
    setLabels: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-labels",
      tag: WS_METHODS.pullRequestsSetLabels,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetLabels, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: (target, registry) =>
        Effect.sync(() => {
          const { labels, applied } = target.input;
          const candidatesAtom = labelCandidates(target);
          const candidates = Option.getOrNull(AsyncResult.value(registry.get(candidatesAtom)));
          const names = new Set(labels);
          updateCached(registry, candidatesAtom, (value) => ({
            ...value,
            candidates: value.candidates.map((candidate) =>
              names.has(candidate.name) ? { ...candidate, isApplied: applied } : candidate,
            ),
          }));
          updateCached(registry, detail(target), (value) => ({
            ...value,
            labels: applied
              ? [
                  ...value.labels,
                  ...labels
                    .filter((name) => !value.labels.some((label) => label.name === name))
                    .map((name) => ({
                      name,
                      color:
                        candidates?.candidates.find((candidate) => candidate.name === name)
                          ?.color ?? null,
                    })),
                ]
              : value.labels.filter((label) => !names.has(label.name)),
          }));
        }),
      // The host may have applied part of a change it then rejected.
      onSettled: (target, registry, exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit)) registry.refresh(labelCandidates(target));
        }),
    }),
    setThreadResolution: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-thread-resolution",
      tag: WS_METHODS.pullRequestsSetThreadResolution,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetThreadResolution, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    setReaction: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:set-reaction",
      tag: WS_METHODS.pullRequestsSetReaction,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsSetReaction, input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    /**
     * Explicit refresh: forget the server's cached answers, then re-run the reads. A separate
     * request rather than a flag on a read, so only a person's refresh spends host requests
     * while every silent re-read shares the cache.
     */
    invalidate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pull-requests:invalidate",
      tag: WS_METHODS.pullRequestsInvalidate,
      execute: (input) => routedRequest(WS_METHODS.pullRequestsInvalidate, input),
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          if (input.reference !== undefined) {
            registry.refresh(preview({ environmentId, input: input.reference }));
          }
        }),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
