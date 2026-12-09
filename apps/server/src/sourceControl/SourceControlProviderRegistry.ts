import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import {
  SourceControlProviderError,
  type SourceControlProviderDiscoveryItem,
} from "@t3tools/contracts";
import type { SourceControlProviderKind } from "@t3tools/contracts";
import { detectSourceControlProviderFromRemoteUrl } from "@t3tools/shared/sourceControl";

import * as SourceControlProvider from "./SourceControlProvider.ts";
import {
  probeSourceControlProvider,
  refineUnknownRemoteProvider,
  type SourceControlProviderDiscoverySpec,
} from "./SourceControlProviderDiscovery.ts";
import * as ServerConfig from "../config.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

const PROVIDER_DETECTION_CACHE_CAPACITY = 2_048;
const PROVIDER_DETECTION_CACHE_TTL = Duration.seconds(5);

export interface SourceControlProviderRegistration {
  readonly kind: SourceControlProviderKind;
  readonly provider: SourceControlProvider.SourceControlProvider["Service"];
  readonly discovery: SourceControlProviderDiscoverySpec;
}

export interface SourceControlProviderLoader {
  readonly kind: SourceControlProviderKind;
  readonly load: Effect.Effect<SourceControlProviderRegistration>;
}

export interface SourceControlProviderHandle {
  readonly provider: SourceControlProvider.SourceControlProvider["Service"];
  readonly context: SourceControlProvider.SourceControlProviderContext | null;
}

export class SourceControlProviderRegistry extends Context.Service<
  SourceControlProviderRegistry,
  {
    readonly resolveLink: (input: {
      readonly cwd: string;
      readonly url: URL;
    }) => Effect.Effect<
      | Effect.Effect<SourceControlProvider.SourceControlLinkSubject, SourceControlProviderError>
      | undefined
    >;
    readonly get: (
      kind: SourceControlProviderKind,
    ) => Effect.Effect<
      SourceControlProvider.SourceControlProvider["Service"],
      SourceControlProviderError
    >;
    readonly resolveHandle: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
    }) => Effect.Effect<SourceControlProviderHandle, SourceControlProviderError>;
    readonly resolve: (input: {
      readonly cwd: string;
    }) => Effect.Effect<
      SourceControlProvider.SourceControlProvider["Service"],
      SourceControlProviderError
    >;
    readonly discover: Effect.Effect<ReadonlyArray<SourceControlProviderDiscoveryItem>>;
  }
>()("t3/sourceControl/SourceControlProviderRegistry") {}

function unsupportedProvider(
  kind: SourceControlProviderKind,
): SourceControlProvider.SourceControlProvider["Service"] {
  return SourceControlProvider.SourceControlProvider.of({
    kind,
    listChangeRequests: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "listChangeRequests",
        cwd: input.cwd,
        detail: `No ${kind} source control provider is registered.`,
      }),
    getChangeRequest: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "getChangeRequest",
        cwd: input.cwd,
        reference: SourceControlProvider.transportSafeSourceControlErrorValue(input.reference),
        detail: `No ${kind} source control provider is registered.`,
      }),
    createChangeRequest: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "createChangeRequest",
        cwd: input.cwd,
        reference: SourceControlProvider.transportSafeSourceControlErrorValue(input.headSelector),
        detail: `No ${kind} source control provider is registered.`,
      }),
    getRepositoryCloneUrls: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "getRepositoryCloneUrls",
        cwd: input.cwd,
        repository: SourceControlProvider.transportSafeSourceControlErrorValue(input.repository),
        detail: `No ${kind} source control provider is registered.`,
      }),
    createRepository: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "createRepository",
        cwd: input.cwd,
        repository: SourceControlProvider.transportSafeSourceControlErrorValue(input.repository),
        detail: `No ${kind} source control provider is registered.`,
      }),
    getDefaultBranch: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "getDefaultBranch",
        cwd: input.cwd,
        detail: `No ${kind} source control provider is registered.`,
      }),
    checkoutChangeRequest: (input) =>
      new SourceControlProviderError({
        provider: kind,
        operation: "checkoutChangeRequest",
        cwd: input.cwd,
        reference: SourceControlProvider.transportSafeSourceControlErrorValue(input.reference),
        detail: `No ${kind} source control provider is registered.`,
      }),
  });
}

function selectProviderContext(
  remotes: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>,
): SourceControlProvider.SourceControlProviderContext | null {
  const candidates: Array<SourceControlProvider.SourceControlProviderContext> = [];
  for (const remote of remotes) {
    const provider = detectSourceControlProviderFromRemoteUrl(remote.url);
    if (provider) {
      candidates.push({
        provider,
        remoteName: remote.name,
        remoteUrl: remote.url,
      });
    }
  }

  return (
    candidates.find((candidate) => candidate.remoteName === "origin") ??
    candidates.find((candidate) => candidate.provider.kind !== "unknown") ??
    candidates[0] ??
    null
  );
}

