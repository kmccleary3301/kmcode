import { OMP_DIALECT, PI_DIALECT, parseOmpVersion } from "./dialect.ts";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  makeProviderMaintenanceCapabilities,
  readWrapperScript,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolutionContext,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { mergePathEntries } from "@t3tools/shared/shell";

import { piHome } from "./usage.ts";

const DRIVER_KIND = PI_DIALECT.driverKind;
const NPM_PACKAGE_NAME = PI_DIALECT.npmPackage;

const packageManaged = makePackageManagedProviderMaintenanceResolver({
  provider: DRIVER_KIND,
  npmPackageName: NPM_PACKAGE_NAME,
  mise: { tool: "pi" },
  nativeUpdate: { args: ["update", "--self"] },
});

const parseOmpUpdateCheck = (output: string): string | null => {
  const availableVersion = /New version available:\s*(\S+)/.exec(output)?.[1];
  if (availableVersion !== undefined) return parseOmpVersion(availableVersion);
  if (!output.includes("Already up to date")) return null;
  const currentVersion = /Current version:\s*(\S+)/.exec(output)?.[1];
  return currentVersion === undefined ? null : parseOmpVersion(currentVersion);
};

const runOmpUpdateCheck = Effect.fn("OmpMaintenance.runOmpUpdateCheck")(
  function* (commandPath: string, env: NodeJS.ProcessEnv) {
    const output = yield* spawnAndCollect(
      commandPath,
      ChildProcess.make(commandPath, ["update", "--check"], { env }),
    ).pipe(Effect.timeoutOption(10_000), Effect.option);
    if (Option.isNone(output) || Option.isNone(output.value)) return null;
    const result = output.value.value;
    if (result.code !== 0) return null;
    return parseOmpUpdateCheck(`${result.stdout}\n${result.stderr}`);
  },
);

const resolveOmpProviderMaintenance = Effect.fn("resolveOmpProviderMaintenance")(function* (
  context: ProviderMaintenanceResolutionContext | null,
) {
  if (context === null) {
    return {
      ...makeManualOnlyProviderMaintenanceCapabilities({
        provider: OMP_DIALECT.driverKind,
        packageName: OMP_DIALECT.npmPackage,
        manualCommand: "omp update",
      }),
      latestVersion: null,
    };
  }
  const path = yield* Path.Path;
  const commandPath = context.realCommandPath;
  const executableName = path.basename(commandPath).toLowerCase().replace(/\.exe$/, "");
  if (executableName !== OMP_DIALECT.binary) {
    return {
      ...makeManualOnlyProviderMaintenanceCapabilities({
        provider: OMP_DIALECT.driverKind,
        packageName: OMP_DIALECT.npmPackage,
        installPath: commandPath,
        manualCommand: "omp update",
      }),
      latestVersion: null,
    };
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const preferredPath = mergePathEntries(
    path.dirname(commandPath),
    context.env.PATH ?? context.env.Path ?? context.env.path,
    context.platform,
  );
  const lookupLatestVersion = runOmpUpdateCheck(commandPath, {
    ...context.env,
    PATH: preferredPath ?? "",
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  return {
    ...makeProviderMaintenanceCapabilities({
      provider: OMP_DIALECT.driverKind,
      packageName: OMP_DIALECT.npmPackage,
      updateExecutable: commandPath,
      updateArgs: ["update"],
      updateLockKey: `${OMP_DIALECT.driverKind}-native`,
      platform: context.platform,
      env: context.env,
      latestVersion: null,
      lookupLatestVersion,
    }),
    requireVerifiedLatestVersion: true,
  };
});

export const OmpMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: resolveOmpProviderMaintenance,
};

const decodePiGlobalSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ selfUpdateCommand: Schema.optional(Schema.Array(Schema.String)) }),
  ),
);

// Pi runs PI_SELF_UPDATE_COMMAND or the global `selfUpdateCommand` setting for any install.
const hasConfiguredSelfUpdateCommand = Effect.fn("PiMaintenance.hasConfiguredSelfUpdateCommand")(
  function* (context: ProviderMaintenanceResolutionContext) {
    if (context.env.PI_SELF_UPDATE_COMMAND?.trim()) return true;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = piHome(context.env, yield* HostProcess.HomeDirectory, context.platform);
    const agentDir = context.env.PI_CODING_AGENT_DIR
      ? expandHomePath(context.env.PI_CODING_AGENT_DIR, home)
      : path.join(home, ".pi", "agent");
    const settings = yield* fileSystem
      .readFileString(path.join(agentDir, "settings.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    const command = Option.getOrUndefined(decodePiGlobalSettings(settings))?.selfUpdateCommand;
    return (command?.length ?? 0) > 0;
  },
);

/**
 * Pi's standalone bun-binary release ships export-html/ beside the executable (npm installs keep it
 * under dist/). Distro packages launch it from a wrapper script that `exec`s the release binary.
 */
const isBunBinaryRelease = Effect.fn("PiMaintenance.isBunBinaryRelease")(function* (
  commandPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hasExportHtml = (binary: string) =>
    fileSystem.realPath(binary).pipe(
      Effect.flatMap((real) => fileSystem.exists(path.join(path.dirname(real), "export-html"))),
      Effect.orElseSucceed(() => false),
    );
  if (yield* hasExportHtml(commandPath)) return true;
  const script = yield* readWrapperScript(commandPath);
  if (!script.startsWith("#!")) return false;
  const match = /^[ \t]*exec[ \t]+(?:"(\/[^"\n]+)"|'(\/[^'\n]+)'|(\/\S+))/m.exec(script);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  return target !== undefined && (yield* hasExportHtml(target));
});

const resolvePiProviderMaintenance = Effect.fn("resolvePiProviderMaintenance")(function* (
  context: ProviderMaintenanceResolutionContext | null,
) {
  const capabilities = yield* packageManaged.resolve(context);
  // The package-managed resolver may follow a shim, so check the executable it will run.
  const update = capabilities.update;
  if (
    !context ||
    update?.lockKey !== `${DRIVER_KIND}-native` ||
    !(yield* isBunBinaryRelease(update.executable)) ||
    (yield* hasConfiguredSelfUpdateCommand(context))
  ) {
    return capabilities;
  }
  // `pi update --self` always refuses the bun-binary release.
  return makeManualOnlyProviderMaintenanceCapabilities({
    provider: DRIVER_KIND,
    packageName: NPM_PACKAGE_NAME,
    installPath: context.realCommandPath,
  });
});

export const PiMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: resolvePiProviderMaintenance,
};
