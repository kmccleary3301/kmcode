#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Command, Flag } from "effect/cli";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { DEVELOPMENT_ICON_OVERRIDES } from "../../../scripts/lib/brand-assets.ts";
import { cliAssets } from "../../../scripts/lib/cli-assets.ts";
import { findEsmImportsOfExternalPackages } from "../../../scripts/lib/cli-executable-imports.ts";
import { selectCliRuntimeExternalDependencies } from "../../../scripts/lib/cli-external-packages.ts";
import {
  resolveCatalogDependencies,
  resolveNpmCompatibleOverrides,
} from "../../../scripts/lib/resolve-catalog.ts";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import {
  parseProductProfile,
  resolveProductIdentity,
  type ProductProfile,
} from "@t3tools/contracts";
import serverPackageJson from "../package.json" with { type: "json" };
import rootPackageJson from "../../../package.json" with { type: "json" };
import {
  ServerCliBootstrapTooLargeError,
  ServerCliBuildAssetMissingError,
  ServerCliCommandExitError,
  ServerCliDevelopmentIconSourceMissingError,
  ServerCliDevelopmentIconTargetMissingError,
  ServerCliExecutableImportError,
} from "./cliErrors.ts";

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("../../..", import.meta.url))),
);
const encodePackageJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

const WorkspaceConfig = Schema.Struct({
  catalog: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  overrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
type WorkspaceConfig = typeof WorkspaceConfig.Type;
const decodeWorkspaceConfig = Schema.decodeEffect(fromYaml(WorkspaceConfig));

interface PublishPackageJson {
  readonly name: string;
  readonly repository: {
    readonly type: string;
    readonly url: string;
    readonly directory: string;
  };
  readonly bin: Record<string, string>;
  readonly type: string;
  readonly version: string;
  readonly engines: Record<string, string>;
  readonly files: ReadonlyArray<string>;
  readonly dependencies: Record<string, string>;
  readonly overrides: Record<string, string>;
}

const readWorkspaceConfig = Effect.fn("readWorkspaceConfig")(function* () {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const repoRoot = yield* RepoRoot;
  const workspaceYaml = yield* fs.readFileString(path.join(repoRoot, "pnpm-workspace.yaml"));
  return yield* decodeWorkspaceConfig(workspaceYaml);
});

const runCommand = Effect.fn("runCommand")(function* (command: ChildProcess.StandardCommand) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(command);
  const exitCode = yield* child.exitCode;

  if (exitCode !== 0) {
    return yield* new ServerCliCommandExitError({
      command: command.command,
      args: command.args.map(String),
      cwd: command.options.cwd,
      exitCode,
    });
  }
});

const applyDevelopmentIconOverrides = Effect.fn("applyDevelopmentIconOverrides")(function* (
  repoRoot: string,
  serverDir: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  for (const override of DEVELOPMENT_ICON_OVERRIDES) {
    const sourcePath = path.join(repoRoot, override.sourceRelativePath);
    const targetPath = path.join(serverDir, override.targetRelativePath);

    if (!(yield* fs.exists(sourcePath))) {
      return yield* new ServerCliDevelopmentIconSourceMissingError({ sourcePath });
    }
    if (!(yield* fs.exists(targetPath))) {
      return yield* new ServerCliDevelopmentIconTargetMissingError({ targetPath });
    }

    yield* fs.copyFile(sourcePath, targetPath);
  }

  yield* Effect.log("[cli] Applied development icon overrides to dist/client");
});

const buildCmd = Command.make(
  "build",
  {
    profile: Flag.String("profile").pipe(Flag.withDefault("pi-omp")),
    verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
  },
  (config) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const repoRoot = yield* RepoRoot;
      const serverDir = path.join(repoRoot, "apps/server");

      yield* Effect.log("[cli] Running tsdown...");
      yield* runCommand(
        ChildProcess.make(process.execPath, ["--run", "build:bundle"], {
          cwd: serverDir,
          stdout: config.verbose ? "inherit" : "ignore",
          stderr: "inherit",
          shell: false,
        }),
      );

      const webDist = path.join(repoRoot, "apps/web/dist");
      const clientTarget = path.join(serverDir, "dist/client");

      if (yield* fs.exists(webDist)) {
        yield* fs.copy(webDist, clientTarget);
        if (parseProductProfile(config.profile) === "upstream") {
          yield* applyDevelopmentIconOverrides(repoRoot, serverDir);
        }
        yield* Effect.log("[cli] Bundled web app into dist/client");
      } else {
        yield* Effect.logWarning("[cli] Web dist not found. Skipping client bundle.");
      }
    }),
).pipe(Command.withDescription("Build the server package (tsdown + bundle web client)."));

