import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as AperturePages from "./AperturePages.ts";

const THREAD = ThreadId.make("thread-1");
const READ = { type: "read" } as const;

/** Opens a page that answers every ask with its own name. */
const openPage = Effect.fn(function* (pageId: string, scope: Scope.Scope, answers = true) {
  const pages = yield* AperturePages.AperturePages;
  yield* pages.serve(pageId).pipe(
    Stream.runForEach((ask) =>
      answers ? pages.answer(pageId, { id: ask.id, result: pageId }) : Effect.void,
    ),
    Effect.forkIn(scope),
  );
  yield* Effect.yieldNow;
});

const refused = (pages: AperturePages.AperturePages["Service"]) =>
  pages
    .ask(THREAD, READ)
    .pipe(Effect.match({ onFailure: (error) => error.message, onSuccess: () => "answered" }));

describe("AperturePages", () => {
  it.effect("asks only the page the reader last wrote from", () =>
    Effect.gen(function* () {
      const pages = yield* AperturePages.AperturePages;
      const scope = yield* Effect.scope;
      yield* openPage("laptop-page", scope);
      yield* openPage("desktop-page", scope);
      expect(yield* refused(pages)).toContain("No Aperture page is open");

      yield* pages.wrote(THREAD, "laptop-page");
      expect(yield* pages.ask(THREAD, READ)).toBe("laptop-page");
      yield* pages.wrote(THREAD, "desktop-page");
      expect(yield* pages.ask(THREAD, READ)).toBe("desktop-page");

      // The phone app shows no page, so nothing on either screen may move.
      yield* pages.wrote(THREAD, undefined);
      expect(yield* refused(pages)).toContain("No Aperture page is open");
    }).pipe(Effect.provide(AperturePages.layer)),
  );

  it.effect(
    "ends a waiting ask when the page closes and finds the page again after it reconnects",
    () =>
      Effect.gen(function* () {
        const pages = yield* AperturePages.AperturePages;
        const first = yield* Scope.make();
        yield* openPage("laptop-page", first, false);
        yield* pages.wrote(THREAD, "laptop-page");
        const waiting = yield* refused(pages).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Scope.close(first, Exit.void);
        expect(yield* Fiber.join(waiting)).toContain("No Aperture page is open");

        yield* openPage("laptop-page", yield* Effect.scope);
        expect(yield* pages.ask(THREAD, READ)).toBe("laptop-page");
      }).pipe(Effect.provide(AperturePages.layer)),
  );

  it.effect("ends an ask the page heard before it reconnected", () =>
    Effect.gen(function* () {
      const pages = yield* AperturePages.AperturePages;
      const scope = yield* Effect.scope;
      yield* openPage("laptop-page", scope, false);
      yield* pages.wrote(THREAD, "laptop-page");
      const waiting = yield* refused(pages).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* openPage("laptop-page", scope);
      expect(yield* Fiber.join(waiting)).toContain("did not answer");
      expect(yield* pages.ask(THREAD, READ)).toBe("laptop-page");
    }).pipe(Effect.provide(AperturePages.layer)),
  );

  it.effect("says so when a page never answers", () =>
    Effect.gen(function* () {
      const pages = yield* AperturePages.AperturePages;
      yield* openPage("laptop-page", yield* Effect.scope, false);
      yield* pages.wrote(THREAD, "laptop-page");
      const waiting = yield* refused(pages).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("16 seconds");
      expect(yield* Fiber.join(waiting)).toContain("did not answer");
    }).pipe(Effect.provide(AperturePages.layer)),
  );
});
