import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { isOrchestrationV2TurnItemVisible } from "@t3tools/shared/orchestrationV2Timeline";

export type ThreadHistoryMeta = {
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  /** True after at least one older page was merged; skip monolithic cache growth. */
  readonly expanded: boolean;
  /**
   * Max local turn ordinal known for partial progressive windows. Null when
   * unknown (legacy cache) or when history meta is cleared for a full snapshot.
   */
  readonly latestLocalTurnOrdinal: number | null;
  readonly activeRequestId?: number;
};

export const EMPTY_THREAD_HISTORY_META: ThreadHistoryMeta = {
  historyCursor: null,
  hasMoreHistory: false,
  loading: false,
  error: null,
  expanded: false,
  latestLocalTurnOrdinal: null,
};

/** Whether the in-flight history response still owns the thread history state. */
export function isActiveHistoryRequest(requestId: number, history: ThreadHistoryMeta): boolean {
  return history.loading && history.activeRequestId === requestId;
}

/** Whether a cursor page still addresses the cursor that started it. */
export function isActiveHistoryRequestCursor(
  requestCursor: string,
  history: { readonly historyCursor: string | null },
): boolean {
  return history.historyCursor === requestCursor;
}

/** Clear loading only for the request that currently owns the history state. */
export function clearHistoryRequestLoading(
  requestId: number,
  history: ThreadHistoryMeta,
): ThreadHistoryMeta {
  if (!isActiveHistoryRequest(requestId, history)) return history;
  const { activeRequestId: _activeRequestId, ...idle } = history;
  return { ...idle, loading: false };
}

function projectedItemKey(row: OrchestrationV2ProjectedTurnItem): string {
  return JSON.stringify([row.sourceThreadId, row.sourceItemId]);
}