const buildExeCmd = Command.make(
  "build-exe",
  {
    verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
    target: Flag.String("target").pipe(
      Flag.withDescription(
        "Cross-build for <platform>-<arch> in nodejs.org naming (for example darwin-x64); defaults to the host.",
      ),
      Flag.optional,
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const repoRoot = yield* RepoRoot;
      const serverDir = path.join(repoRoot, "apps/server");

      yield* Effect.log("[cli] Building single-executable...");
      const target = Option.getOrUndefined(config.target);
      const spawnCommand = yield* resolveSpawnCommand("vp", ["pack"]);
      const cliAssetDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-asset-" });
      const pack = (packMode: "bundle" | "1") =>
        runCommand(
          ChildProcess.make(spawnCommand.command, spawnCommand.args, {
            cwd: serverDir,
            env: {
              ...process.env,
              T3CODE_PACK_EXE: packMode,
              T3CODE_CLI_ASSET_DIR: cliAssetDir,
              T3CODE_PACK_EXE_TARGET: target ?? "",
            },
            stdout: config.verbose ? "inherit" : "ignore",
            stderr: "inherit",
            shell: spawnCommand.shell,
          }),
        );

      yield* pack("bundle");
      yield* pack("1");

      // Executables reject non-builtin imports even when bundling succeeds; inspect the emitted graph.
      const bootstrapPath = path.join(serverDir, "dist-exe/bin.mjs");
      const cliModulePaths = Object.values(cliAssets(cliAssetDir));
      for (const bundlePath of [bootstrapPath, ...cliModulePaths]) {
        const specifiers = findEsmImportsOfExternalPackages(yield* fs.readFileString(bundlePath));
        if (specifiers.length > 0) {
          return yield* new ServerCliExecutableImportError({ bundlePath, specifiers });
        }
      }
      // The service launcher's memory win depends on the CLI staying out of the bootstrap.
      const bootstrapBytes = (yield* fs.stat(bootstrapPath)).size;
      if (bootstrapBytes > 1024 * 1024) {
        return yield* new ServerCliBootstrapTooLargeError({
          bootstrapPath,
          bytes: Number(bootstrapBytes),
        });
      }
      yield* Effect.log(
        "[cli] Built dist-exe/t3 (expects client/, resource-monitor/, and the runtime-external node_modules beside it; scripts/build-cli-archive.ts assembles that tree)",
      );
    }),
).pipe(
  Command.withDescription(
    `Build the server as a Node single-executable. Native builds require Node ${rootPackageJson.engines.node}; explicit cross-target builds need a Node 25.7+ host for --build-sea. Linux ARM64 builds only on a Linux ARM64 host. The binary still resolves native packages from a node_modules tree beside it.`,
  ),
);

