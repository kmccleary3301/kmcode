import { withAgentDeviceEnvironment } from "../../mcp/McpProviderSession.ts";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  AntigravitySettings,
  ProviderDriverKind,
  type ProviderInstallState,
  ProviderSetupError,
  type ServerProvider,
} from "@t3tools/contracts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { ANTIGRAVITY_THINKING_OPTION_ID, antigravityEffortVariantOf } from "@t3tools/shared/model";
import {
  NodeRuntimeUnavailableError,
  nodeRuntimeUnavailableMessage,
  resolveNodeExecutable,
  resolveSelfInvocation,
} from "@t3tools/shared/nodeRuntime";
import * as Crypto from "effect/Crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { AcpError } from "effect-acp/errors";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  isAntigravityTextGenerationAvailable,
  makeAntigravityTextGeneration,
} from "../../textGeneration/AntigravityTextGeneration.ts";
import { makeAntigravityAuth, type AntigravityAuth } from "../AntigravityAuth.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import {
  antigravityAuthConfigIssue,
  antigravityAuthLabel,
  antigravityAuthUsesBrowser,
  buildAntigravityAcpSpawnInput,
  isAntigravitySignInRequiredError,
  prepareAntigravityProfile,
  resolveAntigravityInstanceDirectories,
  type AntigravityAuthConfig,
} from "../antigravityAuthSupport.ts";
import {
  antigravityModelOptions,
  antigravityServesT3Code,
  legacyAntigravityFamily,
  makeAntigravityAcpRuntime,
  readAntigravityProfileMcpNames,
  type AntigravityAcpRuntimeInput,
} from "../acp/AntigravityAcpSupport.ts";
import { removeOrphanedAntigravityCheckpoints } from "../acp/AntigravityCheckpointRepair.ts";
import { watchAntigravityPromptOutcome } from "../acp/AntigravityTurnOutcome.ts";
import type { AcpSessionRuntime, AcpSessionRuntimeStartResult } from "../acp/AcpSessionRuntime.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import {
  removeAntigravityRuntimeTempDirs,
  removeAntigravitySessionFiles,
  repairAllAntigravityConversationDbs,
  repairAntigravitySessionDb,
  trackLiveAntigravitySession,
} from "../acp/AntigravitySessionFiles.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import * as ProviderContinuationRequests from "../../orchestration-v2/ProviderContinuationRequests.ts";
import {
  makeAntigravityAdapterV2,
  type AntigravityAdapterV2RuntimeInput,
} from "../../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import { makeAcpNativeLoggerFactory } from "../acp/AcpNativeLogging.ts";
import { ProviderDriverError } from "../Errors.ts";
import {
  AntigravityProbeIncompatibility,
  makeAntigravityProvider,
} from "../AntigravityProvider.ts";
import { makeAntigravityUsageProbe } from "../antigravityUsageLimits.ts";
import { isLauncherExecutable } from "../localBinaryProbe.ts";
import * as ProviderEventLoggers from "../ProviderEventLoggers.ts";
import * as ModelManifest from "../ModelManifest.ts";
import { resolveProviderCompatibility } from "../providerCompatibility.ts";
import {
  createProviderVersionAdvisory,
  homebrewOwnershipFromCommandPath,
  isNixStoreCommandPath,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  normalizeCommandPath,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceManagedAction,
} from "../providerMaintenance.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import { withInstanceIdentity } from "./instanceIdentity.ts";
import { discoverAntigravitySkills, resolveAntigravityUserHome } from "./AntigravitySkills.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const decodeSettings = Schema.decodeSync(AntigravitySettings);
const isNodeRuntimeUnavailableError = Schema.is(NodeRuntimeUnavailableError);

const INSTALLING_PHASES: ReadonlySet<ProviderInstallState["phase"]> = new Set([
  "downloading",
  "extracting",
  "verifying",
]);

const manualAntigravityMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER,
  packageName: null,
});

// The runner extends the host env, so the key must be present as undefined to be removed.
function antigravityPathUpdateEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: undefined };
  for (const key of [...Object.keys(env), ...Object.keys(process.env)]) {
    if (key.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE") next[key] = undefined;
  }
  return next;
}

