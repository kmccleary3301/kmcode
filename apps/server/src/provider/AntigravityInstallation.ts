// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest or free-space query.
import * as EffectNodeStream from "@effect/platform-node/NodeStream";
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import {
  HostProcessArchitecture,
  HostProcessEnvironment,
  HostProcessPlatform,
} from "@t3tools/shared/hostProcess";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ChildProcess from "effect/process/ChildProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import {
  ANTIGRAVITY_CLI_MANIFEST_BASE,
  antigravityCliTarget,
  parseAntigravityCliRelease,
  type AntigravityCliReleaseAsset,
} from "./antigravityCliRelease.ts";
import { openZipArchive } from "../zipArchive.ts";
import { antigravityServesT3Code, makeAntigravityAcpRuntime } from "./acp/AntigravityAcpSupport.ts";
import {
  buildAntigravityAcpSpawnInput,
  prepareAntigravityProfile,
} from "./antigravityAuthSupport.ts";
import { type AntigravityReleaseAsset } from "./antigravityRelease.ts";
import { resolveAntigravityUserHome } from "./Drivers/AntigravitySkills.ts";
import {
  isLauncherExecutable,
  localBinaryFingerprint,
  makeLocalBinaryProbeCache,
} from "./localBinaryProbe.ts";
import * as ModelManifest from "./ModelManifest.ts";
import { resolveProviderCompatibility } from "./providerCompatibility.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const DOWNLOAD_TIMEOUT = "45 minutes";
const VALIDATION_TIMEOUT = "90 seconds";
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 512 * 1024 * 1024;
const MAX_TAR_LISTING_BYTES = 8 * 1024;
const PROBE_MAX_OUTPUT_BYTES = 16 * 1024;
const UPDATE_CHECK_INTERVAL = 60 * 60 * 1000;
const FREE_SPACE_MARGIN = 256 * 1024 * 1024;
const RECORD_MAX_BYTES = 8 * 1024;
const RELEASE_RECORD = ".install-complete.json";

const ReleaseId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const ActiveRelease = Schema.Struct({ releaseId: ReleaseId });
const InstalledRelease = Schema.Struct({
  releaseId: ReleaseId,
  version: Schema.String,
  executable: Schema.Struct({ name: Schema.String, bytes: Schema.Number }),
  harness: Schema.NullOr(Schema.Struct({ name: Schema.String, bytes: Schema.Number })),
});
type InstalledRelease = typeof InstalledRelease.Type;
const encodeActiveRelease = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));
const encodeInstalledRelease = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));

