import type { AperturePageAsk, AperturePageCall, ThreadId } from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const ANSWER_TIMEOUT = "15 seconds";
/** Threads whose sender is remembered. The oldest goes first; its next message brings it back. */
const MAX_SENDERS = 1_000;

export class AperturePageUnavailable extends Schema.TaggedError<AperturePageUnavailable>()(
  "AperturePageUnavailable",
  { message: Schema.String },
) {}

interface OpenPage {
  readonly asks: Queue.Queue<AperturePageAsk>;
  readonly waiting: Map<string, Deferred.Deferred<string, AperturePageUnavailable>>;
}

export const NO_PAGE = new AperturePageUnavailable({
  message:
    "No Aperture page is open for this thread. Only the page the user's last message was sent from can be seen or changed. It is closed, they wrote from somewhere else, or something other than the user has written to this thread since.",
});

const NO_ANSWER = new AperturePageUnavailable({
  message:
    "The Aperture page did not answer. It may be asleep in the background. Read it again before you assume the change was made.",
});

/**
 * Aperture pages that show this app and let an agent see and change what the reader has open. A
 * thread reaches one page: the one its reader last wrote from.
 */
export class AperturePages extends Context.Service<
  AperturePages,
  {
    /** Holds a page open and gives it what agents ask. A page that reconnects keeps its `pageId`. */
    readonly serve: (pageId: string) => Stream.Stream<AperturePageAsk>;
    readonly answer: (
      pageId: string,
      answer: { readonly id: string; readonly result: string },
    ) => Effect.Effect<void>;
    /** The reader wrote to a thread from this page, or from a client that shows none. */
    readonly wrote: (threadId: ThreadId, pageId: string | undefined) => Effect.Effect<void>;
    /** The page's answer, as the JSON text it sent. */
    readonly ask: (
      threadId: ThreadId,
      call: AperturePageCall,
    ) => Effect.Effect<string, AperturePageUnavailable>;
  }
>()("t3/aperture/AperturePages") {}

export const layer = Layer.sync(AperturePages, () => {
  const pages = new Map<string, OpenPage>();
  const senders = new Map<ThreadId, string>();

  const close = (pageId: string, page: OpenPage) =>
    Effect.suspend(() => {
      // A page that reconnected is already open again under the same id.
      if (pages.get(pageId) === page) pages.delete(pageId);
      return Effect.forEach(page.waiting.values(), (answer) => Deferred.fail(answer, NO_PAGE), {
        discard: true,
      });
    });

  return AperturePages.of({
    serve: (pageId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const page: OpenPage = {
            asks: yield* Queue.unbounded<AperturePageAsk>(),
            waiting: new Map(),
          };
          // Asks the page heard before it reconnected can no longer be answered.
          yield* Effect.forEach(
            pages.get(pageId)?.waiting.values() ?? [],
            (answer) => Deferred.fail(answer, NO_ANSWER),
            { discard: true },
          );
          yield* Effect.acquireRelease(
            Effect.sync(() => pages.set(pageId, page)),
            () => close(pageId, page),
          );
          return Stream.fromQueue(page.asks);
        }),
      ),
    answer: Effect.fn("AperturePages.answer")(function* (pageId, { id, result }) {
      const answer = pages.get(pageId)?.waiting.get(id);
      if (answer !== undefined) yield* Deferred.succeed(answer, result);
    }),
    // oxlint-disable-next-line effecttsgo/effect-fn-opportunity -- One map write per message needs no span.
    wrote: (threadId, pageId) =>
      Effect.sync(() => {
        senders.delete(threadId);
        if (pageId === undefined) return;
        senders.set(threadId, pageId);
        const [oldest] = senders.keys();
        if (senders.size > MAX_SENDERS && oldest !== undefined) senders.delete(oldest);
      }),
    ask: Effect.fn("AperturePages.ask")(function* (threadId, call) {
      const pageId = senders.get(threadId);
      const page = pageId === undefined ? undefined : pages.get(pageId);
      if (page === undefined) return yield* NO_PAGE;
      const id = yield* randomUuidV4;
      const answer = yield* Deferred.make<string, AperturePageUnavailable>();
      page.waiting.set(id, answer);
      yield* Queue.offer(page.asks, { id, call });
      return yield* Deferred.await(answer).pipe(
        Effect.timeoutOrElse({ duration: ANSWER_TIMEOUT, orElse: () => Effect.fail(NO_ANSWER) }),
        Effect.ensuring(Effect.sync(() => page.waiting.delete(id))),
      );
    }),
  });
});
