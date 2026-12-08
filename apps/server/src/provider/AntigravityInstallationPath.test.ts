import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  HostProcessArchitecture,
  HostProcessEnvironment,
  HostProcessPlatform,
} from "@t3tools/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import * as ModelManifest from "./ModelManifest.ts";

const hostPlatform = HostProcessPlatform.defaultValue();
const windowsHost = hostPlatform === "win32";
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const writeManagedRelease = Effect.fn("test.writeManagedRelease")(function* (
  managedDirectory: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const releaseId = "a".repeat(64);
  const directory = path.join(managedDirectory, "versions", releaseId);
  const executableName = hostPlatform === "win32" ? "agy.exe" : "antigravity";
  const contents = "#!/bin/sh\necho managed\n";
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, executableName), contents, { mode: 0o755 });
  yield* fs.writeFileString(
    path.join(directory, ".install-complete.json"),
    encodeJsonString({
      releaseId,
      version,
      executable: { name: executableName, bytes: Buffer.byteLength(contents) },
      harness: null,
    }),
  );
  yield* fs.writeFileString(
    path.join(managedDirectory, "active.json"),
    encodeJsonString({ releaseId }),
  );
  return path.join(directory, executableName);
});

const writePathAgy = Effect.fn("test.writePathAgy")(function* (
  directory: string,
  version: string,
  supportsAcp = true,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const executable = path.join(directory, "agy");
  const countFile = path.join(directory, "probe-count");
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(
    executable,
    [
      "#!/bin/sh",
      `printf 'x' >> "${countFile}"`,
      'case "$1" in',
      `  --version) printf '${version}\\n'; exit 0 ;;`,
      `  acp) ${supportsAcp ? "printf 'usage: agy acp\\n'; exit 0" : "exit 2"} ;;`,
      "  *) exit 1 ;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return { executable, countFile };
});

const layerBase = Layer.mergeAll(
  NodeServices.layer,
  ModelManifest.layerTest,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 404 }))),
    ),
  ),
);

it.layer(layerBase)("AntigravityInstallation PATH preference and large env", (it) => {
  it.effect.skipIf(windowsHost)(
    "prefers a compatible PATH agy over managed runtime and caches local probe (#47244)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-path-pref-" })
          .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
        const pathBin = path.join(baseDir, "bin");
        const { executable: pathAgy, countFile } = yield* writePathAgy(pathBin, "1.5.22");

        const installation = yield* AntigravityInstallation.makeAntigravityInstallation({
          baseDir,
          resolveAsset: () => Effect.succeed(null),
        }).pipe(
          Effect.provideService(HostProcessPlatform, hostPlatform),
          Effect.provideService(HostProcessArchitecture, "arm64"),
          Effect.provideService(HostProcessEnvironment, { PATH: pathBin }),
        );
        const managedExec = yield* writeManagedRelease(installation.managedDirectory, "1.5.12");

        const first = yield* installation.resolve();
        expect(first).toMatchObject({
          source: "path",
          executablePath: pathAgy,
          version: "1.5.22",
        });
        const probesAfterFirst = (yield* fs.readFileString(countFile)).length;
        expect(probesAfterFirst).toBe(2);

        // Second resolve hits the local probe cache without re-running `agy`.
        const second = yield* installation.resolve();
        expect(second.executablePath).toBe(pathAgy);
        expect((yield* fs.readFileString(countFile)).length).toBe(probesAfterFirst);

        // Incompatible PATH agy (<1.5.1) falls back to the managed runtime.
        const oldBin = path.join(baseDir, "old-bin");
        yield* writePathAgy(oldBin, "1.4.0");
        const fallback = yield* installation.resolve(undefined, { PATH: oldBin });
        expect(fallback).toMatchObject({
          source: "managed",
          executablePath: managedExec,
          version: "1.5.12",
        });
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "handles very large environments when probing PATH agy without E2BIG (#51147)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-large-env-" })
          .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
        const pathBin = path.join(baseDir, "bin");
        const { executable: pathAgy } = yield* writePathAgy(pathBin, "1.5.24");

        const largeEnv: NodeJS.ProcessEnv = { PATH: pathBin };
        for (let index = 0; index < 40; index += 1) {
          largeEnv[`LARGE_VAR_${index}`] = "x".repeat(8_000);
        }

        const installation = yield* AntigravityInstallation.makeAntigravityInstallation({
          baseDir,
          resolveAsset: () => Effect.succeed(null),
        }).pipe(
          Effect.provideService(HostProcessPlatform, hostPlatform),
          Effect.provideService(HostProcessArchitecture, "arm64"),
          Effect.provideService(HostProcessEnvironment, largeEnv),
        );

        const resolved = yield* installation.resolve(undefined, largeEnv);
        expect(resolved).toMatchObject({
          source: "path",
          executablePath: pathAgy,
          version: "1.5.24",
        });
      }).pipe(Effect.scoped),
  );
});
