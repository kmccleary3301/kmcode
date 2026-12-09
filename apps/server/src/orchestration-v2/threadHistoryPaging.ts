import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadActivitySummary,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import {
  selectRetainedTurnFoldAssistantIdsForItems,
  type TurnFoldClassifiableItem,
} from "@t3tools/shared/turnFoldReplies";

/**
 * Match the V1 conversation windows. Item/byte budgets only apply to histories
 * without turn starts; tool activity must not split an ordinary conversation turn.
 */
export const THREAD_HISTORY_PAGE_POLICY = {
  maxUserTurns: 10,
  maxItems: 75,
  maxEncodedBytes: 1_048_576,
} as const;

export const OLDER_THREAD_USER_TURN_LIMIT = 40;
export const THREAD_HISTORY_MAX_RAW_TURNS = 150;

export const OLDER_THREAD_HISTORY_PAGE_POLICY = {
  maxUserTurns: OLDER_THREAD_USER_TURN_LIMIT,
  maxItems: 150,
  maxRawTurns: 300,
  maxEncodedBytes: 2 * 1_048_576,
} as const;

/** Extra rows let the projection query retain an inclusive cursor and prove another page exists. */
export const THREAD_HISTORY_SNAPSHOT_ROW_LIMIT = THREAD_HISTORY_PAGE_POLICY.maxItems + 2;
export const OLDER_THREAD_HISTORY_SNAPSHOT_ROW_LIMIT =
  OLDER_THREAD_HISTORY_PAGE_POLICY.maxItems + 2;

/** Reject absurd cursors before base64 work or JSON parse. */
export const THREAD_HISTORY_CURSOR_MAX_LENGTH = 4_096;

export type ThreadHistoryPagePolicy = {
  readonly maxUserTurns?: number | undefined;
  readonly maxItems: number;
  /** Defaults to `THREAD_HISTORY_MAX_RAW_TURNS`. */
  readonly maxRawTurns?: number | undefined;
  readonly maxEncodedBytes: number;
};

/** What a caller that passes only a suffix of history knows about rows left out before it. */
export type ThreadHistoryPrefix = {
  readonly hasUserTurn: boolean;
  /** True when any human user message (including a steer) lies among the rows left out. */
  readonly hasHumanUserMessage?: boolean | undefined;
};

export type ThreadHistoryCursorPayload = {
  readonly v: 1;
  readonly seq: number;
  readonly st: string;
  readonly si: string;
  readonly p: number;
};
export const THREAD_ACTIVITY_PAGE_LIMIT = 75;
export const THREAD_ACTIVITY_CURSOR_MAX_LENGTH = 4_096;

export type ThreadActivityCursorPayload = {
  readonly v: 1;
  readonly threadId: string;
  readonly sourceThreadId: string;
  readonly groupStartItemId: string;
  readonly ordinal: number;
  readonly sourceItemId: string;
  readonly direction: "previous" | "next";
};

export class InvalidThreadActivityCursorError extends Error {
  readonly _tag = "InvalidThreadActivityCursorError";

  constructor() {
    super("Invalid thread activity cursor.");
    this.name = "InvalidThreadActivityCursorError";
  }
}

export class ThreadHistoryEntryNotFoundError extends Error {
  readonly _tag = "ThreadHistoryEntryNotFoundError";

  readonly entryId: string;

  constructor(entryId: string) {
    super(`Thread history entry ${entryId} was not found.`);
    this.entryId = entryId;
    this.name = "ThreadHistoryEntryNotFoundError";
  }
}

export function encodeThreadActivityCursor(payload: ThreadActivityCursorPayload): string {
  const cursor = encodeCursorPayload(payload);
  if (cursor.length > THREAD_ACTIVITY_CURSOR_MAX_LENGTH) {
    throw new InvalidThreadActivityCursorError();
  }
  return cursor;
}

export function decodeThreadActivityCursor(cursor: string): ThreadActivityCursorPayload {
  if (cursor.length === 0 || cursor.length > THREAD_ACTIVITY_CURSOR_MAX_LENGTH) {
    throw new InvalidThreadActivityCursorError();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new InvalidThreadActivityCursorError();
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("v" in parsed) ||
    parsed.v !== 1 ||
    !("threadId" in parsed) ||
    typeof parsed.threadId !== "string" ||
    parsed.threadId.length === 0 ||
    !("sourceThreadId" in parsed) ||
    typeof parsed.sourceThreadId !== "string" ||
    parsed.sourceThreadId.length === 0 ||
    !("groupStartItemId" in parsed) ||
    typeof parsed.groupStartItemId !== "string" ||
    parsed.groupStartItemId.length === 0 ||
    !("ordinal" in parsed) ||
    typeof parsed.ordinal !== "number" ||
    !Number.isSafeInteger(parsed.ordinal) ||
    parsed.ordinal < 0 ||
    !("sourceItemId" in parsed) ||
    typeof parsed.sourceItemId !== "string" ||
    parsed.sourceItemId.length === 0 ||
    !("direction" in parsed) ||
    (parsed.direction !== "previous" && parsed.direction !== "next")
  ) {
    throw new InvalidThreadActivityCursorError();
  }
  return parsed as ThreadActivityCursorPayload;
}