function renumberVisible(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2ProjectedTurnItem[] {
  return rows.map((row, position) => (row.position === position ? row : { ...row, position }));
}

/**
 * Merge a bounded history window into the projection. Canonical order keys
 * place anchored rows among the matching source's rows; local dense positions
 * are used only by legacy pages.
 */
export interface ProjectionRecordHydration {
  readonly messages?: ReadonlyArray<OrchestrationV2ConversationMessage> | undefined;
  readonly subagents?: ReadonlyArray<OrchestrationV2Subagent> | undefined;
}

/**
 * Merges hydrated message and subagent records returned by a history or activity
 * page into a thread projection without overwriting newer local state.
 */
export function mergeProjectionHydrationRecords(
  projection: OrchestrationV2ThreadProjection,
  records?: ProjectionRecordHydration | undefined,
): OrchestrationV2ThreadProjection {
  if (records === undefined) return projection;
  const incomingMessages = records.messages ?? [];
  const incomingSubagents = records.subagents ?? [];
  if (incomingMessages.length === 0 && incomingSubagents.length === 0) {
    return projection;
  }

  let nextMessages = projection.messages;
  if (incomingMessages.length > 0) {
    const byId = new Map<string, OrchestrationV2ConversationMessage>();
    for (const message of projection.messages) {
      byId.set(String(message.id), message);
    }
    let messagesChanged = false;
    for (const message of incomingMessages) {
      const key = String(message.id);
      const current = byId.get(key);
      if (
        current === undefined ||
        DateTime.toEpochMillis(message.updatedAt) > DateTime.toEpochMillis(current.updatedAt)
      ) {
        byId.set(key, message);
        messagesChanged = true;
      }
    }
    if (messagesChanged) {
      nextMessages = Array.from(byId.values()).sort(
        (left, right) =>
          DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
          String(left.id).localeCompare(String(right.id)),
      );
    }
  }

  let nextSubagents = projection.subagents;
  if (incomingSubagents.length > 0) {
    const byId = new Map<string, OrchestrationV2Subagent>();
    for (const subagent of projection.subagents) {
      byId.set(String(subagent.id), subagent);
    }
    let subagentsChanged = false;
    for (const subagent of incomingSubagents) {
      const key = String(subagent.id);
      const current = byId.get(key);
      if (
        current === undefined ||
        DateTime.toEpochMillis(subagent.updatedAt) > DateTime.toEpochMillis(current.updatedAt)
      ) {
        byId.set(key, subagent);
        subagentsChanged = true;
      }
    }
    if (subagentsChanged) {
      nextSubagents = Array.from(byId.values());
    }
  }

  if (nextMessages === projection.messages && nextSubagents === projection.subagents) {
    return projection;
  }
  return {
    ...projection,
    messages: nextMessages,
    subagents: nextSubagents,
  };
}

export function mergeHistoryIntoProjection(
  projection: OrchestrationV2ThreadProjection,
  pageItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  records?: ProjectionRecordHydration | undefined,
): OrchestrationV2ThreadProjection {
  if (pageItems.length === 0) return mergeProjectionHydrationRecords(projection, records);
  const projected = new Map<string, OrchestrationV2ProjectedTurnItem>();
  for (const row of projection.visibleTurnItems) projected.set(projectedItemKey(row), row);
  const turnItemById = new Map<string, OrchestrationV2TurnItem>();
  for (const item of projection.turnItems) turnItemById.set(String(item.id), item);
  const additions: OrchestrationV2ProjectedTurnItem[] = [];
  let changed = false;

  for (const pageRow of pageItems) {
    const key = projectedItemKey(pageRow);
    const current = projected.get(key);
    if (current !== undefined) {
      const currentItem = turnItemById.get(String(pageRow.sourceItemId)) ?? current.item;
      const item =
        DateTime.toEpochMillis(currentItem.updatedAt) >=
        DateTime.toEpochMillis(pageRow.item.updatedAt)
          ? currentItem
          : pageRow.item;
      if (
        item !== current.item ||
        (pageRow.orderKey !== undefined && current.orderKey === undefined)
      ) {
        const orderKey = pageRow.orderKey ?? current.orderKey;
        projected.set(key, {
          ...pageRow,
          ...current,
          item,
          ...(orderKey === undefined ? {} : { orderKey }),
        });
        changed = true;
      }
      continue;
    }

    let row = pageRow;
    if (row.visibility === "local" || row.sourceThreadId === projection.thread.id) {
      const currentItem = turnItemById.get(String(row.sourceItemId));
      if (currentItem !== undefined) {
        if (
          !isOrchestrationV2TurnItemVisible({
            item: currentItem,
            runs: projection.runs,
            attempts: projection.attempts,
            items: projection.turnItems,
          })
        ) {
          continue;
        }
        row = { ...row, item: currentItem };
      } else {
        turnItemById.set(String(row.sourceItemId), row.item);
      }
    }
    projected.set(key, row);
    additions.push(row);
    changed = true;
  }
  if (!changed) return mergeProjectionHydrationRecords(projection, records);

  const additionKeys = new Set(additions.map(projectedItemKey));
  const rows = projection.visibleTurnItems
    .map((row) => projected.get(projectedItemKey(row)) ?? row)
    .filter((row) => !additionKeys.has(projectedItemKey(row)));
  const legacyAdditions = additions.filter((row) => row.orderKey === undefined);
  rows.unshift(...legacyAdditions);
  const canonicalBySource = new Map<string, OrchestrationV2ProjectedTurnItem[]>();
  for (const row of additions) {
    if (row.orderKey === undefined) continue;
    const sourceThreadId = String(row.orderKey.sourceThreadId);
    const group = canonicalBySource.get(sourceThreadId) ?? [];
    group.push(row);
    canonicalBySource.set(sourceThreadId, group);
  }
  for (const [sourceThreadId, sourceRows] of canonicalBySource) {
    sourceRows.sort(
      (left, right) =>
        left.orderKey!.ordinal - right.orderKey!.ordinal ||
        String(left.orderKey!.itemId).localeCompare(String(right.orderKey!.itemId)),
    );
    for (const row of sourceRows) {
      const orderKey = row.orderKey!;
      let insertionIndex = -1;
      let lastSourceIndex = -1;
      for (let index = 0; index < rows.length; index += 1) {
        const candidate = rows[index]!;
        const candidateSource = String(
          candidate.orderKey?.sourceThreadId ?? candidate.sourceThreadId,
        );
        if (candidateSource !== sourceThreadId) continue;
        lastSourceIndex = index;
        const candidateOrdinal = candidate.orderKey?.ordinal ?? candidate.item.ordinal;
        const candidateItemId = String(candidate.orderKey?.itemId ?? candidate.sourceItemId);
        if (
          candidateOrdinal > orderKey.ordinal ||
          (candidateOrdinal === orderKey.ordinal &&
            candidateItemId.localeCompare(String(orderKey.itemId)) > 0)
        ) {
          insertionIndex = index;
          break;
        }
      }
      let at = rows.length;
      if (insertionIndex >= 0) at = insertionIndex;
      else if (lastSourceIndex >= 0) at = lastSourceIndex + 1;
      rows.splice(at, 0, row);
    }
  }

  const visibleTurnItems = renumberVisible(rows);
  for (const row of visibleTurnItems) {
    if (row.visibility === "local" || row.sourceThreadId === projection.thread.id) {
      const currentItem = turnItemById.get(String(row.sourceItemId));
      if (
        currentItem === undefined ||
        DateTime.toEpochMillis(currentItem.updatedAt) < DateTime.toEpochMillis(row.item.updatedAt)
      ) {
        turnItemById.set(String(row.sourceItemId), row.item);
      }
    }
  }
  return mergeProjectionHydrationRecords(
    {
      ...projection,
      turnItems: Array.from(turnItemById.values()),
      visibleTurnItems,
    },
    records,
  );
}

export function applyHistoryPageMeta(
  current: ThreadHistoryMeta,
  page: {
    readonly nextCursor: string | null;
    readonly hasMoreHistory: boolean;
  },
): ThreadHistoryMeta {
  return {
    historyCursor: page.nextCursor,
    hasMoreHistory: page.hasMoreHistory,
    loading: false,
    error: null,
    expanded: true,
    // Preserve the partial-timeline watermark across load-earlier pages.
    latestLocalTurnOrdinal: current.latestLocalTurnOrdinal,
  };
}

/** Whether a client timeline should render its load-earlier control. */
export function shouldShowLoadEarlierControl(history: ThreadHistoryMeta): boolean {
  return history.hasMoreHistory || history.error !== null;
}

// Steers join a running turn; every other user message opens one. The timeline shows every
// notification as a response boundary, whether it opened its run or arrived mid-run.
function startsTurn(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "notification" ||
    (item.type === "user_message" &&
      item.inputIntent !== "steer" &&
      item.inputIntent !== "promoted_queued_to_steer")
  );
}

