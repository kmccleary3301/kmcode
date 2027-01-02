import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGuestMessage, ThreadGuestShare } from "@t3tools/contracts/guestShare";
import { isCompactionCommandMessage } from "@t3tools/contracts/orchestrationV2";
import {
  feedEntryHistoryEndOrdinal,
  LIVE_ACTIVITY_ROW_ID,
  terminalAnswerIds,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { threadHasCaughtUpTo } from "@t3tools/client-runtime/state/threads";
import { resolveUserMessageGrouping } from "@t3tools/client-runtime/user-message";
import { mFallback, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type {
  AcknowledgedThreadMessage,
  QueuedThreadMessage,
} from "../../state/thread-outbox-model";

const NO_MESSAGES: ReadonlyArray<QueuedThreadMessage> = [];

/**
 * A guest's message waiting for the owner's Send or Dismiss. It is a feed row, not the list
 * footer, so the feed follows it arriving and leaving the way it follows any row.
 */
export interface GuestPendingFeedEntry {
  readonly type: "guest-pending";
  readonly id: string;
  readonly createdAt: string;
  readonly guestName: string;
  readonly message: ThreadGuestMessage;
}

export type PendingThreadFeedEntry = ThreadFeedEntry & {
  readonly pendingMessage?: QueuedThreadMessage;
  readonly acknowledged?: boolean;
};

// An acknowledged row stops being pending once the thread catches up to it,
// even when the feed hides that message (a rolled-back or cancelled run).
export function selectPendingAcknowledgedMessages(
  acknowledged: ReadonlyArray<AcknowledgedThreadMessage>,
  thread: {
    readonly threadKey: string | null;
    readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
    readonly sequence: number;
    readonly projectedMessages: ReadonlyArray<{ readonly id: string }> | undefined;
  },
): ReadonlyArray<AcknowledgedThreadMessage> {
  return acknowledged.filter(
    (message) =>
      scopedThreadKey(message.environmentId, message.threadId) === thread.threadKey &&
      !thread.queuedMessages.some((queued) => queued.messageId === message.messageId) &&
      !threadHasCaughtUpTo(message, {
        sequence: thread.sequence,
        messages: thread.projectedMessages,
      }),
  );
}

/**
 * Sends the running turn will hold in the thread's queue. They belong to the queue's button from
 * the start: a bubble in the transcript would vanish as soon as the server answered. One that
 * failed to send stays in the transcript, where it can be edited.
 */
export function selectMessagesJoiningQueue(
  messages: ReadonlyArray<QueuedThreadMessage>,
  thread: {
    readonly busy: boolean;
    readonly connected: boolean;
    readonly retryingMessageIds: Readonly<Partial<Record<string, true>>>;
    /** The queue can list a message a moment before the thread reports it caught up. */
    readonly queuedRuns: ReadonlyArray<{ readonly message?: { readonly id: string } | undefined }>;
  },
): ReadonlyArray<QueuedThreadMessage> {
  if (!thread.busy || !thread.connected) return NO_MESSAGES;
  return messages.filter(
    (message) =>
      message.dispatchMode === "queue" &&
      message.creation === undefined &&
      !thread.retryingMessageIds[message.messageId] &&
      !thread.queuedRuns.some((run) => run.message?.id === message.messageId),
  );
}

/**
 * Holds the turn's fold slot while a sent message waits for its run, so the live "Working for"
 * row replaces it in place instead of being inserted.
 */
export interface PendingFoldFeedEntry {
  readonly type: "pending-fold";
  readonly id: string;
  readonly createdAt: string;
  readonly messageId: string;
  readonly reserve?: boolean;
  /** What the message waits for, once that is worth a line. */
  readonly label?: string;
  /** The agent it waits for, whose logo stands in the line. */
  readonly driver?: string | undefined;
  readonly starting?: boolean | undefined;
  /** When it was sent, on this device's clock. */
  readonly since?: number;
}

/** A row of the thread feed's list. */
export type ThreadFeedRow = PendingThreadFeedEntry | GuestPendingFeedEntry | PendingFoldFeedEntry;

export type GroupedThreadFeedRow = ThreadFeedRow & {
  readonly terminalAssistant: boolean;
  readonly failedRun: boolean;
  readonly userMessageGrouping: ReturnType<typeof resolveUserMessageGrouping>;
  /** A user message under a reply without a footer, whose margin would otherwise separate them. */
  readonly interruptsReply: boolean;
};

/** Whether this row is words from the agent. */
export const isReply = (
  row: ThreadFeedRow | undefined,
): row is Extract<ThreadFeedRow, { type: "message" }> =>
  row?.type === "message" && row.message.role === "assistant";

// A brief answer can fit entirely inside the wait-to-reply transition.
export function isBriefReply(row: ThreadFeedRow | undefined) {
  if (!isReply(row) || row.message.attachments.length > 0) return false;
  if (row.message.text.length > 80) return false;
  const text = row.message.text.trim();
  return text.length > 0 && !text.includes("\n");
}

export function adjacentAssistantReply(rows: readonly ThreadFeedRow[], index: number) {
  const row = rows[index];
  if (!isReply(row)) return false;
  const sameRun = (other: ThreadFeedRow | undefined) =>
    isReply(other) && other.message.runId === row.message.runId;
  return sameRun(rows[index - 1]) || sameRun(rows[index + 1]);
}

/** What stands under a prompt until its answer or first step. Null when nothing is on its way. */
/** What a message waits for, and the agent whose logo stands beside it. */
export interface AgentWait {
  readonly label: string;
  readonly driver: string | undefined;
  /** The agent says what it is doing, rather than the app that it waits. */
  readonly starting?: boolean | undefined;
}

/**
 * An agent that is still starting has no work to time yet. Under a prompt its line stands alone,
 * where the line for the message on its way was. `unstarted` is set until the run has its start.
 */
export function joinProviderStart(
  rows: readonly ThreadFeedRow[],
  unstarted: AgentWait | null,
): readonly ThreadFeedRow[] {
  const wait = rows.at(-1);
  if (wait?.type !== "thinking") return rows;
  const says =
    wait.providerStartingLabel === undefined
      ? unstarted
      : {
          label: wait.providerStartingLabel,
          driver: wait.providerStartingDriver,
          starting: true,
        };
  if (says === null) return rows;
  const fold = rows.at(-2);
  const timed = fold?.type === "run-fold" && fold.workingSince !== undefined && !fold.agents;
  const prompt = rows.at(timed ? -3 : -2);
  if (prompt?.type !== "message" || prompt.message.role !== "user") return rows;
  return [
    ...rows.slice(0, timed ? -2 : -1),
    {
      type: "pending-fold",
      id: `delivery:${prompt.id}`,
      messageId: prompt.id,
      createdAt: prompt.createdAt,
      ...says,
    },
  ];
}

export function waitingRows(rows: readonly ThreadFeedRow[]) {
  let first = rows.length;
  while (first > 0) {
    const row = rows[first - 1]!;
    if (
      row.type !== "thinking" &&
      row.type !== "pending-fold" &&
      !(row.type === "run-fold" && row.workingSince !== undefined)
    )
      break;
    first--;
  }
  const prompt = rows[first - 1];
  if (prompt?.type !== "message" || prompt.message.role !== "user") return null;
  return first < rows.length || prompt.pendingMessage !== undefined ? rows.slice(first) : null;
}

type WaitRow = Extract<GroupedThreadFeedRow, { type: "thinking" }>;
type LaunchStep = Extract<GroupedThreadFeedRow, { type: "activity-group" }>["activities"][number];

/** Words up for less than this were not read. What follows fades from the ones before them. */
const READ_MS = 120;

// LegendList can mount an inserted cell either in the data commit or just after it.
// A cell consumes its arrival once. Scrolling, a fold reopening or a thread switch
// must never restart a reply that is already on screen.
export class TranscriptArrivals {
  constructor(private readonly immediateConsecutiveReplies = false) {}

  private readonly known = new Set<string>();
  private readonly pending = new Map<string, { index: number; at: number }>();
  /** What the live row says, and what it said before that. */
  private words: { now: string; before: string; since: number; grows: boolean } | undefined;
  private waiting: { index: number; row: WaitRow; since: number } | null = null;
  private delivery: { messageId: string; label: string; driver: string; since: number } | null =
    null;
  /** The slot a wait gave up in the last commit. The steps below it come in after its own. */
  private handed: { index: number; at: number } | null = null;
  private launch: { id: string; step: LaunchStep; level: number; at: number } | null = null;
  /** The newest tool step, to tell how far it had faded in. */
  private tool: { id: string; at: number } | null = null;
  private rows: readonly GroupedThreadFeedRow[] = [];
  private successor: { id: string; wait: WaitRow; at: number; since: number } | null = null;
  private live = false;
  private initialized = false;
  private lastOrdinal = -1;

  private ordinal(row: GroupedThreadFeedRow) {
    return row.type === "guest-pending" || row.type === "pending-fold"
      ? undefined
      : feedEntryHistoryEndOrdinal(row);
  }

  private fresh(row: GroupedThreadFeedRow) {
    const ordinal = this.ordinal(row);
    return !this.known.has(row.id) && (ordinal === undefined || ordinal > this.lastOrdinal);
  }

  /** The words the reader last saw in the live row. The step that takes its place fades from them. */
  get said() {
    const { words } = this;
    return words && performance.now() - words.since < READ_MS ? words.before : words?.now;
  }

  /** A thought that [grows] stays the same line, however fast its words come. */
  say(now: string, grows = false) {
    if (now === this.words?.now) return;
    if (grows && this.words?.grows) this.words.now = now;
    else this.words = { now, before: this.said ?? now, since: performance.now(), grows };
  }

  // Capture the line actually on screen, not a provider update still being debounced.
  showDelivery(messageId: string, label: string, driver: string, since: number) {
    this.delivery = { messageId, label, driver, since };
  }

  replacesDelivery(rows: readonly GroupedThreadFeedRow[], index: number) {
    return this.delivery &&
      this.live &&
      this.delivery.messageId === rows[index - 1]?.id &&
      this.index(rows, index) !== null
      ? this.delivery
      : null;
  }

  showWait(index: number, row: WaitRow) {
    this.waiting = { index, row, since: this.waiting?.since ?? performance.now() };
  }

  /** How far the wait had faded in when its step came. */
  get waited() {
    const since = this.waiting?.since ?? this.successor?.since;
    return since === undefined ? 1 : Math.min(1, (performance.now() - since) / MOBILE_MOTION.enter);
  }

  followsWait(index: number) {
    if (this.waiting) return this.live && index > this.waiting.index;
    return (
      this.handed !== null &&
      index > this.handed.index &&
      performance.now() - this.handed.at <= MOBILE_MOTION.enter
    );
  }

  /** The step that started a group of agents and stood where the group stands now. */
  launching(rows: readonly GroupedThreadFeedRow[], index: number) {
    const { launch } = this;
    if (launch?.id === rows[index]?.id && launch)
      return performance.now() - launch.at <= MOBILE_MOTION.enter ? launch : null;
    return this.live ? this.launcher(rows, index) : null;
  }

  private launcher(rows: readonly GroupedThreadFeedRow[], index: number) {
    const row = rows[index];
    const before = this.rows[index];
    return row?.type === "activity-group" &&
      row.activities[0]?.projectedItem.item.type === "subagent" &&
      this.fresh(row) &&
      before?.type === "activity-group" &&
      before.activities.length === 1 &&
      before.activities[0]!.projectedItem.item.type === "dynamic_tool" &&
      !rows.some(({ id }) => id === before.id)
      ? {
          step: before.activities[0]!,
          level:
            this.tool?.id === before.id
              ? Math.min(1, (performance.now() - this.tool.at) / MOBILE_MOTION.appear)
              : 1,
        }
      : null;
  }

  // The replacement can mount either before or after the list commits the new data.
  // A second step in the same batch gets its own entrance.
  replacesWait(row: GroupedThreadFeedRow, index: number) {
    if (
      this.successor?.id === row.id &&
      performance.now() - this.successor.at <= MOBILE_MOTION.enter
    )
      return this.successor.wait;
    const wait = this.waiting;
    if (!this.live || !wait || index !== wait.index) return null;
    if (
      row.type !== "activity-group" &&
      row.type !== "opened-media" &&
      row.type !== "work-toggle" &&
      !isReply(row)
    )
      return null;
    const runId = row.type === "message" ? row.message.runId : row.runId;
    return (wait.row.runId === null || wait.row.runId === runId) &&
      (!this.known.has(row.id) || row.id === wait.row.id || row.id === LIVE_ACTIVITY_ROW_ID)
      ? wait.row
      : null;
  }

  commit(rows: readonly GroupedThreadFeedRow[], live: boolean) {
    const now = performance.now();
    if (!live) this.delivery = null;
    if (this.waiting) {
      const slot = this.waiting.index;
      const next = rows[slot];
      if (next?.type !== "thinking") {
        const wait = next && this.replacesWait(next, slot);
        if (wait) {
          this.successor = { id: next.id, wait, at: now, since: this.waiting.since };
          this.handed = { index: slot, at: now };
        }
        this.waiting = null;
      }
    }
    if (live || this.live) {
      for (let place = 0; place < rows.length; place++) {
        const launch = this.launcher(rows, place);
        if (launch) this.launch = { id: rows[place]!.id, ...launch, at: now };
      }
    }
    this.rows = rows;
    if (!live && !this.live) this.successor = null;
    let index = 0;
    let lastOrdinal = this.lastOrdinal;
    for (const row of rows) {
      if (this.initialized && (this.live || live) && this.fresh(row)) {
        this.pending.set(row.id, { index: index++, at: now });
        if (row.type === "activity-group") this.tool = { id: row.id, at: now };
      }
      this.known.add(row.id);
      lastOrdinal = Math.max(lastOrdinal, this.ordinal(row) ?? -1);
    }
    this.lastOrdinal = lastOrdinal;
    this.initialized = true;
    this.live = live;
    for (const [key, arrival] of this.pending) {
      if (now - arrival.at > MOBILE_MOTION.enter) this.pending.delete(key);
    }
  }

  index(rows: readonly GroupedThreadFeedRow[], index: number) {
    const row = rows[index];
    if (!row) return null;
    // A catch-up window can replace every visible line with complete replies.
    // Pacing each from an empty string leaves only the footer on screen. Give
    // consecutive packets their text at mount, including before the data commit.
    if (this.immediateConsecutiveReplies && adjacentAssistantReply(rows, index)) return null;
    if (this.live && this.fresh(row)) {
      let earlier = 0;
      while (index > 0 && earlier < MOBILE_MOTION.staggerLimit && this.fresh(rows[--index]!))
        earlier++;
      return earlier;
    }
    const arrival = this.pending.get(row.id);
    return arrival && performance.now() - arrival.at <= MOBILE_MOTION.enter ? arrival.index : null;
  }

  mounted(id: string) {
    if (this.successor?.id === id) this.successor = null;
    this.known.add(id);
    this.pending.delete(id);
  }
}

export function createThreadFeedGrouping() {
  const rows = new WeakMap<ThreadFeedRow, GroupedThreadFeedRow>();
  const ungrouped = resolveUserMessageGrouping(undefined, undefined, undefined);
  return (
    feed: ReadonlyArray<ThreadFeedRow>,
    options: {
      readonly separateWaitSlots?: boolean;
      readonly workflowOpeningMessageId?: string;
      readonly setupAnchorIndex?: number;
      readonly unfoldedFeed?: ReadonlyArray<ThreadFeedEntry>;
      readonly failedRunIds?: ReadonlySet<RunId>;
    },
  ): ReadonlyArray<GroupedThreadFeedRow> => {
    // Folding can hide the last answer. Only that answer owns the response's footer.
    const terminalAnswers = terminalAnswerIds(
      options.unfoldedFeed ?? feed.filter((entry) => entry.type === "message"),
    );
    const groupingMessage = (index: number) => {
      const entry = feed[index];
      return entry?.type === "message" &&
        entry.message.role === "user" &&
        !isCompactionCommandFeedEntry(entry) &&
        entry.message.id !== options.workflowOpeningMessageId
        ? entry.message
        : undefined;
    };
    return feed.map((entry, index) => {
      const message = groupingMessage(index);
      const grouping =
        message === undefined
          ? ungrouped
          : resolveUserMessageGrouping(
              message,
              index - 1 === options.setupAnchorIndex ? undefined : groupingMessage(index - 1),
              index === options.setupAnchorIndex ? undefined : groupingMessage(index + 1),
            );
      const assistant = isReply(entry) ? entry.message : null;
      const terminalAssistant = assistant !== null && terminalAnswers.has(assistant.id);
      const failedRun =
        terminalAssistant &&
        assistant.runId !== null &&
        options.failedRunIds?.has(assistant.runId) === true;
      const above = feed[index - 1];
      const interruptsReply =
        message !== undefined &&
        above !== undefined &&
        !grouping.groupedWithPrevious &&
        !(above.type === "message" && terminalAnswers.has(above.message.id));
      // When prose takes over a wait, another wait can appear below it in the
      // same commit. Reusing the old native cell there would hold it over the
      // replacement and clip the crossfade. Paging above keeps the slot intact.
      const id =
        options.separateWaitSlots && entry.type === "thinking"
          ? `${entry.id}:${above?.id ?? ""}`
          : entry.id;
      const previous = rows.get(entry);
      if (
        previous?.id === id &&
        previous.terminalAssistant === terminalAssistant &&
        previous.failedRun === failedRun &&
        previous.interruptsReply === interruptsReply &&
        previous.userMessageGrouping.groupedWithPrevious === grouping.groupedWithPrevious &&
        previous.userMessageGrouping.groupedWithNext === grouping.groupedWithNext &&
        previous.userMessageGrouping.continuesSteer === grouping.continuesSteer
      )
        return previous;
      const row = {
        ...entry,
        id,
        userMessageGrouping: grouping,
        terminalAssistant,
        failedRun,
        interruptsReply,
      };
      rows.set(entry, row);
      return row;
    });
  };
}

/** Waiting guest messages go after the transcript, oldest first. */
export function appendGuestPendingMessages(
  presentedFeed: ReadonlyArray<PendingThreadFeedEntry | PendingFoldFeedEntry>,
  share: ThreadGuestShare | null,
  resolve: MessageResolver = mFallback,
): ReadonlyArray<ThreadFeedRow> {
  const pending = share?.messages.filter((message) => message.status === "pending") ?? [];
  if (share === null || pending.length === 0) return presentedFeed;
  const guestName = share.guestName ?? resolve(msg("Guest"));
  return [
    ...presentedFeed,
    ...pending.map((message): GuestPendingFeedEntry => ({
      type: "guest-pending",
      id: `guest-pending:${message.id}`,
      createdAt: message.submittedAt,
      guestName,
      message,
    })),
  ];
}

export function appendPendingThreadMessages(
  presentedFeed: ReadonlyArray<ThreadFeedEntry>,
  feed: ReadonlyArray<ThreadFeedEntry>,
  queuedMessages: ReadonlyArray<QueuedThreadMessage>,
): ReadonlyArray<PendingThreadFeedEntry> {
  if (queuedMessages.length === 0) return presentedFeed;
  const deliveredIds = new Set(
    feed.flatMap((entry) => (entry.type === "message" ? [entry.message.id] : [])),
  );
  return [
    ...presentedFeed.map((entry): PendingThreadFeedEntry => {
      const pendingMessage = queuedMessages.find(
        (message) => message.creation !== undefined && message.messageId === entry.id,
      );
      return pendingMessage ? { ...entry, pendingMessage, acknowledged: false } : entry;
    }),
    ...queuedMessages
      .filter((message) => !deliveredIds.has(message.messageId))
      .map((pendingMessage): PendingThreadFeedEntry => ({
        type: "message",
        id: pendingMessage.messageId,
        createdAt: pendingMessage.createdAt,
        pendingMessage,
        message: {
          id: pendingMessage.messageId,
          role: "user",
          text: pendingMessage.text,
          attachments: [],
          context: pendingMessage.context,
          createdAt: pendingMessage.createdAt,
          updatedAt: pendingMessage.createdAt,
          runId: null,
          streaming: false,
          visibility: "local",
          sourceThreadId: pendingMessage.threadId,
        },
      })),
  ];
}

/**
 * Messages the server accepted but has not projected yet. A new thread's first message stays
 * anchored until the server's copy loads, and keeps its local attachments so its media does
 * not drop out of the feed in between.
 */
export function appendAcceptedThreadMessages(
  feed: ReadonlyArray<ThreadFeedEntry>,
  acknowledged: ReadonlyArray<QueuedThreadMessage>,
  creation: QueuedThreadMessage | null,
): ReadonlyArray<PendingThreadFeedEntry> {
  const accepted =
    creation === null || acknowledged.some((message) => message.messageId === creation.messageId)
      ? acknowledged
      : [...acknowledged, creation];
  if (accepted.length === 0) return feed;
  return appendPendingThreadMessages(feed, feed, accepted).map((entry) =>
    entry.pendingMessage ? { ...entry, acknowledged: true } : entry,
  );
}

/**
 * Ends the feed with the rows a starting run will fill, while its last row is a sent message no
 * run has picked up: the fold slot and the live activity row, under the activity row's own key.
 * The run's rows then replace them in place instead of being inserted. The server's copy of the
 * message lands before its run does, so the rows also bridge that gap.
 */
export function createPendingTurnAppender() {
  let shownFor: string | null = null;
  let fold: PendingFoldFeedEntry | null = null;
  let activity: Extract<ThreadFeedEntry, { readonly type: "thinking" }> | null = null;
  return (
    feed: ReadonlyArray<PendingThreadFeedEntry>,
    options: { readonly zen: boolean; readonly startedRunId: RunId | null },
    resolve: MessageResolver = mFallback,
  ): ReadonlyArray<PendingThreadFeedEntry | PendingFoldFeedEntry> => {
    const last = feed.at(-1);
    if (
      last?.type !== "message" ||
      last.message.role !== "user" ||
      (last.pendingMessage === undefined
        ? shownFor !== last.id ||
          last.message.runId === null ||
          last.message.runId === options.startedRunId
        : last.pendingMessage.creation !== undefined) ||
      isCompactionCommandMessage(last.message) ||
      feed.some(
        (entry) =>
          (entry.type === "run-fold" && entry.workingSince !== undefined) ||
          entry.type === "thinking",
      )
    ) {
      return feed;
    }
    const label =
      last.pendingMessage === undefined || last.acknowledged
        ? resolve(msg("Starting…"))
        : resolve(msg("Sending…"));
    const sameMessage = shownFor === last.id;
    shownFor = last.id;
    if (activity === null || !sameMessage || activity.label !== label) {
      activity = {
        type: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: activity !== null && sameMessage ? activity.createdAt : last.createdAt,
        runId: null,
        label,
      };
    }
    if (options.zen) return [...feed, activity];
    if (fold?.messageId !== last.id) {
      fold = {
        type: "pending-fold",
        id: `pending-fold:${last.id}`,
        createdAt: last.createdAt,
        messageId: last.id,
      };
    }
    return [...feed, fold, activity];
  };
}

export function isCompactionCommandFeedEntry(entry: PendingThreadFeedEntry): boolean {
  return (
    entry.type === "message" &&
    entry.pendingMessage === undefined &&
    isCompactionCommandMessage(entry.message)
  );
}