function antigravityPathMaintenanceCapabilities(input: {
  readonly executablePath: string;
  readonly latestVersion: string | null;
  readonly lookupLatestVersion: Effect.Effect<string | null>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}): ProviderMaintenanceCapabilities {
  return {
    ...makeProviderMaintenanceCapabilities({
      provider: DRIVER,
      packageName: null,
      updateExecutable: input.executablePath,
      updateArgs: ["update"],
      updateLockKey: `${DRIVER}-path:${normalizeCommandPath(input.executablePath)}`,
      updateCommand: "agy update",
      platform: input.platform,
      env: antigravityPathUpdateEnv(input.env),
      latestVersion: input.latestVersion,
      lookupLatestVersion: input.lookupLatestVersion,
    }),
    latestVersionCacheKey: `${DRIVER}-cli-manifest`,
    requireVerifiedLatestVersion: true,
  };
}

function isAntigravityOfficialStandalonePath(input: {
  readonly realCommandPath: string;
  readonly platform: NodeJS.Platform;
  readonly userHome: string;
  readonly realUserHome: string;
  readonly localAppData: string | null;
  readonly realLocalAppData: string | null;
  readonly path: Pick<Path.Path, "join">;
}): boolean {
  if (input.platform === "win32") {
    const normalizedReal = normalizeCommandPath(input.realCommandPath);
    const roots = [
      input.localAppData,
      input.realLocalAppData,
      ...(input.localAppData === null
        ? [
            input.path.join(input.userHome, "AppData", "Local"),
            input.path.join(input.realUserHome, "AppData", "Local"),
          ]
        : []),
    ].filter((root): root is string => root !== null);
    return roots.some(
      (root) =>
        normalizedReal === normalizeCommandPath(input.path.join(root, "agy", "bin", "agy.exe")),
    );
  }
  return [
    input.path.join(input.userHome, ".local", "bin", "agy"),
    input.path.join(input.realUserHome, ".local", "bin", "agy"),
  ].some((candidate) => input.realCommandPath === candidate);
}

// Prove standalone ownership before offering `agy update`; leave package-managed, wrapped,
// read-only, or non-standard PATH installs manual-only.
const resolveAntigravityPathMaintenance = Effect.fn(
  "AntigravityDriver.resolveAntigravityPathMaintenance",
)(function* (input: {
  readonly executablePath: string;
  readonly latestVersion: string | null;
  readonly lookupLatestVersion: Effect.Effect<string | null>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly userHome: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): Effect.fn.Return<ProviderMaintenanceCapabilities> {
  const manual = (installPath?: string) =>
    makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER,
      packageName: null,
      ...(installPath ? { installPath } : {}),
    });
  const realCommandPath = yield* input.fileSystem
    .realPath(input.executablePath)
    .pipe(Effect.orElseSucceed(() => null));
  if (realCommandPath === null) {
    return manual(input.executablePath);
  }
  const commandPaths = [input.executablePath, realCommandPath];
  if (
    commandPaths.some(isNixStoreCommandPath) ||
    homebrewOwnershipFromCommandPath(realCommandPath) !== null
  ) {
    return manual(realCommandPath);
  }
  const launcher = yield* isLauncherExecutable({
    realExecutablePath: realCommandPath,
    platform: input.platform,
    fs: input.fileSystem,
    path: input.path,
  });
  if (launcher) {
    return manual(realCommandPath);
  }
  const realUserHome = yield* input.fileSystem
    .realPath(input.userHome)
    .pipe(Effect.orElseSucceed(() => input.userHome));
  const localAppData =
    input.platform === "win32"
      ? Object.entries(input.env)
          .findLast(([key]) => key.toUpperCase() === "LOCALAPPDATA")?.[1]
          ?.trim() || null
      : null;
  const realLocalAppData =
    localAppData === null
      ? null
      : yield* input.fileSystem
          .realPath(localAppData)
          .pipe(Effect.orElseSucceed(() => localAppData));
  if (
    !isAntigravityOfficialStandalonePath({
      realCommandPath,
      platform: input.platform,
      userHome: input.userHome,
      realUserHome,
      localAppData,
      realLocalAppData,
      path: input.path,
    })
  ) {
    return manual(realCommandPath);
  }
  const writable = yield* input.fileSystem.access(realCommandPath, { writable: true }).pipe(
    Effect.andThen(
      input.fileSystem.access(input.path.dirname(realCommandPath), { writable: true }),
    ),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!writable) {
    return manual(realCommandPath);
  }
  return antigravityPathMaintenanceCapabilities({
    executablePath: realCommandPath,
    latestVersion: input.latestVersion,
    lookupLatestVersion: input.lookupLatestVersion,
    env: input.env,
    platform: input.platform,
  });
});

interface AntigravityActiveObservation {
  readonly executable: AntigravityInstallation.AntigravityExecutable;
  readonly pathCompatible: boolean;
  readonly pathMaintenance: ProviderMaintenanceCapabilities | undefined;
}