export function selectHistoryPageThroughEntry<Row extends HistoryRow>(input: {
  readonly items: ReadonlyArray<Row>;
  readonly throughEntryId: string;
  readonly snapshotSequence: number;
  readonly policy?: ThreadHistoryPagePolicy | undefined;
  readonly rowEncodedBytes?: ((row: Row) => number) | undefined;
}): SelectTimelinePageResult<Row> {
  const targetIndex = input.items.findIndex(
    (row) =>
      String(row.item.messageId ?? "") === input.throughEntryId ||
      String(row.item.id ?? "") === input.throughEntryId,
  );
  if (targetIndex < 0) {
    throw new ThreadHistoryEntryNotFoundError(input.throughEntryId);
  }
  return selectOlderTimelinePage({
    items: input.items,
    exclusiveEndIndex: targetIndex + 1,
    snapshotSequence: input.snapshotSequence,
    policy: input.policy ?? OLDER_THREAD_HISTORY_PAGE_POLICY,
    ...(input.rowEncodedBytes === undefined ? {} : { rowEncodedBytes: input.rowEncodedBytes }),
  });
}

type HistoryRow = Pick<
  OrchestrationV2ProjectedTurnItem,
  "position" | "visibility" | "sourceThreadId" | "sourceItemId"
> & {
  readonly item: Pick<OrchestrationV2TurnItem, "type"> & {
    readonly id?: string;
    readonly messageId?: string;
    readonly inputIntent?: string;
    readonly createdBy?: string;
  };
};
export type SelectTimelinePageResult<Row extends HistoryRow = OrchestrationV2ProjectedTurnItem> = {
  readonly items: ReadonlyArray<Row>;
  readonly nextCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly hasEarlierUserMessage?: true;
};

export type BoundedProjectionResult = {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  /** Max ordinal across the authoritative full projection's local turnItems. */
  readonly latestLocalTurnOrdinal: number | null;
  readonly payloadBudgetExceeded: boolean;
  readonly activitySummaries?: ReadonlyArray<OrchestrationV2ThreadActivitySummary> | undefined;
};

export class InvalidThreadHistoryCursorError extends Error {
  readonly _tag = "InvalidThreadHistoryCursorError";
  constructor(message = "Invalid thread history cursor.") {
    super(message);
    this.name = "InvalidThreadHistoryCursorError";
  }
}

