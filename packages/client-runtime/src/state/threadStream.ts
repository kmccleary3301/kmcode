import type {
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";

import {
  applyOrchestrationV2ProjectionEvent,
  applyOrchestrationV2ThreadTextDelta,
} from "./orchestrationV2Projection.ts";
import { mergeHistoryIntoProjection } from "./threadHistoryMerge.ts";

/** A thread built from its owner stream alone, without this client's own environment connection. */
export interface ThreadStreamState {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly sequence: number;
  readonly partial: { readonly latestLocalTurnOrdinal: number | null } | null;
  readonly historyCursor: string | null;
}

export const initialThreadStreamState: ThreadStreamState = {
  projection: null,
  sequence: 0,
  partial: null,
  historyCursor: null,
};

/** Reduces snapshots and live events through the same projection reducer as an owned thread. */
export function applyThreadStreamItem(
  state: ThreadStreamState,
  item: OrchestrationV2ThreadStreamItem,
): ThreadStreamState {
  if (item.kind === "snapshot") {
    return {
      projection: item.projection,
      sequence: item.snapshotSequence,
      partial:
        item.hasMoreHistory === true || (item.historyCursor ?? null) !== null
          ? { latestLocalTurnOrdinal: item.latestLocalTurnOrdinal ?? null }
          : null,
      historyCursor: item.hasMoreHistory === true ? (item.historyCursor ?? null) : null,
    };
  }
  if (item.kind === "synchronized" || item.sequence <= state.sequence) return state;
  if (item.kind === "unknown-event") return { ...state, sequence: item.sequence };
  if (item.kind === "text-delta") {
    const projection = applyOrchestrationV2ThreadTextDelta(
      state.projection,
      item,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    );
    if (projection === null) return state;
    return {
      ...state,
      projection,
      sequence: item.sequence,
    };
  }
  const projection =
    applyOrchestrationV2ProjectionEvent(
      state.projection,
      item.event,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    ) ?? state.projection;
  const turnItem = item.event.type === "turn-item.updated" ? item.event.payload : null;
  const watermark = state.partial?.latestLocalTurnOrdinal ?? null;
  return {
    ...state,
    projection,
    sequence: item.sequence,
    partial:
      state.partial !== null &&
      turnItem !== null &&
      (watermark === null || turnItem.ordinal > watermark)
        ? { latestLocalTurnOrdinal: turnItem.ordinal }
        : state.partial,
  };
}

/** Merges a page of older turns in front, as in the owner's view. */
export function applyThreadHistoryPage(
  state: ThreadStreamState,
  cursor: string,
  page: OrchestrationV2ThreadHistoryPage,
): ThreadStreamState {
  if (state.historyCursor !== cursor) return state;
  return prependThreadHistory(state, page, page.hasMoreHistory ? page.nextCursor : null);
}

/** Adds older timeline rows and subagent records, with the cursor that follows them. */
export function prependThreadHistory(
  state: ThreadStreamState,
  history: Pick<OrchestrationV2ThreadHistoryPage, "items" | "subagents"> & {
    readonly messages?: OrchestrationV2ThreadHistoryPage["messages"];
  },
  nextCursor: string | null,
): ThreadStreamState {
  if (state.projection === null) return state;
  const projection = mergeHistoryIntoProjection(state.projection, history.items, {
    messages: history.messages,
  });
  const currentSubagentIds = new Set(projection.subagents.map((agent) => agent.id));
  const olderSubagents =
    history.subagents?.filter((agent) => !currentSubagentIds.has(agent.id)) ?? [];
  return {
    ...state,
    projection:
      olderSubagents.length === 0
        ? projection
        : { ...projection, subagents: [...olderSubagents, ...projection.subagents] },
    historyCursor: nextCursor,
  };
}
