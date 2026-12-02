import type { PullRequestTrace, PullRequestTraceSpan } from "@t3tools/contracts";

export interface TraceWindow {
  readonly start: number;
  readonly end: number;
}

export interface TraceAxis {
  readonly originMs: number;
  readonly spanMs: number;
  /** Current time while any span is still running; null once the trace has settled. */
  readonly nowMs: number | null;
}

export interface TraceAxisTick {
  readonly position: number;
  readonly label: string;
}

export interface PullRequestTraceRow {
  readonly span: PullRequestTraceSpan;
  readonly depth: number;
  readonly childCount: number;
  /** Whether each ancestor's child branch continues to another visible sibling. */
  readonly connectorContinues: ReadonlyArray<boolean>;
  readonly bar: { readonly offset: number; readonly width: number } | null;
  readonly durationMs: number | null;
}

const MIN_TRACE_WINDOW = 0.04;
/** Where "now" sits on a live full-run axis, leaving headroom for running bars to grow into. */
export const LIVE_TRACE_NOW_POSITION = 0.94;
const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

function timeOf(value: string | null): number | null {
  const ms = value === null ? Number.NaN : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function spanEnd(span: PullRequestTraceSpan, start: number, nowMs: number): number | null {
  const completed = timeOf(span.completedAt);
  if (completed !== null) return completed;
  return span.status === "pending" || span.status === "action-required"
    ? Math.max(start, nowMs)
    : null;
}

export function buildTraceAxis(trace: PullRequestTrace, nowMs: number): TraceAxis | null {
  const starts: number[] = [];
  let last = Number.NEGATIVE_INFINITY;
  let live = false;
  for (const span of trace.spans) {
    const start = timeOf(span.startedAt);
    if (start === null) continue;
    starts.push(start);
    if (
      span.completedAt === null &&
      (span.status === "pending" || span.status === "action-required")
    )
      live = true;
    last = Math.max(last, spanEnd(span, start, nowMs) ?? start);
  }
  if (starts.length === 0) return null;
  const originMs = Math.min(...starts);
  last = Math.max(last, originMs);
  const elapsedMs = Math.max(last - originMs, 1_000);
  return live
    ? { originMs, spanMs: elapsedMs / LIVE_TRACE_NOW_POSITION, nowMs: last }
    : { originMs, spanMs: elapsedMs, nowMs: null };
}

/** Position of the live "now" marker inside the zoom window, or null when settled or off-screen. */
export function traceNowPosition(axis: TraceAxis, window: TraceWindow): number | null {
  if (axis.nowMs === null) return null;
  const visible = normalizeTraceWindow(window);
  const position =
    ((axis.nowMs - axis.originMs) / axis.spanMs - visible.start) / (visible.end - visible.start);
  return position < 0 || position > 1 ? null : position;
}

export function normalizeTraceWindow(window: TraceWindow): TraceWindow {
  const start = clampUnit(window.start);
  const end = clampUnit(window.end);
  if (end - start >= MIN_TRACE_WINDOW) return { start, end };
  const center = (start + end) / 2;
  const width = Math.min(1, MIN_TRACE_WINDOW);
  return {
    start: clampUnit(center - width / 2),
    end: clampUnit(center + width / 2),
  };
}

export function moveTraceWindow(window: TraceWindow, delta: number): TraceWindow {
  const normalized = normalizeTraceWindow(window);
  const width = normalized.end - normalized.start;
  const start = Math.min(1 - width, Math.max(0, normalized.start + delta));
  return { start, end: start + width };
}

export function resizeTraceWindow(
  window: TraceWindow,
  edge: "start" | "end",
  position: number,
): TraceWindow {
  const normalized = normalizeTraceWindow(window);
  const next = clampUnit(position);
  if (edge === "start") {
    return normalizeTraceWindow({
      start: Math.min(next, normalized.end - MIN_TRACE_WINDOW),
      end: normalized.end,
    });
  }
  return normalizeTraceWindow({
    start: normalized.start,
    end: Math.max(next, normalized.start + MIN_TRACE_WINDOW),
  });
}

export function traceWindowAtPointer(
  window: TraceWindow,
  pointerPosition: number,
  edge: "start" | "end" | "move",
  startPosition?: number,
): TraceWindow {
  if (edge === "move") {
    const normalized = normalizeTraceWindow(window);
    const anchor = startPosition ?? normalized.start;
    return moveTraceWindow(normalized, clampUnit(pointerPosition) - anchor);
  }
  return resizeTraceWindow(window, edge, pointerPosition);
}

export function formatTraceDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;
  if (hours > 0) return `${hours}h${minutes}m`;
  if (minutes > 0) return `${minutes}m${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}

export function classifyTraceSpeed(
  durationMs: number | null,
  baselineDurationMs: number | null,
): "slow" | "fast" | null {
  if (durationMs === null || baselineDurationMs === null || baselineDurationMs <= 0) return null;
  if (durationMs >= baselineDurationMs * 1.5 && durationMs - baselineDurationMs >= 5_000)
    return "slow";
  if (durationMs <= baselineDurationMs * 0.67 && baselineDurationMs - durationMs >= 5_000)
    return "fast";
  return null;
}

export function formatTraceTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  const dateText = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return `Start ${dateText}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function niceTickStep(spanMs: number): number {
  const raw = spanMs / 6_000;
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const scaled = raw / magnitude;
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * magnitude * 1_000;
}

export function buildTraceAxisTicks(
  axis: TraceAxis,
  window: TraceWindow,
): ReadonlyArray<TraceAxisTick> {
  const visible = normalizeTraceWindow(window);
  const visibleStart = axis.originMs + visible.start * axis.spanMs;
  const visibleEnd = axis.originMs + visible.end * axis.spanMs;
  const visibleSpan = visibleEnd - visibleStart;
  if (!(visibleSpan > 0)) return [];
  const step = niceTickStep(visibleSpan);
  const firstTick = Math.ceil((visibleStart - axis.originMs) / step) * step;
  const lastTick = visibleEnd - axis.originMs;
  const ticks: TraceAxisTick[] = [];
  for (let elapsed = firstTick; elapsed <= lastTick; elapsed += step) {
    ticks.push({
      position: (axis.originMs + elapsed - visibleStart) / visibleSpan,
      label: formatTraceDuration(elapsed),
    });
  }
  return ticks;
}

export function buildTraceRows(
  trace: PullRequestTrace,
  nowMs: number,
  query: string,
  collapsedIds: ReadonlySet<string>,
  window: TraceWindow,
): ReadonlyArray<PullRequestTraceRow> {
  const axis = buildTraceAxis(trace, nowMs);
  const visible = normalizeTraceWindow(window);
  const byId = new Map(trace.spans.map((span) => [span.id, span]));
  const children = new Map<string, PullRequestTraceSpan[]>();
  const roots: PullRequestTraceSpan[] = [];
  for (const span of trace.spans) {
    if (span.parentId === null || !byId.has(span.parentId)) roots.push(span);
    else {
      const group = children.get(span.parentId);
      if (group === undefined) children.set(span.parentId, [span]);
      else group.push(span);
    }
  }

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = new Map<string, boolean>();
  const subtreeMatches = (span: PullRequestTraceSpan): boolean => {
    const existing = matches.get(span.id);
    if (existing !== undefined) return existing;
    const ownMatch =
      normalizedQuery.length === 0 ||
      span.name.toLocaleLowerCase().includes(normalizedQuery) ||
      (span.workflowName?.toLocaleLowerCase().includes(normalizedQuery) ?? false);
    let descendantMatches = false;
    for (const child of children.get(span.id) ?? []) {
      if (subtreeMatches(child)) descendantMatches = true;
    }
    const result = ownMatch || descendantMatches;
    matches.set(span.id, result);
    return result;
  };
  for (const root of roots) subtreeMatches(root);

  const rows: PullRequestTraceRow[] = [];
  const visit = (
    span: PullRequestTraceSpan,
    depth: number,
    connectorContinues: ReadonlyArray<boolean>,
  ) => {
    if (matches.get(span.id) !== true) return;
    const childSpans = children.get(span.id) ?? [];
    const visibleChildren = childSpans.filter((child) => matches.get(child.id) === true);
    const start = timeOf(span.startedAt);
    const end = start === null ? null : spanEnd(span, start, nowMs);
    let bar: PullRequestTraceRow["bar"] = null;
    if (axis !== null && start !== null && end !== null) {
      const viewStart = axis.originMs + visible.start * axis.spanMs;
      const viewSpan = (visible.end - visible.start) * axis.spanMs;
      const clippedStart = Math.max(start, viewStart);
      const clippedEnd = Math.min(end, viewStart + viewSpan);
      bar = {
        offset: clampUnit((clippedStart - viewStart) / viewSpan),
        width: Math.max(0, clippedEnd - clippedStart) / viewSpan,
      };
    }
    rows.push({
      span,
      depth,
      childCount: childSpans.length,
      connectorContinues,
      bar,
      durationMs: start === null || end === null ? null : Math.max(0, end - start),
    });
    if (collapsedIds.has(span.id) && normalizedQuery.length === 0) return;
    for (const [index, child] of visibleChildren.entries()) {
      visit(child, depth + 1, [...connectorContinues, index < visibleChildren.length - 1]);
    }
  };
  for (const root of roots) visit(root, 0, []);
  return rows;
}
