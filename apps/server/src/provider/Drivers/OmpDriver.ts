import {
  OmpDriver as PiFamilyOmpDriver,
  type OmpDriverEnv as PiFamilyOmpDriverEnv,
} from "@t3tools/provider-pi/server";
import type { OmpSettings } from "@t3tools/provider-pi/settings";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type { ProviderDriverCreateInput } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../../processRunner.ts";
import { readOmpUsageSource } from "../../usage/ompUsageSource.ts";

const create = Effect.fn("OmpDriver.create")(function* (
  input: ProviderDriverCreateInput<OmpSettings>,
) {
  const host = yield* ProviderHost.ProviderHost;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const processEnv = yield* mergeProviderInstanceEnvironment(input.environment);
  const instance = yield* PiFamilyOmpDriver.create(input);
  const effectiveConfig = { ...input.config, enabled: input.enabled } satisfies OmpSettings;

  return {
    ...instance,
    readUsageLimitSource: instance.snapshot.getSnapshot.pipe(
      Effect.flatMap((provider) =>
        readOmpUsageSource(provider, effectiveConfig, processEnv, host.paths.cwd),
      ),
      Effect.provide(ProcessRunner.layer),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  };
});

export const OmpDriver = {
  ...PiFamilyOmpDriver,
  create,
};

export type OmpDriverEnv =
  | PiFamilyOmpDriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner;
