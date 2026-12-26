import { createContext, use, useLayoutEffect, useState } from "react";
import { useStreamingReveal } from "~/lib/useStreamingReveal";
import { TimelineRowCtx } from "./timelineRowContext";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export const TimelineArrivalCtx = createContext(false);

export function useTranscriptReveal(text: string, streaming: boolean, fetched = false) {
  const ctx = use(TimelineRowCtx);
  return useStreamingReveal(text, {
    arriving: use(TimelineArrivalCtx),
    streaming,
    plain: ctx.instantText || fetched,
    speed: ctx.replaySpeed,
  });
}

export type LiveStepRow = Extract<MessagesTimelineRow, { kind: "work-live" }>;

export interface Arrival {
  readonly delay: number;
  /** The step this row now stands for: it is on screen already, so only its label changes. */
  readonly settled?: LiveStepRow;
}

function standsFor(row: MessagesTimelineRow, step: LiveStepRow) {
  if (row.kind === "work")
    return (
      !row.isExpandedToolGroup &&
      step.entry.itemType === "reasoning" &&
      row.groupedEntries[0]?.id === step.entry.id
    );
  return (row.kind === "work-live" || row.kind === "work-toggle") && row.groupId === step.groupId;
}

const displayed = new WeakSet<Arrival>();

/** The list may mount a row a commit later, or mount it again after scrolling. */
export function useRowArrival(arrival: Arrival | undefined) {
  const [first] = useState(() => (arrival && !displayed.has(arrival) ? arrival : undefined));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Record only committed arrivals, never speculative renders.
  useLayoutEffect(() => {
    if (first) displayed.add(first);
  }, [first]);
  return first;
}

export function createTimelineArrivals() {
  let thread: string | undefined;
  let source: readonly MessagesTimelineRow[] = [];
  let working = false;
  let tail: string | undefined;
  let arrivals = new Map<string, Arrival>();
  return (
    rows: readonly MessagesTimelineRow[],
    identity: string,
    live: boolean,
    enabled: boolean,
    lastEntry: string | undefined,
  ) => {
    if (thread === identity && rows === source && working === live && (enabled || !arrivals.size))
      return arrivals;
    const next = new Map<string, Arrival>();
    if (enabled && thread === identity && (live || working)) {
      const lastPrompt = rows.findLastIndex(
        (row) => row.kind === "message" && row.message.role === "user",
      );
      const previousPrompt = source.findLastIndex(
        (row) => row.kind === "message" && row.message.role === "user",
      );
      const previous = new Set(source.slice(previousPrompt + 1).map((row) => row.id));
      const steps = source.filter((row): row is LiveStepRow => row.kind === "work-live");
      const appended = tail !== lastEntry;
      let index = 0;
      for (const row of rows.slice(lastPrompt + 1)) {
        const pending = arrivals.get(row.id);
        if (pending && !displayed.has(pending)) next.set(row.id, pending);
        else if (previous.has(row.id) || row.kind === "thinking") continue;
        else {
          const settled = steps.find((step) => standsFor(row, step));
          if (settled) next.set(row.id, { delay: 0, settled });
          else if (appended || working !== live)
            next.set(row.id, { delay: Math.min(index++, 4) * 36 });
        }
      }
    }
    tail = lastEntry;
    thread = identity;
    working = live;
    source = rows;
    arrivals = next;
    return arrivals;
  };
}