function bytesOfJson(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** Ordinary history-page cost: one projected row (item is nested once). */
export function projectedRowEncodedBytes(row: HistoryRow): number {
  return bytesOfJson(row);
}
/**
 * Bounded-snapshot cost: local rows also land in `projection.turnItems`, so
 * charge the nested item a second time. Inherited rows only appear in the
 * visible list.
 */
export function projectedRowBoundedSnapshotEncodedBytes(
  row: OrchestrationV2ProjectedTurnItem,
  threadId: ThreadId | string,
): number {
  const rowBytes = projectedRowEncodedBytes(row);
  if (row.visibility === "local" || String(row.sourceThreadId) === String(threadId)) {
    return rowBytes + bytesOfJson(row.item);
  }
  return rowBytes;
}

function renumberPositions<Row extends HistoryRow>(items: ReadonlyArray<Row>): Row[] {
  return items.map((row, position) => (row.position === position ? row : { ...row, position }));
}

function encodeCursorPayload(
  payload: ThreadHistoryCursorPayload | ThreadActivityCursorPayload,
): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function encodeThreadHistoryCursor(input: {
  readonly snapshotSequence: number;
  readonly sourceThreadId: ThreadId | string;
  readonly sourceItemId: TurnItemId | string;
  readonly position: number;
}): string {
  return encodeCursorPayload({
    v: 1,
    seq: input.snapshotSequence,
    st: String(input.sourceThreadId),
    si: String(input.sourceItemId),
    p: input.position,
  });
}

export function decodeThreadHistoryCursor(cursor: string): ThreadHistoryCursorPayload {
  if (cursor.length === 0 || cursor.length > THREAD_HISTORY_CURSOR_MAX_LENGTH) {
    throw new InvalidThreadHistoryCursorError();
  }
  let parsed: unknown;
  try {
    const json = Buffer.from(cursor, "base64url").toString("utf8");
    parsed = JSON.parse(json) as unknown;
  } catch {
    throw new InvalidThreadHistoryCursorError();
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("v" in parsed) ||
    (parsed as { v: unknown }).v !== 1 ||
    !("seq" in parsed) ||
    typeof (parsed as { seq: unknown }).seq !== "number" ||
    !Number.isInteger((parsed as { seq: number }).seq) ||
    (parsed as { seq: number }).seq < 0 ||
    !("st" in parsed) ||
    typeof (parsed as { st: unknown }).st !== "string" ||
    (parsed as { st: string }).st.length === 0 ||
    !("si" in parsed) ||
    typeof (parsed as { si: unknown }).si !== "string" ||
    (parsed as { si: string }).si.length === 0 ||
    !("p" in parsed) ||
    typeof (parsed as { p: unknown }).p !== "number" ||
    !Number.isInteger((parsed as { p: number }).p) ||
    (parsed as { p: number }).p < 0
  ) {
    throw new InvalidThreadHistoryCursorError();
  }
  return parsed as ThreadHistoryCursorPayload;
}

export function isThreadHistoryTurnStart(item: HistoryRow["item"]): boolean {
  return (
    item.type === "user_message" &&
    (item.inputIntent === "turn_start" || item.inputIntent === "queued_turn")
  );
}

/** Steering belongs to its existing turn and must not consume another page slot. */
export function isThreadHistoryUserTurn(item: HistoryRow["item"]): boolean {
  return (
    isThreadHistoryTurnStart(item) && item.type === "user_message" && item.createdBy === "user"
  );
}

export function isThreadHistoryHumanUserMessage(item: HistoryRow["item"]): boolean {
  return item.type === "user_message" && item.createdBy === "user";
}

/** Conversation paging omits the tool and reasoning activity folded under each turn. */
export function isConversationHistoryItem(item: Pick<OrchestrationV2TurnItem, "type">): boolean {
  return !["command_execution", "reasoning", "file_change", "dynamic_tool"].includes(item.type);
}

/**
 * Walk a chronological timeline backward from the exclusive end, collecting rows
 * through complete user turns. Histories without turn starts use row budgets
 * and always admit at least one row so oversized items cannot deadlock paging.
 */
function selectOlderTimelinePage<Row extends HistoryRow>(input: {
  readonly items: ReadonlyArray<Row>;
  readonly exclusiveEndIndex: number;
  readonly snapshotSequence: number;
  readonly policy?: ThreadHistoryPagePolicy | undefined;
  readonly rowEncodedBytes?: ((row: Row) => number) | undefined;
  /** Rows exist before `items[0]` that the caller did not load. */
  readonly olderRowsBeforeItems?: boolean | undefined;
  readonly prefix?: ThreadHistoryPrefix | undefined;
}): SelectTimelinePageResult<Row> {
  const policy: ThreadHistoryPagePolicy = input.policy ?? THREAD_HISTORY_PAGE_POLICY;
  const maxRawTurns = policy.maxRawTurns ?? THREAD_HISTORY_MAX_RAW_TURNS;
  const rowCost = input.rowEncodedBytes ?? projectedRowEncodedBytes;
  const end = Math.min(Math.max(input.exclusiveEndIndex, 0), input.items.length);
  if (end <= 0) {
    return { items: [], nextCursor: null, hasMoreHistory: false };
  }

  const selected: Row[] = [];
  let encodedBytes = 0;
  let userTurns = 0;
  let rawTurns = 0;
  const turnLimit =
    input.prefix?.hasUserTurn === true ||
    input.items.slice(0, end).some((row) => isThreadHistoryUserTurn(row.item))
      ? policy.maxUserTurns
      : undefined;
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = input.items[index]!;
    const rowBytes = turnLimit === undefined ? rowCost(row) : 0;
    if (
      selected.length > 0 &&
      (turnLimit === undefined
        ? selected.length >= policy.maxItems || encodedBytes + rowBytes > policy.maxEncodedBytes
        : userTurns >= turnLimit || rawTurns >= maxRawTurns)
    ) {
      break;
    }
    selected.push(row);
    encodedBytes += rowBytes;
    if (isThreadHistoryUserTurn(row.item)) userTurns += 1;
    if (isThreadHistoryTurnStart(row.item)) rawTurns += 1;
  }
  selected.reverse();

  const oldest = selected[0];
  const oldestIndex = oldest
    ? input.items.findIndex(
        (row) =>
          row.sourceThreadId === oldest.sourceThreadId && row.sourceItemId === oldest.sourceItemId,
      )
    : -1;
  const hasMoreHistory =
    oldestIndex > 0 || (oldestIndex === 0 && input.olderRowsBeforeItems === true);
  const hasHumanSteer =
    hasMoreHistory &&
    userTurns === 0 &&
    selected.some((row) => isThreadHistoryHumanUserMessage(row.item));
  const hasEarlierUserMessage =
    hasMoreHistory &&
    userTurns === 0 &&
    (hasHumanSteer
      ? input.prefix?.hasUserTurn === true ||
        input.items.slice(0, oldestIndex).some((row) => isThreadHistoryUserTurn(row.item))
      : input.prefix?.hasUserTurn === true ||
        input.prefix?.hasHumanUserMessage === true ||
        input.items.slice(0, oldestIndex).some((row) => isThreadHistoryHumanUserMessage(row.item)));
  const nextCursor =
    hasMoreHistory && oldest
      ? encodeThreadHistoryCursor({
          snapshotSequence: input.snapshotSequence,
          sourceThreadId: oldest.sourceThreadId,
          sourceItemId: oldest.sourceItemId,
          position: oldest.position,
        })
      : null;

  return {
    items: renumberPositions(selected),
    nextCursor,
    hasMoreHistory,
    ...(hasEarlierUserMessage ? { hasEarlierUserMessage: true as const } : {}),
  };
}