/**
 * The managed runtime can only move to the release the installation offers, so any other
 * version is behind it, the same rule as the setup section's update button.
 */
function antigravityManagedMaintenanceCapabilities(
  state: ProviderInstallState | undefined,
  run: ProviderMaintenanceManagedAction["run"],
): ProviderMaintenanceCapabilities {
  if (state?.installedVersion == null) return manualAntigravityMaintenance;
  return {
    ...manualAntigravityMaintenance,
    latestVersion: state.version,
    compareVersions: (current, latest) => (current === latest ? 0 : -1),
    managedUpdate: { lockKey: `${DRIVER}-managed`, run },
  };
}

// Route advisories by whichever runtime KM Code resolves: standalone PATH `agy` updates via
// `agy update`, other PATH installs stay manual-only, and managed installs use the installer.
function withVersionAdvisory(input: {
  readonly snapshot: ServerProvider;
  readonly state: ProviderInstallState | undefined;
  readonly manifestLatestVersion: string | null;
  readonly activeObservation: AntigravityActiveObservation | undefined;
  readonly runManagedUpdate: ProviderMaintenanceManagedAction["run"];
}): ServerProvider {
  const { snapshot, state, manifestLatestVersion, activeObservation } = input;
  if (state === undefined) return snapshot;
  if (activeObservation?.executable.source === "path") {
    const currentVersion = activeObservation.executable.version ?? snapshot.version;
    if (!currentVersion || manifestLatestVersion === null) return snapshot;
    return {
      ...snapshot,
      versionAdvisory: createProviderVersionAdvisory({
        driver: DRIVER,
        currentVersion,
        latestVersion: manifestLatestVersion,
        checkedAt: snapshot.checkedAt,
        maintenanceCapabilities: activeObservation.pathMaintenance ?? manualAntigravityMaintenance,
      }),
    };
  }
  if (state.installedVersion == null || state.version === null) return snapshot;
  return {
    ...snapshot,
    versionAdvisory: createProviderVersionAdvisory({
      driver: DRIVER,
      currentVersion: state.installedVersion,
      latestVersion: state.version,
      checkedAt: snapshot.checkedAt,
      maintenanceCapabilities: antigravityManagedMaintenanceCapabilities(
        state,
        input.runManagedUpdate,
      ),
    }),
  };
}

export type AntigravityDriverEnv =
  | AntigravityInstallation.AntigravityInstallation
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | ModelManifest.ModelManifest
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService;