export class AntigravityInstallationError extends Schema.TaggedError<AntigravityInstallationError>()(
  "AntigravityInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}
const isInstallationError = Schema.is(AntigravityInstallationError);

export interface AntigravityExecutable {
  readonly executablePath: string;
  readonly harnessPath: string | null;
  readonly source: "override" | "managed" | "path";
  readonly version: string | null;
  readonly managedVersionDirectory: string | null;
}

interface AntigravityInstallationService {
  readonly managedDirectory: string;
  readonly supported: boolean;
  readonly resolve: (
    binaryPath?: string,
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable, AntigravityInstallationError>;
  /** Hold the lease until the spawned process has exited. */
  readonly acquire: (
    binaryPath?: string,
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable, AntigravityInstallationError, Scope.Scope>;
  readonly start: Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly latestVersion: Effect.Effect<string | null>;
  readonly latestVersionChanges: Stream.Stream<string | null>;
  readonly checkForUpdate: Effect.Effect<void>;
  /** Re-fetches Google's raw CLI channel version, even if withdrawn, for update-runner checks. */
  readonly fetchChannelVersion: Effect.Effect<string | null>;
  readonly invalidateUpdateCheck: Effect.Effect<void>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, AntigravityInstallationError>;
}

export class AntigravityInstallation extends Context.Service<
  AntigravityInstallation,
  AntigravityInstallationService
>()("t3/provider/AntigravityInstallation") {
  static readonly layer = Layer.effect(
    AntigravityInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const settings = yield* ServerSettings.ServerSettingsService;
      return yield* makeAntigravityInstallation({
        baseDir: config.baseDir,
        updateChecksEnabled: settings.getSettings.pipe(
          Effect.map((value) => value.enableProviderUpdateChecks),
          Effect.orElseSucceed(() => false),
        ),
      });
    }),
  );
}

export interface AntigravityInstallationOptions {
  readonly baseDir: string;
  readonly releaseAsset?: AntigravityReleaseAsset | AntigravityCliReleaseAsset | null;
  readonly updateChecksEnabled?: Effect.Effect<boolean>;
  readonly validate?: (
    executable: AntigravityExecutable,
    expectedVersion: string,
  ) => Effect.Effect<void, AntigravityInstallationError, Scope.Scope>;
}

const installationError = (operation: string, detail: string, cause?: unknown) =>
  new AntigravityInstallationError({
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);

function executableNames(platform: NodeJS.Platform) {
  return platform === "win32"
    ? { executable: "agy_acp_server.exe", harness: "localharness_external.exe" }
    : { executable: "agy_acp_server.par", harness: "localharness_external" };
}

function isAntigravityCli(...candidates: ReadonlyArray<string>) {
  return candidates.some((candidate) =>
    /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/iu.test(candidate.split(/[\\/]/u).at(-1) ?? ""),
  );
}

function parseAntigravityCliVersion(output: string): string | null {
  const match = /^(?:v|agy_acp_server_)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(output.trim());
  return match?.[1] ?? null;
}

/** Hashes `env`, or only the keys that differ from `base`; null when nothing differs. */
function hashProbeEnvironment(env: NodeJS.ProcessEnv, base?: NodeJS.ProcessEnv): string | null {
  if (env === base) return null;
  // Spreading process.env reads every value; list its keys alone and read values once below.
  const keys =
    base === undefined
      ? Object.keys(env)
      : [...new Set([...Reflect.ownKeys(base), ...Reflect.ownKeys(env)])].filter(
          (key): key is string => typeof key === "string",
        );
  const entries = keys
    .filter((key) => (base === undefined ? env[key] !== undefined : env[key] !== base[key]))
    .toSorted()
    .map((key) => [key, env[key] ?? null]);
  if (base !== undefined && entries.length === 0) return null;
  return NodeCrypto.createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function expandHomePath(
  value: string,
  homeDirectory: string,
  path: Pick<Path.Path, "join">,
): string {
  if (value === "~") return homeDirectory;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homeDirectory, value.slice(2));
  }
  return value;
}

interface ProbedExternalAntigravity {
  readonly version: string | null;
  readonly supportsAcp: boolean;
  readonly retryable?: boolean;
}

function isRunning(state: ProviderInstallState) {
  return (
    state.phase === "downloading" || state.phase === "extracting" || state.phase === "verifying"
  );
}

export const makeAntigravityInstallation = Effect.fn("AntigravityInstallation.make")(function* (
  options: AntigravityInstallationOptions,
) {
  const manifestService = yield* ModelManifest.ModelManifest;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcessPlatform;
  const arch = yield* HostProcessArchitecture;
  const environment = yield* HostProcessEnvironment;
  const homeDirectory = resolveAntigravityUserHome(platform, environment);
  let releaseAsset = options.releaseAsset ?? null;
  const supported =
    options.releaseAsset === undefined
      ? antigravityCliTarget(platform, arch) !== null
      : options.releaseAsset !== null;
  const names = executableNames(platform);
  const managedDirectory = path.join(
    options.baseDir,
    "tools",
    "antigravity-acp",
    `${platform}-${arch}`,
  );
  const versionsDirectory = path.join(managedDirectory, "versions");
  const activePath = path.join(managedDirectory, "active.json");
  const manifestVersion = yield* SubscriptionRef.make<string | null>(releaseAsset?.version ?? null);
  // Keep the probe cache outside managedDirectory so PATH-only installs leave canRemove false.
  const localProbeCache = makeLocalBinaryProbeCache<ProbedExternalAntigravity>({
    probePath: path.join(options.baseDir, "tools", "antigravity-local-probe.json"),
    fs,
    path,
    toPersisted: (probed) =>
      probed.supportsAcp && probed.version !== null && !probed.retryable ? probed.version : null,
    fromPersisted: (version) => ({ version, supportsAcp: true }),
    shouldRetry: (probed) => probed?.retryable === true,
  });
  const gate = yield* Semaphore.make(1);
  const refreshLock = yield* Semaphore.make(1);
  const leases = new Map<string, number>();
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes:
      releaseAsset !== null && "archiveBytes" in releaseAsset ? releaseAsset.archiveBytes : null,
    version: releaseAsset?.version ?? null,
    source: null,
    installedVersion: null,
    executablePath: null,
    canRemove: false,
    message: null,
  });

  const isWithdrawn = Effect.fn("AntigravityInstallation.isWithdrawn")(function* (version: string) {
    const manifest = yield* manifestService.current;
    const status = (
      resolveProviderCompatibility(manifest.compatibility, DRIVER, version) ??
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        DRIVER,
        version,
      )
    )?.status;
    return status === "broken" || status === "unsupported";
  });
  const ensureEligible = Effect.fn("AntigravityInstallation.ensureEligible")(function* (
    version: string,
  ) {
    if (yield* isWithdrawn(version)) {
      return yield* installationError(
        "verify",
        "This Antigravity release was withdrawn. Check for updates and try again.",
      );
    }
  });

  const readRecord = Effect.fn("AntigravityInstallation.readRecord")(function* <A>(
    filePath: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(filePath);
    if (info.type !== "File" || Number(info.size) > RECORD_MAX_BYTES) {
      return yield* installationError(
        "resolve",
        "The managed runtime record is invalid. Reinstall Antigravity.",
      );
    }
    const contents = yield* fs.readFileString(filePath);
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(contents);
  });

  const executableFile = Effect.fn("AntigravityInstallation.executableFile")(function* (
    filePath: string,
    bytes?: number,
  ) {
    const info = yield* fs.stat(filePath).pipe(Effect.option);
    return (
      Option.isSome(info) &&
      info.value.type === "File" &&
      (bytes === undefined || Number(info.value.size) === bytes) &&
      (platform === "win32" || (info.value.mode & 0o111) !== 0)
    );
  });

  const completedRelease = Effect.fn("AntigravityInstallation.completedRelease")(function* (
    releaseId: string,
  ) {
    const directory = path.join(versionsDirectory, releaseId);
    const record = yield* readRecord(path.join(directory, RELEASE_RECORD), InstalledRelease);
    if (
      record.releaseId !== releaseId ||
      (record.harness === null
        ? record.executable.name !== (platform === "win32" ? "agy.exe" : "antigravity")
        : record.executable.name !== names.executable || record.harness.name !== names.harness) ||
      !Number.isSafeInteger(record.executable.bytes) ||
      record.executable.bytes <= 0 ||
      (record.harness !== null &&
        (!Number.isSafeInteger(record.harness.bytes) || record.harness.bytes <= 0)) ||
      !record.version.trim() ||
      !(yield* executableFile(
        path.join(directory, record.executable.name),
        record.executable.bytes,
      )) ||
      (record.harness !== null &&
        !(yield* executableFile(path.join(directory, record.harness.name), record.harness.bytes)))
    ) {
      return yield* installationError(
        "resolve",
        "The managed Antigravity runtime is incomplete. Reinstall it.",
      );
    }
    return {
      executablePath: path.join(directory, record.executable.name),
      harnessPath: record.harness === null ? null : path.join(directory, record.harness.name),
      source: "managed",
      version: record.version,
      managedVersionDirectory: directory,
    } satisfies AntigravityExecutable;
  });

  const isManagedVersionCandidate = Effect.fn("AntigravityInstallation.isManagedVersionCandidate")(
    function* (realExecutablePath: string) {
      const realVersions = yield* fs.realPath(versionsDirectory).pipe(Effect.option);
      const directory = path.dirname(realExecutablePath);
      return (
        Option.isSome(realVersions) &&
        path.dirname(directory) === realVersions.value &&
        /^[a-f0-9]{64}$/u.test(path.basename(directory))
      );
    },
  );

  const isInsideManagedDirectory = Effect.fn("AntigravityInstallation.isInsideManagedDirectory")(
    function* (realExecutablePath: string) {
      const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
      const root = Option.getOrElse(realManaged, () => managedDirectory);
      return realExecutablePath.startsWith(`${root}${path.sep}`);
    },
  );

  const runExternalProbeCommand = Effect.fn("AntigravityInstallation.runExternalProbeCommand")(
    function* (
      executablePath: string,
      args: ReadonlyArray<string>,
      processEnvironment: NodeJS.ProcessEnv,
      collectStdout: boolean,
    ) {
      const spawnEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(processEnvironment)) {
        if (value !== undefined) spawnEnv[key] = value;
      }
      spawnEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
      const resolved = yield* resolveSpawnCommand(executablePath, args, { env: spawnEnv }).pipe(
        Effect.provideService(HostProcessPlatform, platform),
      );
      const child = yield* spawner.spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          env: spawnEnv,
          extendEnv: false,
          shell: resolved.shell,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          // Escalate past SIGTERM so a hung PATH binary cannot stall scoped cleanup or hold `gate`.
          forceKillAfter: "1 second",
        }),
      );
      return yield* Effect.all(
        [
          collectStdout
            ? collectUint8StreamText({
                stream: child.stdout,
                maxBytes: PROBE_MAX_OUTPUT_BYTES,
              }).pipe(Effect.map((result) => (result.truncated ? null : result.text)))
            : Stream.runDrain(child.stdout).pipe(Effect.as("")),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
    },
    Effect.scoped,
    Effect.timeoutOption("5 seconds"),
    // Timeouts and nonzero exits can be transient (cold start, antivirus), so retry after the cooldown.
    Effect.map((result) =>
      Option.isSome(result) && Number(result.value[1]) === 0
        ? { output: result.value[0], retryable: false }
        : { output: null, retryable: true },
    ),
    // Node throws ENOEXEC synchronously for non-executable-format files, which Effect surfaces as a defect.
    Effect.catchDefect(() => Effect.succeed({ output: null, retryable: false })),
    // Transient spawn/stream errors retry after the cooldown instead of poisoning the cache.
    Effect.orElseSucceed(() => ({ output: null, retryable: true })),
  );

  // Hashing reads every process.env value, each a scan of the environment. Launcher results
  // expire after their TTL and rerun with the live env, so an env object's hash can be reused.
  const launcherEnvironmentHashes = new WeakMap<NodeJS.ProcessEnv, string | null>();
  const launcherEnvironmentHash = (processEnvironment: NodeJS.ProcessEnv) => {
    const cached = launcherEnvironmentHashes.get(processEnvironment);
    if (cached !== undefined) return cached;
    const hash = hashProbeEnvironment(processEnvironment);
    launcherEnvironmentHashes.set(processEnvironment, hash);
    return hash;
  };

  const probeExternalVersion = Effect.fn("AntigravityInstallation.probeExternalVersion")(
    function* (
      executablePath: string,
      realExecutablePath: string,
      processEnvironment: NodeJS.ProcessEnv,
    ) {
      const info = yield* fs.stat(realExecutablePath);
      const launcher = yield* isLauncherExecutable({
        realExecutablePath,
        platform,
        fs,
        path,
      });
      // Instances share this cache, so scope results to what can change them: the whole env for
      // launchers, and an instance's env overrides (such as LD_LIBRARY_PATH) for native binaries.
      const envHash = launcher
        ? launcherEnvironmentHash(processEnvironment)
        : hashProbeEnvironment(processEnvironment, environment);
      const fingerprint = localBinaryFingerprint({ realExecutablePath, info, extra: envHash });
      const probed = yield* localProbeCache.probe({
        executablePath,
        ...(envHash === null ? {} : { cacheKey: `${executablePath}\0${envHash}` }),
        fingerprint,
        persists: !launcher,
        run: Effect.gen(function* () {
          const versionResult = yield* runExternalProbeCommand(
            executablePath,
            ["--version"],
            processEnvironment,
            true,
          );
          if (versionResult.retryable) {
            return {
              version: null,
              supportsAcp: false,
              retryable: true,
            } satisfies ProbedExternalAntigravity;
          }
          const version =
            versionResult.output === null ? null : parseAntigravityCliVersion(versionResult.output);
          if (version === null) return null;
          const acpResult = yield* runExternalProbeCommand(
            executablePath,
            ["acp", "--help"],
            processEnvironment,
            false,
          );
          return {
            version,
            supportsAcp: acpResult.output !== null,
            ...(acpResult.retryable ? { retryable: true } : {}),
          } satisfies ProbedExternalAntigravity;
        }),
      });
      return probed === null || probed.version === null
        ? null
        : { version: probed.version, supportsAcp: probed.supportsAcp };
    },
    Effect.orElseSucceed(() => null),
  );

  const isCompatiblePathVersion = Effect.fn("AntigravityInstallation.isCompatiblePathVersion")(
    function* (version: string) {
      return !(yield* isWithdrawn(version)) && antigravityServesT3Code(version);
    },
  );

  const fromExternal = Effect.fn("AntigravityInstallation.fromExternal")(function* (
    candidate: string,
    source: "override" | "path",
  ) {
    if (!(yield* executableFile(candidate))) return null;
    const executablePath = yield* fs.realPath(candidate);
    const directory = path.dirname(executablePath);
    if (yield* isManagedVersionCandidate(executablePath)) {
      const installed = yield* completedRelease(path.basename(directory));
      return { ...installed, source } satisfies AntigravityExecutable;
    }
    if (isAntigravityCli(candidate, executablePath)) {
      return {
        executablePath: candidate,
        harnessPath: null,
        source,
        version: null,
        managedVersionDirectory: null,
      } satisfies AntigravityExecutable;
    }
    const harnessPath = path.join(directory, names.harness);
    if (!(yield* executableFile(harnessPath))) return null;
    return {
      executablePath,
      harnessPath,
      source,
      version: null,
      managedVersionDirectory: null,
    } satisfies AntigravityExecutable;
  });

  const commandPath = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcessPlatform, platform),
      Effect.orElseSucceed(() => null),
    );

  const commandCandidates = Effect.fn("AntigravityInstallation.commandCandidates")(function* (
    command: string,
    processEnvironment: NodeJS.ProcessEnv,
  ) {
    if (path.isAbsolute(command) || command.includes("/") || command.includes("\\")) {
      const resolved = yield* commandPath(command, processEnvironment);
      return resolved === null ? [path.resolve(command)] : [resolved];
    }
    // Copy only what the PATH search reads: copying process.env scans the environment per key.
    const searchEnvironment: NodeJS.ProcessEnv = {};
    let pathValue: string | undefined;
    if (platform === "win32") {
      const keys = Object.keys(processEnvironment);
      const pathKey = keys.findLast((key) => key.toUpperCase() === "PATH");
      pathValue = pathKey === undefined ? undefined : processEnvironment[pathKey];
      for (const key of keys) {
        if (key.toUpperCase() === "PATHEXT") searchEnvironment[key] = processEnvironment[key];
      }
    } else {
      pathValue = processEnvironment.PATH;
    }
    const candidates: string[] = [];
    for (const rawEntry of (pathValue ?? "").split(platform === "win32" ? ";" : ":")) {
      const entry = rawEntry.trim().replace(/^"|"$/gu, "");
      if (entry.length === 0) continue;
      const resolved = yield* commandPath(command, { ...searchEnvironment, PATH: entry });
      if (resolved !== null) candidates.push(resolved);
    }
    return candidates;
  });

  const resolveManaged = Effect.fn("AntigravityInstallation.resolveManaged")(function* () {
    if (!(yield* fs.exists(activePath))) return null;
    const active = yield* readRecord(activePath, ActiveRelease);
    const installed = yield* completedRelease(active.releaseId);
    if (yield* isWithdrawn(installed.version)) {
      return yield* installationError(
        "resolve",
        `Antigravity ${installed.version} no longer works with this KM Code release. Update it in Antigravity setup.`,
      );
    }
    return installed;
  });

  const resolveOverride = Effect.fn("AntigravityInstallation.resolveOverride")(function* (
    override: string,
    processEnvironment: NodeJS.ProcessEnv,
  ) {
    for (const candidate of yield* commandCandidates(override, processEnvironment)) {
      const selected = yield* fromExternal(candidate, "override");
      if (selected) return selected;
    }
    return yield* installationError(
      "resolve",
      "The custom Antigravity executable or its legacy harness sibling is missing or not executable.",
    );
  });

  const resolvePath = Effect.fn("AntigravityInstallation.resolvePath")(function* (
    processEnvironment: NodeJS.ProcessEnv,
  ) {
    let incompatible: AntigravityExecutable | null = null;
    let unversioned: AntigravityExecutable | null = null;
    for (const candidate of yield* commandCandidates("agy", processEnvironment)) {
      if (!(yield* executableFile(candidate))) continue;
      const resolved = yield* fs.realPath(candidate).pipe(Effect.option);
      if (Option.isNone(resolved)) continue;
      const realExecutablePath = resolved.value;
      if (yield* isInsideManagedDirectory(realExecutablePath)) continue;
      if (!isAntigravityCli(candidate, realExecutablePath)) continue;
      const probed = yield* probeExternalVersion(candidate, realExecutablePath, processEnvironment);
      if (probed === null) {
        // A failed or slow probe must not hide a PATH CLI; the ACP handshake still checks its version.
        unversioned ??= {
          executablePath: candidate,
          harnessPath: null,
          source: "path",
          version: null,
          managedVersionDirectory: null,
        };
        continue;
      }
      const executable = {
        executablePath: candidate,
        harnessPath: null,
        source: "path" as const,
        version: probed.version,
        managedVersionDirectory: null,
      } satisfies AntigravityExecutable;
      const compatible = yield* isCompatiblePathVersion(probed.version);
      if (probed.supportsAcp && compatible) {
        return { _tag: "compatible" as const, executable };
      }
      // Keep older CLIs that predate `acp --help` as incompatible candidates so setup can offer `agy update`.
      if (probed.supportsAcp || !compatible) {
        incompatible ??= executable;
      } else {
        // `acp --help` failed or timed out on a supported version: keep it usable but unverified.
        unversioned ??= { ...executable, version: null };
      }
    }
    const fallback = incompatible ?? unversioned;
    return fallback === null ? null : { _tag: "incompatible" as const, executable: fallback };
  });

  const resolve: AntigravityInstallationService["resolve"] = Effect.fn(
    "AntigravityInstallation.resolve",
  )(
    function* (binaryPath?: string, processEnvironment = environment) {
      const override = expandHomePath(binaryPath?.trim() ?? "", homeDirectory, path);
      if (override) {
        return yield* resolveOverride(override, processEnvironment);
      }
      const fromPath = yield* resolvePath(processEnvironment);
      if (fromPath?._tag === "compatible") return fromPath.executable;
      const managed = yield* resolveManaged();
      if (managed !== null) return managed;
      if (fromPath !== null) return fromPath.executable;
      for (const candidate of yield* commandCandidates(names.executable, processEnvironment)) {
        const selected = yield* fromExternal(candidate, "path");
        if (selected) return selected;
      }
      return yield* installationError(
        "resolve",
        supported
          ? "Antigravity ACP runtime is not installed. Install it in this environment's provider settings or set a custom ACP executable path. The Antigravity app, IDE, and CLI are separate installations."
          : `Google does not publish an Antigravity runtime for ${platform}-${arch}. Use a supported environment or a custom executable.`,
      );
    },
    Effect.mapError(
      wrapFailure(
        "resolve",
        "Could not read the Antigravity installation. Reinstall it or set a custom executable path.",
      ),
    ),
  );

  const acquire = (binaryPath?: string, processEnvironment?: NodeJS.ProcessEnv) =>
    Effect.acquireRelease(
      gate.withPermit(
        Effect.gen(function* () {
          const executable = yield* resolve(binaryPath, processEnvironment);
          const directory = executable.managedVersionDirectory;
          if (directory) leases.set(directory, (leases.get(directory) ?? 0) + 1);
          return executable;
        }),
      ),
      (executable) =>
        gate.withPermit(
          Effect.sync(() => {
            const directory = executable.managedVersionDirectory;
            if (!directory) return;
            const remaining = (leases.get(directory) ?? 1) - 1;
            if (remaining > 0) leases.set(directory, remaining);
            else leases.delete(directory);
          }),
        ),
    );

  const validate =
    options.validate ??
    Effect.fn("AntigravityInstallation.validate")(
      function* (executable: AntigravityExecutable, expectedVersion: string) {
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-validate-",
        });
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          platform,
          baseEnv: environment,
          // The profile is scoped, so it cleans up the unpack; a shallow
          // root keeps it under Windows' path limit.
          tempDirectory: profileDirectory,
        });
        const runtime = yield* makeAntigravityAcpRuntime({
          spawn: buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd: profileDirectory,
            baseEnv: environment,
          }),
          cwd: profileDirectory,
          childProcessSpawner: spawner,
          clientInfo: { name: "t3-code", version: "0.0.0" },
        });
        const initialized = yield* runtime.initialize();
        if (
          (executable.harnessPath === null
            ? initialized.agentInfo?.name !== "Antigravity ACP Server"
            : initialized.agentInfo?.name !== "antigravity-acp") ||
          initialized.agentInfo?.version !== expectedVersion ||
          // Antigravity 1.1.1 can report protocol 2 with legacy ACP; choose wire format from the response shape.
          (initialized.protocolVersion !== 1 && initialized.protocolVersion !== 2) ||
          initialized.agentCapabilities?.loadSession !== true ||
          !initialized.agentCapabilities.sessionCapabilities?.resume ||
          !initialized.agentCapabilities.auth?.logout ||
          !initialized.authMethods?.some((method) => method.id === "oauth-personal")
        ) {
          return yield* installationError(
            "verify",
            "The downloaded runtime did not identify as the expected Google Antigravity release.",
          );
        }
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.mapError(
        wrapFailure(
          "verify",
          "The downloaded Antigravity runtime could not start in this environment.",
        ),
      ),
    );

  const install = Effect.fn("AntigravityInstallation.install")(
    function* (asset: AntigravityReleaseAsset | AntigravityCliReleaseAsset) {
      yield* ensureEligible(asset.version);
      const cli = "sha512" in asset;
      // Existing records use 64-character IDs, including native SHA-512 prefixes.
      const releaseId = cli ? asset.sha512.slice(0, 64) : asset.sha256;
      const archiveBytes = cli ? null : asset.archiveBytes;
      yield* resolveNodeExecutable("Antigravity", environment).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcessPlatform, platform),
        Effect.mapError((cause) =>
          installationError("verify", nodeRuntimeUnavailableMessage("Antigravity"), cause),
        ),
      );
      const report = (phase: ProviderInstallState["phase"], message: string | null) =>
        SubscriptionRef.update(state, (current) => ({ ...current, phase, message }));
      yield* fs.makeDirectory(versionsDirectory, { recursive: true });
      yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove: true }));
      const destination = path.join(versionsDirectory, releaseId);
      const activate = Effect.fn("AntigravityInstallation.activate")(
        function* () {
          yield* ensureEligible(asset.version);
          const pointerDirectory = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: "active.json.",
          });
          const pointerPath = path.join(pointerDirectory, "contents.tmp");
          yield* fs.writeFileString(pointerPath, yield* encodeActiveRelease({ releaseId }), {
            flag: "wx",
            mode: 0o600,
          });
          yield* fs.rename(pointerPath, activePath);
          // The pointer commits the install. Later temp cleanup cannot undo it.
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                phase: "succeeded",
                source: "managed",
                installedVersion: asset.version,
                executablePath: path.join(destination, asset.executable.name),
                message: null,
              }) satisfies ProviderInstallState,
          );
        },
        Effect.scoped,
        Effect.mapError(
          wrapFailure(
            "activate",
            "Could not activate Antigravity. The previous runtime is unchanged. Check for locked files and try again.",
          ),
        ),
        Effect.uninterruptible,
      );

      if (yield* fs.exists(destination)) {
        const existing = yield* completedRelease(releaseId);
        if (existing.version !== asset.version) {
          return yield* installationError(
            "verify",
            "The existing managed release has the wrong version. Remove it before reinstalling.",
          );
        }
        yield* report("verifying", "Checking the installed runtime.");
        yield* validate(existing, asset.version).pipe(
          Effect.scoped,
          Effect.timeout(VALIDATION_TIMEOUT),
        );
        yield* activate();
        return;
      }

      const available = yield* Effect.tryPromise(() =>
        NodeFSP.statfs(versionsDirectory, { bigint: true }),
      ).pipe(Effect.option);
      const required = cli
        ? MAX_DOWNLOAD_BYTES + MAX_EXECUTABLE_BYTES + FREE_SPACE_MARGIN
        : asset.archiveBytes + asset.executable.bytes + asset.harness.bytes + FREE_SPACE_MARGIN;
      if (
        Option.isSome(available) &&
        available.value.bavail * available.value.bsize < BigInt(required)
      ) {
        return yield* installationError(
          "download",
          `Antigravity needs at least ${Math.ceil(required / 1024 / 1024)} MiB of free space to install.`,
        );
      }
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: versionsDirectory,
        prefix: ".install-",
      });
      const archivePath = path.join(staging, "download.zip");
      const pairDirectory = path.join(staging, "runtime");
      yield* fs.makeDirectory(pairDirectory);
      const hash = NodeCrypto.createHash(cli ? "sha512" : "sha256");
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      yield* Effect.gen(function* () {
        const response = yield* http
          .execute(HttpClientRequest.get(asset.url))
          .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
        // dl.google.com may gzip the zip: content-length is encoded, while byte/hash checks use decoded data.
        const contentLength = response.headers["content-length"];
        const contentEncoding = response.headers["content-encoding"]?.trim().toLowerCase();
        const identityBody = contentEncoding === undefined || contentEncoding === "identity";
        if (
          identityBody &&
          contentLength !== undefined &&
          archiveBytes !== null &&
          Number(contentLength) !== archiveBytes
        ) {
          return yield* installationError(
            "download",
            "The Antigravity download size did not match the pinned release.",
          );
        }
        if (cli && contentLength !== undefined) {
          const parsedTotalBytes = /^\d+$/u.test(contentLength.trim())
            ? Number.parseInt(contentLength.trim(), 10)
            : null;
          const totalBytes =
            parsedTotalBytes !== null &&
            parsedTotalBytes > 0 &&
            parsedTotalBytes <= MAX_DOWNLOAD_BYTES
              ? parsedTotalBytes
              : null;
          if (totalBytes !== null) {
            yield* SubscriptionRef.update(state, (current) => ({ ...current, totalBytes }));
          }
        }
        yield* response.stream.pipe(
          Stream.tap((chunk) =>
            Effect.gen(function* () {
              downloadedBytes += chunk.byteLength;
              if (downloadedBytes > (archiveBytes ?? MAX_DOWNLOAD_BYTES)) {
                return yield* installationError(
                  "download",
                  "The Antigravity download exceeded its allowed size.",
                );
              }
              hash.update(chunk);
              const now = yield* Clock.currentTimeMillis;
              if (now - lastProgressAt >= 250 || downloadedBytes === archiveBytes) {
                lastProgressAt = now;
                yield* SubscriptionRef.update(state, (current) => ({
                  ...current,
                  downloadedBytes,
                }));
              }
            }),
          ),
          Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
        );
      }).pipe(Effect.timeout(DOWNLOAD_TIMEOUT));
      if (
        (archiveBytes !== null && downloadedBytes !== archiveBytes) ||
        hash.digest("hex") !== (cli ? asset.sha512 : asset.sha256)
      ) {
        return yield* installationError(
          "download",
          "The Antigravity download failed its size or checksum check. Nothing was installed.",
        );
      }

      yield* report("extracting", "Extracting the verified runtime.");
      if (cli) {
        const executablePath = path.join(pairDirectory, asset.executable.name);
        if (asset.format === "executable") {
          yield* fs.copyFile(archivePath, executablePath);
        } else {
          const tar = cliArchiveTarCommand(platform, environment);
          const readTarListing = (args: ReadonlyArray<string>) =>
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(tar, args, { stdout: "pipe", stderr: "ignore" }),
              );
              let listingBytes = 0;
              const listing = yield* child.stdout.pipe(
                Stream.tap((chunk) => {
                  listingBytes += chunk.byteLength;
                  return listingBytes > MAX_TAR_LISTING_BYTES
                    ? Effect.fail(
                        installationError(
                          "extract",
                          "The Antigravity archive listing is too large.",
                        ),
                      )
                    : Effect.void;
                }),
                Stream.decodeText(),
                Stream.runFold(
                  () => "",
                  (current, chunk) => current + chunk,
                ),
              );
              if ((yield* child.exitCode) !== 0) {
                return yield* installationError(
                  "extract",
                  "Could not inspect the Antigravity archive.",
                );
              }
              return listing;
            }).pipe(Effect.scoped);
          const list = yield* readTarListing(["-tzf", archivePath]);
          const types = yield* readTarListing(["-tvzf", archivePath]);
          if (
            list.trim() !== asset.executable.name ||
            types.trim().split(/\r?\n/u).length !== 1 ||
            !types.startsWith("-")
          ) {
            return yield* installationError(
              "extract",
              "The Antigravity archive must contain one regular executable.",
            );
          }
          yield* Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make(tar, ["-xOzf", archivePath, asset.executable.name], {
                stdout: "pipe",
                stderr: "ignore",
              }),
            );
            let extractedBytes = 0;
            yield* child.stdout.pipe(
              Stream.tap((chunk) => {
                extractedBytes += chunk.byteLength;
                return extractedBytes > MAX_EXECUTABLE_BYTES
                  ? Effect.fail(
                      installationError(
                        "extract",
                        "The Antigravity executable exceeded its size limit.",
                      ),
                    )
                  : Effect.void;
              }),
              Stream.run(fs.sink(executablePath, { flag: "wx", mode: 0o700 })),
            );
            if ((yield* child.exitCode) !== 0 || extractedBytes === 0) {
              return yield* installationError(
                "extract",
                "Could not extract the Antigravity executable.",
              );
            }
          }).pipe(Effect.scoped);
        }
      } else
        yield* Effect.gen(function* () {
          const archive = yield* openZipArchive(archivePath, (detail, cause) =>
            installationError("extract", detail, cause),
          );
          if (archive.entryCount !== 2) {
            return yield* installationError(
              "extract",
              "The archive must contain exactly the Antigravity executable and its harness.",
            );
          }
          const seen = new Set<string>();
          for (;;) {
            const entry = yield* archive.next;
            if (!entry) break;
            const expected = [asset.executable, asset.harness].find(
              (file) => file.name === entry.fileName,
            );
            const unixType = (entry.externalFileAttributes >>> 16) & 0o170000;
            if (
              !expected ||
              seen.has(entry.fileName) ||
              entry.fileName.includes("/") ||
              entry.fileName.includes("\\") ||
              (unixType !== 0 && unixType !== 0o100000) ||
              (entry.externalFileAttributes & 0x10) !== 0 ||
              (entry.generalPurposeBitFlag & 1) !== 0 ||
              ![0, 8].includes(entry.compressionMethod) ||
              entry.uncompressedSize !== expected.bytes
            ) {
              return yield* installationError(
                "extract",
                "The archive contains an unexpected, unsafe, or incorrectly sized member.",
              );
            }
            seen.add(entry.fileName);
            yield* Effect.gen(function* () {
              const readable = yield* archive.streamEntry(entry);
              let extractedBytes = 0;
              yield* EffectNodeStream.fromReadable<Uint8Array, AntigravityInstallationError>({
                evaluate: () => readable,
                onError: wrapFailure("extract", "Could not extract the Antigravity runtime."),
              }).pipe(
                Stream.tap((chunk) =>
                  Effect.gen(function* () {
                    extractedBytes += chunk.byteLength;
                    if (extractedBytes > expected.bytes) {
                      return yield* installationError(
                        "extract",
                        "An archive member exceeded its pinned size.",
                      );
                    }
                  }),
                ),
                Stream.run(
                  fs.sink(path.join(pairDirectory, entry.fileName), { flag: "wx", mode: 0o700 }),
                ),
              );
              if (extractedBytes !== expected.bytes) {
                return yield* installationError("extract", "An archive member was truncated.");
              }
            }).pipe(Effect.scoped);
          }
          if (!seen.has(asset.executable.name) || !seen.has(asset.harness.name)) {
            return yield* installationError(
              "extract",
              "The archive is missing the Antigravity executable or its harness.",
            );
          }
        }).pipe(Effect.scoped);
      yield* fs.remove(archivePath);
      const executablePath = path.join(pairDirectory, asset.executable.name);
      const harnessPath = cli ? null : path.join(pairDirectory, asset.harness.name);
      if (platform !== "win32") {
        yield* fs.chmod(executablePath, 0o755);
        if (harnessPath !== null) yield* fs.chmod(harnessPath, 0o755);
      }
      yield* report("verifying", "Checking the downloaded runtime.");
      yield* validate(
        {
          executablePath,
          harnessPath,
          source: "managed",
          version: asset.version,
          managedVersionDirectory: pairDirectory,
        },
        asset.version,
      ).pipe(Effect.scoped, Effect.timeout(VALIDATION_TIMEOUT));
      const record: InstalledRelease = {
        releaseId,
        version: asset.version,
        executable: {
          name: asset.executable.name,
          bytes: Number((yield* fs.stat(executablePath)).size),
        },
        harness:
          cli || harnessPath === null
            ? null
            : {
                name: asset.harness.name,
                bytes: Number((yield* fs.stat(harnessPath)).size),
              },
      };
      yield* fs.writeFileString(
        path.join(pairDirectory, RELEASE_RECORD),
        yield* encodeInstalledRelease(record),
        { flag: "wx", mode: 0o600 },
      );
      yield* fs.rename(pairDirectory, destination).pipe(
        Effect.catch((cause) =>
          completedRelease(releaseId).pipe(
            Effect.flatMap((existing) =>
              existing.version === asset.version
                ? validate(existing, asset.version).pipe(
                    Effect.scoped,
                    Effect.timeout(VALIDATION_TIMEOUT),
                  )
                : Effect.fail(
                    installationError(
                      "activate",
                      "Another installation published a different Antigravity release.",
                    ),
                  ),
            ),
            Effect.mapError(() =>
              installationError(
                "activate",
                "Could not publish the Antigravity runtime. The previous release is unchanged. Try again.",
                cause,
              ),
            ),
          ),
        ),
      );
      yield* activate();
    },
    Effect.scoped,
    Effect.mapError(
      wrapFailure(
        "install",
        "Could not install Antigravity. Check free disk space and directory access, then try again.",
      ),
    ),
  );

  let lastUpdateCheck: number | undefined;
  const currentEligibleReleaseVersion = Effect.gen(function* () {
    const asset = releaseAsset;
    return asset !== null && !(yield* isWithdrawn(asset.version)) ? asset.version : null;
  });

  const refreshRelease = Effect.fn("AntigravityInstallation.refreshRelease")(function* (
    explicit = false,
  ) {
    return yield* refreshLock.withPermit(
      Effect.gen(function* () {
        if (!supported) {
          yield* SubscriptionRef.set(manifestVersion, null);
          return { eligibleVersion: null, channelVersion: null };
        }
        if (options.releaseAsset !== undefined) {
          const eligibleVersion = yield* currentEligibleReleaseVersion;
          yield* SubscriptionRef.set(manifestVersion, eligibleVersion);
          return { eligibleVersion, channelVersion: releaseAsset?.version ?? null };
        }
        if (!explicit && !(yield* options.updateChecksEnabled ?? Effect.succeed(true))) {
          const current = yield* SubscriptionRef.get(manifestVersion);
          return { eligibleVersion: current, channelVersion: current };
        }
        const now = yield* Clock.currentTimeMillis;
        if (
          !explicit &&
          lastUpdateCheck !== undefined &&
          now - lastUpdateCheck < UPDATE_CHECK_INTERVAL
        ) {
          const current = yield* SubscriptionRef.get(manifestVersion);
          return { eligibleVersion: current, channelVersion: current };
        }
        lastUpdateCheck = now;
        const musl =
          platform === "linux" &&
          (yield* fs.exists(
            arch === "arm64" ? "/lib/libc.musl-aarch64.so.1" : "/lib/libc.musl-x86_64.so.1",
          ));
        const target = antigravityCliTarget(platform, arch, musl);
        if (target === null) {
          yield* SubscriptionRef.set(manifestVersion, null);
          return { eligibleVersion: null, channelVersion: null };
        }
        const latest = yield* http
          .execute(HttpClientRequest.get(`${ANTIGRAVITY_CLI_MANIFEST_BASE}/${target}.json`))
          .pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap((response) => response.json),
            Effect.map((json) => parseAntigravityCliRelease(json, platform, arch, musl)),
            Effect.timeout("10 seconds"),
            Effect.orElseSucceed(() => null),
          );
        if (latest === null) {
          const eligibleVersion = yield* currentEligibleReleaseVersion;
          yield* SubscriptionRef.set(manifestVersion, eligibleVersion);
          return { eligibleVersion, channelVersion: null };
        }
        if (yield* isWithdrawn(latest.version)) {
          releaseAsset = null;
          yield* SubscriptionRef.set(manifestVersion, null);
          yield* SubscriptionRef.updateEffect(state, (value) =>
            isRunning(value)
              ? Effect.succeed(value)
              : Effect.gen(function* () {
                  const keepInstalled =
                    value.installedVersion !== null &&
                    !(yield* isWithdrawn(value.installedVersion));
                  return {
                    ...value,
                    version: keepInstalled ? value.installedVersion : null,
                  };
                }),
          );
          return { eligibleVersion: null, channelVersion: latest.version };
        }
        releaseAsset = latest;
        yield* SubscriptionRef.set(manifestVersion, latest.version);
        yield* SubscriptionRef.updateEffect(state, (current) =>
          isRunning(current)
            ? Effect.succeed(current)
            : Effect.gen(function* () {
                const keepInstalled =
                  current.installedVersion !== null &&
                  compareSemverVersions(current.installedVersion, latest.version) > 0 &&
                  !(yield* isWithdrawn(current.installedVersion));
                return {
                  ...current,
                  version: keepInstalled ? current.installedVersion : latest.version,
                  totalBytes: null,
                };
              }),
        );
        return { eligibleVersion: latest.version, channelVersion: latest.version };
      }),
    );
  });

  const start = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    if (isRunning(current)) return current;
    yield* refreshRelease(true);
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (isRunning(current)) return current;
        if (!supported) {
          return yield* installationError(
            "start",
            `Google does not publish an Antigravity runtime for ${platform}-${arch}. Use a supported remote environment or a custom executable.`,
          );
        }
        const asset =
          releaseAsset !== null && !(yield* isWithdrawn(releaseAsset.version))
            ? releaseAsset
            : null;
        const installed = yield* resolveManaged().pipe(Effect.option);
        const reuse =
          Option.isSome(installed) &&
          installed.value !== null &&
          installed.value.harnessPath === null &&
          installed.value.version !== null &&
          (asset === null || compareSemverVersions(installed.value.version, asset.version) > 0)
            ? installed.value
            : undefined;
        if (asset === null && reuse === undefined) {
          return yield* installationError(
            "start",
            "Could not find a native Antigravity CLI release. Check the network connection and try again.",
          );
        }
        const operationId = yield* crypto.randomUUIDv4;
        const next: ProviderInstallState = {
          driver: DRIVER,
          operationId,
          phase: reuse === undefined ? "downloading" : "verifying",
          downloadedBytes: 0,
          totalBytes: asset !== null && "archiveBytes" in asset ? asset.archiveBytes : null,
          version: reuse?.version ?? asset?.version ?? null,
          source: current.source ?? null,
          installedVersion: current.installedVersion,
          executablePath: current.executablePath ?? null,
          canRemove: current.canRemove,
          message:
            reuse === undefined
              ? "Downloading Google's official Antigravity runtime."
              : "Checking the installed runtime.",
        };
        yield* SubscriptionRef.set(state, next);
        const work = (
          reuse !== undefined
            ? reuse.version === null
              ? Effect.fail(
                  installationError("verify", "The installed Antigravity version is unavailable."),
                )
              : validate(reuse, reuse.version).pipe(
                  Effect.scoped,
                  Effect.timeout(VALIDATION_TIMEOUT),
                  Effect.andThen(ensureEligible(reuse.version)),
                  Effect.andThen(
                    SubscriptionRef.update(
                      state,
                      (value) =>
                        ({
                          ...value,
                          phase: "succeeded",
                          source: "managed",
                          installedVersion: reuse.version,
                          executablePath: reuse.executablePath,
                          message: null,
                        }) satisfies ProviderInstallState,
                    ),
                  ),
                )
            : asset === null
              ? Effect.fail(
                  installationError(
                    "start",
                    "Could not find a native Antigravity CLI release. Check the network connection and try again.",
                  ),
                )
              : install(asset)
        ).pipe(
          Effect.mapError(
            wrapFailure("verify", "Could not verify the installed Antigravity runtime."),
          ),
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? SubscriptionRef.updateEffect(state, (value) =>
                  Effect.gen(function* () {
                    if (value.operationId !== operationId || value.phase === "succeeded")
                      return value;
                    const error = Cause.findErrorOption(exit.cause);
                    const cancelled = Cause.hasInterruptsOnly(exit.cause);
                    // A release withdrawn mid-install cannot be retried; offer what is still eligible.
                    const offerWithdrawn =
                      value.version !== null && (yield* isWithdrawn(value.version));
                    const keepInstalled =
                      value.installedVersion !== null &&
                      !(yield* isWithdrawn(value.installedVersion));
                    return {
                      ...value,
                      ...(offerWithdrawn
                        ? {
                            version:
                              (yield* currentEligibleReleaseVersion) ??
                              (keepInstalled ? value.installedVersion : null),
                          }
                        : {}),
                      phase: cancelled ? "cancelled" : "failed",
                      message: cancelled
                        ? "Installation cancelled. The previous runtime is unchanged."
                        : Option.isSome(error)
                          ? error.value.detail
                          : "Could not finish the Antigravity installation. Check disk space and directory access.",
                    } satisfies ProviderInstallState;
                  }),
                )
              : Effect.void,
          ),
          Effect.ignoreCause,
          Effect.ensuring(
            Effect.sync(() => {
              if (running?.operationId === operationId) running = undefined;
            }),
          ),
        );
        const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
        running = { operationId, fiber };
        return next;
      }).pipe(Effect.uninterruptible),
    );
  }).pipe(Effect.mapError(wrapFailure("start", "Could not start the Antigravity installation.")));
  const cancel = Effect.fn("AntigravityInstallation.cancel")(function* (operationId: string) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* installationError(
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        if (running?.operationId === operationId && isRunning(current)) {
          yield* Fiber.interrupt(running.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  const remove = Effect.fn("AntigravityInstallation.remove")(
    function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state)) || leases.size > 0) {
            return yield* installationError(
              "remove",
              "Stop Antigravity sessions and sign-in flows before removing its managed runtime.",
            );
          }
          const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
          if (Option.isSome(realManaged)) {
            for (const binaryPath of protectedBinaryPaths) {
              const trimmed = binaryPath.trim();
              if (!trimmed) continue;
              const expanded = expandHomePath(trimmed, homeDirectory, path);
              // Check protected managed paths without spawning external CLIs under the lock.
              const selected = yield* resolveOverride(expanded, environment).pipe(Effect.option);
              if (Option.isSome(selected) && selected.value.managedVersionDirectory) {
                return yield* installationError(
                  "remove",
                  "A provider instance has a custom path inside this managed runtime. Clear that path before removing it.",
                );
              }
              const resolved = yield* fs.realPath(expanded).pipe(Effect.option);
              const candidate = Option.getOrElse(resolved, () => path.resolve(expanded));
              if (candidate.startsWith(`${realManaged.value}${path.sep}`)) {
                return yield* installationError(
                  "remove",
                  "A provider instance has a custom path inside this managed runtime. Clear that path before removing it.",
                );
              }
            }
          }
          yield* fs.remove(managedDirectory, { recursive: true, force: true });
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                totalBytes: null,
                source: null,
                installedVersion: null,
                executablePath: null,
                canRemove: false,
                message: null,
              }) satisfies ProviderInstallState,
          );
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        "Could not remove the managed Antigravity runtime. Check for open processes and try again.",
      ),
    ),
  );

  yield* Effect.gen(function* () {
    const canRemove = yield* fs.exists(managedDirectory);
    yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove }));
    if (!(yield* fs.exists(activePath))) return;
    const active = yield* readRecord(activePath, ActiveRelease);
    const installed = yield* completedRelease(active.releaseId);
    yield* SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          source: "managed",
          installedVersion: installed.version,
          executablePath: installed.executablePath,
        }) satisfies ProviderInstallState,
    );
  }).pipe(
    Effect.catch(() =>
      SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "failed",
            message: "The managed Antigravity runtime is incomplete. Remove it and reinstall.",
          }) satisfies ProviderInstallState,
      ),
    ),
  );

  const fetchChannelVersion = refreshRelease(true).pipe(
    Effect.map((result) => result.channelVersion),
    Effect.orElseSucceed(() => null),
  );

  return AntigravityInstallation.of({
    managedDirectory,
    supported,
    resolve,
    acquire,
    start,
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    latestVersion: SubscriptionRef.get(manifestVersion),
    latestVersionChanges: SubscriptionRef.changes(manifestVersion),
    checkForUpdate: refreshRelease().pipe(Effect.asVoid, Effect.ignore),
    fetchChannelVersion,
    invalidateUpdateCheck: Effect.sync(() => {
      lastUpdateCheck = undefined;
      localProbeCache.clear();
    }),
    remove,
  });
});