export function selectRecentTimelineWindow(input: {
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly snapshotSequence: number;
  readonly policy?: ThreadHistoryPagePolicy | undefined;
  readonly rowEncodedBytes?: ((row: OrchestrationV2ProjectedTurnItem) => number) | undefined;
  readonly olderRowsBeforeItems?: boolean | undefined;
  readonly prefix?: ThreadHistoryPrefix | undefined;
}): SelectTimelinePageResult {
  return selectOlderTimelinePage({
    items: input.items,
    exclusiveEndIndex: input.items.length,
    snapshotSequence: input.snapshotSequence,
    ...(input.policy === undefined ? {} : { policy: input.policy }),
    ...(input.rowEncodedBytes === undefined ? {} : { rowEncodedBytes: input.rowEncodedBytes }),
    ...(input.olderRowsBeforeItems === undefined
      ? {}
      : { olderRowsBeforeItems: input.olderRowsBeforeItems }),
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  });
}

function findCursorIndex(
  items: ReadonlyArray<Pick<HistoryRow, "sourceThreadId" | "sourceItemId">>,
  cursor: ThreadHistoryCursorPayload,
): number {
  const byIdentity = items.findIndex(
    (row) => String(row.sourceThreadId) === cursor.st && String(row.sourceItemId) === cursor.si,
  );
  if (byIdentity !== -1) {
    return byIdentity;
  }
  // Identity miss can happen if the cursor item was deleted; fall back to the
  // recorded position clamped into the current timeline so pagination can
  // continue from a stable-ish anchor rather than failing hard. Clamp to
  // items.length (exclusive end) so a shrunken timeline never 400s forever.
  // decodeThreadHistoryCursor already guarantees p is a non-negative integer.
  return Math.min(cursor.p, items.length);
}

export function selectHistoryPageFromCursor<Row extends HistoryRow>(input: {
  readonly items: ReadonlyArray<Row>;
  readonly cursor?: string | undefined;
  readonly snapshotSequence: number;
  readonly policy?: ThreadHistoryPagePolicy | undefined;
  readonly rowEncodedBytes?: ((row: Row) => number) | undefined;
  readonly throughEntryId?: string | undefined;
  readonly olderRowsBeforeItems?: boolean | undefined;
  readonly prefix?: ThreadHistoryPrefix | undefined;
}): SelectTimelinePageResult<Row> {
  if (input.cursor === undefined) {
    if (input.throughEntryId === undefined) {
      throw new InvalidThreadHistoryCursorError();
    }
    return selectHistoryPageThroughEntry({
      items: input.items,
      throughEntryId: input.throughEntryId,
      snapshotSequence: input.snapshotSequence,
      ...(input.policy === undefined ? {} : { policy: input.policy }),
      ...(input.rowEncodedBytes === undefined ? {} : { rowEncodedBytes: input.rowEncodedBytes }),
    });
  }
  const decoded = decodeThreadHistoryCursor(input.cursor);
  const anchorIndex = findCursorIndex(input.items, decoded);
  let policy: ThreadHistoryPagePolicy = input.policy ?? OLDER_THREAD_HISTORY_PAGE_POLICY;
  if (input.throughEntryId !== undefined) {
    const targetIndex = input.items.findIndex(
      (row) => (row.item.messageId ?? row.item.id) === input.throughEntryId,
    );
    const target = input.items[targetIndex];
    if (targetIndex >= 0 && targetIndex < anchorIndex && target !== undefined) {
      // A search jump can combine two pages, but never grow into an unbounded read.
      const turns = input.items
        .slice(targetIndex, anchorIndex)
        .filter((row) => isThreadHistoryUserTurn(row.item)).length;
      policy = {
        ...policy,
        maxUserTurns: Math.min(
          OLDER_THREAD_USER_TURN_LIMIT * 2,
          Math.max(
            OLDER_THREAD_USER_TURN_LIMIT,
            turns + (isThreadHistoryUserTurn(target.item) ? 0 : 1),
          ),
        ),
        maxItems: policy.maxItems * 2,
      };
    }
  }
  return selectOlderTimelinePage({
    items: input.items,
    exclusiveEndIndex: anchorIndex,
    snapshotSequence: input.snapshotSequence,
    ...(input.rowEncodedBytes === undefined ? {} : { rowEncodedBytes: input.rowEncodedBytes }),
    ...(input.olderRowsBeforeItems === undefined
      ? {}
      : { olderRowsBeforeItems: input.olderRowsBeforeItems }),
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    policy,
  });
}