function bindProviderContext(
  provider: SourceControlProvider.SourceControlProvider["Service"],
  context: SourceControlProvider.SourceControlProviderContext | null,
): SourceControlProvider.SourceControlProvider["Service"] {
  if (context === null) {
    return provider;
  }

  return SourceControlProvider.SourceControlProvider.of({
    kind: provider.kind,
    ...(provider.resolveLink ? { resolveLink: provider.resolveLink } : {}),
    listChangeRequests: (input) =>
      provider.listChangeRequests({
        ...input,
        context: input.context ?? context,
      }),
    getChangeRequest: (input) =>
      provider.getChangeRequest({
        ...input,
        context: input.context ?? context,
      }),
    createChangeRequest: (input) =>
      provider.createChangeRequest({
        ...input,
        context: input.context ?? context,
      }),
    getRepositoryCloneUrls: (input) =>
      provider.getRepositoryCloneUrls({
        ...input,
        context: input.context ?? context,
      }),
    createRepository: (input) => provider.createRepository(input),
    getDefaultBranch: (input) =>
      provider.getDefaultBranch({
        ...input,
        context: input.context ?? context,
      }),
    checkoutChangeRequest: (input) =>
      provider.checkoutChangeRequest({
        ...input,
        context: input.context ?? context,
      }),
  });
}

