// oxlint-disable effecttsgo/global-date -- Clients call this from React handlers and store snapshots, outside an Effect runtime.
import type { MessageId } from "@t3tools/contracts/baseSchemas";

import {
  messageFoldRunId,
  threadFeedEntryMatchesSource,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
} from "./work-log/threadFeed.ts";

// A palette message result opens its thread at that message. The thread
// screen reads the request while it shows that thread, and finishes it once
// the feed is there or the message cannot be found. A request whose thread
// never showed lapses, so a later plain open does not jump, as on web.
const PENDING_JUMP_MS = 30_000;
export interface ThreadMessageJump {
  readonly messageId: MessageId;
  /** What to show of the message: a search snippet or a quote. */
  readonly text?: string | undefined;
}
let pending: (ThreadMessageJump & { readonly threadKey: string; readonly at: number }) | null =
  null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function requestThreadMessageJump(
  threadKey: string,
  messageId: MessageId,
  text?: string,
): void {
  pending = { threadKey, messageId, text, at: Date.now() };
  notify();
}

/** The message this thread should open at, if a palette pick asked for one. */
export function pendingThreadMessageJump(threadKey: string): ThreadMessageJump | null {
  return pending?.threadKey === threadKey && Date.now() - pending.at < PENDING_JUMP_MS
    ? pending
    : null;
}

const flat = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * How far down `message` a jump's text starts, from 0 to 1, when a line holds about `columns`
 * letters. Zero when it is not in there.
 */
export function threadMessageJumpProgress(
  message: string,
  text: string | undefined,
  columns: number,
): number {
  const lines = message.split("\n").map(flat);
  const at = lines
    .filter(Boolean)
    .join(" ")
    .indexOf(flat(text?.replace(/^…|…$/g, "") ?? ""));
  if (at <= 0) return 0;
  let from = 0;
  let rows = 0;
  let above = 0;
  for (const line of lines) {
    if (line && from <= at) above = rows + Math.floor((at - from) / columns);
    if (line) from += line.length + 1;
    rows += line ? Math.ceil(line.length / columns) : 0.5;
  }
  return above / rows;
}

export function finishThreadMessageJump(threadKey: string): void {
  if (pending?.threadKey !== threadKey) return;
  pending = null;
  notify();
}

export function subscribeThreadMessageJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What a timeline does next to show the message or tool item a jump names. */
export function threadMessageJumpStep(input: {
  readonly sourceId: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly presented: ReadonlyArray<ThreadFeedEntry>;
  readonly latestRun: ThreadFeedLatestRun | null;
}) {
  const { sourceId, feed, presented, latestRun } = input;
  const entry = presented.find((row) => threadFeedEntryMatchesSource(row, sourceId));
  if (entry) return { _tag: "show", entry } as const;
  if (!feed.some((row) => threadFeedEntryMatchesSource(row, sourceId))) {
    return { _tag: "load" } as const;
  }
  const runId = messageFoldRunId(feed, sourceId, presented, latestRun);
  const fold = presented.find(
    (row): row is Extract<ThreadFeedEntry, { type: "run-fold" }> =>
      row.type === "run-fold" && row.runId === runId && !row.expanded,
  );
  return fold ? ({ _tag: "unfold", fold } as const) : ({ _tag: "hidden" } as const);
}