function isLocalProjectedRow(
  projection: OrchestrationV2ThreadProjection,
  row: OrchestrationV2ProjectedTurnItem,
): boolean {
  return row.visibility === "local" || String(row.sourceThreadId) === String(projection.thread.id);
}

/**
 * Visibility for superseded `run_interrupt_result` rows depends on a matching
 * `run_interrupt_request` in `turnItems`. Keep every small request item from the
 * full projection even when it sits outside the recent visible window, so a
 * later history page that introduces the matching result still has the request
 * available for live attempt/run reducers.
 */
function retainedInterruptRequestTurnItems(
  projection: OrchestrationV2ThreadProjection,
  visible: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2TurnItem[] {
  const visibleLocalIds = new Set<string>();
  for (const row of visible) {
    if (isLocalProjectedRow(projection, row)) {
      visibleLocalIds.add(String(row.sourceItemId));
    }
  }

  const retained: OrchestrationV2TurnItem[] = [];
  for (const item of projection.turnItems) {
    if (item.type !== "run_interrupt_request") {
      continue;
    }
    // Already covered by local turnItems for the visible window.
    if (visibleLocalIds.has(String(item.id))) {
      continue;
    }
    retained.push(item);
  }
  return retained;
}

function localTurnItemsForVisibleWindow(
  projection: OrchestrationV2ThreadProjection,
  visible: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2TurnItem[] {
  const localIds = new Set<string>();
  for (const row of visible) {
    if (isLocalProjectedRow(projection, row)) {
      localIds.add(String(row.sourceItemId));
    }
  }
  if (localIds.size === 0) {
    return [];
  }
  return projection.turnItems.filter((item) => localIds.has(String(item.id)));
}

function messagesForBoundedProjection(
  projection: OrchestrationV2ThreadProjection,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): OrchestrationV2ThreadProjection["messages"] {
  const retainedMessageIds = new Set<string>();
  for (const item of turnItems) {
    if ("messageId" in item) {
      retainedMessageIds.add(String(item.messageId));
    }
  }

  const latestRun = projection.runs.reduce<(typeof projection.runs)[number] | null>(
    (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
    null,
  );
  const retainedRunIds = new Set<string>();
  for (const run of projection.runs) {
    if (
      run.id === latestRun?.id ||
      run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting" ||
      run.status === "queued"
    ) {
      retainedRunIds.add(String(run.id));
      retainedMessageIds.add(String(run.userMessageId));
    }
  }

  return projection.messages.filter(
    (message) =>
      retainedMessageIds.has(String(message.id)) ||
      (message.runId !== null && retainedRunIds.has(String(message.runId))) ||
      message.delegatedCompletion !== undefined,
  );
}

/**
 * Max local turn ordinal over the authoritative full projection turnItems.
 * Used as a cheap partial-timeline watermark so old missing turn-item updates
 * cannot append newest when the bounded window has no local rows.
 */
export function computeLatestLocalTurnOrdinal(
  turnItems: ReadonlyArray<{ readonly ordinal: number }>,
): number | null {
  let latest: number | null = null;
  for (const item of turnItems) {
    if (latest === null || item.ordinal > latest) {
      latest = item.ordinal;
    }
  }
  return latest;
}

/**
 * Encoded timeline contribution for a bounded snapshot: visible rows plus the
 * duplicated local turnItems and any retained interrupt-request dependencies.
 */
export function boundedTimelineEncodedBytes(input: {
  readonly visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): number {
  let total = 0;
  for (const row of input.visibleTurnItems) {
    total += projectedRowEncodedBytes(row);
  }
  for (const item of input.turnItems) {
    total += bytesOfJson(item);
  }
  return total;
}

/**
 * Builds a partial thread projection with full control-plane arrays and a
 * bounded recent timeline window plus matching local turnItems.
 */
export function buildBoundedThreadProjection(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly snapshotSequence: number;
  readonly policy?: ThreadHistoryPagePolicy | undefined;
  /** From the snapshot window: rows exist before the loaded timeline. */
  readonly hasOlderTimelineRows?: boolean | undefined;
  /** When present (summary-v1), defer completed folded turns behind their summaries. */
  readonly activitySummaries?: ReadonlyArray<OrchestrationV2ThreadActivitySummary> | undefined;
}): BoundedProjectionResult {
  const policy = input.policy ?? THREAD_HISTORY_PAGE_POLICY;
  const threadId = input.projection.thread.id;
  const controlProjection = {
    ...input.projection,
    plans: input.projection.plans.filter((plan) => plan.status === "active"),
    contextHandoffs: input.projection.contextHandoffs.filter(
      (handoff) => handoff.status === "pending" || handoff.status === "ready",
    ),
  };
  const latestLocalTurnOrdinal = computeLatestLocalTurnOrdinal(input.projection.turnItems);

  // Reserve bytes for small interrupt-request dependencies that may sit outside
  // the recent window but are required for visibility of results inside it.
  const dependencyReserve = (() => {
    // Upper bound: all request items in the full projection. Window selection
    // uses this reserve so the final contribution stays under the cap.
    let reserve = 0;
    for (const item of controlProjection.turnItems) {
      if (item.type === "run_interrupt_request") {
        reserve += bytesOfJson(item);
      }
    }
    return reserve;
  })();
  const controlBytes = bytesOfJson({
    ...controlProjection,
    messages: [],
    turnItems: [],
    visibleTurnItems: [],
  });
  const windowBudget = Math.max(
    0,
    policy.maxEncodedBytes - dependencyReserve - controlBytes - 1_024,
  );
  const windowPolicy: ThreadHistoryPagePolicy = {
    maxUserTurns: policy.maxUserTurns,
    maxItems: policy.maxItems,
    // Zero still admits the first row via the at-least-one rule.
    maxEncodedBytes: windowBudget,
  };

  const window = selectRecentTimelineWindow({
    items: controlProjection.visibleTurnItems,
    snapshotSequence: input.snapshotSequence,
    policy: windowPolicy,
    rowEncodedBytes: (row) => projectedRowBoundedSnapshotEncodedBytes(row, threadId),
    olderRowsBeforeItems: input.hasOlderTimelineRows,
  });
  const visibleTurnItems = renumberPositions(window.items);
  const windowTurnItems = localTurnItemsForVisibleWindow(controlProjection, visibleTurnItems);
  const dependencyTurnItems = retainedInterruptRequestTurnItems(
    controlProjection,
    visibleTurnItems,
  );
  const turnItemById = new Map<string, OrchestrationV2TurnItem>();
  for (const item of windowTurnItems) {
    turnItemById.set(String(item.id), item);
  }
  for (const item of dependencyTurnItems) {
    turnItemById.set(String(item.id), item);
  }
  const turnItems = [...turnItemById.values()];

  const visiblePlanIds = new Set(
    turnItems.flatMap((item) =>
      item.type === "proposed_plan" || item.type === "todo_list" ? [String(item.planId)] : [],
    ),
  );
  const visibleHandoffIds = new Set(
    turnItems.flatMap((item) => (item.type === "handoff" ? [String(item.contextHandoffId)] : [])),
  );
  const plans = input.projection.plans
    .filter((plan) => plan.status === "active" || visiblePlanIds.has(String(plan.id)))
    .map((plan) =>
      plan.status === "active"
        ? plan
        : plan.kind === "proposed_plan"
          ? { ...plan, markdown: "", detailInTurnItem: true as const }
          : { ...plan, explanation: undefined, detailInTurnItem: true as const },
    );
  const contextHandoffs = input.projection.contextHandoffs
    .filter(
      (handoff) =>
        handoff.status === "pending" ||
        handoff.status === "ready" ||
        visibleHandoffIds.has(String(handoff.id)),
    )
    .map((handoff) =>
      handoff.status === "pending" || handoff.status === "ready"
        ? handoff
        : { ...handoff, summaryText: "", detailInTurnItem: true as const },
    );

  const baseProjection = {
    ...controlProjection,
    plans,
    contextHandoffs,
    messages: messagesForBoundedProjection(controlProjection, turnItems),
    turnItems,
    visibleTurnItems,
  };
  const deferred =
    input.activitySummaries !== undefined && input.activitySummaries.length > 0
      ? deferCompletedFoldedTurnsInSummarySnapshot({
          projection: baseProjection,
          activitySummaries: input.activitySummaries,
        })
      : undefined;
  const projection = deferred?.projection ?? baseProjection;
  return {
    projection,
    historyCursor: window.nextCursor,
    hasMoreHistory: window.hasMoreHistory,
    // Always from the full projection so inherited-only windows still carry a
    // watermark for partial live reducers.
    latestLocalTurnOrdinal,
    payloadBudgetExceeded: bytesOfJson(projection) > policy.maxEncodedBytes,
    ...(deferred === undefined ? {} : { activitySummaries: deferred.activitySummaries }),
  };
}

const TERMINAL_SUBAGENT_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

const ACTIVE_TURN_ITEM_STATUSES: ReadonlySet<string> = new Set(["pending", "running", "waiting"]);

const ALWAYS_VISIBLE_FOLD_ITEM_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "user_message",
  "proposed_plan",
  "notification",
  "handoff",
  "fork",
  "thread_created",
  "secret_request",
  "handoff_request",
  "link_request",
  "run_interrupt_request",
  "run_interrupt_result",
]);

export function turnItemToClassifiableItem(
  item: OrchestrationV2TurnItem,
): TurnFoldClassifiableItem {
  return {
    id: String(item.id),
    type: item.type,
    ...(item.type === "assistant_message"
      ? {
          text: item.text,
          hasAttachments: (item.attachments?.length ?? 0) > 0,
        }
      : {}),
    ...(item.type === "user_message"
      ? {
          inputIntent: item.inputIntent,
        }
      : {}),
    ...(item.type === "user_input_request" && item.questionAnswer !== undefined
      ? { isQuestionAnswer: true }
      : {}),
    ...(item.type === "dynamic_tool" ? { toolName: item.toolName } : {}),
  };
}

function isTurnItemStreaming(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === "assistant_message" ||
      item.type === "reasoning" ||
      item.type === "proposed_plan") &&
    item.streaming === true
  );
}

