import {
  APERTURE_OBJECTS_MAX,
  WS_METHODS,
  type ApertureFetchInput,
  type ApertureFetchStreamEvent,
  type ApertureObjectCard,
  type ApertureObjectEntry,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  type EnvironmentRpcFailure,
  type EnvironmentRpcUnavailableError,
  request,
  runStreamGuarded,
} from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

const OBJECT_REFRESH_MS = 15_000;
const OBJECT_CACHE_MS = 5 * 60_000;

interface ApertureObjectState {
  /** Null until Aperture answers, and while it cannot. */
  readonly card: ApertureObjectCard | null;
  /**
   * Misses in a row still allowed before it is no longer asked for: none unless its last card was
   * live. A live object whose card drops out for a moment comes back; a deleted one goes quiet.
   */
  readonly retries: number;
}
const UNKNOWN_OBJECT: ApertureObjectState = { card: null, retries: 0 };
const LIVE_OBJECT_RETRIES = 3;

interface ApertureObjectTarget {
  readonly environmentId: EnvironmentId;
  readonly path: string;
}

class ApertureObjectRequest extends Request.Class<
  {
    readonly path: string;
    readonly session: RpcSession;
    readonly supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  },
  ApertureObjectEntry,
  EnvironmentRpcFailure<typeof WS_METHODS.apertureResolveObjects> | EnvironmentRpcUnavailableError
> {}

function createApertureObjectAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  isHidden: () => boolean,
) {
  const resolver = RequestResolver.makeWith<ApertureObjectRequest>({
    batchKey: (entry) => entry.request.session,
    delay: Effect.yieldNow,
    collectWhile: (entries) => entries.size < APERTURE_OBJECTS_MAX,
    runAll: Effect.fnUntraced(function* (entries) {
      const paths = [...new Set(entries.map((entry) => entry.request.path))];
      const { objects } = yield* request(WS_METHODS.apertureResolveObjects, { paths }).pipe(
        Effect.provideService(
          EnvironmentSupervisor.EnvironmentSupervisor,
          entries[0].request.supervisor,
        ),
      );
      const byPath = new Map(objects.map((object) => [object.path, object]));
      for (const entry of entries) {
        const { path } = entry.request;
        entry.completeUnsafe(Exit.succeed(byPath.get(path) ?? { path, status: "unavailable" }));
      }
    }),
  });

  const card = Atom.family(({ path }: ApertureObjectTarget) =>
    Atom.make(UNKNOWN_OBJECT).pipe(
      Atom.withEquality<ApertureObjectState>(Equal.equals),
      Atom.setIdleTTL(OBJECT_CACHE_MS),
      Atom.withLabel(`aperture-object:${path}`),
    ),
  );

  const query = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:aperture:object",
    staleTimeMs: OBJECT_CACHE_MS,
    idleTtlMs: OBJECT_CACHE_MS,
    execute: Effect.fnUntraced(function* ({ path }: { readonly path: string }) {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const session = yield* SubscriptionRef.get(supervisor.session);
      // The query runs again once a session is up.
      if (Option.isNone(session)) return yield* Effect.never;
      return yield* Effect.request(
        new ApertureObjectRequest({ path, session: session.value, supervisor }),
        resolver,
      );
    }),
    onAnswer: (
      {
        environmentId,
        input,
      }: { readonly environmentId: EnvironmentId; readonly input: { readonly path: string } },
      entry: ApertureObjectEntry,
      registry,
    ) =>
      Effect.sync(() =>
        registry.update(card({ environmentId, path: input.path }), ({ retries }) =>
          entry.status === "ok"
            ? { card: entry, retries: entry.live ? LIVE_OBJECT_RETRIES : 0 }
            : { card: null, retries: Math.max(0, retries - 1) },
        ),
      ),
  });

  // One clock per environment, so the live objects on screen refresh together in one request.
  const clock = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<number>((get) => {
      let ticks = 0;
      // oxlint-disable-next-line effecttsgo/global-timers -- Runs outside an Effect runtime.
      const handle = setInterval(() => {
        if (!isHidden()) get.setSelf(++ticks);
      }, OBJECT_REFRESH_MS);
      get.addFinalizer(() => clearInterval(handle));
      return ticks;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`aperture-object-clock:${environmentId}`)),
  );

  const watch = Atom.family(({ environmentId, path }: ApertureObjectTarget) => {
    const object = query({ environmentId, input: { path } });
    const isLive = Atom.map(card({ environmentId, path }), ({ retries }) => retries > 0);
    const refreshWhileLive = Atom.make((get) => {
      if (!get(isLive)) return;
      get.subscribe(clock(environmentId), () => {
        // A slow answer is waited for, not asked for again.
        if (!get.once(object).waiting) get.refresh(object);
      });
    }).pipe(Atom.setIdleTTL(0));
    return Atom.make((get) => {
      get.mount(object);
      get.mount(refreshWhileLive);
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`aperture-object-watch:${path}`));
  });

  return {
    /** What is known of an object. Reading it asks for nothing. */
    objectCard: card,
    /** Mounted while the object is on screen: asks for its card, and again while the card is live. */
    watchObject: watch,
  };
}

export function createApertureEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: { readonly isHidden?: () => boolean } = {},
) {
  return {
    ...createApertureObjectAtoms(runtime, options.isHidden ?? (() => false)),
    /** The projects a thread can be attached to. */
    projects: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:aperture:projects",
      tag: WS_METHODS.apertureListProjects,
    }),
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
