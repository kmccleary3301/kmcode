import {
  applyServerProviderCheckStamps,
  applyServerProviderDeltas,
  applyUsageLimitSourceCheckStamps,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerProvider,
  type UsageLimitSourceSnapshot,
  WsSubscribeServerConfigRpc,
  WS_METHODS,
} from "@t3tools/contracts";
import { KEYBINDINGS_DEFAULTS_DIGEST } from "@t3tools/shared/keybindings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { makeWsRpcProtocolClient, type WsRpcProtocolClient } from "./protocol.ts";
import { NETWORK_BLOCKING_HINT } from "../errors/network.ts";
import type {
  ConnectionAttemptError,
  ConnectionTarget,
  ConnectionTransientError,
  PreparedConnection,
} from "../connection/model.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError as ConnectionTransientErrorClass,
} from "../connection/model.ts";
import {
  applyServerConfigProjection,
  expandServerConfigStreamEvent,
  type ServerConfigProjection,
  withoutEnvironmentThemes,
} from "../state/serverConfigProjection.ts";
import { environmentMismatchError } from "../connection/errors.ts";

const SOCKET_OPEN_TIMEOUT = "15 seconds";

export interface RpcSession {
  readonly client: WsRpcProtocolClient;
  readonly initialConfig: Effect.Effect<ServerConfig, ConnectionAttemptError>;
  readonly subscribeServerConfig: (
    input: ServerConfigSubscriptionInput,
  ) => ServerConfigSubscription;
  readonly ready: Effect.Effect<void, ConnectionAttemptError>;
  readonly probe: Effect.Effect<void, ConnectionAttemptError>;
  readonly closed: Effect.Effect<never, ConnectionAttemptError>;
}

export interface RpcSessionOptions {
  readonly keybindingsOverridesOnly?: boolean;
  readonly sparseSettings?: boolean;
  readonly environmentThemes?: boolean | ((target: ConnectionTarget) => boolean);
  readonly usageLimitSources?: boolean;
  readonly hostPressure?: boolean;
  /** This client answers /usage-limits itself, so the server may advertise it. */
  readonly usageLimitsCommand?: boolean;
  readonly providerStatusDeltas?: boolean;
  readonly modelCapabilityProfiles?: boolean;
}

export class RpcSessionFactory extends Context.Service<
  RpcSessionFactory,
  {
    readonly connect: (
      connection: PreparedConnection,
    ) => Effect.Effect<RpcSession, ConnectionAttemptError, Scope.Scope>;
  }
>()("@t3tools/client-runtime/rpc/session/RpcSessionFactory") {}

type InitialConfigError = Effect.Error<
  ReturnType<WsRpcProtocolClient[typeof WS_METHODS.serverGetConfig]>
>;
type ProbeError = Effect.Error<ReturnType<WsRpcProtocolClient[typeof WS_METHODS.serverProbe]>>;
type ServerConfigSubscriptionError =
  | Rpc.ErrorExit<typeof WsSubscribeServerConfigRpc>
  | RpcClientError.RpcClientError;
type ServerConfigSubscription = Stream.Stream<
  ServerConfigStreamEvent,
  ServerConfigSubscriptionError
>;
type ServerConfigSubscriptionInput = Parameters<
  WsRpcProtocolClient[typeof WS_METHODS.subscribeServerConfig]
>[0];
type EnvironmentThemesUpdatedEvent = Extract<
  ServerConfigStreamEvent,
  { readonly type: "environmentThemesUpdated" }
>;
type UsageLimitSourcesUpdatedEvent = Extract<
  ServerConfigStreamEvent,
  { readonly type: "usageLimitSourcesUpdated" }
>;
type HostPressureUpdatedEvent = Extract<
  ServerConfigStreamEvent,
  { readonly type: "hostPressureUpdated" }
>;

interface ServerConfigReplayState {
  readonly projection: ServerConfigProjection;
  readonly revision: number;
  readonly themesEvent: EnvironmentThemesUpdatedEvent | undefined;
  readonly sourcesEvent: UsageLimitSourcesUpdatedEvent | undefined;
  readonly pressureEvent: HostPressureUpdatedEvent | undefined;
}

interface BufferedServerConfigEvent {
  readonly event: ServerConfigStreamEvent;
  readonly replay: ServerConfigReplayState;
  readonly revision: number;
}