function isTurnItemFailed(item: OrchestrationV2TurnItem): boolean {
  return (
    item.status === "failed" ||
    item.type === "error" ||
    (item.type === "command_execution" && item.outputIndicatesFailure === true)
  );
}

function isAlwaysVisibleInCollapsedFold(
  item: OrchestrationV2TurnItem,
  subagentStatusById: ReadonlyMap<string, string>,
): boolean {
  if (ALWAYS_VISIBLE_FOLD_ITEM_TYPES.has(item.type)) {
    return true;
  }
  if (
    item.type === "system_notice" &&
    (item.nativeLevel === "warning" || item.nativeLevel === "error")
  ) {
    return true;
  }
  if (item.type === "subagent") {
    const status = subagentStatusById.get(String(item.subagentId)) ?? item.status;
    return !TERMINAL_SUBAGENT_STATUSES.has(status);
  }
  return false;
}

function projectedRowKey(
  row: Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">,
): string {
  return JSON.stringify([row.sourceThreadId, row.sourceItemId]);
}

/**
 * Defers folded work rows and non-retained interim assistant messages of completed,
 * non-failed turns behind their summary-v1 activity summaries on cold open.
 *
 * Keeps the opening user message, any mid-turn steers, persistent/boundary cards,
 * live subagents, and every assistant reply selected by @t3tools/shared/turnFoldReplies
 * so collapsed turns render identically while shipping a fraction of the bytes.
 */
