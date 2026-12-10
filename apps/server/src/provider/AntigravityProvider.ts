import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderDriverKind,
  type AntigravitySettings,
  type ProviderSetupError,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderSlashCommand,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import {
  ANTIGRAVITY_THINKING_OPTION_ID,
  antigravityEffortVariantOf,
  createModelCapabilities,
} from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import { acpProviderOptionDescriptors } from "./acp/AcpSessionConfig.ts";
import type { AcpSessionRuntimeStartResult } from "./acp/AcpSessionRuntime.ts";
import { antigravityThinkingConfig } from "./acp/AntigravityAcpSupport.ts";
import { makeManagedServerProvider } from "./makeManagedServerProvider.ts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "./providerMaintenance.ts";
import {
  buildServerProvider,
  isCommandMissingCause,
  type ServerProviderDraft,
} from "./providerSnapshot.ts";
import { resolveUsageLimitsAfterProbe } from "./providerUsageLimits.ts";
import type { ServerProviderShape } from "./ServerProvider.ts";

const EMPTY_MODEL_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAX_WORKSPACE_SNAPSHOTS = 32;
const HEALTH_CHECK_TIMEOUT = "90 seconds";
const SIGN_IN_MESSAGE = "Sign in with Google to use Antigravity.";
const AUTH_UNCHECKED_MESSAGE =
  "Antigravity is installed. Google account access is not checked yet.";
// Set while a finished quota read republishes, so that health check does not read again.
// Each read launches agy, which unpacks about 1 GB, so minute-long health checks read less often.
const USAGE_REFRESH_INTERVAL_MS = 5 * 60_000;
const PublishingUsage = Context.Reference<boolean>("t3/provider/AntigravityPublishingUsage", {
  defaultValue: () => false,
});

export class AntigravityProbeIncompatibility extends Data.TaggedError(
  "AntigravityProbeIncompatibility",
)<{
  readonly version: string;
  readonly detail: string;
}> {}

type SessionSetupResult = Pick<
  AcpSessionRuntimeStartResult["sessionSetupResult"],
  "configOptions" | "models"
>;

type RawThinkingConfig = NonNullable<ReturnType<typeof antigravityThinkingConfig>>;
/** Live and resumed observations omit `currentValue` until an authoritative default is known. */
type ThinkingConfig = Omit<RawThinkingConfig, "currentValue"> & {
  readonly currentValue?: string | undefined;
};

/** Thinking options each model reported when selected; `null` means it has none. */
export type AntigravityThinkingLevels = ReadonlyMap<string, ThinkingConfig | null>;

function thinkingCapabilities(config: ThinkingConfig | null | undefined) {
  const descriptor = config
    ? acpProviderOptionDescriptors({
        configOptions: [{ ...config, currentValue: config.currentValue ?? "" }],
        modeState: undefined,
      })[0]
    : undefined;
  if (descriptor?.type !== "select") return EMPTY_MODEL_CAPABILITIES;
  const thinkingDescriptor = { ...descriptor, id: ANTIGRAVITY_THINKING_OPTION_ID };
  if (config?.currentValue === undefined) {
    const { currentValue: _placeholder, ...withoutDefault } = thinkingDescriptor;
    return createModelCapabilities({ optionDescriptors: [withoutDefault] });
  }
  return createModelCapabilities({ optionDescriptors: [thinkingDescriptor] });
}

function selectOptionValues(config: ThinkingConfig): ReadonlyArray<string> {
  return config.options.flatMap((entry) =>
    "value" in entry ? [entry.value] : entry.options.map((option) => option.value),
  );
}

function mergeLiveThinkingConfig(
  existing: ThinkingConfig | null | undefined,
  next: RawThinkingConfig | null,
): ThinkingConfig | null {
  if (next === null) return null;
  if (existing?.currentValue !== undefined) {
    return selectOptionValues(next).includes(existing.currentValue)
      ? { ...next, currentValue: existing.currentValue }
      : next;
  }
  // A live session's value is the thread's choice, not the model's default.
  const { currentValue: _selected, ...withoutDefault } = next;
  return withoutDefault;
}

