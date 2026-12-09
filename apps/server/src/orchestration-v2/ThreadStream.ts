import {
  OrchestrationV2ConversationMessage,
  OrchestrationV2PlanArtifact,
  OrchestrationV2TurnItem,
  type MessageId,
  type OrchestrationV2ThreadActivitySummary,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ThreadTextDelta,
  type PlanId,
  type TurnItemId,
} from "@t3tools/contracts";
import type * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { buildBoundedThreadProjection } from "./threadHistoryPaging.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";

/** Maximum number of reducer applications allowed during a thread resume. */
export const THREAD_RESUME_MAX_REPLAY_EVENTS = 128;

/** Maximum encoded event JSON allowed during a thread resume. */
export const THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES = 1_048_576;

/**
 * Maximum aggregate persisted payload JSON decoded for one thread resume.
 * Keep the original preflight budget: decoded objects and temporary strings
 * cost more than their stored JSON, even if wire projection shrinks them later.
 */
export const THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES = 1_048_576;

/** Resource-safety check applied before persisted replay payloads are decoded. */
export function isThreadReplayRawPayloadSafe(rawPayloadBytes: number): boolean {
  return rawPayloadBytes <= THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES;
}

/** Encoded payload cost after events have been projected for the wire. */
export function threadReplayEncodedBytes(items: ReadonlyArray<unknown>): number {
  let total = 0;
  for (const item of items) {
    const encoded = JSON.stringify(item);
    total += Buffer.byteLength(encoded ?? "", "utf8");
  }
  return total;
}

type ThreadSnapshotStreamItem = Extract<
  OrchestrationV2ThreadStreamItem,
  { readonly kind: "snapshot" }
>;

/** Build the same bounded, wire-projected snapshot for every socket fallback path. */
export function buildBoundedThreadStreamSnapshot(input: {
  readonly snapshotSequence: number;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly hasOlderTimelineRows?: boolean | undefined;
  readonly activityMode?: "summary-v1" | undefined;
  readonly activitySummaries?: ReadonlyArray<OrchestrationV2ThreadActivitySummary> | undefined;
  readonly compactItemBodies?: boolean | undefined;
}): ThreadSnapshotStreamItem {
  const summaryMode = input.activityMode === "summary-v1" && input.activitySummaries !== undefined;
  const bounded = buildBoundedThreadProjection({
    snapshotSequence: input.snapshotSequence,
    projection: projectThreadProjectionForWire(input.projection, {
      compactItemBodies: input.compactItemBodies === true,
    }),
    hasOlderTimelineRows: input.hasOlderTimelineRows,
    ...(summaryMode ? { activitySummaries: input.activitySummaries } : {}),
  });
  return {
    kind: "snapshot",
    snapshotSequence: input.snapshotSequence,
    projection: bounded.projection,
    historyCursor: bounded.historyCursor,
    hasMoreHistory: bounded.hasMoreHistory,
    latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
    payloadBudgetExceeded: bounded.payloadBudgetExceeded,
    ...(summaryMode
      ? {
          activityMode: "summary-v1" as const,
          activitySummaries: bounded.activitySummaries ?? input.activitySummaries,
        }
      : {}),
  };
}

export type ThreadResumePlan =
  | {
      readonly mode: "replay";
      readonly afterSequence: number;
      readonly throughSequence: number;
    }
  | { readonly mode: "snapshot" };

/**
 * Decide whether a thread subscription should replay the event gap after the
 * client's cursor or send a fresh snapshot instead.
 *
 * A client cursor above the high water mark is stale or invalid. Event count
 * limits reducer churn while encoded bytes limit a small number of large
 * updates. Either excess is cheaper to replace with one current snapshot.
 */
export function decideThreadResume(input: {
  readonly afterSequence: number;
  readonly highWater: number;
  readonly replayEventCount: number;
  readonly replayEncodedBytes: number;
}): ThreadResumePlan {
  if (
    input.afterSequence > input.highWater ||
    input.replayEventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    input.replayEncodedBytes > THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES
  ) {
    return { mode: "snapshot" };
  }
  return {
    mode: "replay",
    afterSequence: input.afterSequence,
    throughSequence: input.highWater,
  };
}

const LIVE_TEXT_DELTA_MEMORY = 32;

const sameConversationMessage = Schema.toEquivalence(OrchestrationV2ConversationMessage);
const sameTurnItem = Schema.toEquivalence(OrchestrationV2TurnItem);
const samePlanArtifact = Schema.toEquivalence(OrchestrationV2PlanArtifact);

type StreamableTextTurnItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "assistant_message" | "reasoning" | "proposed_plan" }
>;
type StreamableProposedPlan = Extract<
  OrchestrationV2PlanArtifact,
  { readonly kind: "proposed_plan" }
>;
type ThreadEventStreamItem = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>;

function rememberBounded<K, V>(memory: Map<K, V>, key: K, value: V): void {
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > LIVE_TEXT_DELTA_MEMORY) {
    const oldest = memory.keys().next();
    if (!oldest.done) {
      memory.delete(oldest.value);
    }
  }
}

function sameInstant(left: DateTime.Utc, right: DateTime.Utc): boolean {
  return DateTime.toEpochMillis(left) === DateTime.toEpochMillis(right);
}

function sameNullableInstant(left: DateTime.Utc | null, right: DateTime.Utc | null): boolean {
  return left === right || (left !== null && right !== null && sameInstant(left, right));
}

function isStreamableTextTurnItem(item: OrchestrationV2TurnItem): item is StreamableTextTurnItem {
  return (
    item.type === "assistant_message" || item.type === "reasoning" || item.type === "proposed_plan"
  );
}

function isStreamableProposedPlan(
  plan: OrchestrationV2PlanArtifact,
): plan is StreamableProposedPlan {
  return plan.kind === "proposed_plan" && (plan.status === "draft" || plan.status === "active");
}

function turnItemText(item: StreamableTextTurnItem): string {
  return item.type === "proposed_plan" ? item.markdown : item.text;
}

function sameTurnItemExceptStreamingFields(
  previous: StreamableTextTurnItem,
  next: StreamableTextTurnItem,
): boolean {
  if (previous.type !== next.type || Object.keys(previous).length !== Object.keys(next).length) {
    return false;
  }
  if (previous.type === "proposed_plan" && next.type === "proposed_plan") {
    return sameTurnItem(
      {
        ...previous,
        markdown: "",
        updatedAt: previous.updatedAt,
        streaming: next.streaming,
        status: next.status,
        completedAt: next.completedAt,
      },
      { ...next, markdown: "", updatedAt: previous.updatedAt },
    );
  }
  if (previous.type === "assistant_message" && next.type === "assistant_message") {
    return sameTurnItem(
      {
        ...previous,
        text: "",
        updatedAt: previous.updatedAt,
        streaming: next.streaming,
        status: next.status,
        completedAt: next.completedAt,
      },
      { ...next, text: "", updatedAt: previous.updatedAt },
    );
  }
  if (previous.type === "reasoning" && next.type === "reasoning") {
    return sameTurnItem(
      {
        ...previous,
        text: "",
        updatedAt: previous.updatedAt,
        streaming: next.streaming,
        status: next.status,
        completedAt: next.completedAt,
      },
      { ...next, text: "", updatedAt: previous.updatedAt },
    );
  }
  return false;
}

function matchMessageDelta(
  previous: OrchestrationV2ConversationMessage | undefined,
  item: ThreadEventStreamItem & {
    readonly event: Extract<ThreadEventStreamItem["event"], { readonly type: "message.updated" }>;
  },
) {
  const next = item.event.payload;
  if (
    previous === undefined ||
    !previous.streaming ||
    previous.id !== next.id ||
    previous.role !== next.role ||
    next.text.length < previous.text.length ||
    !next.text.startsWith(previous.text) ||
    Object.keys(previous).length !== Object.keys(next).length ||
    !sameConversationMessage(
      { ...previous, text: "", updatedAt: previous.updatedAt, streaming: next.streaming },
      { ...next, text: "", updatedAt: previous.updatedAt },
    )
  ) {
    return null;
  }
  return {
    offset: previous.text.length,
    chunk: next.text.slice(previous.text.length),
    done: !next.streaming,
    occurredAt: item.event.occurredAt,
    updatedAt: next.updatedAt,
    next,
  } as const;
}

function matchTurnItemDelta(
  previous: StreamableTextTurnItem | undefined,
  item: ThreadEventStreamItem & {
    readonly event: Extract<ThreadEventStreamItem["event"], { readonly type: "turn-item.updated" }>;
  },
) {
  const next = item.event.payload;
  if (
    previous === undefined ||
    !isStreamableTextTurnItem(next) ||
    previous.type !== next.type ||
    !previous.streaming ||
    previous.status !== "running"
  ) {
    return null;
  }
  let done = false;
  if (next.streaming) {
    if (next.status !== "running" || !sameNullableInstant(next.completedAt, previous.completedAt)) {
      return null;
    }
  } else {
    if (
      next.status !== "completed" ||
      next.completedAt === null ||
      !sameInstant(next.completedAt, next.updatedAt)
    ) {
      return null;
    }
    done = true;
  }
  const previousText = turnItemText(previous);
  const nextText = turnItemText(next);
  if (
    nextText.length < previousText.length ||
    !nextText.startsWith(previousText) ||
    !sameTurnItemExceptStreamingFields(previous, next)
  ) {
    return null;
  }
  return {
    offset: previousText.length,
    chunk: nextText.slice(previousText.length),
    done,
    occurredAt: item.event.occurredAt,
    updatedAt: next.updatedAt,
    next,
  } as const;
}