const publishCmd = Command.make(
  "publish",
  {
    packagesDir: Flag.String("packages-dir").pipe(
      Flag.withDescription("Output dir of the npm platform-package builder."),
      Flag.optional,
    ),
    tag: Flag.String("tag").pipe(Flag.withDefault("latest")),
    access: Flag.String("access").pipe(Flag.withDefault("public")),
    appVersion: Flag.String("app-version").pipe(Flag.optional),
    profile: Flag.String("profile").pipe(Flag.withDefault("upstream")),
    provenance: Flag.Boolean("provenance").pipe(Flag.withDefault(false)),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    packDestination: Flag.String("pack-destination").pipe(Flag.optional),
    verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
  },
  (config) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const repoRoot = yield* RepoRoot;
      const serverDir = path.join(repoRoot, "apps/server");
      const publishArgs = ["publish", "--access", config.access, "--tag", config.tag];
      if (config.provenance) publishArgs.push("--provenance");
      if (config.dryRun) publishArgs.push("--dry-run");

      if (Option.isSome(config.packagesDir)) {
        const packagesDir = path.resolve(config.packagesDir.value);
        const launcherTarball = path.join(packagesDir, "t3.tgz");
        if (!(yield* fs.exists(launcherTarball))) {
          return yield* new ServerCliBuildAssetMissingError({ assetPath: launcherTarball });
        }

        const platformDirectory = path.join(packagesDir, "@t3code");
        const platformTarballs = (yield* fs
          .readDirectory(platformDirectory)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])))
          .filter((entry) => entry.startsWith("t3-") && entry.endsWith(".tgz"))
          .sort()
          .map((entry) => path.join(platformDirectory, entry));
        const publishTarball = Effect.fn("publishTarball")(function* (tarball: string) {
          const spawnCommand = yield* resolveSpawnCommand("npm", [...publishArgs, tarball]);
          yield* Effect.log(`[cli] npm ${publishArgs.join(" ")} ${path.basename(tarball)}`);
          yield* runCommand(
            ChildProcess.make(spawnCommand.command, spawnCommand.args, {
              cwd: packagesDir,
              stdout: config.verbose ? "inherit" : "ignore",
              stderr: "inherit",
              shell: spawnCommand.shell,
            }),
          );
        });
        yield* Effect.forEach(platformTarballs, publishTarball, { concurrency: "unbounded" });
        yield* publishTarball(launcherTarball);
        return;
      }

      const packageJsonPath = path.join(serverDir, "package.json");
      for (const relativePath of ["dist/bin.mjs", "dist/client/index.html"]) {
        const assetPath = path.join(serverDir, relativePath);
        if (!(yield* fs.exists(assetPath))) {
          return yield* new ServerCliBuildAssetMissingError({ assetPath });
        }
      }

      yield* Effect.acquireUseRelease(
        Effect.gen(function* () {
          const version = Option.getOrElse(config.appVersion, () => serverPackageJson.version);
          const profile: ProductProfile = parseProductProfile(config.profile);
          const identity = resolveProductIdentity(profile);
          const workspaceConfig = yield* readWorkspaceConfig();
          const workspaceCatalog = workspaceConfig.catalog ?? {};
          const workspaceOverrides = workspaceConfig.overrides ?? {};
          const configuredReleaseRepository = yield* Config.String(
            "T3_PI_OMP_RELEASE_REPOSITORY",
          ).pipe(Config.option);
          const repository =
            profile === "pi-omp"
              ? Option.getOrElse(configuredReleaseRepository, () => "").trim() ||
                identity.desktopUpdateRepository ||
                serverPackageJson.repository.url
              : serverPackageJson.repository.url;
          // The bundle inlines everything else, including workspace packages npm can't resolve.
          const dependencies = selectCliRuntimeExternalDependencies(
            resolveCatalogDependencies(
              { ...serverPackageJson.dependencies },
              workspaceCatalog,
              "apps/server",
            ),
          );
          const overrides = resolveNpmCompatibleOverrides(
            workspaceOverrides,
            workspaceCatalog,
            "apps/server",
          );
          for (const [name, version] of Object.entries(overrides)) {
            if (Object.hasOwn(dependencies, name)) dependencies[name] = version;
          }
          const pkg: PublishPackageJson = {
            name: identity.packageName,
            repository: {
              ...serverPackageJson.repository,
              url: repository.startsWith("https://")
                ? repository
                : `https://github.com/${repository}`,
            },
            bin: { [identity.cliBinaryName]: "./dist/bin.mjs" },
            type: serverPackageJson.type,
            version,
            engines: { ...serverPackageJson.engines },
            files: [...serverPackageJson.files],
            dependencies,
            overrides,
          };
          const packageJson = yield* encodePackageJson(pkg);
          return {
            packageJson: `${packageJson}\n`,
            originalPackageJson: yield* fs.readFile(packageJsonPath),
          };
        }),
        (resource) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(packageJsonPath, resource.packageJson);
            if (Option.isSome(config.packDestination)) {
              const destination = path.resolve(repoRoot, config.packDestination.value);
              yield* fs.makeDirectory(destination, { recursive: true });
              const args = ["pack", "--pack-destination", destination];
              const spawnCommand = yield* resolveSpawnCommand("npm", args);
              yield* Effect.log(`[cli] Running: npm ${args.join(" ")}`);
              yield* runCommand(
                ChildProcess.make(spawnCommand.command, spawnCommand.args, {
                  cwd: serverDir,
                  stdout: config.verbose ? "inherit" : "ignore",
                  stderr: "inherit",
                  shell: spawnCommand.shell,
                }),
              );
              return;
            }

            const args = [
              "pm",
              "publish",
              "--filter",
              parseProductProfile(config.profile) === "pi-omp" ? "t3-pi-omp" : "t3",
              "--access",
              config.access,
              "--tag",
              config.tag,
              "--no-git-checks",
            ];
            if (config.provenance) args.push("--provenance");
            if (config.dryRun) args.push("--dry-run");
            const spawnCommand = yield* resolveSpawnCommand("vp", args);
            yield* Effect.log(`[cli] Running: vp ${args.join(" ")}`);
            yield* runCommand(
              ChildProcess.make(spawnCommand.command, spawnCommand.args, {
                cwd: repoRoot,
                stdout: config.verbose ? "inherit" : "ignore",
                stderr: "inherit",
                shell: spawnCommand.shell,
              }),
            );
          }),
        (resource) => fs.writeFile(packageJsonPath, resource.originalPackageJson),
      );
    }),
).pipe(
  Command.withDescription("Publish platform tarballs or a profile-specific server package to npm."),
);

const cliIdentity = resolveProductIdentity(
  parseProductProfile(process.env.T3_PRODUCT_PROFILE ?? "pi-omp"),
);
const cli = Command.make(cliIdentity.cliBinaryName).pipe(
  Command.withDescription(`${cliIdentity.baseName} server build & publish CLI.`),
  Command.withSubcommands([buildCmd, buildExeCmd, publishCmd]),
);

Command.run(cli, { version: "0.0.0" }).pipe(
  Effect.scoped,
  Effect.provide([Logger.layer([Logger.consolePretty()]), NodeServices.layer]),
  NodeRuntime.runMain,
);
