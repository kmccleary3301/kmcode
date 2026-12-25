import type { ApertureFetchInput, ApertureFetchStreamEvent } from "@t3tools/contracts/aperture";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { runStreamGuarded } from "../rpc/client.ts";
import { createEnvironmentCommand } from "./runtime.ts";

export function createApertureEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    fetch: createEnvironmentCommand(runtime, {
      label: "aperture.fetch",
      execute: (input: {
        readonly request: ApertureFetchInput;
        readonly onEvent: (event: ApertureFetchStreamEvent) => void;
        readonly signal: AbortSignal;
      }) => {
        if (input.signal.aborted) return Effect.interrupt;
        const consume = Stream.runForEach(
          runStreamGuarded(WS_METHODS.apertureFetch, input.request),
          (event) => Effect.sync(() => input.onEvent(event)),
        );
        const abort = Effect.callback<void>((resume) => {
          const interrupt = () => resume(Effect.interrupt);
          if (input.signal.aborted) {
            interrupt();
            return;
          }
          input.signal.addEventListener("abort", interrupt, { once: true });
          return Effect.sync(() => input.signal.removeEventListener("abort", interrupt));
        });
        return consume.pipe(Effect.raceFirst(abort));
      },
    }),
  };
}
