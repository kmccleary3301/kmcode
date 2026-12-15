import type { OrchestrationV2ThreadLiveItem, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SynchronizedRef from "effect/SynchronizedRef";

const VIEWER_LINGER = Duration.seconds(15);
const LIVE_ITEM_BUFFER = 64;

interface ThreadState {
  readonly items: PubSub.PubSub<OrchestrationV2ThreadLiveItem>;
  readonly viewed: SubscriptionRef.SubscriptionRef<boolean>;
  readonly viewerCount: number;
  readonly observerCount: number;
  readonly isViewed: boolean;
  readonly lingerGeneration: number;
  readonly lingerFiber: Fiber.Fiber<void, never> | null;
}

type ThreadStates = Map<ThreadId, ThreadState>;
type StateUpdate<A> = readonly [A, ThreadStates];

export class ThreadLiveOverlay extends Context.Service<
  ThreadLiveOverlay,
  {
    readonly view: (threadId: ThreadId) => Effect.Effect<void, never, Scope.Scope>;
    readonly items: (threadId: ThreadId) => Stream.Stream<OrchestrationV2ThreadLiveItem>;
    readonly publish: (
      threadId: ThreadId,
      item: OrchestrationV2ThreadLiveItem,
    ) => Effect.Effect<void>;
    readonly viewed: (threadId: ThreadId) => Stream.Stream<boolean>;
  }
>()("t3/orchestration-v2/ThreadLiveOverlay") {}

export const layer: Layer.Layer<ThreadLiveOverlay> = Layer.effect(
  ThreadLiveOverlay,
  Effect.gen(function* () {
    const serviceScope = yield* Effect.scope;
    const states = yield* SynchronizedRef.make<ThreadStates>(new Map());

    const makeThreadState = Effect.gen(function* () {
      const items = yield* PubSub.sliding<OrchestrationV2ThreadLiveItem>(LIVE_ITEM_BUFFER);
      const viewed = yield* SubscriptionRef.make(false);
      const state: ThreadState = {
        items,
        viewed,
        viewerCount: 0,
        observerCount: 0,
        isViewed: false,
        lingerGeneration: 0,
        lingerFiber: null,
      };
      return state;
    });

    const shutdownState = (state: ThreadState) =>
      Effect.all([PubSub.shutdown(state.items), PubSub.shutdown(state.viewed.pubsub)], {
        discard: true,
      });

    const canRemoveState = (state: ThreadState) =>
      state.viewerCount === 0 && state.observerCount === 0 && state.lingerFiber === null;

    const acquireWatcher = (threadId: ThreadId) =>
      SynchronizedRef.modifyEffect(states, (current) => {
        const existing = current.get(threadId);
        const ensureState = existing === undefined ? makeThreadState : Effect.succeed(existing);
        return ensureState.pipe(
          Effect.map((state) => {
            const watchedState = { ...state, observerCount: state.observerCount + 1 };
            const next = new Map(current);
            next.set(threadId, watchedState);
            const update: StateUpdate<ThreadState> = [watchedState, next];
            return update;
          }),
        );
      });

    const releaseWatcher = (threadId: ThreadId) =>
      SynchronizedRef.modifyEffect(states, (current) => {
        const state = current.get(threadId);
        if (state === undefined || state.observerCount === 0) {
          const unchanged: StateUpdate<void> = [undefined, current];
          return Effect.succeed(unchanged);
        }
        const nextState = { ...state, observerCount: state.observerCount - 1 };
        const next = new Map(current);
        if (canRemoveState(nextState)) {
          next.delete(threadId);
          const update: StateUpdate<void> = [undefined, next];
          return shutdownState(state).pipe(Effect.as(update));
        }
        next.set(threadId, nextState);
        const update: StateUpdate<void> = [undefined, next];
        return Effect.succeed(update);
      });

    const expireLinger = (threadId: ThreadId, generation: number) =>
      Effect.sleep(VIEWER_LINGER).pipe(
        Effect.andThen(
          SynchronizedRef.modifyEffect(states, (current) => {
            const state = current.get(threadId);
            if (
              state === undefined ||
              state.viewerCount > 0 ||
              state.lingerGeneration !== generation ||
              !state.isViewed
            ) {
              const unchanged: StateUpdate<void> = [undefined, current];
              return Effect.succeed(unchanged);
            }
            if (state.observerCount === 0) {
              const next = new Map(current);
              next.delete(threadId);
              const update: StateUpdate<void> = [undefined, next];
              return shutdownState(state).pipe(Effect.as(update));
            }
            return SubscriptionRef.set(state.viewed, false).pipe(
              Effect.map(() => {
                const next = new Map(current);
                next.set(threadId, { ...state, isViewed: false, lingerFiber: null });
                const update: StateUpdate<void> = [undefined, next];
                return update;
              }),
            );
          }),
        ),
      );

    const cancelLinger = (fiber: Fiber.Fiber<void, never> | null) =>
      fiber === null
        ? Effect.void
        : Fiber.interrupt(fiber).pipe(Effect.forkIn(serviceScope), Effect.asVoid);

    const registerViewer = (threadId: ThreadId) =>
      SynchronizedRef.modifyEffect(states, (current) => {
        const existing = current.get(threadId);
        const ensureState = existing === undefined ? makeThreadState : Effect.succeed(existing);
        return Effect.gen(function* () {
          const state = yield* ensureState;
          yield* cancelLinger(state.lingerFiber);
          if (!state.isViewed) yield* SubscriptionRef.set(state.viewed, true);
          const next = new Map(current);
          const nextState: ThreadState = {
            ...state,
            viewerCount: state.viewerCount + 1,
            isViewed: true,
            lingerGeneration: state.lingerGeneration + 1,
            lingerFiber: null,
          };
          next.set(threadId, nextState);
          const update: StateUpdate<void> = [undefined, next];
          return update;
        });
      });

    const releaseViewer = (threadId: ThreadId) =>
      SynchronizedRef.modifyEffect(states, (current) => {
        const state = current.get(threadId);
        if (state === undefined || state.viewerCount === 0) {
          const unchanged: StateUpdate<void> = [undefined, current];
          return Effect.succeed(unchanged);
        }
        if (state.viewerCount > 1) {
          const next = new Map(current);
          next.set(threadId, { ...state, viewerCount: state.viewerCount - 1 });
          const update: StateUpdate<void> = [undefined, next];
          return Effect.succeed(update);
        }
        const generation = state.lingerGeneration + 1;
        return Effect.gen(function* () {
          yield* cancelLinger(state.lingerFiber);
          const lingerFiber = yield* Effect.forkIn(
            expireLinger(threadId, generation),
            serviceScope,
          );
          const next = new Map(current);
          next.set(threadId, {
            ...state,
            viewerCount: 0,
            lingerGeneration: generation,
            lingerFiber,
          });
          const update: StateUpdate<void> = [undefined, next];
          return update;
        });
      });

    yield* Effect.addFinalizer(() =>
      SynchronizedRef.get(states).pipe(
        Effect.flatMap((current) =>
          Effect.forEach(
            current.values(),
            (state) =>
              Effect.gen(function* () {
                yield* cancelLinger(state.lingerFiber);
                yield* PubSub.shutdown(state.items);
                yield* PubSub.shutdown(state.viewed.pubsub);
              }),
            { discard: true },
          ),
        ),
      ),
    );

    return ThreadLiveOverlay.of({
      view: Effect.fn("ThreadLiveOverlay.view")(function* (threadId) {
        yield* registerViewer(threadId);
        yield* Effect.addFinalizer(() => releaseViewer(threadId));
      }),
      items: (threadId) =>
        Stream.unwrap(
          acquireWatcher(threadId).pipe(
            Effect.map((state) =>
              Stream.fromPubSub(state.items).pipe(Stream.ensuring(releaseWatcher(threadId))),
            ),
          ),
        ),
      publish: Effect.fn("ThreadLiveOverlay.publish")((threadId, item) =>
        SynchronizedRef.get(states).pipe(
          Effect.flatMap((current) => {
            const state = current.get(threadId);
            return state === undefined || state.viewerCount === 0
              ? Effect.void
              : PubSub.publish(state.items, item).pipe(Effect.asVoid);
          }),
        ),
      ),
      viewed: (threadId) =>
        Stream.unwrap(
          acquireWatcher(threadId).pipe(
            Effect.map((state) =>
              Stream.unwrap(
                Effect.gen(function* () {
                  const subscription = yield* PubSub.subscribe(state.viewed.pubsub);
                  const initial = yield* SubscriptionRef.get(state.viewed);
                  return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
                }),
              ).pipe(Stream.scoped, Stream.ensuring(releaseWatcher(threadId))),
            ),
          ),
        ),
    });
  }),
);
