import { assert, describe, it } from "@effect/vitest";
import { ThreadId, type OrchestrationV2ThreadLiveItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ThreadLiveOverlay from "./ThreadLiveOverlay.ts";

describe("ThreadLiveOverlay", () => {
  it.effect("streams live items only while a viewer is registered", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-live-overlay-test");
      const overlay = yield* ThreadLiveOverlay.ThreadLiveOverlay;
      const item: OrchestrationV2ThreadLiveItem = {
        kind: "live-mode",
        mode: "events",
        reason: "viewing",
      };

      // Without a viewer, publishing is a no-op and no thread state exists to receive it.
      yield* overlay.publish(threadId, item);

      yield* overlay.view(threadId);
      const viewed = yield* overlay.viewed(threadId).pipe(
        Stream.filter((isViewed) => isViewed),
        Stream.runHead,
      );
      assert.equal(Option.getOrNull(viewed), true);

      // Live items are best effort: a subscriber only sees items published after it subscribes,
      // so keep publishing until the forked consumer has subscribed and received one.
      const consumer = yield* Stream.runHead(overlay.items(threadId)).pipe(Effect.forkScoped);
      const publisher = yield* overlay
        .publish(threadId, item)
        .pipe(Effect.andThen(Effect.yieldNow), Effect.forever, Effect.forkScoped);
      const received = yield* Fiber.join(consumer);
      yield* Fiber.interrupt(publisher);
      assert.deepEqual(Option.getOrNull(received), item);
    }).pipe(Effect.scoped, Effect.provide(ThreadLiveOverlay.layer)),
  );
});
