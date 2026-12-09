import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadLiveOverlay from "../../orchestration-v2/ThreadLiveOverlay.ts";
import { OmpDriver } from "./OmpDriver.ts";

const layer = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-omp-driver-maintenance-",
}).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(ThreadLiveOverlay.layer),
  Layer.provideMerge(ServerSettings.layerTest({ enableProviderUpdateChecks: false })),
  Layer.provideMerge(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
);

const noHttp = HttpClient.make(() =>
  Effect.die("Disabled provider update checks must not use HTTP"),
);

it.layer(layer)("OmpDriver maintenance", (it) => {
  it.effect("keeps the native update action when provider update checks are disabled", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-omp-driver-" });
      const binaryPath = path.join(directory, "omp");
      yield* fileSystem.writeFileString(binaryPath, "#!/bin/sh\n");
      yield* fileSystem.chmod(binaryPath, 0o755);

      const spawned: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") {
          return Effect.die("Unexpected piped maintenance command");
        }
        spawned.push(command.args);
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      const instance = yield* OmpDriver.create({
        instanceId: ProviderInstanceId.make("omp-update-checks-disabled"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: { ...OmpDriver.defaultConfig(), binaryPath },
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HttpClient.HttpClient, noHttp),
      );

      const maintenance = yield* instance.snapshot.resolveMaintenance();
      expect(maintenance.update).toMatchObject({
        executable: binaryPath,
        args: ["update"],
        lockKey: "omp-native",
      });
      expect(spawned).not.toContainEqual(["update", "--check"]);
    }).pipe(Effect.scoped),
  );
});
