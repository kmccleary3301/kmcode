import { ProviderDriverKind } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { makeProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import type { ProviderMaintenanceCapabilitiesResolver } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import * as ServerConfig from "../../config.ts";
import { makeGrokTextGeneration } from "../../textGeneration/GrokTextGeneration.ts";
import { ProviderDriverError } from "../Errors.ts";
import { buildInitialGrokProviderSnapshot, checkGrokProviderStatus } from "../GrokProvider.ts";
import { GrokSettings } from "../GrokSettings.ts";
import { discoverGrokSkills } from "./GrokSkills.ts";
import { readGrokAccount } from "../grokUsageLimits.ts";
import { makeGrokAdapter } from "../../orchestration-v2/Adapters/GrokAdapter.ts";

const DRIVER = ProviderDriverKind.make("grok");
const decodeGrokSettings = Schema.decodeSync(GrokSettings);
const GROK_NPM_PACKAGE = "@xai-official/grok";

const updateResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: (context) =>
    Effect.succeed(
      context
        ? makeProviderMaintenanceCapabilities({
            provider: DRIVER,
            packageName: GROK_NPM_PACKAGE,
            updateExecutable: context.resolvedCommandPath,
            updateArgs: ["update"],
            updateLockKey: "grok",
            platform: context.platform,
            env: { ...context.env, npm_config_allow_scripts: GROK_NPM_PACKAGE },
          })
        : makeManualOnlyProviderMaintenanceCapabilities({
            provider: DRIVER,
            packageName: GROK_NPM_PACKAGE,
          }),
    ),
};

export type GrokDriverEnv =
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
  | typeof HostProcess.Platform
  | typeof HostProcess.Environment
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderLatestVersions.ProviderLatestVersions
  | ServerConfig.ServerConfig;

export const GrokDriver: ProviderDriver<GrokSettings, GrokDriverEnv> = {
  driverKind: DRIVER,
  metadata: { displayName: "Grok", supportsMultipleInstances: true },
  configSchema: GrokSettings,
  defaultConfig: () => decodeGrokSettings({}),
  create: Effect.fn("GrokDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    usageAccess,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const hostConfig = yield* ServerConfig.ServerConfig;
    const hostPlatform = yield* HostProcess.Platform;
    const hostEnvironment = yield* HostProcess.Environment;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const mcpProviderSessions = yield* McpProviderSessions.McpProviderSessions;
    const selfInvocation = yield* resolveSelfInvocation();
    const random = yield* SecureRandom.SecureRandom;
    const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      hostEnvironment,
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
    const effectiveConfig = { ...config, enabled } satisfies GrokSettings;
    const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
      resolveProviderMaintenanceCapabilitiesEffect(updateResolver, {
        binaryPath: effectiveConfig.binaryPath,
        env: processEnvironment,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    );
    const orchestrationAdapter = yield* makeGrokAdapter({
      instanceId,
      settings: effectiveConfig,
      environment: processEnvironment,
      hostPlatform,
      selfInvocation,
      nativeLogging: (threadId) =>
        makeNativeLogger({ nativeEventLogger: loggers.native, provider: DRIVER, threadId }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: "Failed to build Grok orchestration adapter.",
            cause,
          }),
      ),
      Effect.provideService(ProviderHost.ProviderHost, host),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(IdAllocator.IdAllocatorV2, idAllocator),
      Effect.provideService(McpProviderSessions.McpProviderSessions, mcpProviderSessions),
    );
    const textGeneration = yield* makeGrokTextGeneration(effectiveConfig, processEnvironment);
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const checkProvider = checkGrokProviderStatus(
      effectiveConfig,
      processEnvironment,
      hostConfig.cwd,
      hostPlatform,
    ).pipe(
      Effect.map(stampIdentity),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, random),
    );
    const checkUsageLimits = Effect.gen(function* () {
      const allowed = yield* usageAccess ?? Effect.succeed(false);
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (!allowed) {
        return {
          usageLimits: { checkedAt, windows: [], needsUsageAccess: true as const },
        };
      }
      const account = yield* readGrokAccount(processEnvironment).pipe(
        Effect.orElseSucceed(() => ({
          email: undefined,
          usageLimits: {
            checkedAt,
            windows: [],
            unavailable: {
              reason: "probeFailed" as const,
              message: "Grok could not read usage limits.",
            },
          },
        })),
      );
      return {
        usageLimits: account.usageLimits,
        ...(account.email === undefined ? {} : { auth: { email: account.email } }),
      };
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<GrokSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialGrokProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider,
      checkUsageLimits,
      awaitEnrichmentOnRefresh: true,
      enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenance) =>
            enrichProviderSnapshotWithVersionAdvisory(currentSnapshot, maintenance, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap(publishSnapshot),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: `Failed to build Grok snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    const snapshotForCwd = (cwd: string) =>
      !enabled
        ? snapshot.getSnapshot
        : Effect.all([
            snapshot.getSnapshot,
            discoverGrokSkills(effectiveConfig, processEnvironment, cwd).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.mapError(
                (cause) =>
                  new ProviderDriverError({
                    driver: DRIVER,
                    instanceId,
                    detail: `Failed to discover Grok skills for '${cwd}'.`,
                    cause,
                  }),
              ),
            ),
          ]).pipe(Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills })));

    return {
      instanceId,
      driverKind: DRIVER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd,
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
