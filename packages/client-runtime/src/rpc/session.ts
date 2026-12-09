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
import {
  DEFAULT_SOCKET_ACK_WINDOW,
  joinSocketFrameParts,
  SOCKET_ACK_WINDOW_QUERY_PARAM,
  SOCKET_BYTE_WINDOWED_STREAMS,
  SOCKET_FRAME_PARTS_QUERY_PARAM,
} from "@t3tools/shared/socketFrameParts";
import type * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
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
const DEFAULT_PING_INTERVAL = Duration.seconds(5);
const PING_TIMEOUT_DURATION = Duration.seconds(15);
const CLIENT_PING_FRAME = '{"_tag":"Ping"}';
const SYNTHETIC_PONG_FRAME = '{"_tag":"Pong"}';

const minBigInt = (a: bigint, b: bigint) => (a < b ? a : b);
const maxBigInt = (a: bigint, b: bigint) => (a > b ? a : b);

function resolveAckWindow(advertised: number | undefined): number {
  if (advertised === undefined) return 1;
  return Math.max(1, Math.min(Math.floor(advertised), DEFAULT_SOCKET_ACK_WINDOW));
}

function withIdleOnlyClientPings(
  socket: Socket.Socket,
  clock: Clock.Clock,
  options: {
    readonly pingInterval: Duration.Duration;
    readonly pingTimeout: Duration.Duration;
    readonly onPingTimeout: () => void;
  },
): Socket.Socket {
  const intervalMillis = Duration.toMillis(options.pingInterval);
  const timeoutMillis = Duration.toMillis(options.pingTimeout);
  if (!Number.isFinite(intervalMillis) || intervalMillis <= 0 || !Number.isFinite(timeoutMillis)) {
    return socket;
  }
  const intervalNanos = Duration.toNanosUnsafe(options.pingInterval);
  const timeoutNanos = Duration.toNanosUnsafe(options.pingTimeout);
  const probeReplyWindowNanos = minBigInt(intervalNanos, timeoutNanos);
  // Effect 4.0.1's RpcClient.makeProtocolSocket runs an internal 5s pinger that
  // cannot be disabled; intercept its Ping frames on the writer and satisfy it
  // locally with a synthetic Pong so real wire pings and timeout are owned here.
  const pendingInternalPong = Latch.makeUnsafe();

  return Socket.make({
    reader: Effect.gen(function* () {
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      const timedOut = yield* Deferred.make<never, Socket.SocketError>();
      let lastInboundNanos = clock.monotonicTimeNanosUnsafe();
      let firstPingSentNanos: bigint | undefined;
      let lastPingSentNanos: bigint | undefined;

      // Only arm ping timeout once a Ping frame is actually sent, so suppressed
      // ticks or background-tab timer throttling never time out an unprobed socket.
      const pingLoop = Effect.gen(function* () {
        for (;;) {
          const now = clock.monotonicTimeNanosUnsafe();
          if (firstPingSentNanos !== undefined) {
            const timeoutAt = maxBigInt(
              lastInboundNanos + timeoutNanos,
              firstPingSentNanos + probeReplyWindowNanos,
            );
            if (now >= timeoutAt) {
              yield* Deferred.fail(
                timedOut,
                new Socket.SocketError({
                  reason: new Socket.SocketReadError({
                    cause: new Error("ping timeout"),
                  }),
                }),
              );
              return;
            }
            const nextPingAt = (lastPingSentNanos ?? firstPingSentNanos) + intervalNanos;
            if (now >= nextPingAt) {
              lastPingSentNanos = now;
              yield* writer.write(CLIENT_PING_FRAME).pipe(Effect.ignore);
              continue;
            }
            yield* Effect.sleep(Duration.nanos(minBigInt(timeoutAt, nextPingAt) - now));
            continue;
          }

          const nextPingAt = lastInboundNanos + intervalNanos;
          if (now < nextPingAt) {
            yield* Effect.sleep(Duration.nanos(nextPingAt - now));
            continue;
          }
          firstPingSentNanos = now;
          lastPingSentNanos = now;
          yield* writer.write(CLIENT_PING_FRAME).pipe(Effect.ignore);
        }
      });

      yield* Effect.forkScoped(pingLoop);

      const consumeSyntheticPong = pendingInternalPong.await.pipe(
        Effect.map((): Arr.NonEmptyReadonlyArray<string | Uint8Array> => {
          pendingInternalPong.closeUnsafe();
          return [SYNTHETIC_PONG_FRAME];
        }),
      );
      const awaitTimeout = Deferred.await(timedOut).pipe(
        Effect.tapError(() => Effect.sync(options.onPingTimeout)),
      );

      return {
        upgrade: reader.upgrade,
        pull: Effect.suspend(() => {
          if (Deferred.isDoneUnsafe(timedOut)) {
            return awaitTimeout;
          }
          return Effect.raceFirst(
            Effect.raceFirst(
              Effect.tap(reader.pull, () =>
                Effect.sync(() => {
                  lastInboundNanos = clock.monotonicTimeNanosUnsafe();
                  firstPingSentNanos = undefined;
                  lastPingSentNanos = undefined;
                }),
              ),
              consumeSyntheticPong,
            ),
            awaitTimeout,
          );
        }),
      };
    }),
    writer: Effect.map(socket.writer, (writer) => ({
      write: (chunk) =>
        chunk === CLIENT_PING_FRAME
          ? Effect.sync(() => {
              pendingInternalPong.openUnsafe();
            })
          : writer.write(chunk),
      writeAll: (chunks) => {
        const filtered = chunks.filter((chunk) => chunk !== CLIENT_PING_FRAME);
        if (filtered.length !== chunks.length) {
          pendingInternalPong.openUnsafe();
        }
        const [first, ...rest] = filtered;
        return first === undefined ? Effect.void : writer.writeAll([first, ...rest]);
      },
    })),
  });
}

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
  readonly pingInterval?: Duration.Input;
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
  const pingInterval =
    options.pingInterval === undefined
      ? DEFAULT_PING_INTERVAL
      : Duration.fromInputUnsafe(options.pingInterval);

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
    let pingTimedOut = false;
    let effectiveAckWindow = resolveAckWindow(connection.descriptor?.capabilities.wsAckWindow);
    const byteWindowedRequests = new Set<string>();
    const ackedChunksByRequest = new Map<string, number>();
    const hooks = RpcClient.ConnectionHooks.of({
      onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
      onPingTimeout: Effect.sync(() => {
        pingTimedOut = true;
      }),
      onDisconnect: Effect.suspend(() => {
        byteWindowedRequests.clear();
        ackedChunksByRequest.clear();
        const wasConnected = Deferred.isDoneUnsafe(connected);
        return Deferred.fail(
          disconnected,
          new ConnectionTransientErrorClass({
            reason: "transport",
            detail: `${
              !wasConnected
                ? `${connection.label} could not establish a WebSocket connection.`
                : pingTimedOut
                  ? `${connection.label} stopped responding.`
                  : `${connection.label} disconnected.`
            }${networkHint}`,
          }),
        );
      }).pipe(Effect.asVoid),
    });
    const socketUrl = new URL(connection.socketUrl);
    socketUrl.searchParams.set(SOCKET_FRAME_PARTS_QUERY_PARAM, "1");
    socketUrl.searchParams.set(SOCKET_ACK_WINDOW_QUERY_PARAM, String(DEFAULT_SOCKET_ACK_WINDOW));
    const layerSocket = Layer.effect(
      Socket.Socket,
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        const socket = joinSocketFrameParts(yield* Effect.service(Socket.Socket));
        return withIdleOnlyClientPings(socket, clock, {
          pingInterval,
          pingTimeout: PING_TIMEOUT_DURATION,
          onPingTimeout: () => {
            pingTimedOut = true;
          },
        });
      }),
    ).pipe(
      Layer.provide(
        Socket.layerWebSocket(socketUrl.toString(), {
          openTimeout: SOCKET_OPEN_TIMEOUT,
        }).pipe(Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor))),
      ),
    );
    const layerProtocol = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }).pipe(
        Effect.map((protocol) => ({
          ...protocol,
          run: (clientId, handle) =>
            protocol.run(clientId, (message) =>
              Effect.suspend(() => {
                if (message._tag === "Chunk") {
                  const id = String(message.requestId);
                  if (!byteWindowedRequests.has(id) && !ackedChunksByRequest.has(id)) {
                    ackedChunksByRequest.set(id, 0);
                  }
                } else if (message._tag === "Exit") {
                  const id = String(message.requestId);
                  byteWindowedRequests.delete(id);
                  ackedChunksByRequest.delete(id);
                } else if (message._tag === "Defect" || message._tag === "ClientProtocolError") {
                  byteWindowedRequests.clear();
                  ackedChunksByRequest.clear();
                }
                return handle(message);
              }),
            ),
          send: (clientId, request, transferables) =>
            Effect.suspend(() => {
              if (request._tag === "Request") {
                const id = String(request.id);
                if (SOCKET_BYTE_WINDOWED_STREAMS.has(request.tag)) {
                  byteWindowedRequests.add(id);
                }
                return protocol.send(clientId, request, transferables).pipe(
                  Effect.onError(() =>
                    Effect.sync(() => {
                      byteWindowedRequests.delete(id);
                      ackedChunksByRequest.delete(id);
                    }),
                  ),
                );
              }
              if (request._tag === "Interrupt") {
                const id = String(request.requestId);
                byteWindowedRequests.delete(id);
                ackedChunksByRequest.delete(id);
              }
              if (Deferred.isDoneUnsafe(disconnected)) {
                return Effect.void;
              }
              if (request._tag === "Ack") {
                const id = String(request.requestId);
                if (byteWindowedRequests.has(id)) {
                  return protocol.send(clientId, request, transferables);
                }
                if (effectiveAckWindow <= 1) {
                  if (ackedChunksByRequest.has(id)) {
                    ackedChunksByRequest.set(id, 0);
                  }
                  return protocol.send(clientId, request, transferables);
                }
                const ackedChunks = ackedChunksByRequest.get(id);
                if (ackedChunks === undefined) {
                  return Effect.void;
                }
                const nextAckedChunks = ackedChunks + 1;
                if (nextAckedChunks < effectiveAckWindow) {
                  ackedChunksByRequest.set(id, nextAckedChunks);
                  return Effect.void;
                }
                ackedChunksByRequest.set(id, 0);
              }
              return protocol.send(clientId, request, transferables);
            }),
        })),
      ),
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
          const isInitialConfig =
            event.type === "snapshot" && !Deferred.isDoneUnsafe(initialConfigDeferred);
          if (isInitialConfig) {
            effectiveAckWindow = resolveAckWindow(
              event.config.environment.capabilities.wsAckWindow,
            );
          }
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
