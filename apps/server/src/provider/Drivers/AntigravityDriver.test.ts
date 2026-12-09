import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type AntigravitySettings,
} from "@t3tools/contracts";
import {
  HostProcessEnvironment,
  HostProcessExecutablePath,
  HostProcessIsExecutable,
  HostProcessPlatform,
} from "@t3tools/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import {
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  resolveAntigravityInstanceDirectories,
} from "../antigravityAuthSupport.ts";
import * as ProviderEventLoggers from "../ProviderEventLoggers.ts";
import * as ModelManifest from "../ModelManifest.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import * as ProviderAdapter from "../../orchestration-v2/ProviderAdapter.ts";
import { AntigravityDriver } from "./AntigravityDriver.ts";

const hostPlatform = HostProcessPlatform.defaultValue();
const windowsHost = hostPlatform === "win32";
const decodeRequest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
const blockedCredentialKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
]);

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

const makeHarness = Effect.fn("makeAntigravityDriverHarness")(function* (
  options: {
    readonly config?: Partial<AntigravitySettings>;
    readonly enabled?: boolean;
    readonly latestVersion?: string | null;
    readonly channelVersion?: string | null;
    readonly environment?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
    readonly defaultChatModel?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const nodePath = yield* HostProcessExecutablePath;
  const baseEnv = yield* HostProcessEnvironment;
  const bundledManifest = yield* ModelManifest.ModelManifest;
  const defaultChatModel = options.defaultChatModel;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-driver-" });
  const instanceId = ProviderInstanceId.make(path.basename(root));
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  const requestLog = path.join(root, "requests.jsonl");
  const directories = yield* resolveAntigravityInstanceDirectories(config.stateDir, instanceId);
  const profileDirectory = directories.profile;
  const instancePath = `${path.join(root, "instance-bin")}:${baseEnv.PATH ?? ""}`;

  const makeExecutable = Effect.fn("AntigravityDriverTest.makeExecutable")(function* (
    name: string,
    loginRequired = false,
  ) {
    const directory = path.join(root, name);
    const executablePath = path.join(directory, "agy_acp_server.par");
    const harnessPath = path.join(directory, "localharness_external");
    yield* fs.makeDirectory(directory, { recursive: true });
    const authorizationUrl =
      "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=fixture-state";
    yield* fs.writeFileString(
      executablePath,
      [
        "#!/bin/sh",
        ...(loginRequired
          ? [`printf '%s\\n' ${shellQuote(ANTIGRAVITY_AUTH_STDOUT_PREFIX + authorizationUrl)}`]
          : []),
        `exec ${shellQuote(nodePath)} ${shellQuote(mockAgentPath)} "$@"`,
        "",
      ].join("\n"),
    );
    yield* fs.writeFileString(harnessPath, "#!/bin/sh\nexit 99\n");
    yield* fs.chmod(executablePath, 0o755);
    yield* fs.chmod(harnessPath, 0o755);
    return {
      executablePath,
      harnessPath,
      source: "managed",
      version: name,
      managedVersionDirectory: directory,
    } satisfies AntigravityInstallation.AntigravityExecutable;
  });

  const first = yield* makeExecutable("runtime 'one");
  const second = yield* makeExecutable("runtime two");
  const signedOut = yield* makeExecutable("runtime signed-out", true);
  const controls = {
    selected: first as AntigravityInstallation.AntigravityExecutable,
    failResolution: false,
    beforeAcquire: Effect.void,
  };
  const acquisitions: Array<{ binaryPath: string | undefined; path: string | undefined }> = [];
  const releases: Array<string | null> = [];
  const launches: Array<{
    command: string;
    args: ReadonlyArray<string>;
    cwd: string | undefined;
    extendEnv: boolean | undefined;
    profileDirectory: string | undefined;
    harnessPath: string | undefined;
    forceFileStorage: string | undefined;
    credentialKeys: ReadonlyArray<string>;
    geminiApiKey: string | undefined;
    tempDirectory: string | undefined;
    handle: ChildProcessSpawner.ChildProcessHandle;
  }> = [];

  const idleInstallState = () => ({
    driver: ProviderDriverKind.make("antigravity"),
    operationId: null,
    phase: "idle" as const,
    downloadedBytes: 0,
    totalBytes: null,
    version: options.latestVersion ?? null,
    installedVersion: controls.selected.source === "managed" ? controls.selected.version : null,
    canRemove: controls.selected.source === "managed",
    message: null,
  });

  const layerInstallation = Layer.mock(AntigravityInstallation.AntigravityInstallation)({
    managedDirectory: root,
    supported: true,
    state: Effect.sync(idleInstallState),
    changes: Stream.empty,
    latestVersion: Effect.succeed(options.latestVersion ?? null),
    latestVersionChanges: Stream.empty,
    fetchChannelVersion: Effect.succeed(options.channelVersion ?? options.latestVersion ?? null),
    invalidateUpdateCheck: Effect.void,
    checkForUpdate: Effect.void,
    resolve: () =>
      Effect.gen(function* () {
        if (controls.failResolution) {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "resolve",
            detail: "Fixture resolution failed.",
          });
        }
        return controls.selected;
      }),
    acquire: (binaryPath, environment) =>
      Effect.gen(function* () {
        acquisitions.push({ binaryPath, path: environment?.PATH });
        yield* controls.beforeAcquire;
        if (controls.failResolution) {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "resolve",
            detail: "Fixture resolution failed.",
          });
        }
        const selected = controls.selected;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releases.push(selected.version);
          }),
        );
        return selected;
      }),
  });
  const observedSpawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand")
        return yield* Effect.die("Unexpected process pipeline.");
      const handle = yield* spawner.spawn(command);
      const environment = command.options.env ?? {};
      launches.push({
        command: command.command,
        args: command.args,
        cwd: command.options.cwd,
        extendEnv: command.options.extendEnv,
        profileDirectory: environment.GEMINI_HOME,
        harnessPath: environment.ANTIGRAVITY_HARNESS_PATH,
        forceFileStorage: environment.AGY_ACP_FORCE_FILE_STORAGE,
        credentialKeys: Object.keys(environment).filter((key) =>
          blockedCredentialKeys.has(key.toUpperCase()),
        ),
        geminiApiKey: environment.GEMINI_API_KEY,
        // Only the agent gets a per-process temp directory. Other launches
        // inherit the host TMPDIR.
        tempDirectory:
          environment.ANTIGRAVITY_HARNESS_PATH === undefined ? undefined : environment.TMPDIR,
        handle,
      });
      return handle;
    }),
  );
  const instance = yield* AntigravityDriver.create({
    instanceId,
    displayName: "Google test account",
    enabled: options.enabled ?? false,
    config: { ...AntigravityDriver.defaultConfig(), ...options.config },
    environment: [
      { name: "HOME", value: path.join(root, "home") },
      { name: "PATH", value: instancePath },
      { name: "T3_ACP_ANTIGRAVITY", value: "1" },
      { name: "T3_ACP_REQUEST_LOG_PATH", value: requestLog },
      { name: "GEMINI_API_KEY", value: "must-not-be-used" },
      { name: "google_api_key", value: "must-not-be-used" },
      { name: "GOOGLE_APPLICATION_CREDENTIALS", value: "/must-not-be-used.json" },
      { name: "GOOGLE_GENAI_USE_VERTEXAI", value: "true" },
      { name: "GEMINI_HOME", value: "/must-not-be-used" },
      { name: "ANTIGRAVITY_HARNESS_PATH", value: "/must-not-be-used" },
      { name: "BROWSER", value: "must-not-run" },
      ...(options.environment ?? []),
    ].map((variable) => ({ ...variable, sensitive: false })),
  }).pipe(
    Effect.provide(layerInstallation),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
    Effect.provideService(
      ModelManifest.ModelManifest,
      defaultChatModel === undefined
        ? bundledManifest
        : ModelManifest.ModelManifest.of({
            ...bundledManifest,
            current: bundledManifest.current.pipe(
              Effect.map((manifest) => ({
                ...manifest,
                providers: {
                  ...manifest.providers,
                  antigravity: {
                    defaults: { chat: defaultChatModel },
                    profiles: {},
                    models: [
                      {
                        slug: defaultChatModel,
                        name: defaultChatModel,
                        status: "current" as const,
                      },
                    ],
                  },
                },
              })),
            ),
          }),
    ),
  );
  const refresh = instance.refreshModels;
  if (!refresh) return yield* Effect.die("Antigravity does not expose model refresh.");
  const readRequests = Effect.gen(function* () {
    if (!(yield* fs.exists(requestLog))) return [];
    const text = yield* fs.readFileString(requestLog);
    return yield* Effect.forEach(text.split(/\r?\n/u).filter(Boolean), (line) =>
      decodeRequest(line),
    );
  });
  const assertClosed = Effect.gen(function* () {
    for (const launch of launches) {
      // Cancelled startup can report a signal instead of a numeric exit code.
      yield* launch.handle.exitCode.pipe(Effect.ignore);
      expect(yield* launch.handle.isRunning).toBe(false);
      if (launch.cwd) expect(yield* fs.exists(launch.cwd)).toBe(false);
      if (launch.tempDirectory) expect(yield* fs.exists(launch.tempDirectory)).toBe(false);
    }
  });
  return {
    instance,
    refresh,
    fs,
    path,
    profileDirectory,
    directories,
    instancePath,
    first,
    second,
    signedOut,
    controls,
    acquisitions,
    releases,
    launches,
    readRequests,
    assertClosed,
  };
});

const layerTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-antigravity-driver-config-",
}).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(IdAllocator.layer),
);

it.layer(layerTest)("AntigravityDriver", (it) => {
  it.effect.skipIf(windowsHost)(
    "preserves the Node install message when starting a standalone provider",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toContain("Install Node.js");
        expect(h.launches).toEqual([]);
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcessIsExecutable, true),
        Effect.provideService(HostProcessEnvironment, { PATH: "" }),
      ),
  );

  it.effect.skipIf(windowsHost)(
    "reports missing Node.js on probe instead of asking for an API key (#50130)",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          enabled: true,
        });
        const snapshot = yield* h.instance.snapshot.refresh;
        expect(snapshot.status).toBe("error");
        expect(snapshot.message).toContain("Install Node.js");
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcessIsExecutable, true),
        Effect.provideService(HostProcessEnvironment, { PATH: "" }),
      ),
  );

  it.effect.skipIf(windowsHost)("does not launch a process for a disabled instance", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const snapshot = yield* h.instance.snapshot.refresh;
      expect(snapshot.status).toBe("disabled");
      expect(h.acquisitions).toEqual([]);
      expect(h.launches).toEqual([]);
      expect(yield* h.fs.exists(h.profileDirectory)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("refreshes models after slow process startup", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const entered = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      h.controls.beforeAcquire = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(ready)),
      );
      const refresh = yield* h.refresh().pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      yield* TestClock.adjust("70 seconds");
      yield* Deferred.succeed(ready, undefined);
      yield* Fiber.join(refresh);
      const snapshot = yield* h.instance.snapshot.getSnapshot;
      expect(snapshot.auth.status).toBe("authenticated");
      expect(snapshot.models.length).toBeGreaterThan(0);
      yield* h.assertClosed;
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "refreshes a disabled instance through the selected executable and personal Google ACP",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.status).toBe("disabled");
        expect(snapshot.auth.status).toBe("authenticated");
        expect(snapshot.models.map((model) => model.slug)).toEqual([
          "gemini-test-low",
          "gemini-test-high",
        ]);
        expect(snapshot.models[0]?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        // The mock catalog is not in the manifest's current list, so it folds
        // under the legacy section like an old Codex model would.
        expect(snapshot.models.every((model) => model.isLegacy === true)).toBe(true);
        expect(snapshot.slashCommands.map((command) => command.name)).toEqual(["plan", "logout"]);
        expect(snapshot.supportsTextGeneration).toBe(true);
        h.controls.selected = h.second;
        yield* h.refresh();

        expect(h.acquisitions).toEqual([
          { binaryPath: "", path: h.instancePath },
          { binaryPath: "", path: h.instancePath },
        ]);
        const nativeLaunches = h.launches.filter((launch) => launch.harnessPath !== undefined);
        expect(nativeLaunches.map((launch) => launch.command)).toEqual([
          h.first.executablePath,
          h.second.executablePath,
        ]);
        expect(nativeLaunches.map((launch) => launch.harnessPath)).toEqual([
          h.first.harnessPath,
          h.second.harnessPath,
        ]);
        for (const launch of nativeLaunches) {
          expect(launch.args).toEqual(hostPlatform === "linux" ? ["--uid="] : []);
          expect(launch.profileDirectory).toBe(h.profileDirectory);
          expect(launch.forceFileStorage).toBe("1");
          expect(launch.extendEnv).toBe(false);
        }
        for (const launch of h.launches) expect(launch.credentialKeys).toEqual([]);
        expect(h.releases).toEqual([h.first.version, h.second.version]);
        const requests = yield* h.readRequests;
        const refreshMethods = [
          "initialize",
          "auth/login",
          "session/new",
          "session/set_config_option",
          "session/set_config_option",
        ];
        expect(requests.map((request) => request.method)).toEqual([
          ...refreshMethods,
          ...refreshMethods,
        ]);
        // Each refresh reads the other model's levels, then restores the model it started on.
        expect(
          requests
            .filter((request) => request.method === "session/set_config_option")
            .map((request) => [request.params?.configId, request.params?.value]),
        ).toEqual([
          ["model", "gemini-test-high"],
          ["model", "gemini-test-low"],
          ["model", "gemini-test-high"],
          ["model", "gemini-test-low"],
        ]);
        expect(
          requests
            .filter((request) => request.method === "auth/login")
            .map((request) => request.params?.methodId),
        ).toEqual(["oauth-personal", "oauth-personal"]);
        expect(
          requests
            .filter((request) => request.method === "session/new")
            .map((request) => request.params?.mcpServers),
        ).toEqual([[], []]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "authenticates with the configured API key method and labels the account by method",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          config: { authMethod: "gemini-api-key", apiKey: "fixture-gemini-key" },
        });
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth).toMatchObject({
          status: "authenticated",
          type: "gemini-api-key",
          label: "Gemini API key",
        });
        expect(snapshot.models.length).toBeGreaterThan(0);
        const nativeLaunches = h.launches.filter((launch) => launch.harnessPath !== undefined);
        expect(nativeLaunches.map((launch) => launch.geminiApiKey)).toEqual(["fixture-gemini-key"]);
        const requests = yield* h.readRequests;
        expect(
          requests
            .filter((request) => request.method === "auth/login")
            .map((request) => request.params?.methodId),
        ).toEqual(["gemini-api-key"]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("reports the missing credential before launching a process", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ config: { authMethod: "gemini-api-key" } });
      const error = yield* h.refresh().pipe(Effect.flip);
      expect(error.detail).toContain("API key");
      expect(h.launches.filter((launch) => launch.harnessPath !== undefined)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "closes refresh processes and clears account metadata when Google sign-in is required",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        h.controls.selected = h.signedOut;
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toContain("Sign in to Antigravity");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("unauthenticated");
        expect(snapshot.models).toEqual([]);
        expect(snapshot.slashCommands).toEqual([]);
        expect(snapshot.supportsTextGeneration).toBe(false);
        expect(h.acquisitions).toHaveLength(2);
        expect(h.releases).toEqual([h.first.version, h.signedOut.version]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "clears account metadata when a text helper needs Google sign-in",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        h.controls.selected = h.signedOut;
        const error = yield* h.instance.textGeneration
          .generateThreadTitle({
            cwd: h.profileDirectory,
            message: "Repair Google login",
            modelSelection: { instanceId: h.instance.instanceId, model: "gemini-test-low" },
          })
          .pipe(Effect.flip);
        expect(error._tag).toBe("TextGenerationError");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("unauthenticated");
        expect(snapshot.models).toEqual([]);
        expect(snapshot.supportsTextGeneration).toBe(false);
        expect(h.releases).toEqual([h.first.version, h.signedOut.version]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("keeps the previous catalog when executable resolution fails", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.refresh();
      const before = yield* h.instance.snapshot.getSnapshot;
      h.controls.failResolution = true;
      const error = yield* h.refresh().pipe(Effect.flip);
      expect(error.detail).toContain("previous model list is unchanged");
      const after = yield* h.instance.snapshot.getSnapshot;
      expect(after.models).toEqual(before.models);
      expect(after.auth).toEqual(before.auth);
      expect(h.acquisitions).toHaveLength(2);
      expect(h.releases).toEqual([h.first.version]);
      yield* h.assertClosed;
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "gives each process its own temp directory and removes it when the process closes",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const tempRoot = h.directories.runtimeTemp;
        yield* h.refresh();
        yield* h.refresh();
        const directories = h.launches.flatMap((launch) =>
          launch.tempDirectory === undefined ? [] : [launch.tempDirectory],
        );
        expect(directories).toHaveLength(2);
        for (const directory of directories) {
          expect(h.path.dirname(directory)).toBe(tempRoot);
        }
        expect(new Set(directories).size).toBe(2);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "removes runtime temp directories left by a previous server on create",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const instanceId = ProviderInstanceId.make("antigravity-orphan-sweep");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        // Older builds unpacked inside the profile.
        const legacyRoot = path.join(directories.profile, "antigravity-acp", "tmp");
        for (const root of [directories.runtimeTemp, legacyRoot]) {
          const orphan = path.join(root, "run-orphan", "_MEI123", "google3");
          yield* fs.makeDirectory(orphan, { recursive: true });
          yield* fs.writeFileString(path.join(orphan, "payload.bin"), "stale");
        }
        yield* AntigravityDriver.create({
          instanceId,
          displayName: "Sweep",
          enabled: false,
          config: AntigravityDriver.defaultConfig(),
          environment: [],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: config.stateDir,
              supported: true,
              state: Effect.succeed({
                driver: ProviderDriverKind.make("antigravity"),
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                totalBytes: null,
                version: null,
                installedVersion: null,
                canRemove: false,
                message: null,
              }),
              changes: Stream.empty,
              latestVersion: Effect.succeed(null),
              latestVersionChanges: Stream.empty,
              fetchChannelVersion: Effect.succeed(null),
              invalidateUpdateCheck: Effect.void,
              checkForUpdate: Effect.void,
              resolve: () => Effect.die("unused"),
              acquire: () => Effect.die("unused"),
            }),
          ),
        );
        expect(yield* fs.exists(directories.runtimeTemp)).toBe(false);
        expect(yield* fs.exists(legacyRoot)).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "repairs orphaned running steps in persisted conversation DBs on create",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const instanceId = ProviderInstanceId.make("antigravity-orphan-steps");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        const conversationsDir = path.join(directories.profile, "antigravity-acp", "conversations");
        yield* fs.makeDirectory(conversationsDir, { recursive: true });
        const dbPath = path.join(conversationsDir, "11111111-2222-4333-8444-555555555555.db");
        const seedDb = new NodeSqlite.DatabaseSync(dbPath);
        try {
          seedDb.exec(`
            CREATE TABLE steps (
              idx INTEGER PRIMARY KEY,
              step_type INTEGER NOT NULL,
              status INTEGER NOT NULL,
              step_payload BLOB NOT NULL,
              step_format INTEGER NOT NULL DEFAULT 0
            );
          `);
          // Protobuf wire bytes: field 1 (varint 21), field 4 (varint 2 = RUNNING).
          seedDb
            .prepare(
              "INSERT INTO steps (idx, step_type, status, step_payload, step_format) VALUES (?, ?, ?, ?, ?)",
            )
            .run(0, 21, 2, new Uint8Array([0x08, 0x15, 0x20, 0x02]), 0);
        } finally {
          seedDb.close();
        }

        yield* AntigravityDriver.create({
          instanceId,
          displayName: "Repair Sweep",
          enabled: false,
          config: AntigravityDriver.defaultConfig(),
          environment: [],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: config.stateDir,
              supported: true,
              state: Effect.succeed({
                driver: ProviderDriverKind.make("antigravity"),
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                totalBytes: null,
                version: null,
                installedVersion: null,
                canRemove: false,
                message: null,
              }),
              changes: Stream.empty,
              latestVersion: Effect.succeed(null),
              latestVersionChanges: Stream.empty,
              fetchChannelVersion: Effect.succeed(null),
              invalidateUpdateCheck: Effect.void,
              checkForUpdate: Effect.void,
              resolve: () => Effect.die("unused"),
              acquire: () => Effect.die("unused"),
            }),
          ),
        );

        const verifyDb = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          const row = verifyDb
            .prepare("SELECT status, step_payload FROM steps WHERE idx = 0")
            .get();
          if (
            row === undefined ||
            typeof row.status !== "number" ||
            !(row.step_payload instanceof Uint8Array)
          ) {
            throw new Error("Expected the repaired SQLite step row.");
          }
          expect(row.status).toBe(6);
          expect(Array.from(row.step_payload)).toEqual([0x08, 0x15, 0x20, 0x06]);
        } finally {
          verifyDb.close();
        }
      }).pipe(Effect.scoped),
  );

  it.effect("probes through installation resolution without launching a process", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ enabled: true });
      const snapshot = yield* h.instance.snapshot.refresh;
      expect(snapshot.installed).toBe(true);
      expect(snapshot.version).toBe(h.first.version);
      expect(h.launches).toEqual([]);
      expect(h.acquisitions).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "exposes managed update capability and version advisory for outdated managed runtimes (#43423)",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          enabled: true,
          latestVersion: "1.5.22",
        });
        h.controls.selected = { ...h.first, version: "1.5.12" };
        const snapshot = yield* h.instance.snapshot.refresh;
        expect(snapshot.versionAdvisory).toMatchObject({
          status: "behind_latest",
          currentVersion: "1.5.12",
          latestVersion: "1.5.22",
          canUpdate: true,
          updateCommand: null,
        });
        const capabilities = yield* h.instance.snapshot.resolveMaintenance({ fresh: true });
        expect(capabilities.managedUpdate?.lockKey).toBe("antigravity-managed");
        expect(capabilities.update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "discovers thinking levels when the default model has no effort selector",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          environment: [
            { name: "T3_ACP_ANTIGRAVITY_THOUGHT_LEVEL", value: "1" },
            { name: "T3_ACP_ANTIGRAVITY_DEFAULT_WITHOUT_THOUGHT_LEVEL", value: "1" },
          ],
        });
        yield* h.refresh();

        const { models } = yield* h.instance.snapshot.getSnapshot;
        expect(models.find((model) => model.slug === "gemini-test-low")).toMatchObject({
          isDefault: true,
          aliases: [ANTIGRAVITY_DEFAULT_MODEL],
          capabilities: { optionDescriptors: [] },
        });
        expect(models.find((model) => model.slug === "gemini-test-high")).toMatchObject({
          capabilities: {
            optionDescriptors: [
              {
                id: "thought_level",
                currentValue: "medium",
                options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
              },
            ],
          },
        });
        expect(
          (yield* h.readRequests)
            .filter((request) => request.method === "session/set_config_option")
            .map((request) => [request.params?.configId, request.params?.value]),
        ).toEqual([
          ["model", "gemini-test-high"],
          ["model", "gemini-test-low"],
        ]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "shows and requests the listed family of a runtime 1.3 manifest default for the default alias",
    () =>
      Effect.gen(function* () {
        // The mock agent starts on `gemini-test-low` and also lists `gemini-test-high`.
        const h = yield* makeHarness({ defaultChatModel: "gemini-test-high-high" });
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(
          snapshot.models
            .filter((model) => model.isDefault || model.aliases !== undefined)
            .map((model) => [model.slug, model.aliases]),
        ).toEqual([["gemini-test-high", [ANTIGRAVITY_DEFAULT_MODEL]]]);

        const threadId = ThreadId.make("thread-antigravity-default-alias");
        const modelSelection = {
          instanceId: h.instance.instanceId,
          model: ANTIGRAVITY_DEFAULT_MODEL,
        };
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-default-" }),
        });
        const refreshRequestCount = (yield* h.readRequests).length;
        const session = yield* h.instance.orchestrationAdapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-default-alias"),
          modelSelection,
          runtimePolicy,
        });
        yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
        const requests = yield* h.readRequests;
        const modelRequests = (from: number, to?: number) =>
          requests
            .slice(from, to)
            .filter(
              (request) =>
                request.method === "session/set_config_option" &&
                request.params?.configId === "model",
            )
            .map((request) => request.params?.value);
        // The refresh probe returns to the model the agent started on.
        expect(modelRequests(0, refreshRequestCount)).toEqual([
          "gemini-test-high",
          "gemini-test-low",
        ]);
        expect(modelRequests(refreshRequestCount)).toEqual(["gemini-test-high"]);
      }).pipe(Effect.scoped),
  );
});
