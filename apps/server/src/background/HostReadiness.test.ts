import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as HostReadiness from "./HostReadiness.ts";

const AWAKE =
  "Current System Capabilities are: CPU Graphics Audio Network \nCurrent Power State: 4\n";
const HALF_AWAKE = "Current System Capabilities are: CPU Network \nCurrent Power State: 1\n";

interface Host {
  systemState: string;
  routeExitCode: number;
  missingTools?: boolean;
}

const readiness = (host: Host, platform: NodeJS.Platform = "darwin") =>
  Effect.service(HostReadiness.HostReadiness).pipe(
    Effect.provide(
      HostReadiness.layer.pipe(
        Layer.provide(
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: ({ command, args }) =>
              host.missingTools === true
                ? Effect.fail(
                    new ProcessRunner.ProcessSpawnError({
                      command,
                      argumentCount: args.length,
                      cause: new Error("missing"),
                    }),
                  )
                : Effect.succeed({
                    stdout: command.endsWith("pmset") ? host.systemState : "",
                    stderr: "",
                    code: ChildProcessSpawner.ExitCode(
                      command.endsWith("route") ? host.routeExitCode : 0,
                    ),
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  }),
          }),
        ),
        Layer.provide(Layer.succeed(HostProcess.Platform, platform)),
      ),
    ),
  );

it.effect("holds while a Mac is half awake or offline and releases once it is neither", () =>
  Effect.gen(function* () {
    const host: Host = { systemState: HALF_AWAKE, routeExitCode: 0 };
    const { isReady } = yield* readiness(host);
    // Half awake for longer than the offline limit still holds.
    for (let check = 0; check < 200; check += 1) assert.isFalse(yield* isReady);
    host.systemState = AWAKE;
    host.routeExitCode = 1;
    assert.isFalse(yield* isReady);
    host.routeExitCode = 0;
    assert.isTrue(yield* isReady);
  }),
);

it.effect("stops waiting for a network after 10 minutes awake without one", () =>
  Effect.gen(function* () {
    const host: Host = { systemState: AWAKE, routeExitCode: 1 };
    const { isReady } = yield* readiness(host);
    for (let check = 0; check < 120; check += 1) assert.isFalse(yield* isReady);
    assert.isTrue(yield* isReady);
    assert.isTrue(yield* isReady);
    host.routeExitCode = 0;
    assert.isTrue(yield* isReady);
    host.routeExitCode = 1;
    assert.isFalse(yield* isReady);
  }),
);

it.effect("holds nothing on other systems or when the checks cannot run", () =>
  Effect.gen(function* () {
    const blocked: Host = { systemState: HALF_AWAKE, routeExitCode: 1 };
    assert.isTrue(yield* (yield* readiness(blocked, "linux")).isReady);
    assert.isTrue(yield* (yield* readiness({ ...blocked, missingTools: true })).isReady);
    assert.isTrue(
      yield* (yield* readiness({ systemState: "unexpected output", routeExitCode: 0 })).isReady,
    );
  }),
);
