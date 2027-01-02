import { createContext, use, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { TimelineEntry } from "../../session-logic";
import { ARRIVE_MS, FADE_WAIT_MS, MAX_ROW_DELAY_MS, ROW_STAGGER_MS } from "~/lib/motion";
import { useStreamingReveal } from "~/lib/useStreamingReveal";
import { TimelineRowCtx } from "./timelineRowContext";
import type { RunId } from "@t3tools/contracts";
import {
  timelineEntryRunId,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";

/** The page lifts to make room for the header. Its words wait until the room is wide enough. */
const HEADER_DELAY_MS = 120;
/** A message often lands just before its header is known. The wait under it lets that come first. */
const LONE_WAIT_MS = 160;

// The network and the projection keep advancing. Only the rendered suffix waits for its
// own submission. Keys are client-generated message UUIDs, retained by the canonical echo.
let flights = new Map<string, Wait>();
const attempts = new Map<
  string,
  { started: number; instant: boolean; received?: boolean; visit?: string }
>();

export function beginDelivery(id: string, instant: boolean) {
  attempts.set(id, { started: Date.now(), instant });
  // No historical send needs to play a confirmation again.
  if (attempts.size > 64) attempts.delete(attempts.keys().next().value!);
}

export function endDelivery(id: string) {
  attempts.delete(id);
}

type Prompt = Extract<MessagesTimelineRow, { kind: "message" }>;

/** The server initially creates a completed item even before it writes to the
 * provider. Only the explicit, correlated receipt is evidence of consumption. */
export function agentAccepted(prompt: Prompt) {
  const item = prompt.projectedItem?.item;
  return (
    item?.type === "user_message" &&
    item.messageId === prompt.message.id &&
    item.status === "completed" &&
    "agentAcceptedAt" in item &&
    item.agentAcceptedAt != null
  );
}

/** Whether a message of the reader's own is still on its way to its agent. */
function waits(prompt: Prompt) {
  const status = prompt.projectedItem?.item.status;
  if (status === "cancelled" || status === "failed") return false;
  const attempt = attempts.get(prompt.message.id);
  // It lands first, so the reader sees the color come.
  if (attempt && flights.has(prompt.message.id)) return true;
  if (attempt?.received || agentAccepted(prompt)) return false;
  return status === "pending" || attempt !== undefined;
}

/** Longer than the smoke takes to thin out in motion.css. */
const CLEARED_MS = 1100;

/** A message of the reader's own is muted from its send until its agent has it. */
export function useSentWait(prompt: Prompt, own: boolean) {
  const waiting = useSyncExternalStore(subscribe, () => own && waits(prompt));
  const [shown, setShown] = useState(waiting);
  if (waiting && !shown) setShown(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The grey stays on the page until the color has come through it.
  useLayoutEffect(() => {
    if (waiting || !shown) return;
    const timer = window.setTimeout(() => setShown(false), CLEARED_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, shown]);
  return waiting ? "waiting" : shown ? "clear" : undefined;
}

/**
 * Puts every copy of the grey at the same point of its drift, so one can stand in for another. CSS
 * works it out from the time. Asking for the animations here would lay out the page mid-flight.
 */
export function joinDrift(within: HTMLElement | null) {
  if (!within) return;
  const now = `${Number(document.timeline.currentTime)}ms`;
  within.style.setProperty("--drift-at", now);
  for (const smoke of within.querySelectorAll<HTMLElement>("[data-sent-smoke]"))
    smoke.style.setProperty("--drift-at", now);
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** For a hold that began after the rows on their way to the page were made. */
export const presentHeldRows = () => {
  for (const listener of listeners) listener();
};

export function holdPromptResponse(id: string, height = 36) {
  const slot: Wait = { kind: "thinking", id: "landing:" + id, createdAt: null, reserved: height };
  flights = new Map(flights).set(id, slot);
  return () => {
    if (flights.get(id) !== slot) return;
    flights = new Map(flights);
    flights.delete(id);
    presentHeldRows();
  };
}

// Keep a later input visible even when the response above it is still held.
function reserveResponses(rows: MessagesTimelineRow[], held: ReadonlyMap<string, Wait>) {
  if (!held.size) return rows;
  let result: MessagesTimelineRow[] | undefined;
  let hidden = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "message" && row.message.role === "user") {
      const slot = held.get(row.message.id);
      hidden = !!slot;
      if (slot) {
        result ??= rows.slice(0, i);
        result.push(row, slot);
        continue;
      }
    }
    if (!hidden) result?.push(row);
  }
  return result ?? rows;
}

// A running shell can precede the agent's receipt by seconds. The sidebar and the
// transcript should agree while a delivery row owns the active turn.
const deliveries = new Set<string>();
export function useAwaitingAgent(identity: string) {
  return useSyncExternalStore(subscribe, () => deliveries.has(identity));
}

export function usePresentedRows(
  source: MessagesTimelineRow[],
  working: boolean,
  identity: string,
  runningRunId: string | null,
) {
  const held = useSyncExternalStore(subscribe, () => flights);
  const rows = reserveResponses(source, held);
  const index = rows.findLastIndex((row) => row.kind === "message" && row.message.role === "user");
  const prompt = rows[index];
  const id = prompt?.kind === "message" ? prompt.message.id : undefined;
  const current = id ? attempts.get(id) : undefined;
  // A second send must not clear the first pending receipt. End them together on navigation.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track only committed attempts for the lifetime of this visit.
  useLayoutEffect(() => {
    if (!id) return;
    const committed = attempts.get(id);
    if (committed) attempts.set(id, { ...committed, visit: identity });
  }, [id, identity]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Not every agent says that it has a message. Work after it says the same.
  useLayoutEffect(() => {
    if (!attempts.size) return;
    let answered = false;
    let received = false;
    for (const row of source.toReversed()) {
      if (row.kind !== "message" || row.message.role !== "user") {
        if (row.kind !== "working" && row.kind !== "thinking") answered = true;
        continue;
      }
      const attempt = attempts.get(row.message.id);
      // A turn goes on without a message sent into it, until it is read.
      if (attempt && !attempt.received && answered && row.projectedItem?.item.status !== "pending")
        attempt.received = received = true;
      answered = false;
    }
    if (received) presentHeldRows();
  }, [source]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Do not replay a sign after leaving the conversation.
  useLayoutEffect(
    () => () => {
      for (const [key, attempt] of attempts) if (attempt.visit === identity) endDelivery(key);
    },
    [identity],
  );
  const presented =
    current && working && prompt?.kind === "message" && !held.has(prompt.message.id)
      ? withDelivery(rows, index, prompt, runningRunId, current.started)
      : rows;
  const last = presented.at(-1);
  const pending =
    (id !== undefined && held.has(id) && !rows.some((row) => row.kind === "working")) ||
    (last?.kind === "thinking" && last.deliveryStartedAt !== undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only a mounted transcript can hold the sidebar in its delivery phase.
  useLayoutEffect(() => {
    if (!pending) return;
    deliveries.add(identity);
    presentHeldRows();
    return () => {
      deliveries.delete(identity);
      presentHeldRows();
    };
  }, [identity, pending]);
  return presented;
}

function withDelivery(
  rows: MessagesTimelineRow[],
  index: number,
  prompt: Prompt,
  runningRunId: string | null,
  started: number,
): MessagesTimelineRow[] {
  // Once its run is under way the ordinary working line says more than a delivery status. While its
  // agent starts, that line could only stand at zero.
  const tail = rows.slice(index + 1);
  const runId = prompt.projectedItem?.item.runId;
  if (
    (agentAccepted(prompt) || (runId != null && runId === runningRunId)) &&
    !tail.some((row) => row.kind === "working" && row.unstarted)
  )
    return rows;
  if (
    !tail.every(
      (row) =>
        (row.kind === "working" && !row.agents && !row.compacting) ||
        (row.kind === "thinking" && !row.groupId && !row.label),
    )
  )
    return rows;
  const status: Wait = {
    kind: "thinking",
    id: "delivery:" + prompt.message.id,
    createdAt: null,
    deliveryStartedAt: started,
    ...(prompt.projectedItem === undefined ? {} : { deliverySaved: true as const }),
  };
  return [...rows.slice(0, index + 1), status];
}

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
    (entry) =>
      entry.kind === "work" &&
      entry.entry.itemType === "reasoning" &&
      workEntryIsVisibleInGroup(entry.entry),
  );
  const id = latest?.id;
  const [observed, setObserved] = useState({ identity, id, arriving: false });
  const changed = identity !== observed.identity || id !== observed.id;
  const atEnd = latest === entries.at(-1);
  // Leaving live follow exposes the current step. Returning must not start its reveal again.
  const arriving = changed
    ? enabled &&
      identity === observed.identity &&
      id !== undefined &&
      !(
        flights.size &&
        flights.has(
          entries.findLast((entry) => entry.kind === "message" && entry.message.role === "user")
            ?.id ?? "",
        )
      )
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
const visibleWaits = new WeakMap<Wait, number>();
export function showWait(row: Wait) {
  visibleWaits.set(row, performance.now());
}

/** Arrivals whose delay is over. A wait that never showed must not fade out under what replaces it. */
const begun = new WeakMap<Arrival, number>();
export function beginArrival(arrival: Arrival) {
  begun.set(arrival, performance.now());
}

/** How much of a wait that began to fade in at `since` can be seen by now. */
function shownBy(since: number | undefined) {
  if (since === undefined) return 1;
  const part = Math.min(1, (performance.now() - since) / ARRIVE_MS);
  return part * (2 - part);
}
/** A wait fainter than this was never there for the reader. */
const LEAST_SEEN = 0.2;

export interface Arrival {
  readonly afterLanding?: boolean;
  readonly wait?: Wait;
  /** The opacity the wait had come to. It leaves from there. */
  readonly waitShown?: number;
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

interface RunInView {
  readonly latestRun: TimelineLatestRun | null;
  readonly runningRunId: RunId | null;
  readonly activeTurnStartedAt: string | null;
}

/**
 * A queued message's run starts a moment before the message is there. Until then the page is still
 * about the turn before it, so its header keeps its time instead of starting over at zero.
 */
export function createRunHandover() {
  let shown: RunInView | undefined;
  let thread: string | undefined;
  let prompt: string | undefined;
  return (
    { latestRun, runningRunId, activeTurnStartedAt }: RunInView,
    identity: string,
    working: boolean,
    entries: readonly TimelineEntry[],
  ): RunInView => {
    const last = entries.findLast(
      (entry) => entry.kind === "message" && entry.message.role === "user",
    )?.id;
    const next = latestRun?.runId;
    if (
      shown?.latestRun &&
      working &&
      thread === identity &&
      prompt === last &&
      next !== undefined &&
      next !== shown.latestRun.runId &&
      !entries.some((entry) => timelineEntryRunId(entry) === next)
    )
      return shown;
    thread = identity;
    prompt = last;
    const same =
      shown?.latestRun === latestRun &&
      shown.runningRunId === runningRunId &&
      shown.activeTurnStartedAt === activeTurnStartedAt;
    const view = same && shown ? shown : { latestRun, runningRunId, activeTurnStartedAt };
    shown = working ? view : undefined;
    return view;
  };
}

export function createTimelineArrivals() {
  let thread: string | undefined;
  let source: readonly MessagesTimelineRow[] = [];
  let working = false;
  let tail: string | undefined;
  let waiting: Arrival | undefined;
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
    const last = source.at(-1);
    const landed = last?.kind === "thinking" && last.reserved && rows.at(-1) !== last;
    if (enabled && thread === identity && (live || working || landed)) {
      const lastPrompt = rows.findLastIndex(
        (row) => row.kind === "message" && row.message.role === "user",
      );
      const instant = attempts.get(rows[lastPrompt]?.id ?? "")?.instant;
      const previousPrompt = source.findLastIndex(
        (row) => row.kind === "message" && row.message.role === "user",
      );
      const previous = new Map(source.slice(previousPrompt + 1).map((row) => [row.id, row.kind]));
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
        !wait.reserved &&
        wait.deliveryStartedAt === undefined &&
        !wait.groupId &&
        (!waiting || begun.has(waiting)) &&
        (!wait.waits || visibleWaits.has(wait) || arrivals.get(wait.id)?.continuingWait);
      const waitShown = shownBy(
        wait?.kind === "thinking" && wait.waits
          ? visibleWaits.get(wait)
          : waiting && begun.get(waiting),
      );
      const continues =
        visibleWait &&
        nextWait?.kind === "thinking" &&
        !nextWait.groupId &&
        rows.at(-2)?.kind !== "message" &&
        (rows.at(-2)?.id !== source.at(-2)?.id || arrivals.get(nextWait.id)?.continuingWait);
      // The line that said where the message was hands its place over. It fades out right there.
      const delivered =
        samePrompt && wait?.kind === "thinking" && wait.deliveryStartedAt !== undefined;
      const headerDelay = delivered ? FADE_WAIT_MS : HEADER_DELAY_MS;
      let index = 0;
      let opened = false;
      for (const row of rows.slice(lastPrompt + 1)) {
        // A wait and the activity that replaces it can share the live slot.
        const existing = previous.get(row.id) === row.kind;
        const pending = samePrompt && existing ? arrivals.get(row.id) : undefined;
        if (instant || (row.kind === "thinking" && row.reserved)) continue;
        if (landed && samePrompt) {
          const alone =
            row.kind === "thinking" &&
            !rows.some((other, at) => at > lastPrompt && other.kind === "working");
          const delay = alone ? LONE_WAIT_MS : 30 + Math.min(index++, 2) * ROW_STAGGER_MS;
          next.set(row.id, { delay, afterLanding: true });
        } else if (continues && row === nextWait)
          next.set(row.id, { delay: 0, continuingWait: true });
        else if (pending && !displayed.has(pending)) next.set(row.id, pending);
        else if (existing) continue;
        else if (row.kind === "thinking") {
          // After a step it waits by its own rule, and a group's disclosure is on the page already.
          if (row.waits || row.groupId) continue;
          next.set(row.id, {
            delay: opened ? Math.max(140, headerDelay + ROW_STAGGER_MS) : LONE_WAIT_MS,
          });
        } else {
          const settled = steps.find((step) => standsFor(row, step));
          if (settled) next.set(row.id, { delay: 0, settled });
          // "Working for" opens a place over the line that already waits, with no new entry to
          // announce it. It shows once there is room.
          else if (row.kind === "working") {
            opened = true;
            next.set(row.id, { delay: headerDelay });
          } else if (appended || working !== live || previous.get(row.id) === "thinking") {
            const replacesWait =
              ((row.kind === "message" && row.message.role === "assistant") ||
                (row.kind === "work" && !row.isExpandedToolGroup) ||
                row.kind === "work-live" ||
                row.kind === "work-toggle" ||
                (row.kind === "opened-media" && row.titled)) &&
              visibleWait &&
              waitShown > LEAST_SEEN &&
              !continues &&
              rows[source.length - 1] === row;
            next.set(row.id, {
              delay: Math.min(index++ * ROW_STAGGER_MS, MAX_ROW_DELAY_MS),
              ...(replacesWait && { wait, waitShown }),
            });
          }
        }
      }
    }
    const line = rows.at(-1);
    const given = line?.kind === "thinking" ? next.get(line.id) : undefined;
    if (given) waiting = given.continuingWait ? undefined : given;
    else if (line?.kind !== "thinking" || line.id !== last?.id) waiting = undefined;
    tail = lastEntry;
    thread = identity;
    working = live;
    source = rows;
    arrivals = next;
    return arrivals;
  };
}
