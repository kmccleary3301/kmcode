// User-wide Pi and OMP state keeps continuation identity in the default instance group.
import type { ServerProvider } from "@t3tools/contracts";
import { OmpSettings, PiSettings } from "../settings.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { OmpMaintenanceResolver, PiMaintenanceResolver } from "./maintenance.ts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { piUsageReader, type PiUsageReaderEnv } from "./usage.ts";
import { makePiTextGeneration } from "./textGeneration.ts";
import {
  OmpAdapterDriver,
  PiAdapterDriver,
  type OmpAdapterDriverEnv,
  type PiAdapterDriverEnv,
} from "./adapter.ts";
import { OMP_DIALECT, PI_DIALECT, type PiDialect } from "./dialect.ts";
import type { ProviderAdapterDriver } from "@t3tools/provider-core/server/adapterDriver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import {
  buildInitialPiProviderSnapshot,
  checkPiProviderStatus,
  discoverPiCommandsForCwd,
  enrichPiSnapshot,
} from "./status.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  makeCachedProviderMaintenanceResolution,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilitiesResolver,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";

const decodePiSettings = Schema.decodeSync(PiSettings);
const decodeOmpSettings = Schema.decodeSync(OmpSettings);

type PiFamilyDriverServices =
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path;

export type PiDriverEnv = PiAdapterDriverEnv | PiFamilyDriverServices;
export type OmpDriverEnv = OmpAdapterDriverEnv | PiFamilyDriverServices;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly driverKind: ServerProvider["driver"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: input.driverKind,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

const makePiFamilyDriver = <
  Config extends PiSettings | OmpSettings,
  AdapterEnv extends PiAdapterDriverEnv | OmpAdapterDriverEnv,
>(input: {
  readonly dialect: PiDialect;
  readonly configSchema: Schema.Codec<Config, unknown>;
  readonly defaultConfig: () => Config;
  readonly adapterDriver: ProviderAdapterDriver<Config, AdapterEnv>;
  readonly maintenanceResolver: ProviderMaintenanceCapabilitiesResolver;
  readonly usage: ProviderDriver<Config, never, PiUsageReaderEnv>["usage"];
}): ProviderDriver<Config, AdapterEnv | PiFamilyDriverServices, PiUsageReaderEnv> => {
  const { dialect } = input;
  const decodeSettings = Schema.decodeSync(input.configSchema);
  return {
    driverKind: dialect.driverKind,
    metadata: {
      displayName: dialect.displayName,
      supportsMultipleInstances: true,
    },
    ...(input.usage === undefined ? {} : { usage: input.usage }),
    configSchema: input.configSchema,
    defaultConfig: input.defaultConfig,
    create: Effect.fn(`${dialect.displayName}Driver.create`)(function* ({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }) {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      const httpClient = yield* HttpClient.HttpClient;
      const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
      const host = yield* ProviderHost.ProviderHost;
      const probeCwd = pathService.join(
        host.paths.providerStatusCacheDir,
        `${dialect.binary}-status-probe`,
      );
      const processEnv = yield* mergeProviderInstanceEnvironment(environment);
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: dialect.driverKind,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        driverKind: dialect.driverKind,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const effectiveConfig = decodeSettings({ ...config, enabled });
      const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
        resolveProviderMaintenanceCapabilitiesEffect(input.maintenanceResolver, {
          binaryPath: effectiveConfig.binaryPath,
          env: processEnv,
          npmCacheDir: pathService.join(host.paths.providerStatusCacheDir, "npm"),
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, pathService),
        ),
      );

      const orchestrationAdapter = yield* input.adapterDriver.create({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: dialect.driverKind,
              instanceId,
              detail: `Failed to build ${dialect.displayName} orchestration adapter.`,
              cause,
            }),
        ),
      );
      const textGeneration = yield* makePiTextGeneration(
        effectiveConfig,
        processEnv,
        host.compatibility,
        dialect,
      );

      const checkProvider = fileSystem
        .makeDirectory(probeCwd, { recursive: true })
        .pipe(
          Effect.ignore,
          Effect.andThen(
            checkPiProviderStatus(
              effectiveConfig,
              processEnv,
              probeCwd,
              host.compatibility,
              dialect,
            ),
          ),
          Effect.map(stampIdentity),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );

      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<Config>>({
        resolveMaintenance,
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: (settings) =>
          buildInitialPiProviderSnapshot(settings.provider, dialect).pipe(
            Effect.map(stampIdentity),
          ),
        checkProvider,
        awaitEnrichmentOnRefresh: true,
        enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
          resolveMaintenance().pipe(
            Effect.flatMap((maintenanceCapabilities) =>
              enrichPiSnapshot({
                snapshot: currentSnapshot,
                maintenanceCapabilities,
                enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
                publishSnapshot,
                dialect,
              }),
            ),
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: dialect.driverKind,
              instanceId,
              detail: `Failed to build ${dialect.displayName} snapshot.`,
              cause,
            }),
        ),
      );

      return {
        instanceId,
        driverKind: dialect.driverKind,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        snapshotForCwd: (workspaceCwd) =>
          !effectiveConfig.enabled
            ? snapshot.getSnapshot
            : Effect.all([
                snapshot.getSnapshot,
                discoverPiCommandsForCwd(
                  effectiveConfig,
                  processEnv,
                  workspaceCwd,
                  dialect,
                ).pipe(
                  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                  Effect.mapError(
                    (cause) =>
                      new ProviderDriverError({
                        driver: dialect.driverKind,
                        instanceId,
                        detail: `Failed to discover ${dialect.displayName} workspace commands.`,
                        cause,
                      }),
                  ),
                ),
              ]).pipe(
                Effect.map(([machineSnapshot, commands]) => ({
                  ...machineSnapshot,
                  ...commands,
                  slashCommandsPending: false,
                })),
              ),
        orchestrationAdapter,
        textGeneration,
      } satisfies ProviderInstance;
    }),
  };
};

export const PiDriver: ProviderDriver<PiSettings, PiDriverEnv, PiUsageReaderEnv> =
  makePiFamilyDriver({
    dialect: PI_DIALECT,
    configSchema: PiSettings,
    defaultConfig: (): PiSettings => decodePiSettings({}),
    adapterDriver: PiAdapterDriver,
    maintenanceResolver: PiMaintenanceResolver,
    usage: piUsageReader,
  });

export const OmpDriver: ProviderDriver<OmpSettings, OmpDriverEnv, PiUsageReaderEnv> =
  makePiFamilyDriver({
    dialect: OMP_DIALECT,
    configSchema: OmpSettings,
    defaultConfig: (): OmpSettings => decodeOmpSettings({}),
    adapterDriver: OmpAdapterDriver,
    maintenanceResolver: OmpMaintenanceResolver,
    usage: undefined,
  });