function serverConfigReplayEvents(
  state: ServerConfigReplayState,
): ReadonlyArray<ServerConfigStreamEvent> {
  const snapshot = {
    version: 1 as const,
    type: "snapshot" as const,
    config: withoutEnvironmentThemes(state.projection.config),
  };
  return [
    snapshot,
    ...(state.themesEvent === undefined ? [] : [state.themesEvent]),
    ...(state.sourcesEvent === undefined ? [] : [state.sourcesEvent]),
    ...(state.pressureEvent === undefined ? [] : [state.pressureEvent]),
  ];
}

const isSocketErrorReason = Schema.is(Socket.SocketErrorReason);

function mapSessionRpcError(
  error: InitialConfigError | ProbeError | ServerConfigSubscriptionError,
  networkHint: string,
): ConnectionAttemptError {
  switch (error._tag) {
    case "EnvironmentAuthorizationError":
      return new ConnectionBlockedError({
        reason: "permission",
        detail: error.message,
      });
    case "KeybindingsConfigParseError":
    case "ServerSettingsError":
      return new ConnectionTransientErrorClass({
        reason: "remote-unavailable",
        detail: error.message,
      });
    case "RpcClientError":
      return new ConnectionTransientErrorClass({
        reason: "transport",
        detail: `${error.message}${isSocketErrorReason(error.reason) ? networkHint : ""}`,
      });
  }
}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.fn("RpcSessionFactory.make")(function* (
  options: RpcSessionOptions = {},
) {
  const webSocketConstructor = yield* Socket.WebSocketConstructor;
  const serverConfigInputFor = (target: ConnectionTarget): ServerConfigSubscriptionInput => {
    const environmentThemes =
      typeof options.environmentThemes === "function"
        ? options.environmentThemes(target)
        : options.environmentThemes === true;
    return {
      ...(options.keybindingsOverridesOnly === true ? { keybindingsOverridesOnly: true } : {}),
      ...(options.sparseSettings === true ? { sparseSettings: true } : {}),
      ...(environmentThemes ? { environmentThemes: true } : {}),
      ...(options.usageLimitSources === true ? { usageLimitSources: true } : {}),
      ...(options.hostPressure === true ? { hostPressure: true } : {}),
      ...(options.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
      ...(options.providerStatusDeltas === true ? { providerStatusDeltas: true } : {}),
      ...(options.modelCapabilityProfiles === true ? { modelCapabilityProfiles: true } : {}),
    };
  };
  // Config state merges discovery and check-stamp deltas back in, so subscribers get them by default.
  // An explicit `false` opts a subscriber out.
  const withSessionConfigDefaults = (
    input: ServerConfigSubscriptionInput,
  ): ServerConfigSubscriptionInput => ({
    ...input,
    discoveryDeltas: input.discoveryDeltas ?? true,
    checkStampDeltas: input.checkStampDeltas ?? true,
  });
  const withWireSubscriptionDefaults = (input: ServerConfigSubscriptionInput) => ({
    ...input,
    ...(input.keybindingsOverridesOnly === true && input.keybindingsDefaultsDigest === undefined
      ? { keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST }
      : {}),
    ...(input.sparseSettings === true && input.settingsDefaultsDigest === undefined
      ? { settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST }
      : {}),
  });
  const normalizedSubscriptionInput = (input: ServerConfigSubscriptionInput) =>
    withWireSubscriptionDefaults(withSessionConfigDefaults(input));
  const withoutDeltaOptions = (
    input: ServerConfigSubscriptionInput,
  ): ServerConfigSubscriptionInput => {
    const { providerStatusDeltas: _deltas, checkStampDeltas: _checkStamps, ...rest } = input;
    return rest;
  };

  const connect = Effect.fnUntraced(function* (connection: PreparedConnection) {
    const serverConfigInput = serverConfigInputFor(connection.target);
    const sessionWireSubscriptionInput = normalizedSubscriptionInput(serverConfigInput);
    const networkHint =
      connection.target._tag === "RelayConnectionTarget" ? ` ${NETWORK_BLOCKING_HINT}` : "";
    const mapRpcError = (error: Parameters<typeof mapSessionRpcError>[0]) =>
      mapSessionRpcError(error, networkHint);
    yield* Effect.annotateCurrentSpan({
      "connection.environment.id": connection.environmentId,
    });

    const connected = yield* Deferred.make<void>();
    const disconnected = yield* Deferred.make<never, ConnectionTransientError>();
    // Set when the socket closes because pongs stopped, so the failure says so
    // instead of looking like the server closed the connection.
    const pingTimedOut = yield* Ref.make(false);
    const hooks = RpcClient.ConnectionHooks.of({
      onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
      onPingTimeout: Ref.set(pingTimedOut, true),
      onDisconnect: Effect.all([Deferred.isDone(connected), Ref.get(pingTimedOut)]).pipe(
        Effect.flatMap(([wasConnected, timedOut]) =>
          Deferred.fail(
            disconnected,
            new ConnectionTransientErrorClass({
              reason: "transport",
              detail: `${
                !wasConnected
                  ? `${connection.label} could not establish a WebSocket connection.`
                  : timedOut
                    ? `${connection.label} stopped responding.`
                    : `${connection.label} disconnected.`
              }${networkHint}`,
            }),
          ),
        ),
        Effect.asVoid,
      ),
    });
    const layerSocket = Socket.layerWebSocket(connection.socketUrl, {
      openTimeout: SOCKET_OPEN_TIMEOUT,
    }).pipe(Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)));
    const layerProtocol = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerSocket,
          RpcSerialization.layerJson,
          Layer.succeed(RpcClient.ConnectionHooks, hooks),
        ),
      ),
    );
    const protocolContext = yield* Layer.build(layerProtocol).pipe(
      Effect.withSpan("environment.websocket.connect"),
    );
    const protocolClient = yield* makeWsRpcProtocolClient.pipe(Effect.provide(protocolContext));
    const initialConfigDeferred = yield* Deferred.make<ServerConfig>();
    const serverConfigExit = yield* Deferred.make<void, ServerConfigSubscriptionError>();
    const configSubscriptionClosed = yield* Deferred.make<never, ConnectionAttemptError>();
    const serverConfigState = yield* Ref.make(Option.none<ServerConfigReplayState>());
    const serverConfigUpdates = yield* PubSub.sliding<BufferedServerConfigEvent>(64);
    const configSubscriptionEndedError = new ConnectionTransientErrorClass({
      reason: "remote-unavailable",
      detail: `${connection.label} config subscription ended.`,
    });
    const openResolvedServerConfigStream = (
      input: ServerConfigSubscriptionInput,
    ): ServerConfigSubscription => {
      // Expand compact snapshots, keybindings, profiles, and settings first, then resolve
      // provider and check-stamp deltas against this stream's own settings, provider, and
      // usage-limit baselines. A delta with no baseline entry recovers once on the same socket
      // with a full subscription without delta flags.
      const resolvedInput = withSessionConfigDefaults(input);
      const subscribeOnce = (
        requestInput: ServerConfigSubscriptionInput,
        canFallbackToFull: boolean,
      ): ServerConfigSubscription =>
        Stream.unwrap(
          Effect.sync(() => {
            let wireProviders: ReadonlyArray<ServerProvider> = [];
            let wireSettings: ServerConfig["settings"] | undefined;
            let wireUsageLimitSources: ReadonlyArray<UsageLimitSourceSnapshot> | undefined;
            let needsFullFallback = false;
            const resolved = protocolClient[WS_METHODS.subscribeServerConfig](
              withWireSubscriptionDefaults(requestInput),
            ).pipe(
              Stream.map((wireEvent): ServerConfigStreamEvent | null => {
                const expanded = expandServerConfigStreamEvent(
                  wireEvent,
                  wireSettings === undefined ? undefined : { settings: wireSettings },
                );
                if (expanded.type === "snapshot") {
                  wireProviders = expanded.config.providers;
                  wireSettings = expanded.config.settings;
                  return expanded;
                }
                if (expanded.type === "settingsUpdated") {
                  wireSettings = expanded.payload.settings;
                  return expanded;
                }
                if (expanded.type === "providerStatuses") {
                  wireProviders = expanded.payload.providers;
                  return expanded;
                }
                if (expanded.type === "usageLimitSourcesUpdated") {
                  wireUsageLimitSources = expanded.payload.sources;
                  return expanded;
                }
                if (expanded.type === "providerStatusDeltas") {
                  const rebuilt = applyServerProviderDeltas(
                    wireProviders,
                    expanded.payload.providers,
                  );
                  if (canFallbackToFull && rebuilt.length < expanded.payload.providers.length) {
                    needsFullFallback = true;
                    return null;
                  }
                  wireProviders = rebuilt;
                  return {
                    version: 1,
                    type: "providerStatuses",
                    payload: { providers: rebuilt },
                  };
                }
                if (expanded.type === "checkStampsUpdated") {
                  const providerStamps = expanded.payload.providers;
                  if (providerStamps !== undefined && providerStamps.length > 0) {
                    const knownProviders = new Set(
                      wireProviders.map((provider) => provider.instanceId),
                    );
                    if (
                      canFallbackToFull &&
                      providerStamps.some((stamp) => !knownProviders.has(stamp.instanceId))
                    ) {
                      needsFullFallback = true;
                      return null;
                    }
                    wireProviders = applyServerProviderCheckStamps(wireProviders, providerStamps);
                  }
                  const sourceStamps = expanded.payload.usageLimitSources;
                  if (sourceStamps !== undefined && sourceStamps.length > 0) {
                    const knownSources =
                      wireUsageLimitSources === undefined
                        ? null
                        : new Set(wireUsageLimitSources.map((source) => source.id));
                    if (
                      canFallbackToFull &&
                      (knownSources === null ||
                        sourceStamps.some((stamp) => !knownSources.has(stamp.id)))
                    ) {
                      needsFullFallback = true;
                      return null;
                    }
                    if (wireUsageLimitSources !== undefined) {
                      wireUsageLimitSources = applyUsageLimitSourceCheckStamps(
                        wireUsageLimitSources,
                        sourceStamps,
                      );
                    }
                  }
                  return expanded;
                }
                return expanded;
              }),
              Stream.takeWhile((event): event is ServerConfigStreamEvent => event !== null),
            );
            return Stream.concat(
              resolved,
              Stream.suspend(() =>
                needsFullFallback
                  ? subscribeOnce(withoutDeltaOptions(requestInput), false)
                  : Stream.empty,
              ),
            );
          }),
        );
      return subscribeOnce(
        resolvedInput,
        resolvedInput.providerStatusDeltas === true || resolvedInput.checkStampDeltas === true,
      );
    };
    const serverConfigSource = openResolvedServerConfigStream(serverConfigInput).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const buffered = yield* Ref.modify(serverConfigState, (current) => {
            const projection = applyServerConfigProjection(
              Option.map(current, (state) => state.projection),
              event,
            );
            if (Option.isNone(projection)) {
              return [Option.none<BufferedServerConfigEvent>(), current] as const;
            }
            const next = {
              projection: projection.value,
              revision: Option.match(current, {
                onNone: () => 1,
                onSome: (state) => state.revision + 1,
              }),
              themesEvent:
                event.type === "environmentThemesUpdated"
                  ? event
                  : event.type === "snapshot" &&
                      event.config.environment.capabilities.environmentThemes !== true
                    ? undefined
                    : Option.getOrUndefined(current)?.themesEvent,
              sourcesEvent:
                event.type === "usageLimitSourcesUpdated"
                  ? event
                  : event.type === "checkStampsUpdated" &&
                      event.payload.usageLimitSources !== undefined &&
                      Option.getOrUndefined(current)?.sourcesEvent !== undefined
                    ? {
                        version: 1 as const,
                        type: "usageLimitSourcesUpdated" as const,
                        payload: { sources: projection.value.config.usageLimitSources ?? [] },
                      }
                    : event.type === "snapshot" &&
                        event.config.environment.capabilities.usageLimitSources !== true
                      ? undefined
                      : Option.getOrUndefined(current)?.sourcesEvent,
              pressureEvent:
                event.type === "hostPressureUpdated"
                  ? event
                  : event.type === "snapshot" &&
                      event.config.environment.capabilities.hostPressure !== true
                    ? undefined
                    : Option.getOrUndefined(current)?.pressureEvent,
            } satisfies ServerConfigReplayState;
            return [
              Option.some({ event, replay: next, revision: next.revision }),
              Option.some(next),
            ] as const;
          });
          if (Option.isSome(buffered)) {
            yield* PubSub.publish(serverConfigUpdates, buffered.value);
          }
          if (event.type === "snapshot") {
            yield* Deferred.succeed(initialConfigDeferred, event.config);
          }
        }),
      ),
      Effect.onExit((exit) => {
        if (Exit.isSuccess(exit)) {
          return Effect.all([
            Deferred.succeed(serverConfigExit, undefined),
            Deferred.fail(configSubscriptionClosed, configSubscriptionEndedError),
          ]).pipe(Effect.asVoid);
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
          return Effect.void;
        }
        return Effect.all([
          Deferred.failCause(serverConfigExit, exit.cause),
          Deferred.failCause(configSubscriptionClosed, Cause.map(exit.cause, mapRpcError)),
        ]).pipe(Effect.asVoid);
      }),
    );
    yield* serverConfigSource.pipe(Effect.forkScoped);
    const initialConfig = Effect.raceFirst(
      Deferred.await(initialConfigDeferred),
      Deferred.await(serverConfigExit).pipe(
        Effect.mapError(mapRpcError),
        Effect.flatMap(() => Effect.fail(configSubscriptionEndedError)),
      ),
    ).pipe(
      Effect.filterOrElse(
        (config) => config.environment.environmentId === connection.environmentId,
        (config) =>
          environmentMismatchError({
            expected: connection.environmentId,
            actual: config.environment.environmentId,
          }),
      ),
      Effect.withSpan("environment.initialSync"),
    );
    const serverConfigEvents = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(serverConfigUpdates);
        const snapshot = yield* Ref.get(serverConfigState);
        if (Option.isNone(snapshot)) {
          return Stream.empty;
        }
        const updates = Stream.fromSubscription(subscription).pipe(
          Stream.filter((buffered) => buffered.revision > snapshot.value.revision),
          Stream.mapAccum(
            () => snapshot.value.revision,
            (revision, buffered) => [
              buffered.revision,
              buffered.revision === revision + 1
                ? [buffered.event]
                : serverConfigReplayEvents(buffered.replay),
            ],
          ),
        );
        const terminal = Stream.fromEffect(Deferred.await(serverConfigExit)).pipe(Stream.drain);
        return Stream.concat(
          Stream.fromIterable(serverConfigReplayEvents(snapshot.value)),
          Stream.merge(updates, terminal, { haltStrategy: "either" }),
        );
      }),
    ).pipe(
      Stream.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Stream.failCause(cause);
        }
        // The supervisor keeps the original cause. Shared durable consumers
        // need a transport-shaped failure so they wait for its replacement.
        return Stream.fail(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: `${connection.label} config subscription failed.`,
              cause,
            }),
          }),
        );
      }),
    );
    const validatedInitialConfig = initialConfig.pipe(
      Effect.mapError(
        (cause) =>
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: `${connection.label} config subscription failed.`,
              cause,
            }),
          }),
      ),
    );
    const subscribeServerConfig = (input: ServerConfigSubscriptionInput) => {
      const wireInput = normalizedSubscriptionInput(input);
      return Stream.unwrap(
        validatedInitialConfig.pipe(
          Effect.as(
            Equal.equals(wireInput, sessionWireSubscriptionInput)
              ? serverConfigEvents
              : openResolvedServerConfigStream(input),
          ),
        ),
      );
    };
    const probe = initialConfig.pipe(
      Effect.flatMap((config) =>
        (config.environment.capabilities.connectionProbe === true
          ? protocolClient[WS_METHODS.serverProbe]({})
          : protocolClient[WS_METHODS.serverGetConfig]({})
        ).pipe(Effect.mapError(mapRpcError)),
      ),
      Effect.asVoid,
      Effect.withSpan("clientRuntime.connection.rpcSession.probe"),
    );

    return {
      client: protocolClient,
      initialConfig,
      subscribeServerConfig,
      ready: Deferred.await(connected).pipe(
        Effect.andThen(initialConfig),
        Effect.asVoid,
        Effect.raceFirst(Deferred.await(disconnected)),
      ),
      probe,
      closed: Effect.raceFirst(
        Deferred.await(disconnected),
        Deferred.await(configSubscriptionClosed),
      ),
    } satisfies RpcSession;
  });

  return RpcSessionFactory.of({ connect });
});

export const layer = (options: RpcSessionOptions) => Layer.effect(RpcSessionFactory, make(options));