/** Each instance owns its Google profile. Executable releases are shared by the environment. */
export const AntigravityDriver: ProviderDriver<AntigravitySettings, AntigravityDriverEnv> = {
  driverKind: DRIVER,
  metadata: { displayName: "Antigravity", supportsMultipleInstances: true },
  configSchema: AntigravitySettings,
  defaultConfig: () => decodeSettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const serverSettingsChanges = yield* serverSettings.subscribeChanges;
      const selfInvocation = yield* resolveSelfInvocation();
      const driverScope = yield* Effect.scope;
      const installation = yield* AntigravityInstallation.AntigravityInstallation;
      const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const modelManifest = yield* ModelManifest.ModelManifest;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const settings = { ...config, enabled } satisfies AntigravitySettings;
      const auth: AntigravityAuthConfig = {
        authMethod: settings.authMethod,
        apiKey: settings.apiKey,
        gcpProject: settings.gcpProject,
        gcpLocation: settings.gcpLocation,
      };
      const authConfigIssue = antigravityAuthConfigIssue(auth);
      const processEnvironment = mergeProviderInstanceEnvironment(environment);
      const hostPlatform = yield* HostProcessPlatform;
      const userHome = resolveAntigravityUserHome(hostPlatform, processEnvironment);
      const directories = yield* resolveAntigravityInstanceDirectories(
        serverConfig.stateDir,
        instanceId,
      ).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: "Could not resolve the Antigravity profile directory.",
              cause,
            }),
        ),
      );
      const profileDirectory = directories.profile;
      // No process of this instance exists yet, so every runtime temp
      // directory it owns is an orphan from a killed server. Older builds
      // unpacked inside the profile.
      for (const directory of [
        directories.runtimeTemp,
        path.join(profileDirectory, "antigravity-acp", "tmp"),
      ]) {
        yield* removeAntigravityRuntimeTempDirs(directory).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        );
      }
      // Likewise, any in-flight step left persisted in a conversation database
      // belongs to a dead process and would cause future turns to hang forever.
      // Sweep before this instance has created an ACP runtime. Live KM runtimes
      // hold a lease so a second driver cannot rewrite a database they may own.
      yield* repairAllAntigravityConversationDbs({
        profileDirectory,
        instanceId,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        driverKind: DRIVER,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      // A custom executable path takes precedence over the managed runtime.
      const managedRuntimeState = installation.state.pipe(
        Effect.map((state) => (settings.binaryPath.trim() === "" ? state : undefined)),
      );
      const updateChecksEnabled = serverSettings.getSettings.pipe(
        Effect.map((current) => current.enableProviderUpdateChecks),
        Effect.orElseSucceed(() => true),
      );
      const updateManagedRuntime: ProviderMaintenanceManagedAction["run"] = Effect.fn(
        "AntigravityDriver.updateManagedRuntime",
      )(function* (onProgress) {
        const started = yield* installation.start;
        // Download progress repeats one state many times, so each phase reports once.
        const finished = yield* installation.changes.pipe(
          Stream.takeUntil(
            (state) =>
              state.operationId !== started.operationId || !INSTALLING_PHASES.has(state.phase),
          ),
          Stream.changesWith(
            (previous, next) => previous.phase === next.phase && previous.message === next.message,
          ),
          Stream.tap((state) =>
            state.message !== null && INSTALLING_PHASES.has(state.phase)
              ? onProgress(state.message)
              : Effect.void,
          ),
          Stream.runLast,
          Effect.map(Option.getOrElse(() => started)),
        );
        if (finished.phase !== "succeeded") {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "update",
            detail: finished.message ?? "Could not update the Antigravity runtime.",
          });
        }
      });
      let activeObservation: AntigravityActiveObservation | undefined;
      const resolveMaintenance = Effect.gen(function* () {
        const state = yield* managedRuntimeState;
        if (state === undefined) return manualAntigravityMaintenance;
        // Resolving can spawn PATH probes; a disabled instance must not launch `agy`.
        if (!settings.enabled) {
          return antigravityManagedMaintenanceCapabilities(state, updateManagedRuntime);
        }
        const resolved = yield* installation
          .resolve(settings.binaryPath, processEnvironment)
          .pipe(Effect.option);
        if (Option.isSome(resolved)) {
          if (resolved.value.source === "path") {
            return yield* resolveAntigravityPathMaintenance({
              executablePath: resolved.value.executablePath,
              // Defer to the live channel lookup so a withdrawn or unreachable manifest cannot
              // fall back to a stale cached version during one-click `agy update`.
              latestVersion: null,
              lookupLatestVersion: installation.fetchChannelVersion,
              env: processEnvironment,
              platform: hostPlatform,
              userHome,
              fileSystem,
              path,
            });
          }
          if (resolved.value.source === "managed") {
            return antigravityManagedMaintenanceCapabilities(state, updateManagedRuntime);
          }
          return manualAntigravityMaintenance;
        }
        return antigravityManagedMaintenanceCapabilities(state, updateManagedRuntime);
      });
      // Google can add account-available models ahead of the catalog. Only models explicitly
      // classified as legacy should fold into the legacy section.
      const classifyModels = (draft: ServerProviderDraft) =>
        Effect.all([
          modelManifest.current,
          managedRuntimeState,
          installation.latestVersion,
          updateChecksEnabled,
        ]).pipe(
          Effect.map(([manifest, state, manifestLatestVersion, checksEnabled]) => {
            const listed = draft.models.map((model) => model.slug);
            const snapshot = stampIdentity(
              // The manifest default may name a runtime 1.3 model ID, so match its family.
              ModelManifest.applyModelManifest(draft, manifest, DRIVER, {
                family: (slug) =>
                  antigravityEffortVariantOf(slug)?.family ??
                  (listed.includes(slug) ? slug : (legacyAntigravityFamily(listed, slug) ?? slug)),
              }),
            );
            const observation = draft.installed ? activeObservation : undefined;
            const canInstall =
              installation.supported &&
              settings.binaryPath.trim() === "" &&
              !(observation?.pathCompatible ?? false);
            return withVersionAdvisory({
              snapshot: {
                ...snapshot,
                setup: {
                  ...snapshot.setup,
                  canAuthenticate: snapshot.setup?.canAuthenticate ?? true,
                  canInstall,
                },
              },
              state: checksEnabled ? state : undefined,
              manifestLatestVersion: checksEnabled ? manifestLatestVersion : null,
              activeObservation: observation,
              runManagedUpdate: updateManagedRuntime,
            });
          }),
        );

      const runtimeIncompatibility = Effect.fn("AntigravityDriver.runtimeIncompatibility")(
        function* (executable: AntigravityInstallation.AntigravityExecutable, version: string) {
          const manifest = yield* modelManifest.current;
          const advisory =
            resolveProviderCompatibility(manifest.compatibility, DRIVER, version) ??
            resolveProviderCompatibility(
              ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
              DRIVER,
              version,
            );
          if (advisory?.status === "broken" || advisory?.status === "unsupported") {
            return {
              detail:
                advisory.message ??
                `Antigravity ${version} is incompatible with this KM Code release.`,
            };
          }
          if (executable.source === "path" && !antigravityServesT3Code(version)) {
            return {
              detail: `Antigravity ${version} is too old for KM Code. Update it to 1.5.1 or newer.`,
            };
          }
          return undefined;
        },
      );

      const makeRuntime = Effect.fn("AntigravityDriver.makeRuntime")(function* (
        input: AntigravityAdapterV2RuntimeInput,
      ): Effect.fn.Return<
        AcpSessionRuntime["Service"],
        AcpError | ProviderSetupError,
        Scope.Scope
      > {
        if (authConfigIssue !== null) {
          return yield* new ProviderSetupError({
            instanceId,
            operation: "configure",
            detail: authConfigIssue,
          });
        }
        const executable = yield* installation
          .acquire(settings.binaryPath, processEnvironment)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSetupError({
                  instanceId,
                  operation: "resolve",
                  detail: cause.detail,
                  cause,
                }),
            ),
          );
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          baseEnv: processEnvironment,
          auth,
          userHome,
          tempDirectory: directories.runtimeTemp,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) =>
            isNodeRuntimeUnavailableError(cause.cause)
              ? new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
                  cause,
                })
              : cause,
          ),
        );
        // A killed process leaves its in-flight steps running in the conversation database,
        // and the next process hangs every prompt on it after the reply. Repair before any
        // process loads the session.
        const prepareSessionLoad = (sessionId: string) =>
          removeOrphanedAntigravityCheckpoints(profileDirectory, sessionId).pipe(
            Effect.andThen(repairAntigravitySessionDb({ profileDirectory, instanceId, sessionId })),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          );
        if (input.resumeSessionId !== undefined) {
          yield* prepareSessionLoad(input.resumeSessionId);
        }
        // Each process unpacks into its own directory that dies with the
        // runtime scope, after the child is killed. A shared directory would
        // let one session's teardown delete files a sibling still reads.
        // Removal is best effort: a handle can outlive the kill on Windows,
        // and the sweep on the next driver start reclaims what is left.
        const runtimeTempDirectory = yield* Effect.acquireRelease(
          fileSystem.makeTempDirectory({ directory: profile.tempDirectory, prefix: "run-" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: "Could not create an Antigravity runtime temp directory.",
                  cause,
                }),
            ),
          ),
          (directory) =>
            fileSystem
              .remove(directory, { recursive: true, force: true })
              .pipe(
                Effect.catch(() =>
                  Effect.logWarning("Could not remove an Antigravity runtime temp directory."),
                ),
              ),
        );
        const { profileMcpLogFile, ...runtimeInput } = input;
        const logFile =
          profileMcpLogFile === undefined
            ? undefined
            : yield* readAntigravityProfileMcpNames(profileDirectory).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                Effect.flatMap((names) =>
                  names.length === 0
                    ? Effect.undefined
                    : fileSystem
                        .makeDirectory(path.dirname(profileMcpLogFile), { recursive: true })
                        .pipe(Effect.as(profileMcpLogFile)),
                ),
                Effect.orElseSucceed(() => undefined),
              );
        // Register before runtime startup; new session IDs are unknown, so those
        // runtimes conservatively lease the whole profile until their scope closes.
        yield* Effect.acquireRelease(
          trackLiveAntigravitySession(instanceId, input.resumeSessionId),
          (release) => release,
        ).pipe(Effect.asVoid);
        const runtime = yield* makeAntigravityAcpRuntime({
          ...runtimeInput,
          runtimeVersion: executable.version,
          authMethod: auth.authMethod,
          childProcessSpawner: spawner,
          spawn: buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd: runtimeInput.cwd,
            baseEnv: withAgentDeviceEnvironment(processEnvironment, runtimeInput),
            auth,
            runtimeTempDirectory,
            logFile,
          }),
        }).pipe(Effect.provideService(Crypto.Crypto, crypto));
        // A restarted process opens a new session, then loads the thread's conversation in
        // place; repair it first and lease it so no other runtime repairs it while loaded.
        const runtimeScope = yield* Effect.scope;
        const loadInPlace =
          (
            load: AcpSessionRuntime["Service"]["resumeSession"],
          ): AcpSessionRuntime["Service"]["resumeSession"] =>
          (sessionId, options) =>
            prepareSessionLoad(sessionId).pipe(
              Effect.andThen(
                Effect.acquireRelease(
                  trackLiveAntigravitySession(instanceId, sessionId),
                  (release) => release,
                ),
              ),
              Effect.provideService(Scope.Scope, runtimeScope),
              Effect.andThen(load(sessionId, options)),
            );
        return {
          ...runtime,
          resumeSession: loadInPlace(runtime.resumeSession),
          loadSession: loadInPlace(runtime.loadSession),
          start: () =>
            runtime
              .start()
              .pipe(
                Effect.tapError((cause): Effect.Effect<void> =>
                  input.onAuthorizationUrl === undefined && isAntigravitySignInRequiredError(cause)
                    ? provider.onAuthRequired
                    : Effect.void,
                ),
              ),
        };
      });

      const makeDisposableRuntime = Effect.fn("AntigravityDriver.makeDisposableRuntime")(function* (
        input: Pick<AntigravityAcpRuntimeInput, "onAuthorizationUrl">,
      ) {
        const cwd = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3-antigravity-setup-" })
          .pipe(
            Effect.mapError(
              () =>
                new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: "Could not create an Antigravity setup workspace.",
                }),
            ),
          );
        let sessionId: string | undefined;
        yield* Effect.addFinalizer(() =>
          removeAntigravitySessionFiles({
            profileDirectory,
            sessionId,
            cwd,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          ),
        );
        const runtime = yield* makeRuntime({
          cwd,
          clientInfo: { name: "t3-code-provider-setup", version: "0.0.0" },
          mcpServers: [],
          ...(input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {}),
        });
        return {
          ...runtime,
          start: () =>
            runtime.start().pipe(
              Effect.tap((started) =>
                Effect.sync(() => {
                  sessionId = started.sessionId;
                }),
              ),
            ),
        };
      });

      const publishCatalog = (
        started: AcpSessionRuntimeStartResult,
        runtime: Pick<AcpSessionRuntime["Service"], "getEvents" | "drainEvents" | "setModel">,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          yield* provider.onSessionStarted(started);
          yield* Stream.runForEach(runtime.getEvents(), (event) => {
            if (event._tag === "EventStreamBarrier") {
              return Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid);
            }
            if (event._tag === "ConfigOptionsUpdated") {
              return provider.onConfigOptionsUpdated(event.configOptions, {
                fromCatalogProbe: true,
              });
            }
            return event._tag === "AvailableCommandsUpdated"
              ? provider.onAvailableCommands(event.availableCommands)
              : Effect.void;
          }).pipe(Effect.forkScoped);
          // Thinking levels differ per model and are reported only for the selected one.
          const configOptions = started.sessionSetupResult.configOptions ?? [];
          const current = configOptions.find((option) => option.id === "model")?.currentValue;
          const otherModels = antigravityModelOptions(configOptions).filter(
            (model) => model.value !== current,
          );
          if (typeof current === "string" && otherModels.length > 0) {
            for (const model of otherModels) {
              yield* runtime.setModel(model.value).pipe(Effect.ignore);
            }
            yield* runtime.setModel(current).pipe(Effect.ignore);
          }
          yield* runtime.drainEvents;
        }).pipe(Effect.scoped);

      const authFlow: AntigravityAuth = yield* makeAntigravityAuth({
        instanceId,
        makeRuntime: makeDisposableRuntime,
        // A new sign-in may be another account; drop any in-flight quota read first.
        onAuthenticated: (started, runtime) =>
          Effect.suspend(() => provider.onSignedIn).pipe(
            Effect.andThen(publishCatalog(started, runtime)),
          ),
        onSignedOut: Effect.suspend(() => provider.onSignedOut),
        usesBrowser: antigravityAuthUsesBrowser(auth.authMethod),
      });

      // Health checks must not open an ACP session; PATH agy only runs a cached --version / acp --help probe.
      const probe = Effect.gen(function* () {
        yield* modelManifest.refreshInBackground;
        if (authConfigIssue !== null) {
          return yield* new ProviderSetupError({
            instanceId,
            operation: "configure",
            detail: authConfigIssue,
          });
        }
        // Rate-limited and gated on the update-checks setting inside the installation. Runs before
        // resolution, so a managed runtime this release refuses is still offered its update.
        const managedState = yield* managedRuntimeState;
        const checkedBeforeResolve = managedState?.installedVersion != null;
        if (checkedBeforeResolve) {
          yield* Effect.forkIn(installation.checkForUpdate, driverScope);
        }
        const executable = yield* installation
          .resolve(settings.binaryPath, processEnvironment)
          .pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                activeObservation = undefined;
              }),
            ),
            Effect.mapError(
              (cause) =>
                new ProviderSetupError({
                  instanceId,
                  operation: "resolve",
                  detail: cause.detail,
                  cause,
                }),
            ),
          );
        const pathMaintenance =
          executable.source === "path"
            ? yield* resolveAntigravityPathMaintenance({
                executablePath: executable.executablePath,
                latestVersion: null,
                lookupLatestVersion: installation.fetchChannelVersion,
                env: processEnvironment,
                platform: hostPlatform,
                userHome,
                fileSystem,
                path,
              })
            : undefined;
        if (managedState !== undefined && executable.source === "path" && !checkedBeforeResolve) {
          yield* Effect.forkIn(installation.checkForUpdate, driverScope);
        }
        if (executable.version) {
          const refused = yield* runtimeIncompatibility(executable, executable.version);
          if (refused) {
            activeObservation = { executable, pathCompatible: false, pathMaintenance };
            return yield* new AntigravityProbeIncompatibility({
              version: executable.version,
              detail: refused.detail,
            });
          }
        }
        activeObservation = {
          executable,
          pathCompatible: executable.source === "path" && executable.version !== null,
          pathMaintenance,
        };
        // Every session's profile needs Node.js for its browser helper; see prepareAntigravityProfile.
        yield* resolveNodeExecutable("Antigravity sign-in", processEnvironment).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcessPlatform, hostPlatform),
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
                cause,
              }),
          ),
        );
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true, embeddedContext: true },
            sessionCapabilities: { list: {}, resume: {} },
          },
          authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
          agentInfo: {
            name: "antigravity-acp",
            title: "Google Antigravity",
            version: executable.version ?? "unknown",
          },
        };
      });

      const usage = yield* makeAntigravityUsageProbe({
        profileDirectory,
        authMethod: auth.authMethod,
        environment: processEnvironment,
        executable: installation.acquire(settings.binaryPath, processEnvironment),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const provider = yield* makeAntigravityProvider(settings, {
        stampIdentity: classifyModels,
        resolveMaintenance,
        canInstall: installation.supported && settings.binaryPath.trim() === "",
        snapshotInputChanges: Stream.merge(
          Stream.merge(
            installation.changes.pipe(
              Stream.changesWith(
                (previous, next) =>
                  previous.version === next.version &&
                  previous.installedVersion === next.installedVersion,
              ),
            ),
            installation.latestVersionChanges.pipe(Stream.changes),
          ),
          serverSettingsChanges.pipe(
            Stream.map((current) => current.enableProviderUpdateChecks),
            Stream.changes,
            Stream.tap((checksEnabled) =>
              checksEnabled
                ? managedRuntimeState.pipe(
                    Effect.flatMap((state) =>
                      state !== undefined &&
                      (state.installedVersion != null ||
                        activeObservation?.executable.source === "path")
                        ? Effect.forkIn(installation.checkForUpdate, driverScope)
                        : Effect.void,
                    ),
                  )
                : Effect.void,
            ),
          ),
        ),
        probe,
        probeUsage: usage.probe,
        clearUsage: usage.clear,
        auth: { type: auth.authMethod, label: antigravityAuthLabel(auth.authMethod) },
        supportsTextGeneration: isAntigravityTextGenerationAvailable(profileDirectory).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.orElseSucceed(() => false),
        ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: "Could not prepare the Antigravity provider status.",
              cause,
            }),
        ),
      );
      // The alias requests the model the picker shows as the default. The manifest default covers a
      // snapshot that has no default yet.
      const defaultModel = Effect.all([provider.snapshot.getSnapshot, modelManifest.current]).pipe(
        Effect.map(([snapshot, manifest]) => {
          const configuredDefault = ModelManifest.manifestDefaultModel(manifest, DRIVER);
          const defaultEntry = snapshot.models.find((model) =>
            model.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL),
          );
          const configuredVariant = configuredDefault
            ? antigravityEffortVariantOf(configuredDefault)
            : null;
          const effortDescriptor = defaultEntry?.capabilities?.optionDescriptors?.find(
            (option) => option.type === "select" && option.id === ANTIGRAVITY_THINKING_OPTION_ID,
          );
          const defaultEffort =
            configuredVariant !== null &&
            configuredVariant.family === defaultEntry?.slug &&
            effortDescriptor?.type === "select" &&
            effortDescriptor.options.some((choice) => choice.id === configuredVariant.effort)
              ? configuredVariant.effort
              : effortDescriptor?.type === "select"
                ? effortDescriptor.currentValue
                : undefined;
          return defaultEntry
            ? defaultEffort
              ? `${defaultEntry.slug}-${defaultEffort}`
              : defaultEntry.slug
            : configuredDefault;
        }),
      );
      const orchestrationAdapter = makeAntigravityAdapterV2({
        instanceId,
        crypto,
        fileSystem,
        path,
        idAllocator,
        serverConfig,
        selfInvocation,
        makeRuntime,
        profileDirectory,
        withProcess: authFlow.withProcess,
        defaultModel,
        supportsNativeGoals: provider.snapshot.getSnapshot.pipe(
          Effect.map(
            (snapshot) =>
              snapshot.slashCommands?.some((command) => command.name === "goal") === true,
          ),
        ),
        watchPromptOutcome: (sessionId) =>
          watchAntigravityPromptOutcome(profileDirectory, sessionId),
        onSessionStarted: provider.onSessionStarted,
        onSessionEvent: (event) => {
          if (event._tag === "ConfigOptionsUpdated") {
            return provider.onConfigOptionsUpdated(event.configOptions);
          }
          return event._tag === "AvailableCommandsUpdated"
            ? provider.onAvailableCommands(event.availableCommands)
            : Effect.void;
        },
        continuationRequests,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: loggers.native,
            provider: DRIVER,
            threadId,
          }),
      });
      const textGeneration = yield* makeAntigravityTextGeneration({
        profileDirectory,
        defaultModel,
        withProcess: authFlow.withProcess,
        makeRuntime: (cwd) =>
          makeRuntime({
            cwd,
            clientInfo: { name: "t3-code-text", version: "0.0.0" },
            mcpServers: [],
          }),
      });

      const refreshModels = Effect.fn("AntigravityDriver.refreshModels")(
        function* () {
          const processScope = yield* Scope.make();
          yield* Effect.addFinalizer((exit) => Scope.close(processScope, exit));
          yield* authFlow
            .withProcess(
              Scope.close(processScope, Exit.void),
              Effect.gen(function* () {
                const runtime = yield* makeDisposableRuntime({});
                const started = yield* runtime.start();
                yield* publishCatalog(started, runtime);
              }),
            )
            .pipe(Effect.provideService(Scope.Scope, processScope));
        },
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: "90 seconds",
          orElse: () =>
            Effect.fail(
              new ProviderDriverError({
                driver: DRIVER,
                instanceId,
                detail: "Antigravity model refresh timed out. Try again or check Google sign-in.",
              }),
            ),
        }),
        Effect.tapError((cause) =>
          isAntigravitySignInRequiredError(cause)
            ? provider.onAuthRequired
            : // The health check reports setup failures too, so re-run it to put this one on the card.
              cause._tag === "ProviderSetupError"
              ? provider.snapshot.refresh
              : Effect.void,
        ),
        Effect.mapError((cause) =>
          cause._tag === "ProviderDriverError"
            ? cause
            : new ProviderDriverError({
                driver: DRIVER,
                instanceId,
                detail: isAntigravitySignInRequiredError(cause)
                  ? "Sign in to Antigravity in provider settings before refreshing models."
                  : cause._tag === "ProviderSetupError" &&
                      (cause.operation === "configure" || cause.operation === "start")
                    ? cause.detail
                    : "Could not refresh Antigravity models. The previous model list is unchanged.",
                cause,
              }),
        ),
      );

      return {
        instanceId,
        driverKind: DRIVER,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot: provider.snapshot,
        snapshotForCwd: (cwd) =>
          !enabled
            ? provider.snapshot.getSnapshot
            : discoverAntigravitySkills({ cwd, userHome }).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                Effect.flatMap((skills) => provider.snapshotForCwd(cwd, skills)),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: DRIVER,
                      instanceId,
                      detail: "Could not read Antigravity workspace skills.",
                      cause,
                    }),
                ),
              ),
        orchestrationAdapter,
        textGeneration,
        auth: authFlow.controller,
        invalidateCaches: installation.invalidateUpdateCheck,
        refreshModels,
      } satisfies ProviderInstance;
    }),
};