function sessionModelSlug(setup: SessionSetupResult): string | undefined {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  return config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
}

/** Remove a runtime 1.3 effort suffix from the user-facing family name. */
function antigravityModelFamilyName(name: string, effort: string): string {
  const trimmed = name.trim();
  const suffix = trimmed.match(/\s+\(([^()]+)\)$/);
  const effortSuffix = suffix?.[1]?.trim().toLowerCase().replaceAll(" ", "-");
  return suffix?.index !== undefined && effortSuffix === effort
    ? trimmed.slice(0, suffix.index).trim()
    : trimmed;
}

function antigravityEffortLabel(name: string, effort: string): string {
  const suffix = name.trim().match(/\(([^()]+)\)$/);
  if (suffix?.[1]?.trim().toLowerCase().replaceAll(" ", "-") === effort) {
    return suffix[1].trim();
  }
  if (effort === "xhigh") return "XHigh";
  if (effort === "extra-low") return "Extra Low";
  return `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

/** Runtime 1.3 encoded thinking levels in the model ID; expose one row per family. */
export function buildAntigravityModelsFromSession(
  setup: SessionSetupResult,
  thinkingLevels: AntigravityThinkingLevels = new Map(),
  options?: {
    readonly defaultModel?: string | undefined;
    readonly authoritative?: boolean;
  },
): ReadonlyArray<ServerProviderModel> {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  const currentValue =
    config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
  const entries =
    config?.type === "select"
      ? config.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options))
      : config === undefined
        ? (setup.models?.availableModels.map((model) => ({
            value: model.modelId,
            name: model.name,
          })) ?? [])
        : [];
  const authoritative = options?.authoritative ?? true;
  const groups: Array<{
    readonly slug: string;
    readonly name: string;
    readonly entries: Array<(typeof entries)[number]>;
  }> = [];
  const groupsBySlug = new Map<string, (typeof groups)[number]>();
  const seenEntries = new Set<string>();
  for (const entry of entries) {
    if (!entry.value.trim() || seenEntries.has(entry.value)) continue;
    seenEntries.add(entry.value);
    const variant = antigravityEffortVariantOf(entry.value);
    const slug = variant?.family ?? entry.value;
    let group = groupsBySlug.get(slug);
    if (!group) {
      const baseName = entry.name.trim() ? entry.name : entry.value;
      group = {
        slug,
        name: variant ? antigravityModelFamilyName(baseName, variant.effort) : baseName,
        entries: [],
      };
      groupsBySlug.set(slug, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }

  const requestedDefault = options?.defaultModel;
  const defaultCandidate =
    requestedDefault === undefined
      ? authoritative
        ? currentValue
        : undefined
      : entries.some((entry) => entry.value === requestedDefault) ||
          groupsBySlug.has(requestedDefault)
        ? requestedDefault
        : currentValue;
  const defaultFamily = defaultCandidate
    ? (antigravityEffortVariantOf(defaultCandidate)?.family ?? defaultCandidate)
    : undefined;
  const defaultEffort = defaultCandidate
    ? antigravityEffortVariantOf(defaultCandidate)?.effort
    : undefined;
  const currentThinking = antigravityThinkingConfig(setup.configOptions);
  const names = new Set<string>();

  return groups.map((group): ServerProviderModel => {
    const variants = group.entries.flatMap((entry) => {
      const variant = antigravityEffortVariantOf(entry.value);
      return variant ? [{ entry, effort: variant.effort }] : [];
    });
    const currentModelFamily = currentValue
      ? (antigravityEffortVariantOf(currentValue)?.family ?? currentValue)
      : undefined;
    const observed =
      authoritative && group.slug === currentModelFamily
        ? (currentThinking ?? null)
        : thinkingLevels.get(group.slug);
    const learnedConfigs = [
      ...(observed ? [observed] : []),
      ...group.entries.flatMap((entry) => {
        const learned = thinkingLevels.get(entry.value);
        return learned ? [learned] : [];
      }),
    ];
    const seenEfforts = new Set<string>();
    const choices: Array<{ id: string; label: string }> = [];
    for (const config of learnedConfigs) {
      for (const option of config.options) {
        const options = "value" in option ? [option] : option.options;
        for (const choice of options) {
          if (seenEfforts.has(choice.value)) continue;
          seenEfforts.add(choice.value);
          choices.push({ id: choice.value, label: choice.name });
        }
      }
    }
    for (const { entry, effort } of variants) {
      if (seenEfforts.has(effort)) continue;
      seenEfforts.add(effort);
      choices.push({ id: effort, label: antigravityEffortLabel(entry.name, effort) });
    }
    const selectedEffort =
      defaultFamily === group.slug && defaultEffort && seenEfforts.has(defaultEffort)
        ? defaultEffort
        : choices[0]?.id;
    const effortCapabilities =
      variants.length > 0
        ? createModelCapabilities({
            optionDescriptors: [
              {
                id: ANTIGRAVITY_THINKING_OPTION_ID,
                label: "Thinking Level",
                type: "select",
                ...(selectedEffort ? { currentValue: selectedEffort } : {}),
                options: choices,
              },
            ],
          })
        : undefined;
    const baseName = group.name.trim() ? group.name : group.slug;
    const name = names.has(baseName) ? `${baseName} (${group.slug})` : baseName;
    names.add(baseName);
    return {
      slug: group.slug,
      name,
      isCustom: false,
      ...(group.slug === defaultFamily
        ? { isDefault: true, aliases: [ANTIGRAVITY_DEFAULT_MODEL] }
        : {}),
      capabilities: effortCapabilities ?? thinkingCapabilities(observed),
    };
  });
}

function nativeCommands(
  commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const seen = new Set<string>();
  return commands.flatMap((command): ServerProviderSlashCommand[] => {
    if (!command.name.trim() || seen.has(command.name)) return [];
    seen.add(command.name);
    const description = command.description.trim();
    const hint = command.input?.hint.trim();
    return [
      {
        name: command.name,
        ...(description ? { description } : {}),
        ...(hint ? { input: { hint } } : {}),
      },
    ];
  });
}

function isMissingInstallation(
  error: EffectAcpErrors.AcpError | ProviderSetupError | AntigravityProbeIncompatibility,
): boolean {
  if (error._tag === "AntigravityProbeIncompatibility") {
    return false;
  }
  if (error._tag === "AcpSpawnError") {
    return (
      isCommandMissingCause(error.cause) ||
      (Predicate.isObject(error.cause) && error.cause.code === "ENOENT")
    );
  }
  return (
    error._tag === "ProviderSetupError" &&
    error.operation === "resolve" &&
    /not installed|missing|incomplete|does not publish/i.test(error.detail)
  );
}

interface AntigravityProviderState {
  readonly draft: ServerProviderDraft;
  readonly authRevision: number;
}

interface AntigravityProviderOptions {
  readonly stampIdentity: (snapshot: ServerProviderDraft) => Effect.Effect<ServerProvider>;
  readonly probe: Effect.Effect<
    EffectAcpSchema.InitializeResponse,
    EffectAcpErrors.AcpError | ProviderSetupError | AntigravityProbeIncompatibility
  >;
  readonly supportsTextGeneration: Effect.Effect<boolean>;
  readonly probeUsage?: Effect.Effect<ServerProviderUsageLimits>;
  /** Whether `probeUsage` is allowed to read the instance's sign-in. Defaults to allowed in KM. */
  readonly usageAccess?: Effect.Effect<boolean>;
  readonly clearUsage?: Effect.Effect<void>;
  readonly maintenanceCapabilities?: ProviderMaintenanceCapabilities;
  readonly resolveMaintenance?: Effect.Effect<ProviderMaintenanceCapabilities>;
  /** Republishes the snapshot when something `stampIdentity` reads besides the draft changes. */
  readonly snapshotInputChanges?: Stream.Stream<unknown>;
  readonly canInstall?: boolean;
  /** Auth type and label published once a session authenticates. */
  readonly auth?: { readonly type: string; readonly label: string };
}

/** Health uses initialize only. Session callbacks supply account-specific metadata. */
export const makeAntigravityProvider = Effect.fn("makeAntigravityProvider")(function* (
  settings: AntigravitySettings,
  options: AntigravityProviderOptions,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const initialDraft = {
    ...buildServerProvider({
      presentation: { displayName: "Antigravity", showInteractionModeToggle: false },
      enabled: settings.enabled,
      checkedAt,
      models: [],
      probe: {
        installed: false,
        version: null,
        status: "warning",
        // The configured method rides along so the registry can tell a saved
        // account for this method from one left by a previous configuration.
        auth: { status: "unknown", ...(options.auth ? { type: options.auth.type } : {}) },
        message: settings.enabled
          ? "Checking Antigravity availability."
          : "Antigravity is disabled in KM Code settings.",
      },
    }),
    setup: { canAuthenticate: true, canInstall: options.canInstall ?? true },
    supportsConversationRollback: false,
    supportsTextGeneration: false,
    workspaceSnapshots: [],
  } satisfies ServerProviderDraft;
  const metadata = yield* SubscriptionRef.make<AntigravityProviderState>({
    draft: initialDraft,
    authRevision: 0,
  });
  // Skills the driver discovered on disk per workspace. Session callbacks
  // rewrite the workspace entry with native commands and must keep these, or
  // the registry drops the suggestions and never re-reads the workspace.
  const discoveredSkills = new Map<string, ServerProvider["skills"]>();
  const thinkingLevels = new Map<string, ThinkingConfig | null>();
  let defaultModelSlug: string | undefined;
  const observeThinkingLevels = (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
    authoritative: boolean,
  ) => {
    const model = configOptions?.find(
      (option) => option.id === "model" || option.category === "model",
    );
    if (model?.type !== "select" || !model.currentValue) return;
    const next = antigravityThinkingConfig(configOptions) ?? null;
    if (authoritative) {
      thinkingLevels.set(model.currentValue, next);
      return;
    }
    thinkingLevels.set(
      model.currentValue,
      mergeLiveThinkingConfig(thinkingLevels.get(model.currentValue), next),
    );
  };
  const getSnapshot = SubscriptionRef.get(metadata).pipe(
    Effect.flatMap((state) => options.stampIdentity(state.draft)),
  );

  // The quota read can take 30 seconds, so it never blocks readiness or a session start.
  // One read runs at a time; sign-in, sign-out and revoked access interrupt it, so no stale read lands.
  const usageRead = yield* FiberHandle.make();
  const republish = yield* Deferred.make<Effect.Effect<ServerProvider>>();
  const scope = yield* Effect.scope;
  const usesCredentials =
    options.auth?.type === "gemini-api-key" || options.auth?.type === "agent-platform";
  const usageAccess = usesCredentials
    ? Effect.succeed(true)
    : (options.usageAccess ?? Effect.succeed(true));
  let lastUsageReadAt: number | undefined;
  const resetUsage = Effect.gen(function* () {
    lastUsageReadAt = undefined;
    yield* FiberHandle.clear(usageRead);
    if (options.clearUsage) yield* options.clearUsage;
  });
  const denyUsage = Effect.gen(function* () {
    yield* resetUsage;
    const changed = yield* SubscriptionRef.modify(metadata, (state) => {
      if (state.draft.usageLimits === undefined) return [false, state] as const;
      const { usageLimits: _previous, ...draft } = state.draft;
      return [true, { ...state, draft }] as const;
    });
    if (changed) {
      yield* Deferred.await(republish).pipe(
        Effect.flatten,
        Effect.provideService(PublishingUsage, true),
        Effect.ignoreCause({ log: true }),
        Effect.forkIn(scope),
      );
    }
  });
  const refreshUsage = Effect.fn("AntigravityProvider.refreshUsage")(function* (throttled = false) {
    if (!options.probeUsage || (yield* PublishingUsage)) return;
    if (!(yield* usageAccess)) return yield* denyUsage;
    const now = yield* Clock.currentTimeMillis;
    if (
      throttled &&
      lastUsageReadAt !== undefined &&
      now - lastUsageReadAt < USAGE_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    lastUsageReadAt = now;
    const probeUsage = options.probeUsage;
    yield* FiberHandle.run(
      usageRead,
      usageAccess.pipe(
        Effect.flatMap((allowed) => (allowed ? probeUsage : Effect.succeed(undefined))),
        Effect.flatMap((probed) =>
          probed === undefined
            ? denyUsage
            : usageAccess.pipe(
                Effect.flatMap((stillAllowed) =>
                  stillAllowed
                    ? SubscriptionRef.update(metadata, (state) => ({
                        ...state,
                        draft: {
                          ...state.draft,
                          usageLimits: resolveUsageLimitsAfterProbe({
                            published: state.draft.usageLimits,
                            probed,
                          }),
                        },
                      })).pipe(
                        // Enrichment cannot change published limits; a health check publishes them.
                        Effect.andThen(
                          Deferred.await(republish).pipe(
                            Effect.flatten,
                            Effect.provideService(PublishingUsage, true),
                            Effect.ignoreCause({ log: true }),
                            Effect.forkIn(scope),
                          ),
                        ),
                      )
                    : denyUsage,
                ),
              ),
        ),
      ),
      // Store the fiber before it runs, so a sign-out during the read can interrupt it.
      { onlyIfMissing: true, startImmediately: false },
    );
  });

  const checkProvider = Effect.fn("checkAntigravityProvider")(function* () {
    if (!settings.enabled) return yield* getSnapshot;
    const before = yield* SubscriptionRef.get(metadata);
    const result = yield* options.probe.pipe(
      Effect.timeoutOption(HEALTH_CHECK_TIMEOUT),
      Effect.result,
    );
    const initialized =
      Result.isSuccess(result) && Option.isSome(result.success) ? result.success.value : undefined;
    const failure = Result.isFailure(result) ? result.failure : undefined;
    const missingInstallation = failure !== undefined && isMissingInstallation(failure);
    const errorMessage =
      initialized !== undefined
        ? undefined
        : failure?._tag === "AntigravityProbeIncompatibility"
          ? failure.detail
          : failure?._tag === "ProviderSetupError"
            ? failure.detail.trim() || "Antigravity could not complete its local health check."
            : missingInstallation
              ? "Antigravity is not installed or its executable could not be found."
              : failure
                ? "Antigravity could not complete its local health check."
                : `Antigravity did not respond to its local health check within ${HEALTH_CHECK_TIMEOUT}.`;
    const supportsTextGeneration =
      initialized !== undefined ? yield* options.supportsTextGeneration : false;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const next = yield* SubscriptionRef.updateAndGet(metadata, (state) => {
      if (state.authRevision !== before.authRevision) return state;
      const { message: _previousMessage, usageLimits: previousUsageLimits, ...draft } = state.draft;
      const authenticated = draft.auth.status === "authenticated";
      const message =
        errorMessage ??
        (authenticated
          ? undefined
          : draft.auth.status === "unauthenticated"
            ? SIGN_IN_MESSAGE
            : AUTH_UNCHECKED_MESSAGE);
      const probedVersion =
        failure?._tag === "AntigravityProbeIncompatibility"
          ? failure.version
          : initialized?.agentInfo?.version || draft.version;
      return {
        ...state,
        draft: {
          ...draft,
          installed: !missingInstallation,
          version: probedVersion,
          status: errorMessage ? "error" : authenticated ? "ready" : "warning",
          checkedAt: updatedAt,
          ...(missingInstallation || previousUsageLimits === undefined
            ? {}
            : { usageLimits: previousUsageLimits }),
          ...(missingInstallation
            ? {
                models: [],
                slashCommands: [],
                skills: [],
                workspaceSnapshots: [],
                supportsTextGeneration: false,
              }
            : {}),
          ...(initialized !== undefined
            ? {
                supportsTextGeneration:
                  supportsTextGeneration && draft.auth.status !== "unauthenticated",
              }
            : {}),
          ...(message ? { message } : {}),
        },
      } satisfies AntigravityProviderState;
    });
    if (initialized !== undefined) yield* refreshUsage(true);
    return yield* options.stampIdentity(next.draft);
  });

  const resolveMaintenance =
    options.resolveMaintenance ??
    Effect.succeed(
      options.maintenanceCapabilities ??
        makeManualOnlyProviderMaintenanceCapabilities({
          provider: ProviderDriverKind.make("antigravity"),
          packageName: null,
        }),
    );
  const managed = yield* makeManagedServerProvider({
    resolveMaintenance: () => resolveMaintenance,
    getSettings: Effect.succeed(settings),
    streamSettings: Stream.empty,
    haveSettingsChanged: () => false,
    initialSnapshot: () => getSnapshot,
    checkProvider: checkProvider(),
    enrichSnapshot: ({ publishSnapshot }) =>
      Stream.merge(
        SubscriptionRef.changes(metadata),
        Stream.mapEffect(options.snapshotInputChanges ?? Stream.empty, () =>
          SubscriptionRef.get(metadata),
        ),
      ).pipe(
        Stream.runForEach((state) =>
          options.stampIdentity(state.draft).pipe(Effect.flatMap(publishSnapshot)),
        ),
      ),
  });
  yield* Deferred.succeed(republish, managed.refresh);

  const onSessionStarted = Effect.fn("AntigravityProvider.onSessionStarted")(function* (
    started: AcpSessionRuntimeStartResult,
    cwd?: string,
    session?: { readonly resumed?: boolean },
  ) {
    const authoritative = session?.resumed !== true;
    if (authoritative) {
      const modelSlug = sessionModelSlug(started.sessionSetupResult);
      if (modelSlug) defaultModelSlug = modelSlug;
    }
    observeThinkingLevels(started.sessionSetupResult.configOptions, authoritative);
    const before = yield* SubscriptionRef.get(metadata);
    const supportsTextGeneration = yield* options.supportsTextGeneration;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* SubscriptionRef.update(metadata, (state) => {
      if (
        state.authRevision !== before.authRevision &&
        state.draft.auth.status === "unauthenticated"
      ) {
        return state;
      }
      const { message: _previousMessage, ...draft } = state.draft;
      const workspaces = draft.workspaceSnapshots ?? [];
      const workspace = cwd ? workspaces.find((entry) => entry.cwd === cwd) : undefined;
      return {
        authRevision: state.authRevision + 1,
        draft: {
          ...draft,
          installed: true,
          status: settings.enabled ? "ready" : "disabled",
          version: started.initializeResult.agentInfo?.version || draft.version,
          auth: {
            status: "authenticated",
            type: options.auth?.type ?? "oauth-personal",
            label: options.auth?.label ?? "Google account",
          },
          checkedAt: updatedAt,
          models: buildAntigravityModelsFromSession(started.sessionSetupResult, thinkingLevels, {
            defaultModel: defaultModelSlug,
            authoritative,
          }),
          supportsTextGeneration,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...workspaces.filter((entry) => entry.cwd !== cwd),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands: workspace?.slashCommands ?? draft.slashCommands,
                    skills: workspace?.skills ?? discoveredSkills.get(cwd) ?? [],
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      } satisfies AntigravityProviderState;
    });
    if (!before.draft.usageLimits || before.draft.usageLimits.unavailable) yield* refreshUsage();
  });

  const onConfigOptionsUpdated = Effect.fn("AntigravityProvider.onConfigOptionsUpdated")(function* (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
    update?: { readonly fromCatalogProbe?: boolean },
  ) {
    // Only catalog probes report a model's default level; live sessions carry per-thread overrides.
    const authoritative = update?.fromCatalogProbe === true;
    observeThinkingLevels(configOptions, authoritative);
    const models = buildAntigravityModelsFromSession({ configOptions }, thinkingLevels, {
      defaultModel: defaultModelSlug,
      authoritative,
    });
    yield* SubscriptionRef.updateSome(metadata, (state) => {
      if (state.draft.auth.status !== "authenticated" || Equal.equals(state.draft.models, models)) {
        return Option.none();
      }
      return Option.some({ ...state, draft: { ...state.draft, models } });
    });
  });

  const onAvailableCommands = Effect.fn("AntigravityProvider.onAvailableCommands")(function* (
    commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
    cwd?: string,
  ) {
    const slashCommands = nativeCommands(commands);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* SubscriptionRef.update(metadata, (state) => {
      if (state.draft.auth.status === "unauthenticated") return state;
      return {
        ...state,
        draft: {
          ...state.draft,
          slashCommands,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...(state.draft.workspaceSnapshots ?? []).filter((entry) => entry.cwd !== cwd),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands,
                    skills:
                      state.draft.workspaceSnapshots?.find((entry) => entry.cwd === cwd)?.skills ??
                      discoveredSkills.get(cwd) ??
                      [],
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      };
    });
  });

  const clearAccountMetadata = Effect.fn("AntigravityProvider.clearAccountMetadata")(function* () {
    yield* resetUsage;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* SubscriptionRef.update(metadata, (state) => {
      const { usageLimits: _previousUsageLimits, ...draft } = state.draft;
      return {
        authRevision: state.authRevision + 1,
        draft: {
          ...draft,
          auth: { status: "unauthenticated" },
          status: settings.enabled ? "warning" : "disabled",
          message: SIGN_IN_MESSAGE,
          checkedAt: updatedAt,
          models: [],
          slashCommands: [],
          skills: [],
          workspaceSnapshots: [],
          supportsTextGeneration: false,
        },
      } satisfies AntigravityProviderState;
    });
    // Enrichment keeps published limits, so only a health check removes the old account's.
    yield* Deferred.await(republish).pipe(
      Effect.flatten,
      Effect.provideService(PublishingUsage, true),
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(scope),
    );
    discoveredSkills.clear();
    thinkingLevels.clear();
    defaultModelSlug = undefined;
  });

  const snapshotForCwd = Effect.fn("AntigravityProvider.snapshotForCwd")(function* (
    cwd: string,
    skills?: ServerProvider["skills"],
  ) {
    if (skills) {
      discoveredSkills.set(cwd, skills);
      // A rescan replaces the stored entry's skills. Session callbacks and
      // health checks republish that entry, so it must not keep old ones.
      yield* SubscriptionRef.update(metadata, (state) =>
        state.draft.workspaceSnapshots?.some((entry) => entry.cwd === cwd)
          ? {
              ...state,
              draft: {
                ...state.draft,
                workspaceSnapshots: state.draft.workspaceSnapshots.map((entry) =>
                  entry.cwd === cwd ? { ...entry, skills } : entry,
                ),
              },
            }
          : state,
      );
    }
    const snapshot = yield* getSnapshot;
    const workspace = snapshot.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
    const resolvedSkills = skills ?? workspace?.skills ?? discoveredSkills.get(cwd) ?? [];
    return workspace
      ? { ...snapshot, slashCommands: workspace.slashCommands, skills: resolvedSkills }
      : { ...snapshot, skills: resolvedSkills };
  });

  return {
    snapshot: {
      ...managed,
      getSnapshot,
      // A revoked grant clears limits without a health check, which can hang. Each read launches
      // agy, so only a user's refresh skips the interval, and it joins a read already running.
      refreshUsage: ({ fresh = false } = {}) =>
        usageAccess.pipe(
          Effect.flatMap((allowed) => {
            if (!allowed && options.probeUsage && settings.enabled) return denyUsage;
            if (!options.probeUsage || !settings.enabled) return Effect.void;
            if (fresh) {
              lastUsageReadAt = undefined;
              return refreshUsage(false);
            }
            return managed.refreshUsage?.() ?? Effect.void;
          }),
        ),
    } satisfies ServerProviderShape,
    onSessionStarted,
    onConfigOptionsUpdated,
    onAvailableCommands,
    // The new sign-in may be another account. Clear and republish its limits so a failed read
    // cannot fall back to them; the session start then reads the new account's limits.
    onSignedIn: resetUsage.pipe(
      Effect.andThen(
        SubscriptionRef.update(metadata, (state) => {
          const { usageLimits: _previousAccount, ...draft } = state.draft;
          return { ...state, draft };
        }),
      ),
      Effect.andThen(
        Deferred.await(republish).pipe(
          Effect.flatten,
          Effect.provideService(PublishingUsage, true),
        ),
      ),
      Effect.asVoid,
    ),
    onSignedOut: clearAccountMetadata(),
    onAuthRequired: clearAccountMetadata(),
    snapshotForCwd,
  };
});
