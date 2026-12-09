import {
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  type EnvironmentId,
  type TerminalAttachStreamEvent,
  type TerminalSummary,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { subscribe, subscribeDynamicWithInput, type EnvironmentRpcInput } from "../rpc/client.ts";
import {
  applyTerminalAttachStreamEvent,
  applyTerminalMetadataStreamEvent,
  nextTerminalAttachSeedState,
  type TerminalBufferState,
} from "./terminalSession.ts";

interface CachedTerminalBuffer {
  readonly buffer: TerminalBufferState;
  readonly attachSignature: string | undefined;
}

export function createTerminalEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const lifecycleScheduler = createAtomCommandScheduler();
  const resizeScheduler = createAtomCommandScheduler();
  const terminalThreadKey = ({
    environmentId,
    input,
  }: {
    readonly environmentId: string;
    readonly input: { readonly threadId: string; readonly terminalId?: string | undefined };
  }) => JSON.stringify([environmentId, input.threadId]);
  const terminalSessionKey = ({
    environmentId,
    input,
  }: {
    readonly environmentId: string;
    readonly input: { readonly threadId: string; readonly terminalId?: string | undefined };
  }) => JSON.stringify([environmentId, input.threadId, input.terminalId ?? null]);
  const lifecycleConcurrency = { mode: "serial" as const, key: terminalThreadKey };
  const MAX_CACHED_TERMINAL_BUFFERS = 64;
  const cachedBuffers = new Map<string, CachedTerminalBuffer>();
  const attachLaunchSignature = (
    input: EnvironmentRpcInput<typeof WS_METHODS.terminalAttach>,
  ): string => {
    const envEntries =
      input.env === undefined
        ? undefined
        : Object.entries(input.env).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          );
    return JSON.stringify({
      cwd: input.cwd,
      worktreePath: input.worktreePath,
      env: envEntries && envEntries.length > 0 ? envEntries : undefined,
      providerInstanceId: input.providerInstanceId,
      restartIfNotRunning: input.restartIfNotRunning,
    });
  };
  const readCachedBuffer = (key: string): CachedTerminalBuffer | undefined => {
    const cached = cachedBuffers.get(key);
    if (!cached) return undefined;
    cachedBuffers.delete(key);
    cachedBuffers.set(key, cached);
    return cached;
  };
  const writeCachedBuffer = (
    key: string,
    buffer: TerminalBufferState,
    attachSignature?: string,
  ) => {
    const existingSignature = cachedBuffers.get(key)?.attachSignature;
    cachedBuffers.delete(key);
    if (buffer.version === 0 || buffer.status === "closed") return;
    cachedBuffers.set(key, {
      buffer,
      attachSignature: attachSignature ?? existingSignature,
    });
    if (cachedBuffers.size > MAX_CACHED_TERMINAL_BUFFERS) {
      const oldest = cachedBuffers.keys().next().value;
      if (oldest !== undefined) cachedBuffers.delete(oldest);
    }
  };
  const incrementalCursor = (buffer: TerminalBufferState) =>
    buffer.sessionGeneration !== null && buffer.lastSequence !== null
      ? {
          sessionGeneration: buffer.sessionGeneration,
          afterSequence: buffer.lastSequence,
        }
      : {};
  const subscribeTerminalBuffer = <Input, StreamError>(
    cacheKey: string,
    resumable: TerminalBufferState | undefined,
    buildInput: (latest: TerminalBufferState) => Input,
    subscribeAttempts: (
      makeInput: () => Effect.Effect<Input>,
    ) => Stream.Stream<
      readonly [attempt: unknown, event: TerminalAttachStreamEvent],
      StreamError,
      EnvironmentSupervisor.EnvironmentSupervisor
    >,
    options?: {
      readonly attachSignature?: string;
    },
  ) => {
    let latest = resumable ?? nextTerminalAttachSeedState();
    // Drop queued events from replaced attempts so a reconnect cannot apply them after sampling `latest`.
    let activeAttempt: unknown;
    const updates = subscribeAttempts(() =>
      Effect.sync(() => {
        const attempt = buildInput(latest);
        activeAttempt = attempt;
        return attempt;
      }),
    ).pipe(
      Stream.filterMap(([attempt, event]) => {
        if (attempt !== activeAttempt) return Result.failVoid;
        const next = applyTerminalAttachStreamEvent(latest, event);
        latest = next;
        writeCachedBuffer(cacheKey, next, options?.attachSignature);
        return Result.succeed(next);
      }),
    );
    // Do not emit a cached pre-detach buffer as authoritative before the server responds.
    return resumable === undefined
      ? Stream.concat(Stream.fromEffect(Effect.sync(() => latest)), updates)
      : updates;
  };
  return {
    observe: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:terminal:observe",
      idleTtlMs: 0,
      subscribe: (
        input: EnvironmentRpcInput<typeof WS_METHODS.terminalObserve>,
        environmentId: EnvironmentId,
      ) => {
        const cacheKey = terminalSessionKey({ environmentId, input });
        const cached = readCachedBuffer(cacheKey)?.buffer;
        const resumable =
          cached !== undefined && cached.version > 0 && cached.status !== "closed"
            ? cached
            : undefined;
        return subscribeTerminalBuffer(
          cacheKey,
          resumable,
          (latest) => ({
            ...input,
            maxHistoryBytes: DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
            ...incrementalCursor(latest),
          }),
          (makeInput) => subscribeDynamicWithInput(WS_METHODS.terminalObserve, makeInput),
        );
      },
    }),
    attach: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:terminal:attach",
      idleTtlMs: 0,
      subscribe: (
        input: EnvironmentRpcInput<typeof WS_METHODS.terminalAttach>,
        environmentId: EnvironmentId,
      ) => {
        const cacheKey = terminalSessionKey({ environmentId, input });
        const launchSignature = attachLaunchSignature(input);
        const cached = readCachedBuffer(cacheKey);
        const resumable =
          cached !== undefined && cached.buffer.version > 0 && cached.buffer.status !== "closed"
            ? cached.buffer
            : undefined;
        return subscribeTerminalBuffer(
          cacheKey,
          resumable,
          (latest) => ({
            ...input,
            ...incrementalCursor(latest),
            maxHistoryBytes: DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
          }),
          (makeInput) => subscribeDynamicWithInput(WS_METHODS.terminalAttach, makeInput),
          {
            attachSignature: launchSignature,
          },
        );
      },
    }),
    events: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:terminal:events",
      tag: WS_METHODS.subscribeTerminalEvents,
    }),
    metadata: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:terminal:metadata",
      subscribe: (_input: null) =>
        subscribe(WS_METHODS.subscribeTerminalMetadata, {}).pipe(
          Stream.scan((): ReadonlyArray<TerminalSummary> => [], applyTerminalMetadataStreamEvent),
        ),
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:terminal:open",
      tag: WS_METHODS.terminalOpen,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    write: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:terminal:write",
      tag: WS_METHODS.terminalWrite,
    }),
    resize: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:terminal:resize",
      tag: WS_METHODS.terminalResize,
      scheduler: resizeScheduler,
      concurrency: { mode: "latest", key: terminalSessionKey },
    }),
    clear: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:terminal:clear",
      tag: WS_METHODS.terminalClear,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    restart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:terminal:restart",
      tag: WS_METHODS.terminalRestart,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    close: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:terminal:close",
      tag: WS_METHODS.terminalClose,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
  };
}

export * from "./terminalSession.ts";