/** @public Service construction is part of the canonical Effect module API. */
export const makeWithLoaders = Effect.fn("makeSourceControlProviderRegistryWithLoaders")(function* (
  loaders: ReadonlyArray<SourceControlProviderLoader>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const process = yield* VcsProcess.VcsProcess;
  const vcsRegistry = yield* VcsDriverRegistry.VcsDriverRegistry;
  const loaderByKind = new Map<SourceControlProviderKind, SourceControlProviderLoader>(
    loaders.map((loader) => [loader.kind, loader]),
  );

  // Each driver is a large module graph; build on first use and retry failed loads on the next call.
  const loadedRegistrations = yield* Cache.makeWith(
    (loader: SourceControlProviderLoader) => loader.load,
    {
      capacity: Number.POSITIVE_INFINITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  const loadRegistration = (
    kind: SourceControlProviderKind,
  ): Effect.Effect<SourceControlProviderRegistration | undefined> => {
    const loader = loaderByKind.get(kind);
    return loader === undefined
      ? Effect.succeed(undefined)
      : Cache.get(loadedRegistrations, loader);
  };

  const loadAllDiscoverySpecs: Effect.Effect<ReadonlyArray<SourceControlProviderDiscoverySpec>> =
    Effect.forEach(
      loaders,
      (loader) =>
        Cache.get(loadedRegistrations, loader).pipe(
          Effect.map((registration) => registration.discovery),
        ),
      { concurrency: "unbounded" },
    );

  const get: SourceControlProviderRegistry["Service"]["get"] = (kind) =>
    loadRegistration(kind).pipe(
      Effect.map((registration) => registration?.provider ?? unsupportedProvider(kind)),
    );

  const refineContext = (
    cwd: string,
    context: SourceControlProvider.SourceControlProviderContext | null,
  ): Effect.Effect<SourceControlProvider.SourceControlProviderContext | null> =>
    context === null || context.provider.kind !== "unknown"
      ? Effect.succeed(context)
      : loadAllDiscoverySpecs.pipe(
          Effect.flatMap((specs) =>
            refineUnknownRemoteProvider({
              specs,
              process,
              cwd,
              context,
            }),
          ),
        );

  const detectProviderContext = Effect.fn("SourceControlProviderRegistry.detectProviderContext")(
    function* (cwd: string) {
      const handle = yield* vcsRegistry.resolve({ cwd }).pipe(
        Effect.mapError(
          (error) =>
            new SourceControlProviderError({
              provider: "unknown",
              operation: "detectProvider",
              cwd,
              detail: "Failed to detect source control provider.",
              cause: error,
            }),
        ),
      );
      const remotes = yield* handle.driver.listRemotes(cwd).pipe(
        Effect.mapError(
          (error) =>
            new SourceControlProviderError({
              provider: "unknown",
              operation: "detectProvider",
              cwd,
              detail: "Failed to detect source control provider.",
              cause: error,
            }),
        ),
      );
      return yield* refineContext(cwd, selectProviderContext(remotes.remotes));
    },
  );

  const providerContextCache = yield* Cache.makeWith<
    string,
    SourceControlProvider.SourceControlProviderContext | null,
    SourceControlProviderError
  >(detectProviderContext, {
    capacity: PROVIDER_DETECTION_CACHE_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? PROVIDER_DETECTION_CACHE_TTL : Duration.zero),
  });

  const resolveHandle: SourceControlProviderRegistry["Service"]["resolveHandle"] = (input) =>
    (input.context === undefined
      ? Cache.get(providerContextCache, input.cwd)
      : refineContext(input.cwd, input.context)
    ).pipe(
      Effect.flatMap((context) => {
        const kind = context?.provider.kind ?? "unknown";
        return get(kind).pipe(
          Effect.map(
            (provider) =>
              ({
                provider: bindProviderContext(provider, context),
                context,
              }) satisfies SourceControlProviderHandle,
          ),
        );
      }),
    );

  return SourceControlProviderRegistry.of({
    resolveLink: (input) => {
      if (input.url.protocol !== "https:" || input.url.username || input.url.password) {
        return Effect.succeed(undefined);
      }
      const kind = detectSourceControlProviderFromRemoteUrl(input.url.href)?.kind;
      if (kind === undefined || kind === "unknown") {
        return Effect.succeed(undefined);
      }
      return loadRegistration(kind).pipe(
        Effect.map((registration) => registration?.provider.resolveLink?.(input)),
      );
    },
    get,
    resolveHandle,
    resolve: (input) => resolveHandle(input).pipe(Effect.map((handle) => handle.provider)),
    discover: loadAllDiscoverySpecs.pipe(
      Effect.flatMap((discoverySpecs) =>
        Effect.forEach(
          discoverySpecs,
          (spec) =>
            probeSourceControlProvider({
              spec,
              process,
              cwd: config.cwd,
            }),
          { concurrency: "unbounded" },
        ),
      ),
    ),
  });
});

/** @public Service construction is part of the canonical Effect module API. */
export const makeWithProviders = Effect.fn("makeSourceControlProviderRegistryWithProviders")(
  function* (registrations: ReadonlyArray<SourceControlProviderRegistration>) {
    return yield* makeWithLoaders(
      registrations.map((registration) => ({
        kind: registration.kind,
        load: Effect.succeed(registration),
      })),
    );
  },
);

type BuiltInSourceControlServices =
  | Effect.Services<typeof import("./GitHubSourceControlProvider.ts").make>
  | Effect.Services<typeof import("./GitHubSourceControlProvider.ts").makeDiscovery>
  | Effect.Services<typeof import("./GitLabSourceControlProvider.ts").make>
  | Effect.Services<typeof import("./ForgejoSourceControlProvider.ts").make>
  | Effect.Services<typeof import("./ForgejoSourceControlProvider.ts").makeDiscovery>
  | Effect.Services<typeof import("./BitbucketSourceControlProvider.ts").make>
  | Effect.Services<typeof import("./BitbucketSourceControlProvider.ts").makeDiscovery>
  | Effect.Services<typeof import("./AzureDevOpsSourceControlProvider.ts").make>;

export const make = Effect.gen(function* () {
  const services = yield* Effect.context<BuiltInSourceControlServices>();

  const buildScoped = <A>(
    effect: Effect.Effect<A, never, BuiltInSourceControlServices>,
  ): Effect.Effect<A> => effect.pipe(Effect.provide(services));

  return yield* makeWithLoaders([
    {
      kind: "github",
      load: Effect.promise(() => import("./GitHubSourceControlProvider.ts")).pipe(
        Effect.flatMap((mod) =>
          buildScoped(
            Effect.gen(function* () {
              const provider = yield* mod.make;
              const discovery = yield* mod.makeDiscovery;
              return { kind: "github" as const, provider, discovery };
            }),
          ),
        ),
      ),
    },
    {
      kind: "gitlab",
      load: Effect.promise(() => import("./GitLabSourceControlProvider.ts")).pipe(
        Effect.flatMap((mod) =>
          buildScoped(
            mod.make.pipe(
              Effect.map((provider) => ({
                kind: "gitlab" as const,
                provider,
                discovery: mod.discovery,
              })),
            ),
          ),
        ),
      ),
    },
    {
      kind: "azure-devops",
      load: Effect.promise(() => import("./AzureDevOpsSourceControlProvider.ts")).pipe(
        Effect.flatMap((mod) =>
          buildScoped(
            mod.make.pipe(
              Effect.map((provider) => ({
                kind: "azure-devops" as const,
                provider,
                discovery: mod.discovery,
              })),
            ),
          ),
        ),
      ),
    },
    {
      kind: "bitbucket",
      load: Effect.promise(() => import("./BitbucketSourceControlProvider.ts")).pipe(
        Effect.flatMap((mod) =>
          buildScoped(
            Effect.gen(function* () {
              const provider = yield* mod.make;
              const discovery = yield* mod.makeDiscovery;
              return { kind: "bitbucket" as const, provider, discovery };
            }),
          ),
        ),
      ),
    },
    {
      kind: "forgejo",
      load: Effect.promise(() => import("./ForgejoSourceControlProvider.ts")).pipe(
        Effect.flatMap((mod) =>
          buildScoped(
            Effect.gen(function* () {
              const provider = yield* mod.make;
              const discovery = yield* mod.makeDiscovery;
              return { kind: "forgejo" as const, provider, discovery };
            }),
          ),
        ),
      ),
    },
  ]);
});

export const layer = Layer.effect(SourceControlProviderRegistry, make);
