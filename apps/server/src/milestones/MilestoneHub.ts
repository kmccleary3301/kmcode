import {
  type MilestoneEvent,
  type MilestoneFilter,
  type MilestoneId,
  milestoneMatches,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

// Older events are available from the orchestration stores; this buffer is for recent news.
const KEPT = 1_000;
const IDS_KEPT = 4 * KEPT;
const SUBSCRIBER_BACKLOG = 256;
const RECENT_LIMIT = 200;

/** A milestone and the cursor that reads on after it. */
export interface PositionedMilestone {
  readonly event: MilestoneEvent;
  readonly cursor: string;
}

/** Where a cursor read starts. Null starts from now; a stale cursor starts at the oldest kept. */
export interface MilestoneReadOptions {
  readonly cursor: string | null;
  readonly maxAgeMs?: number | undefined;
  readonly filter?: MilestoneFilter | undefined;
}

/** What a follower reads after its start: a milestone, an examined position, or a gap. */
export type MilestoneFollowItem =
  | ({ readonly _tag: "Milestone" } & PositionedMilestone)
  | { readonly _tag: "Position"; readonly cursor: string }
  | { readonly _tag: "Gap"; readonly cursor: string };

export class MilestoneHub extends Context.Service<
  MilestoneHub,
  {
    /** A repeated id is the same transition and is not published twice. */
    readonly publish: (event: MilestoneEvent) => Effect.Effect<void>;
    readonly subscribe: (
      filter?: MilestoneFilter,
    ) => Effect.Effect<Stream.Stream<MilestoneEvent>, never, Scope.Scope>;
    /** Kept milestones, oldest first when paging from an id, newest otherwise. */
    readonly recent: (options?: {
      readonly sinceId?: MilestoneId | undefined;
      readonly limit?: number | undefined;
      readonly filter?: MilestoneFilter | undefined;
    }) => Effect.Effect<{
      readonly events: ReadonlyArray<MilestoneEvent>;
      readonly truncated: boolean;
    }>;
    /** Matching milestones after a cursor, at most `limit`. */
    readonly read: (options: MilestoneReadOptions & { readonly limit: number }) => Effect.Effect<{
      readonly events: ReadonlyArray<PositionedMilestone>;
      readonly cursor: string;
      readonly truncated: boolean;
      readonly hasMore: boolean;
    }>;
    /** Replay the matching milestones, then continue from the live subscription without a gap. */
    readonly follow: (options: MilestoneReadOptions) => Effect.Effect<
      {
        readonly cursor: string;
        readonly truncated: boolean;
        readonly items: Stream.Stream<MilestoneFollowItem>;
      },
      never,
      Scope.Scope
    >;
  }
>()("t3/milestones/MilestoneHub") {}

interface Kept {
  readonly event: MilestoneEvent;
  readonly seq: number;
}

const make = Effect.gen(function* () {
  const pubsub = yield* PubSub.sliding<Kept>(SUBSCRIBER_BACKLOG);
  const kept: Array<Kept> = [];
  const seen = new Set<MilestoneId>();
  let seq = 0;
  // Sequence numbers restart with the server; the epoch distinguishes old cursors.
  const epoch = (yield* Clock.currentTimeMillis).toString(36);
  const cursorAt = (at: number) => `${epoch}.${at}`;
  const seqOf = (cursor: string) => {
    const [cursorEpoch, at] = cursor.split(".");
    const value = Number(at);
    return cursorEpoch === epoch && Number.isSafeInteger(value) && value >= 0 && value <= seq
      ? value
      : undefined;
  };

  const remember = (event: MilestoneEvent) => {
    if (seen.has(event.id)) return undefined;
    seen.add(event.id);
    if (seen.size > IDS_KEPT) {
      const oldest = seen.values().next();
      if (!oldest.done) seen.delete(oldest.value);
    }
    const entry = { event, seq: ++seq };
    kept.push(entry);
    if (kept.length > KEPT) kept.shift();
    return entry;
  };

  const after = (options: MilestoneReadOptions, now: number) => {
    if (options.cursor === null) return { entries: [] as ReadonlyArray<Kept>, truncated: false };
    const from = seqOf(options.cursor);
    const oldest = kept[0]?.seq ?? seq + 1;
    let entries = from === undefined ? kept : kept.filter((entry) => entry.seq > from);
    let truncated = from === undefined || from < oldest - 1;
    if (options.maxAgeMs !== undefined) {
      const floor = now - options.maxAgeMs;
      const young = entries.filter((entry) => Date.parse(entry.event.occurredAt) >= floor);
      truncated ||= young.length < entries.length;
      entries = young;
    }
    return { entries, truncated };
  };

  const positioned = (entry: Kept): PositionedMilestone => ({
    event: entry.event,
    cursor: cursorAt(entry.seq),
  });

  const subscribe = Effect.fn("MilestoneHub.subscribe")(function* (filter?: MilestoneFilter) {
    const subscription = yield* PubSub.subscribe(pubsub);
    return Stream.fromSubscription(subscription).pipe(
      Stream.map((entry) => entry.event),
      Stream.filter((event) => milestoneMatches(event, filter)),
    );
  });

  const recent: MilestoneHub["Service"]["recent"] = Effect.fn("MilestoneHub.recent")(function* (
    options = {},
  ) {
    const limit = Math.max(1, Math.min(options.limit ?? RECENT_LIMIT, KEPT));
    const at =
      options.sinceId === undefined
        ? -1
        : kept.findIndex((entry) => entry.event.id === options.sinceId);
    const gap = options.sinceId !== undefined && at === -1;
    const matching = kept
      .slice(at + 1)
      .map((entry) => entry.event)
      .filter((event) => milestoneMatches(event, options.filter));
    const events =
      options.sinceId !== undefined && !gap ? matching.slice(0, limit) : matching.slice(-limit);
    return { events, truncated: gap || events.length < matching.length };
  });

  const read: MilestoneHub["Service"]["read"] = Effect.fn("MilestoneHub.read")(function* (options) {
    const from = after(options, yield* Clock.currentTimeMillis);
    const matching = from.entries.filter((entry) => milestoneMatches(entry.event, options.filter));
    const events = matching.slice(0, Math.max(1, options.limit));
    const hasMore = events.length < matching.length;
    const lastEvent = events.at(-1);
    return {
      events: events.map(positioned),
      cursor: hasMore && lastEvent !== undefined ? cursorAt(lastEvent.seq) : cursorAt(seq),
      truncated: from.truncated,
      hasMore,
    };
  });

  return MilestoneHub.of({
    publish: Effect.fn("MilestoneHub.publish")(function* (event) {
      const entry = remember(event);
      if (entry === undefined) return;
      yield* PubSub.publish(pubsub, entry);
    }),
    subscribe,
    recent,
    read,
    follow: Effect.fn("MilestoneHub.follow")(function* (options) {
      // Subscribe first so an event published during catch-up is either replayed or live, not lost.
      const live = Stream.fromSubscription(yield* PubSub.subscribe(pubsub));
      const caught = yield* read({ ...options, limit: KEPT });
      const first = caught.events[0];
      let last = seqOf(caught.cursor) ?? seq;
      const liveItems = live.pipe(
        Stream.flatMap((entry) => {
          if (entry.seq <= last) return Stream.empty;
          const gap = entry.seq > last + 1;
          last = entry.seq;
          const item: MilestoneFollowItem = milestoneMatches(entry.event, options.filter)
            ? { _tag: "Milestone", ...positioned(entry) }
            : { _tag: "Position", cursor: cursorAt(entry.seq) };
          return Stream.fromIterable(
            gap ? [{ _tag: "Gap" as const, cursor: cursorAt(entry.seq - 1) }, item] : [item],
          );
        }),
      );
      const firstSequence = first === undefined ? undefined : seqOf(first.cursor);
      const replay = caught.events.map((event): MilestoneFollowItem => ({
        _tag: "Milestone",
        ...event,
      }));
      const lastReplay = caught.events.at(-1);
      if (first !== undefined && lastReplay !== undefined && lastReplay.cursor !== caught.cursor) {
        replay.push({ _tag: "Position", cursor: caught.cursor });
      }
      return {
        cursor:
          firstSequence === undefined ? caught.cursor : cursorAt(Math.max(0, firstSequence - 1)),
        truncated: caught.truncated,
        items: Stream.fromIterable<MilestoneFollowItem>(replay).pipe(Stream.concat(liveItems)),
      };
    }),
  });
});

export const layer = Layer.effect(MilestoneHub, make);