function matchPlanDelta(
  previous: StreamableProposedPlan | undefined,
  item: ThreadEventStreamItem & {
    readonly event: Extract<ThreadEventStreamItem["event"], { readonly type: "plan.updated" }>;
  },
) {
  const next = item.event.payload;
  if (
    previous === undefined ||
    !isStreamableProposedPlan(next) ||
    previous.status !== next.status ||
    next.markdown.length < previous.markdown.length ||
    !next.markdown.startsWith(previous.markdown) ||
    Object.keys(previous).length !== Object.keys(next).length ||
    !samePlanArtifact({ ...previous, markdown: "" }, { ...next, markdown: "" })
  ) {
    return null;
  }
  return {
    offset: previous.markdown.length,
    chunk: next.markdown.slice(previous.markdown.length),
    occurredAt: item.event.occurredAt,
    next,
  } as const;
}

function makeLiveTextDeltaBatchEncoder(): (
  items: Arr.NonEmptyReadonlyArray<OrchestrationV2ThreadStreamItem>,
) => Arr.NonEmptyReadonlyArray<OrchestrationV2ThreadStreamItem> {
  const messages = new Map<MessageId, OrchestrationV2ConversationMessage>();
  const turnItems = new Map<TurnItemId, StreamableTextTurnItem>();
  const plans = new Map<PlanId, StreamableProposedPlan>();

  const clear = () => {
    messages.clear();
    turnItems.clear();
    plans.clear();
  };

  const recordMessage = (message: OrchestrationV2ConversationMessage) => {
    if (message.streaming) rememberBounded(messages, message.id, message);
    else messages.delete(message.id);
  };

  const recordTurnItem = (turnItem: OrchestrationV2TurnItem) => {
    if (isStreamableTextTurnItem(turnItem) && turnItem.streaming && turnItem.status === "running") {
      rememberBounded(turnItems, turnItem.id, turnItem);
      return;
    }
    turnItems.delete(turnItem.id);
  };

  const recordPlan = (plan: OrchestrationV2PlanArtifact) => {
    if (isStreamableProposedPlan(plan)) rememberBounded(plans, plan.id, plan);
    else plans.delete(plan.id);
  };

  const seedFromSnapshot = (snapshot: ThreadSnapshotStreamItem) => {
    clear();
    for (const message of snapshot.projection.messages) {
      if (message.streaming) rememberBounded(messages, message.id, message);
    }
    for (const plan of snapshot.projection.plans) {
      if (isStreamableProposedPlan(plan)) rememberBounded(plans, plan.id, plan);
    }
    for (const turnItem of snapshot.projection.turnItems) {
      if (
        isStreamableTextTurnItem(turnItem) &&
        turnItem.streaming &&
        turnItem.status === "running"
      ) {
        rememberBounded(turnItems, turnItem.id, turnItem);
      }
    }
  };

  return (items) => {
    const out: Array<OrchestrationV2ThreadStreamItem> = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      if (item.kind === "snapshot") {
        seedFromSnapshot(item);
        out.push(item);
        continue;
      }
      if (item.kind !== "event") {
        out.push(item);
        continue;
      }
      const { event } = item;
      if (event.type === "thread.deleted") {
        clear();
        out.push(item);
        continue;
      }
      if (event.type === "message.updated") {
        const matched = matchMessageDelta(messages.get(event.payload.id), { ...item, event });
        if (matched === null) {
          recordMessage(event.payload);
          out.push(item);
          continue;
        }
        const nextItem = items[index + 1];
        if (
          nextItem !== undefined &&
          nextItem.kind === "event" &&
          nextItem.event.type === "turn-item.updated" &&
          nextItem.event.threadId === event.threadId &&
          nextItem.sequence >= item.sequence &&
          nextItem.event.payload.type === "assistant_message" &&
          nextItem.event.payload.messageId === event.payload.id
        ) {
          const mirror = matchTurnItemDelta(turnItems.get(nextItem.event.payload.id), {
            ...nextItem,
            event: nextItem.event,
          });
          if (
            mirror !== null &&
            mirror.offset === matched.offset &&
            mirror.chunk === matched.chunk &&
            mirror.done === matched.done
          ) {
            recordMessage(matched.next);
            recordTurnItem(mirror.next);
            const occurredAt = mirror.occurredAt;
            const delta: OrchestrationV2ThreadTextDelta = {
              kind: "text-delta",
              sequence: nextItem.sequence,
              target: "message",
              id: matched.next.id,
              mirrorItemId: mirror.next.id,
              offset: matched.offset,
              chunk: matched.chunk,
              occurredAt,
              ...(sameInstant(matched.updatedAt, occurredAt)
                ? {}
                : { updatedAt: matched.updatedAt }),
              ...(sameInstant(mirror.updatedAt, matched.updatedAt)
                ? {}
                : { mirrorUpdatedAt: mirror.updatedAt }),
              ...(matched.done ? { done: true as const } : {}),
            };
            out.push(delta);
            index += 1;
            continue;
          }
        }
        recordMessage(matched.next);
        const delta: OrchestrationV2ThreadTextDelta = {
          kind: "text-delta",
          sequence: item.sequence,
          target: "message",
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
          ...(sameInstant(matched.updatedAt, matched.occurredAt)
            ? {}
            : { updatedAt: matched.updatedAt }),
          ...(matched.done ? { done: true as const } : {}),
        };
        out.push(delta);
        continue;
      }
      if (event.type === "plan.updated") {
        const matched = matchPlanDelta(plans.get(event.payload.id), { ...item, event });
        if (matched === null) {
          recordPlan(event.payload);
          out.push(item);
          continue;
        }
        const nextItem = items[index + 1];
        if (
          nextItem !== undefined &&
          nextItem.kind === "event" &&
          nextItem.event.type === "turn-item.updated" &&
          nextItem.event.threadId === event.threadId &&
          nextItem.sequence >= item.sequence &&
          nextItem.event.payload.type === "proposed_plan" &&
          nextItem.event.payload.planId === event.payload.id
        ) {
          const mirror = matchTurnItemDelta(turnItems.get(nextItem.event.payload.id), {
            ...nextItem,
            event: nextItem.event,
          });
          if (
            mirror !== null &&
            !mirror.done &&
            mirror.offset === matched.offset &&
            mirror.chunk === matched.chunk
          ) {
            recordPlan(matched.next);
            recordTurnItem(mirror.next);
            const occurredAt = mirror.occurredAt;
            const delta: OrchestrationV2ThreadTextDelta = {
              kind: "text-delta",
              sequence: nextItem.sequence,
              target: "plan",
              id: matched.next.id,
              mirrorItemId: mirror.next.id,
              offset: matched.offset,
              chunk: matched.chunk,
              occurredAt,
              ...(sameInstant(mirror.updatedAt, occurredAt)
                ? {}
                : { mirrorUpdatedAt: mirror.updatedAt }),
            };
            out.push(delta);
            index += 1;
            continue;
          }
        }
        recordPlan(matched.next);
        const delta: OrchestrationV2ThreadTextDelta = {
          kind: "text-delta",
          sequence: item.sequence,
          target: "plan",
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
        };
        out.push(delta);
        continue;
      }
      if (event.type === "turn-item.updated") {
        const matched = matchTurnItemDelta(turnItems.get(event.payload.id), { ...item, event });
        if (matched === null) {
          recordTurnItem(event.payload);
          out.push(item);
          continue;
        }
        recordTurnItem(matched.next);
        const delta: OrchestrationV2ThreadTextDelta = {
          kind: "text-delta",
          sequence: item.sequence,
          target: "turn-item",
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
          ...(sameInstant(matched.updatedAt, matched.occurredAt)
            ? {}
            : { updatedAt: matched.updatedAt }),
          ...(matched.done ? { done: true as const } : {}),
        };
        out.push(delta);
        continue;
      }
      out.push(item);
    }
    return isNonEmpty(out) ? out : items;
  };
}

function isNonEmpty<A>(items: ReadonlyArray<A>): items is Arr.NonEmptyReadonlyArray<A> {
  return items.length > 0;
}

/**
 * Per-subscriber wire encoder: replaces append-only streaming text/reasoning/plan updates with
 * compact `text-delta` items and fuses adjacent mirrored record+turn-item updates into one frame.
 */
export function withLiveTextDeltas<E, R>(
  stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
): Stream.Stream<OrchestrationV2ThreadStreamItem, E, R> {
  return Stream.fromPull(
    Effect.gen(function* () {
      const pull = yield* Stream.toPull(stream);
      const encodeBatch = makeLiveTextDeltaBatchEncoder();
      return Effect.map(pull, encodeBatch);
    }),
  ).pipe(Stream.scoped);
}