export function deferCompletedFoldedTurnsInSummarySnapshot(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly activitySummaries: ReadonlyArray<OrchestrationV2ThreadActivitySummary>;
}): {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly activitySummaries: ReadonlyArray<OrchestrationV2ThreadActivitySummary>;
} {
  const { projection, activitySummaries } = input;
  if (activitySummaries.length === 0 || projection.visibleTurnItems.length === 0) {
    return input;
  }

  const runStatusById = new Map<string, string>();
  for (const run of projection.runs) {
    runStatusById.set(String(run.id), run.status);
  }
  const subagentStatusById = new Map<string, string>();
  for (const subagent of projection.subagents) {
    subagentStatusById.set(String(subagent.id), subagent.status);
  }

  const rowsBySource = new Map<string, OrchestrationV2ProjectedTurnItem[]>();
  const startOrdinalByGroupKey = new Map<string, number>();
  for (const row of projection.visibleTurnItems) {
    const sourceId = String(row.sourceThreadId);
    const list = rowsBySource.get(sourceId) ?? [];
    list.push(row);
    rowsBySource.set(sourceId, list);
    startOrdinalByGroupKey.set(
      JSON.stringify([sourceId, String(row.sourceItemId)]),
      row.orderKey?.ordinal ?? row.item.ordinal,
    );
  }

  const summaryBoundsByKey = new Map<
    string,
    { readonly startOrdinal: number; readonly nextStartOrdinal: number | null }
  >();
  const summariesBySource = new Map<
    string,
    Array<{ readonly key: string; readonly startOrdinal: number }>
  >();
  for (const summary of activitySummaries) {
    const sourceId = String(summary.sourceThreadId);
    const key = JSON.stringify([sourceId, String(summary.groupStartItemId)]);
    const startOrdinal = startOrdinalByGroupKey.get(key) ?? summary.firstOrdinal;
    const list = summariesBySource.get(sourceId) ?? [];
    list.push({ key, startOrdinal });
    summariesBySource.set(sourceId, list);
  }
  for (const list of summariesBySource.values()) {
    list.sort((left, right) => left.startOrdinal - right.startOrdinal);
    for (let index = 0; index < list.length; index += 1) {
      const current = list[index]!;
      const next = list[index + 1];
      summaryBoundsByKey.set(current.key, {
        startOrdinal: current.startOrdinal,
        nextStartOrdinal: next?.startOrdinal ?? null,
      });
    }
  }

  const deferredRowKeys = new Set<string>();
  const deferredMessageIds = new Set<string>();
  const deferredSubagentIds = new Set<string>();
  const deferredGroupKeys = new Set<string>();

  for (const summary of activitySummaries) {
    if (summary.runId === null || summary.activityCount <= 0 || summary.hasFailure) {
      continue;
    }
    if (runStatusById.get(String(summary.runId)) !== "completed") {
      continue;
    }
    const sourceId = String(summary.sourceThreadId);
    const groupKey = JSON.stringify([sourceId, String(summary.groupStartItemId)]);
    const bounds = summaryBoundsByKey.get(groupKey);
    const sourceRows = rowsBySource.get(sourceId);
    if (bounds === undefined || sourceRows === undefined) {
      continue;
    }
    const groupRows = sourceRows.filter((row) => {
      const ordinal = row.orderKey?.ordinal ?? row.item.ordinal;
      return (
        ordinal >= bounds.startOrdinal &&
        (bounds.nextStartOrdinal === null || ordinal < bounds.nextStartOrdinal)
      );
    });
    if (groupRows.length === 0) {
      continue;
    }

    let eligible = true;
    let hasNonBlankAssistantReply = false;
    for (const row of groupRows) {
      const item = row.item;
      if (
        item.type === "run_interrupt_request" ||
        item.type === "run_interrupt_result" ||
        isTurnItemStreaming(item) ||
        ACTIVE_TURN_ITEM_STATUSES.has(item.status) ||
        isTurnItemFailed(item)
      ) {
        eligible = false;
        break;
      }
      if (item.runId !== null && runStatusById.get(String(item.runId)) !== "completed") {
        eligible = false;
        break;
      }
      if (
        item.type === "assistant_message" &&
        (item.text.trim().length > 0 || (item.attachments?.length ?? 0) > 0)
      ) {
        hasNonBlankAssistantReply = true;
      }
    }
    if (!eligible || !hasNonBlankAssistantReply) {
      continue;
    }

    const bodyRows = groupRows.filter(
      (row) => String(row.sourceItemId) !== String(summary.groupStartItemId),
    );
    const retainedAssistantIds = selectRetainedTurnFoldAssistantIdsForItems(
      bodyRows.map((row) => turnItemToClassifiableItem(row.item)),
    );

    let deferredAny = false;
    for (const row of bodyRows) {
      const item = row.item;
      if (item.type === "assistant_message") {
        if (retainedAssistantIds.has(String(item.id))) {
          continue;
        }
        deferredRowKeys.add(projectedRowKey(row));
        deferredMessageIds.add(String(item.messageId));
        deferredAny = true;
        continue;
      }
      if (isAlwaysVisibleInCollapsedFold(item, subagentStatusById)) {
        continue;
      }
      deferredRowKeys.add(projectedRowKey(row));
      if (item.type === "subagent") {
        deferredSubagentIds.add(String(item.subagentId));
      }
      deferredAny = true;
    }

    if (deferredAny) {
      deferredGroupKeys.add(groupKey);
    }
  }

  if (deferredRowKeys.size === 0) {
    return input;
  }

  const visibleTurnItems = renumberPositions(
    projection.visibleTurnItems.filter((row) => !deferredRowKeys.has(projectedRowKey(row))),
  );
  const windowTurnItems = localTurnItemsForVisibleWindow(projection, visibleTurnItems);
  const dependencyTurnItems = retainedInterruptRequestTurnItems(projection, visibleTurnItems);
  const turnItemById = new Map<string, OrchestrationV2TurnItem>();
  for (const item of windowTurnItems) {
    turnItemById.set(String(item.id), item);
  }
  for (const item of dependencyTurnItems) {
    turnItemById.set(String(item.id), item);
  }
  const turnItems = [...turnItemById.values()];

  const keptMessageIds = new Set<string>();
  const keptSubagentIds = new Set<string>();
  for (const row of visibleTurnItems) {
    if ("messageId" in row.item) {
      keptMessageIds.add(String(row.item.messageId));
    }
    if (row.item.type === "subagent") {
      keptSubagentIds.add(String(row.item.subagentId));
    }
  }
  for (const item of turnItems) {
    if ("messageId" in item) {
      keptMessageIds.add(String(item.messageId));
    }
    if (item.type === "subagent") {
      keptSubagentIds.add(String(item.subagentId));
    }
  }

  const messages = projection.messages.filter(
    (message) =>
      !deferredMessageIds.has(String(message.id)) ||
      keptMessageIds.has(String(message.id)) ||
      message.delegatedCompletion !== undefined,
  );
  const subagents = projection.subagents.filter(
    (subagent) =>
      !deferredSubagentIds.has(String(subagent.id)) ||
      keptSubagentIds.has(String(subagent.id)) ||
      !TERMINAL_SUBAGENT_STATUSES.has(subagent.status) ||
      (subagent.runId !== null && runStatusById.get(String(subagent.runId)) !== "completed"),
  );

  const nextSummaries = activitySummaries.map((summary) => {
    const key = JSON.stringify([String(summary.sourceThreadId), String(summary.groupStartItemId)]);
    return deferredGroupKeys.has(key) ? { ...summary, deferredTurn: true as const } : summary;
  });

  return {
    projection: {
      ...projection,
      messages,
      subagents,
      turnItems,
      visibleTurnItems,
    },
    activitySummaries: nextSummaries,
  };
}
