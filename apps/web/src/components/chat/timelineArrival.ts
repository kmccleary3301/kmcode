import { createContext, use, useLayoutEffect, useState } from "react";
import type { TimelineEntry } from "../../session-logic";
import { ARRIVE_MS, MAX_ROW_DELAY_MS, ROW_STAGGER_MS } from "~/lib/motion";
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

/** Keep the current status until a new thought lives long enough to open its own trace. */
export function useThoughtArrival(
  entries: readonly TimelineEntry[],
  identity: string,
  enabled: boolean,
) {
  const latest = entries.findLast(
    (entry) => entry.kind === "work" && entry.entry.itemType === "reasoning",
  );
  const id = latest?.id;
  const [observed, setObserved] = useState({ identity, id, arriving: false });
  const changed = identity !== observed.identity || id !== observed.id;
  const atEnd = latest === entries.at(-1);
  // Leaving live follow exposes the current step. Returning must not start its reveal again.
  const arriving = changed
    ? enabled && identity === observed.identity && id !== undefined
    : observed.arriving && (enabled || !atEnd);
  if (changed || arriving !== observed.arriving) setObserved({ identity, id, arriving });
  const pending = arriving && atEnd;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A completed step never opens a trace just to fold it again.
  useLayoutEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(
      () => setObserved({ identity, id, arriving: false }),
      ARRIVE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [id, identity, pending]);

  return {
    timelineEntries: pending ? entries.slice(0, -1) : entries,
    holdThoughtClosed: arriving,
  };
}

export type LiveStepRow = Extract<MessagesTimelineRow, { kind: "work-live" }>;

type Wait = Extract<MessagesTimelineRow, { kind: "thinking" }>;
const visibleWaits = new WeakSet<Wait>();
export function showWait(row: Wait) {
  visibleWaits.add(row);
}

export interface Arrival {
  readonly wait?: Wait;
  readonly continuingWait?: boolean;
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
      const samePrompt = rows[lastPrompt]?.id === source[previousPrompt]?.id;
      const appended = tail !== lastEntry || !samePrompt;
      const wait = source.at(-1);
      const nextWait = rows.at(-1);
      // A reply takes over the wait's slot. Steps inserted above a wait that
      // remains visible must not start a second delayed copy below them.
      // A fold can put a new turn's reply at the old wait's exact index.
      const visibleWait =
        samePrompt &&
        wait?.kind === "thinking" &&
        !wait.groupId &&
        (!wait.waits || visibleWaits.has(wait) || arrivals.get(wait.id)?.continuingWait);
      const continues =
        visibleWait &&
        nextWait?.kind === "thinking" &&
        !nextWait.groupId &&
        rows.at(-2)?.kind !== "message" &&
        (rows.at(-2)?.id !== source.at(-2)?.id || arrivals.get(nextWait.id)?.continuingWait);
      let index = 0;
      for (const row of rows.slice(lastPrompt + 1)) {
        const pending = samePrompt ? arrivals.get(row.id) : undefined;
        if (continues && row === nextWait) next.set(row.id, { delay: 0, continuingWait: true });
        else if (pending && !displayed.has(pending)) next.set(row.id, pending);
        else if (previous.has(row.id) || row.kind === "thinking") continue;
        else {
          const settled = steps.find((step) => standsFor(row, step));
          if (settled) next.set(row.id, { delay: 0, settled });
          else if (appended || working !== live) {
            const replacesWait =
              ((row.kind === "message" && row.message.role === "assistant") ||
                (row.kind === "work" && !row.isExpandedToolGroup) ||
                row.kind === "work-toggle") &&
              visibleWait &&
              !continues &&
              rows[source.length - 1] === row;
            next.set(row.id, {
              delay: Math.min(index++ * ROW_STAGGER_MS, MAX_ROW_DELAY_MS),
              ...(replacesWait && { wait }),
            });
          }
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
