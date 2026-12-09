import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { OMP_DIALECT, parseOmpVersion } from "./piDialect.ts";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  resolvePackageManagedProviderMaintenance,
  type ProviderMaintenanceCapabilitiesResolver,
} from "./providerMaintenance.ts";

const provider = OMP_DIALECT.driverKind;
export const manualOmpMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider,
  packageName: null,
});
const packageManagedOmpMaintenance = {
  provider,
  npmPackageName: OMP_DIALECT.npmPackage,
  nativeUpdate: { args: ["update"] },
};

const resolvePackageManagedOmpMaintenance: ProviderMaintenanceCapabilitiesResolver["resolve"] = (
  context,
) => resolvePackageManagedProviderMaintenance(packageManagedOmpMaintenance, context);

// Preserve the update action without querying OMP's update channel for its latest version.
export const ompMaintenanceCapabilitiesResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: resolvePackageManagedOmpMaintenance,
};

export const ompMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("OmpMaintenance.resolve")(function* (context) {
    const capabilities = yield* resolvePackageManagedOmpMaintenance(context);
    const update = capabilities.update;
    if (!context || update?.lockKey !== "omp-native") return capabilities;

    // The standalone updater targets the `omp` on PATH, even when invoked by absolute path.
    const path = yield* Path.Path;
    const name = path.basename(update.executable);
    const windows = context.platform === "win32";
    if (!(windows ? /^omp(?:\.exe|\.cmd|\.bat)?$/i.test(name) : name === "omp")) {
      return manualOmpMaintenance;
    }
    const env = {
      ...context.env,
      PATH: [
        path.dirname(update.executable),
        context.env.PATH ?? (windows ? context.env.Path : undefined),
      ]
        .filter(Boolean)
        .join(windows ? ";" : ":"),
    };
    const runner = yield* ProcessRunner.make();
    const output = yield* runner
      .run({
        command: update.executable,
        args: ["update", "--check"],
        env,
        timeout: "10 seconds",
        maxOutputBytes: 16 * 1024,
      })
      .pipe(
        Effect.map((result) =>
          result.code === 0 ? NodeUtil.stripVTControlCharacters(result.stdout) : "",
        ),
        Effect.orElseSucceed(() => ""),
      );
    // A managed build can exit zero with instructions instead of an offer. Only
    // trust a version from the binary's own channel; never fall back to public npm.
    const offered = /^New version available: (\S+)\s*$/m.exec(output)?.[1];
    const current = /^(?:[^\w\r\n]+)?Already up to date\s*$/m.test(output)
      ? /^Current version: (\S+)\s*$/m.exec(output)?.[1]
      : undefined;
    const latestVersion = parseOmpVersion(offered ?? current ?? "");
    return latestVersion === null
      ? manualOmpMaintenance
      : { ...capabilities, latestVersion, update: { ...update, env } };
  }),
};