/** Per-click bounds on automatic "Load earlier" continuation to protect memory and host load. */
export const MAX_AUTO_CONTINUE_HISTORY_PAGES = 16;
export const MAX_AUTO_CONTINUE_HISTORY_ITEMS = 4_000;
export const MAX_AUTO_CONTINUE_HISTORY_BYTES = 8 * 1_048_576;

export interface EarlierHistoryContinuationBudget {
  readonly pages: number;
  readonly items: number;
  readonly bytes: number;
}

export const EMPTY_EARLIER_HISTORY_CONTINUATION_BUDGET: EarlierHistoryContinuationBudget = {
  pages: 0,
  items: 0,
  bytes: 0,
};

/**
 * Advances the per-click continuation budget with `page` and returns the next budget when
 * "Load earlier" should fetch another page to reach the preceding user message (or, when none
 * exists earlier, a human steer, agent turn or notification boundary), or `null` when it should stop.
 */
export function nextEarlierHistoryContinuationBudget(
  page: Pick<
    OrchestrationV2ThreadHistoryPage,
    "items" | "hasMoreHistory" | "hasEarlierUserMessage"
  > & { readonly detached?: boolean | undefined },
  budget: EarlierHistoryContinuationBudget,
): EarlierHistoryContinuationBudget | null {
  if (page.detached === true || !page.hasMoreHistory) {
    return null;
  }
  const wantsMore =
    page.hasEarlierUserMessage === true ||
    !page.items.some(
      ({ item }) => startsTurn(item) || (item.type === "user_message" && item.createdBy === "user"),
    );
  if (!wantsMore) {
    return null;
  }
  const pages = budget.pages + 1;
  const items = budget.items + page.items.length;
  if (pages >= MAX_AUTO_CONTINUE_HISTORY_PAGES || items >= MAX_AUTO_CONTINUE_HISTORY_ITEMS) {
    return null;
  }
  const bytes = budget.bytes + JSON.stringify(page.items).length;
  if (bytes >= MAX_AUTO_CONTINUE_HISTORY_BYTES) {
    return null;
  }
  return { pages, items, bytes };
}
