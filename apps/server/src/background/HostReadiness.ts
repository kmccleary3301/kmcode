import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ProcessRunner from "../processRunner.ts";

export class HostReadiness extends Context.Service<
  HostReadiness,
  {
    /** False while a run started by a timer would fail. Callers check again on their next tick. */
    readonly isReady: Effect.Effect<boolean>;
  }
>()("t3/background/HostReadiness") {}

interface HoldState {
  readonly blocker: "half-awake" | "offline" | null;
  readonly offlineChecks: number;
}

// Callers check every 5 seconds while work is due. A Mac awake this long without a network is not
// waiting for one, so the work starts and its failure shows.
const OFFLINE_CHECK_LIMIT = 120;

// A sleeping Mac wakes for about 45 seconds at a time with the display and Wi-Fi off.
const isHalfAwake = (systemState: string) => {
  const capabilities = /^Current System Capabilities are:(.*)$/m.exec(systemState)?.[1];
  return capabilities !== undefined && !/\bGraphics\b/.test(capabilities);
};

const make = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") {
    return HostReadiness.of({ isReady: Effect.succeed(true) });
  }
  const runner = yield* ProcessRunner.ProcessRunner;
  const held = yield* Ref.make<HoldState>({ blocker: null, offlineChecks: 0 });
  // A probe that cannot run holds nothing back.
  const probe = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" }).pipe(Effect.orElseSucceed(() => null));
  const readBlocker = Effect.gen(function* () {
    const systemState = yield* probe("/usr/bin/pmset", ["-g", "systemstate"]);
    if (systemState !== null && isHalfAwake(systemState.stdout)) {
      return "half-awake" as const;
    }
    const route = yield* probe("/sbin/route", ["-n", "get", "default"]);
    return route !== null && route.code !== null && route.code !== 0 ? ("offline" as const) : null;
  });
  return HostReadiness.of({
    isReady: Effect.gen(function* () {
      const found = yield* readBlocker;
      const previous = yield* Ref.get(held);
      const offlineChecks = found === "offline" ? previous.offlineChecks + 1 : 0;
      const blocker = offlineChecks > OFFLINE_CHECK_LIMIT ? null : found;
      yield* Ref.set(held, { blocker, offlineChecks });
      if (blocker !== previous.blocker) {
        yield* Effect.logInfo(
          blocker === null ? "Released timed work" : "Holding timed work until the host is ready",
          { blocker: blocker ?? previous.blocker },
        );
      }
      return blocker === null;
    }),
  });
});

export const layer = Layer.effect(HostReadiness, make);

export const layerTest = (isReady: Effect.Effect<boolean> = Effect.succeed(true)) =>
  Layer.succeed(HostReadiness, HostReadiness.of({ isReady }));
