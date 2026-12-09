import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { SourceControlProviderKind } from "@t3tools/contracts";

import type { PullRequestProviderApi } from "./PullRequestProvider.ts";

export class PullRequestProviderRegistry extends Context.Service<
  PullRequestProviderRegistry,
  {
    /** Null for a host with no implementation, which the service reports as unsupported. */
    readonly get: (kind: SourceControlProviderKind) => Effect.Effect<PullRequestProviderApi | null>;
    /** The providers built so far, in registry order. */
    readonly loaded: () => ReadonlyArray<PullRequestProviderApi>;
  }
>()("t3/pullRequest/PullRequestProviderRegistry") {}

/** Exported for tests, which stand a registry up from providers they supply themselves. */
export function fromProviders(
  providers: ReadonlyArray<PullRequestProviderApi>,
): PullRequestProviderRegistry["Service"] {
  const byKind = new Map(providers.map((provider) => [provider.kind, provider]));
  return {
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    loaded: () => providers,
  };
}

export interface PullRequestProviderLoader {
  readonly kind: SourceControlProviderKind;
  readonly load: Effect.Effect<PullRequestProviderApi>;
}

/** @public Service construction is part of the canonical Effect module API. */
export const makeWithLoaders = Effect.fn("makePullRequestProviderRegistryWithLoaders")(function* (
  loaders: ReadonlyArray<PullRequestProviderLoader>,
) {
  const loaderByKind = new Map(loaders.map((loader) => [loader.kind, loader]));
  const kinds = loaders.map((loader) => loader.kind);
  const loaded = new Map<SourceControlProviderKind, PullRequestProviderApi>();

  const builds = yield* Cache.makeWith(
    (loader: PullRequestProviderLoader) =>
      loader.load.pipe(
        Effect.tap((provider) =>
          Effect.sync(() => {
            loaded.set(loader.kind, provider);
          }),
        ),
      ),
    {
      capacity: Number.POSITIVE_INFINITY,
      // A failed import or build is retried by the next request instead of lasting until restart.
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  return PullRequestProviderRegistry.of({
    get: Effect.fn("PullRequestProviderRegistry.get")(function* (kind) {
      const loader = loaderByKind.get(kind);
      return loader === undefined ? null : yield* Cache.get(builds, loader);
    }),
    loaded: () => kinds.flatMap((kind) => loaded.get(kind) ?? []),
  });
});

type PullRequestBaseServices = Exclude<
  | Layer.Services<typeof import("../sourceControl/GitHubApi.ts").layerWithDependencies>
  | Layer.Services<typeof import("./GitHubPullRequestApi.ts").layer>
  | Layer.Services<typeof import("../sourceControl/GitLabCli.ts").layer>
  | Layer.Services<typeof import("./GitLabPullRequestCli.ts").layer>
  | Layer.Services<typeof import("../sourceControl/ForgejoCli.ts").layer>
  | Layer.Services<typeof import("../sourceControl/BitbucketApi.ts").layer>
  | Layer.Services<typeof import("./BitbucketPullRequestApi.ts").layer>
  | Layer.Services<typeof import("../sourceControl/AzureDevOpsCli.ts").layer>
  | Layer.Services<typeof import("./AzureDevOpsPullRequestCli.ts").layer>,
  | import("../sourceControl/GitHubApi.ts").GitHubApi
  | import("./GitHubPullRequestApi.ts").GitHubPullRequestApi
  | import("../sourceControl/GitLabCli.ts").GitLabCli
  | import("./GitLabPullRequestCli.ts").GitLabPullRequestCli
  | import("../sourceControl/ForgejoCli.ts").ForgejoCli
  | import("../sourceControl/BitbucketApi.ts").BitbucketApi
  | import("./BitbucketPullRequestApi.ts").BitbucketPullRequestApi
  | import("../sourceControl/AzureDevOpsCli.ts").AzureDevOpsCli
  | import("./AzureDevOpsPullRequestCli.ts").AzureDevOpsPullRequestCli
  | Scope.Scope
>;

/**
 * The hosts this build can read change requests from. Each provider and its API/CLI layer are
 * imported and built on first use so unused forges add no startup cost.
 *
 * @public Service construction is part of the canonical Effect module API.
 */
export const make = Effect.gen(function* () {
  const baseServices = yield* Effect.context<PullRequestBaseServices>();
  const serverScope = yield* Effect.scope;

  const buildScoped = <A, E>(
    effect: Effect.Effect<A, E, PullRequestBaseServices | Scope.Scope>,
  ): Effect.Effect<A, E> =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(serverScope);
      return yield* effect.pipe(
        Effect.provide(baseServices),
        Scope.provide(scope),
        Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, exit))),
      );
    });

  return yield* makeWithLoaders([
    {
      kind: "github",
      load: Effect.promise(() =>
        Promise.all([
          import("./GitHubPullRequestProvider.ts"),
          import("./GitHubPullRequestApi.ts"),
          import("../sourceControl/GitHubApi.ts"),
        ]),
      ).pipe(
        Effect.flatMap(([providerMod, apiMod, gitHubApiMod]) =>
          buildScoped(
            providerMod.make.pipe(
              Effect.provide(
                apiMod.layer.pipe(
                  Layer.provide(
                    // Built here too, so a registry built alone still has one budget and pause per host.
                    gitHubApiMod.layerWithDependencies,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    },
    {
      kind: "gitlab",
      load: Effect.promise(() =>
        Promise.all([
          import("./GitLabPullRequestProvider.ts"),
          import("./GitLabPullRequestCli.ts"),
          import("../sourceControl/GitLabCli.ts"),
        ]),
      ).pipe(
        Effect.flatMap(([providerMod, cliMod, gitLabCliMod]) =>
          buildScoped(
            providerMod.make.pipe(
              Effect.provide(cliMod.layer.pipe(Layer.provide(gitLabCliMod.layer))),
            ),
          ),
        ),
      ),
    },
    {
      kind: "forgejo",
      load: Effect.promise(() =>
        Promise.all([
          import("./ForgejoPullRequestProvider.ts"),
          import("../sourceControl/ForgejoCli.ts"),
        ]),
      ).pipe(
        Effect.flatMap(([providerMod, cliMod]) =>
          buildScoped(providerMod.make.pipe(Effect.provide(cliMod.layer))),
        ),
      ),
    },
    {
      kind: "bitbucket",
      load: Effect.promise(() =>
        Promise.all([
          import("./BitbucketPullRequestProvider.ts"),
          import("./BitbucketPullRequestApi.ts"),
          import("../sourceControl/BitbucketApi.ts"),
        ]),
      ).pipe(
        Effect.flatMap(([providerMod, apiMod, bitbucketApiMod]) =>
          buildScoped(
            providerMod.make.pipe(
              Effect.provide(
                apiMod.layer.pipe(Layer.provide(bitbucketApiMod.layer.pipe(Layer.orDie))),
              ),
            ),
          ),
        ),
      ),
    },
    {
      kind: "azure-devops",
      load: Effect.promise(() =>
        Promise.all([
          import("./AzureDevOpsPullRequestProvider.ts"),
          import("./AzureDevOpsPullRequestCli.ts"),
          import("../sourceControl/AzureDevOpsCli.ts"),
        ]),
      ).pipe(
        Effect.flatMap(([providerMod, cliMod, azureCliMod]) =>
          buildScoped(
            providerMod.make.pipe(
              Effect.provide(cliMod.layer.pipe(Layer.provide(azureCliMod.layer))),
            ),
          ),
        ),
      ),
    },
  ]);
});

export const layer = Layer.effect(PullRequestProviderRegistry, make);
