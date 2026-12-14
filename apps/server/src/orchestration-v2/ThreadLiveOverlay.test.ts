import { it as effectIt } from "@effect/vitest";
import {
  ThreadId,
  type OrchestrationV2ThreadLiveItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { assert, describe } from "vite-plus/test";

import * as ThreadLiveOverlay from "./ThreadLiveOverlay.ts";

describe("ThreadLiveOverlay", () => {
  effectIt("streams live items only while a viewer is registered", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-live-overlay-test");
      const overlay = yield* ThreadLiveOverlay.ThreadLiveOverlay;
      const received = yield* Queue.unbounded<OrchestrationV2ThreadLiveItem>();
      const streamFiber = yield* Effect.gen(function* () {
        yield* overlay.view(threadId);
        yield* Stream.runForEach(overlay.items(threadId), (item) => Queue.offer(received, item));
      }).pipe(Effect.forkScoped);

      const viewed = yield* overlay.viewed(threadId).pipe(
        Stream.filter((isViewed) => isViewed),
        Stream.runHead,
      );
      assert.equal(Option.getOrNull(viewed), true);

      const item: OrchestrationV2ThreadLiveItem = {
        kind: "live-mode",
        mode: "events",
        reason: "viewing",
      };
      yield* overlay.publish(threadId, item);
      assert.deepEqual(yield* Queue.take(received), item);
      yield* Fiber.interrupt(streamFiber);
    }).pipe(Effect.scoped, Effect.provide(ThreadLiveOverlay.layer)),
  );
});
