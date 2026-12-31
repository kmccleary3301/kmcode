import type { MessageId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/** A reply that has not drawn its end by then holds nothing back any longer. */
export const TURN_END_HOLD_MS = 800;

type Rows = MessagesTimelineRow[];
type MessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;

const isMessage = (row: MessagesTimelineRow, role: "assistant" | "user"): row is MessageRow =>
  row.kind === "message" && row.message.role === role;

const messageRow = (rows: Rows, id: MessageId) =>
  rows.find((row): row is MessageRow => row.kind === "message" && row.message.id === id);

/** Replay can cross into the next prompt in one paint. A real send always takes priority. */
function turnEnded(before: Rows, after: Rows, replay: boolean) {
  const works = (row: MessagesTimelineRow) => row.kind === "working";
  // The room kept under a prompt on its way in is where its work comes back.
  const goesOn = (row: MessagesTimelineRow) =>
    works(row) || (row.kind === "thinking" && !!row.reserved);
  const lastSent = (rows: Rows) => rows.findLast((row) => isMessage(row, "user"))?.id;
  return (
    before.some(works) && (lastSent(before) === lastSent(after) ? !after.some(goesOn) : replay)
  );
}

interface HeldRows {
  readonly rows: Rows;
  /** The reply the rows wait for. */
  readonly waitsFor: MessageId | null;
}

/**
 * A reply's last blocks are drawn in a worker, a frame or two after the turn is over. Until then
 * the turn's steps, its status line and the space under the reply stay as they were, so that the
 * whole end of a turn is one change.
 */
export function createTurnEndHold() {
  let identity = "";
  let source: Rows = [];
  let wasReplay = false;
  let lastDrawn: MessageId | null = null;
  let settling: MessageId | null = null;
  let base: Rows | null = null;
  let held: HeldRows = { rows: source, waitsFor: null };
  return (rows: Rows, nextIdentity: string, drawn: MessageId | null, replay = false): HeldRows => {
    const sameList = identity === nextIdentity;
    if (sameList && source === rows && lastDrawn === drawn && replay === wasReplay) return held;
    wasReplay = replay;
    if (!sameList) {
      settling = null;
      base = null;
    } else if (source !== rows && !base) {
      const live = source.findLast((row) => isMessage(row, "assistant"));
      if (live?.kind === "message" && live.message.streaming)
        settling = messageRow(rows, live.message.id)?.message.streaming ? null : live.message.id;
      // A complete reply can still be revealing its first words when the turn ends.
      const ended = turnEnded(source, rows, replay);
      const latest = rows.findLast((row) => isMessage(row, "assistant"));
      if (
        !ended &&
        latest?.kind === "message" &&
        latest.id !== live?.id &&
        rows.some((row) => row.kind === "working")
      )
        settling = latest.message.streaming ? null : latest.message.id;
      if (settling !== null && ended) base = held.rows;
    }
    if (settling === drawn) settling = null;
    if (settling === null || (base !== null && !turnEnded(base, rows, replay))) base = null;
    identity = nextIdentity;
    source = rows;
    lastDrawn = drawn;
    const reply = base !== null && settling !== null ? messageRow(rows, settling) : undefined;
    held =
      base !== null && reply !== undefined
        ? {
            rows: base.map((row) =>
              isMessage(row, "assistant") && row.message.id === settling
                ? {
                    ...row,
                    message: reply.message,
                    ...(reply.projectedItem && { projectedItem: reply.projectedItem }),
                  }
                : row,
            ),
            waitsFor: settling,
          }
        : { rows, waitsFor: null };
    return held;
  };
}

export function useTurnEndHold(rows: Rows, identity: string, replay = false) {
  const [project] = useState(createTurnEndHold);
  const [drawn, onReplyDrawn] = useState<MessageId | null>(null);
  const held = project(rows, identity, drawn, replay);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bounds the wait for the reply's renderer in time.
  useEffect(() => {
    if (held.waitsFor === null) return;
    const timer = window.setTimeout(onReplyDrawn, TURN_END_HOLD_MS, held.waitsFor);
    return () => window.clearTimeout(timer);
  }, [held.waitsFor]);
  return { rows: held.rows, onReplyDrawn, holding: held.waitsFor !== null };
}
