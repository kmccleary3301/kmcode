import type {
  EnvironmentId,
  PullRequestCheck,
  PullRequestCheckStatus,
  PullRequestRef,
  PullRequestTrace,
  PullRequestTraceInput,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { ChevronDownIcon, SearchIcon } from "lucide-react";
import { T, Var, part, plural, useGT } from "gt-react";
import {
  useDeferredValue,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  type UIEvent as ReactUIEvent,
} from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useNowSecond } from "~/hooks/useNowSecond";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { foldRows } from "~/lib/foldRows";
import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { CrossfadeMotion } from "../CrossfadeMotion";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import {
  buildProvisionalTraceFromChecks,
  buildTraceAxis,
  buildTraceAxisTicks,
  buildTraceOverviewBars,
  buildTraceRows,
  classifyTraceSpeed,
  formatTraceDuration,
  formatTraceTimestamp,
  moveTraceWindow,
  normalizeTraceWindow,
  resizeTraceWindow,
  traceNowPosition,
  type PullRequestTraceOverviewBar,
  type PullRequestTraceRow,
  type TraceAxisTick,
  type TraceWindow,
} from "./PullRequestTrace.logic";

const FULL_WINDOW: TraceWindow = { start: 0, end: 1 };
const TIMELINE_COLUMN_STYLE = {
  gridTemplateColumns: "minmax(18rem, 38%) minmax(0, 1fr)",
};
const LIVE_SCALE_TRANSITION =
  "transition-[left,right,width,opacity] duration-1000 ease-linear motion-reduce:transition-none";
const TRACE_DIALOG_STYLE = {
  height: "min(90vh, 58rem)",
  width: "min(96vw, 112rem)",
  // Solid: glass this large has to blur the live window behind it on every scrolled frame.
  background: "var(--background)",
  backdropFilter: "none",
};
const SCROLL_SETTLE_MS = 120;
const ROW_HEIGHT_PX = 32;
/** More rows than the tallest dialog shows. */
const FIRST_ROWS = 40;
const TRACE_STATUS_TONE: Record<PullRequestCheckStatus, string> = {
  pending: "bg-sky-500/80",
  "action-required": "bg-amber-500/80",
  success: "bg-orange-500/80",
  failure: "bg-destructive/90",
  cancelled: "bg-destructive/60",
  skipped: "bg-muted-foreground/40",
  neutral: "bg-muted-foreground/40",
};
const EMPTY_TRACE_ROWS: ReadonlyArray<PullRequestTraceRow> = [];
const EMPTY_OVERVIEW_BARS: ReadonlyArray<PullRequestTraceOverviewBar> = [];
const EMPTY_TRACE_TICKS: ReadonlyArray<TraceAxisTick> = [];
const EMPTY_TRACE_IDS: ReadonlySet<string> = new Set<string>();
const QUIET_PLACEHOLDER_ROWS = [
  { id: "p-0", depth: 0, nameWidth: "w-32", barLeft: "0%", barWidth: "74%" },
  { id: "p-1", depth: 1, nameWidth: "w-16", barLeft: "0%", barWidth: "8%" },
  { id: "p-2", depth: 1, nameWidth: "w-36", barLeft: "8%", barWidth: "46%" },
  { id: "p-3", depth: 2, nameWidth: "w-28", barLeft: "8%", barWidth: "16%" },
  { id: "p-4", depth: 2, nameWidth: "w-24", barLeft: "24%", barWidth: "30%" },
  { id: "p-5", depth: 1, nameWidth: "w-40", barLeft: "10%", barWidth: "64%" },
  { id: "p-6", depth: 2, nameWidth: "w-32", barLeft: "10%", barWidth: "24%" },
  { id: "p-7", depth: 2, nameWidth: "w-28", barLeft: "34%", barWidth: "40%" },
] as const;

interface TraceDrag {
  readonly pointerId: number;
  readonly mode: "move" | "start" | "end";
  lastX: number;
}
function percent(value: number): string {
  return `${value * 100}%`;
}

function durationLabelStyle(bar: { readonly offset: number; readonly width: number }) {
  const end = Math.min(1, bar.offset + bar.width);
  if (end <= 0.85) return { left: percent(end) };
  if (bar.offset >= 0.15) return { right: percent(1 - bar.offset) };
  return { right: percent(1 - end) };
}

interface TraceDialogProps {
  environmentId: EnvironmentId;
  reference: PullRequestRef | null;
  threadRef?: ScopedThreadRef | null;
  headSha?: string | null;
  baseBranch?: string | null;
  checks?: ReadonlyArray<PullRequestCheck> | undefined;
}

function traceQuery({ environmentId, reference, headSha, baseBranch }: TraceDialogProps) {
  if (reference === null) return null;
  const input: PullRequestTraceInput = {
    ...reference,
    ...(headSha?.trim() ? { headSha: headSha.trim() } : {}),
    ...(baseBranch?.trim() ? { baseBranch: baseBranch.trim() } : {}),
  };
  return pullRequestEnvironment.trace({ environmentId, input });
}

export function PullRequestTraceDialog({
  open,
  prefetch,
  onOpenChange,
  ...props
}: TraceDialogProps & {
  open: boolean;
  /** Reads the trace ahead of an opening that looks likely. */
  prefetch: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const titleId = useId();
  useEnvironmentQuery<PullRequestTrace, unknown>(open || prefetch ? traceQuery(props) : null);
  const { environmentId, reference, headSha } = props;
  const key = JSON.stringify([
    environmentId,
    reference?.projectId,
    reference?.host,
    reference?.repository,
    reference?.number,
    headSha,
  ]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        aria-labelledby={titleId}
        className="flex max-w-none flex-col overflow-hidden sm:max-w-none"
        style={TRACE_DIALOG_STYLE}
      >
        <TraceDialogContent key={key} titleId={titleId} {...props} />
      </DialogPopup>
    </Dialog>
  );
}

function TraceDialogContent({ titleId, ...props }: TraceDialogProps & { titleId: string }) {
  const { reference, threadRef, headSha, checks } = props;
  const gt = useGT();
  const openLink = useOpenLink(threadRef);
  const query = useEnvironmentQuery<PullRequestTrace, unknown>(traceQuery(props));
  const trace = query.data;
  const [search, setSearch] = useState("");
  const [collapsedIds, setCollapsedIds] = useState(EMPTY_TRACE_IDS);
  const [{ window: zoomWindowState, changedAtMs: zoomChangedAtMs }, setZoom] = useState({
    window: FULL_WINDOW,
    changedAtMs: 0,
  });
  const overviewRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLSpanElement>(null);
  const drag = useRef<TraceDrag | null>(null);
  const scrollSettled = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasPending =
    trace?.spans.some(
      (span) =>
        span.completedAt === null &&
        (span.status === "pending" || span.status === "action-required"),
    ) ?? false;
  const nowMs = useNowSecond(hasPending);
  const zoomWindow = (next: SetStateAction<TraceWindow>) =>
    setZoom((current) => ({
      window: typeof next === "function" ? next(current.window) : next,
      changedAtMs: Date.now(),
    }));

  useLiveRefresh(query.isPending ? null : query.refresh, {
    enabled: hasPending,
    key: "pull-request-trace",
    intervalMs: 45_000,
  });

  const loadingWithoutTrace = query.isPending && trace === null;
  const provisionalTrace = loadingWithoutTrace
    ? buildProvisionalTraceFromChecks(headSha ?? null, checks)
    : null;
  const showingProvisional = trace === null && provisionalTrace !== null;
  const displayedTrace = trace ?? provisionalTrace;

  const axis = displayedTrace === null ? null : buildTraceAxis(displayedTrace, nowMs);
  const rows =
    displayedTrace === null
      ? EMPTY_TRACE_ROWS
      : buildTraceRows(displayedTrace, nowMs, search, collapsedIds, zoomWindowState, axis);
  const overviewBars =
    displayedTrace === null
      ? EMPTY_OVERVIEW_BARS
      : buildTraceOverviewBars(displayedTrace, axis, nowMs);
  const expandableIds =
    displayedTrace === null
      ? EMPTY_TRACE_IDS
      : new Set(
          displayedTrace.spans.flatMap((span) => (span.parentId === null ? [] : [span.parentId])),
        );
  let allCollapsed = expandableIds.size > 0;
  for (const id of expandableIds) {
    if (!collapsedIds.has(id)) {
      allCollapsed = false;
      break;
    }
  }
  const allSpansLabel = allCollapsed ? gt`Expand all spans` : gt`Collapse all spans`;
  const slowLabel = gt`Slow`;
  const fastLabel = gt`Fast`;
  const ticks = axis === null ? EMPTY_TRACE_TICKS : buildTraceAxisTicks(axis, zoomWindowState);
  const nowPosition = axis === null ? null : traceNowPosition(axis, zoomWindowState);
  const overviewNowPosition = axis === null ? null : traceNowPosition(axis, FULL_WINDOW);
  const animateScale = axis !== null && axis.nowMs !== null && nowMs > zoomChangedAtMs;
  const scaleTransition = animateScale ? LIVE_SCALE_TRANSITION : "transition-none";
  const zoom = normalizeTraceWindow(zoomWindowState);
  const workflowName = displayedTrace?.headSha ?? headSha ?? reference?.repository ?? "CI";
  const spanCount = displayedTrace?.spans.length ?? 0;

  // A screenful opens with the dialog and the rest follow, so scrolling never waits for rows.
  const source = showingProvisional ? "checks" : trace === null ? "none" : "spans";
  const visibleRows =
    useDeferredValue(source, "none") === source ? rows : rows.slice(0, FIRST_ROWS);
  const unmountedRows = rows.length - visibleRows.length;

  const positionAt = (clientX: number) => {
    const bounds = overviewRef.current?.getBoundingClientRect();
    return bounds === undefined || bounds.width === 0
      ? 0
      : Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width));
  };

  const beginDrag = (
    event: ReactPointerEvent<HTMLDivElement | HTMLButtonElement>,
    mode: TraceDrag["mode"],
  ) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      mode,
      lastX: event.clientX,
    };
  };

  const onOverviewPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const width = zoom.end - zoom.start;
    const position = positionAt(event.clientX);
    const start = Math.max(0, Math.min(1 - width, position - width / 2));
    zoomWindow({ start, end: start + width });
  };

  const onOverviewPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    const bounds = overviewRef.current?.getBoundingClientRect();
    if (
      active === null ||
      active.pointerId !== event.pointerId ||
      bounds === undefined ||
      bounds.width === 0
    ) {
      return;
    }
    const activeMode = active.mode;
    if (activeMode === "move") {
      zoomWindow((current) =>
        moveTraceWindow(current, (event.clientX - active.lastX) / bounds.width),
      );
    } else {
      const edge = activeMode;
      zoomWindow((current) => resizeTraceWindow(current, edge, positionAt(event.clientX)));
    }
    active.lastX = event.clientX;
  };

  const onOverviewPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };

  const onWindowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      zoomWindow((current) => moveTraceWindow(current, -step));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      zoomWindow((current) => moveTraceWindow(current, step));
    } else if (event.key === "Home") {
      event.preventDefault();
      zoomWindow((current) => ({ start: 0, end: current.end - current.start }));
    } else if (event.key === "End") {
      event.preventDefault();
      zoomWindow((current) => ({ start: 1 - (current.end - current.start), end: 1 }));
    }
  };

  const onHandleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, edge: "start" | "end") => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.shiftKey ? 0.1 : 0.02;
    const delta = event.key === "ArrowLeft" ? -step : step;
    zoomWindow((current) =>
      resizeTraceWindow(current, edge, (edge === "start" ? current.start : current.end) + delta),
    );
  };

  // Rows moving under a still pointer must not light up and show tooltips one after another.
  const onRowsScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    const scroller = event.currentTarget;
    scroller.dataset.scrolling = "";
    clearTimeout(scrollSettled.current);
    scrollSettled.current = setTimeout(() => {
      delete scroller.dataset.scrolling;
    }, SCROLL_SETTLE_MS);
  };

  const collapse = (next: SetStateAction<ReadonlySet<string>>) =>
    foldRows(rowsRef.current, rowsRef.current?.parentElement ?? null, () => setCollapsedIds(next));
  const toggleCollapsed = (id: string) =>
    collapse((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const openSpan = (url: string | null) => {
    if (url === null) return;
    void openLink(url).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: gt`Unable to open CI details` });
    });
  };

  return (
    <>
      <div className="shrink-0 border-b border-border">
        <DialogHeader variant="compact">
          <DialogTitle id={titleId} variant="code">
            <T>
              CI trace · <Var>{workflowName}</Var> ·{" "}
              <Var>
                <span ref={countRef} className="inline-block">
                  {spanCount}
                </span>
              </Var>{" "}
              spans
            </T>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <T>Search and explore workflow, job, queue, and step timings for this pull request.</T>
          </DialogDescription>
        </DialogHeader>
      </div>
      <div
        className="grid shrink-0 border-b border-border bg-card/70"
        style={TIMELINE_COLUMN_STYLE}
      >
        <div className="flex min-w-0 items-center gap-2 px-5 py-2.5 text-muted-foreground">
          <SearchIcon aria-hidden className="size-4 shrink-0" />
          <input
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder={gt`Search spans`}
            aria-label={gt`Search spans`}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/70"
          />
          {search.length > 0 ? (
            <span className="shrink-0 text-xs tabular-nums">{rows.length}</span>
          ) : null}
          <SharedTooltipTrigger
            label={allSpansLabel}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={allSpansLabel}
                disabled={expandableIds.size === 0 || search.trim().length > 0}
                onClick={() => collapse(allCollapsed ? EMPTY_TRACE_IDS : expandableIds)}
                className="shrink-0"
              />
            }
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 transition-[rotate]", allCollapsed && "-rotate-90")}
            />
          </SharedTooltipTrigger>
        </div>
        <div
          ref={overviewRef}
          role="group"
          aria-label={gt`Timeline overview and zoom selection`}
          onPointerDown={onOverviewPointerDown}
          onPointerMove={onOverviewPointerMove}
          onPointerUp={onOverviewPointerUp}
          onPointerCancel={onOverviewPointerUp}
          className="relative mx-3 my-2 min-h-9 touch-none overflow-hidden rounded-sm border border-border/70 bg-background"
        >
          {overviewBars.map((bar, index) => (
            <span
              key={bar.id}
              aria-hidden
              className={cn(
                "pointer-events-none absolute h-px min-w-px",
                TRACE_STATUS_TONE[bar.status],
                scaleTransition,
              )}
              style={{
                left: percent(bar.offset),
                width: percent(bar.width),
                top: `${Math.min(96, Math.max(4, ((index + 1) / (overviewBars.length + 1)) * 100))}%`,
              }}
            />
          ))}
          {overviewNowPosition === null ? null : (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-info/70"
              style={{ left: percent(overviewNowPosition) }}
            />
          )}
          <div
            role="slider"
            tabIndex={0}
            aria-label={gt`Timeline zoom window`}
            aria-valuemin={0}
            aria-valuemax={1_000}
            aria-valuenow={Math.round(zoom.start * 1_000)}
            aria-valuetext={gt`${Math.round(zoom.start * 100)}% to ${Math.round(zoom.end * 100)}% of the full run`}
            onKeyDown={onWindowKeyDown}
            onPointerDown={(event) => beginDrag(event, "move")}
            className="absolute inset-y-0 z-10 cursor-grab border-x border-ring bg-primary/15 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
            style={{ left: percent(zoom.start), width: percent(zoom.end - zoom.start) }}
          />
          <button
            type="button"
            aria-label={gt`Resize timeline window start`}
            onKeyDown={(event) => onHandleKeyDown(event, "start")}
            onPointerDown={(event) => beginDrag(event, "start")}
            className="absolute inset-y-0 z-20 w-2 cursor-ew-resize bg-primary/65 focus-visible:outline-2 focus-visible:outline-ring"
            style={{ left: `calc(${percent(zoom.start)} - 0.25rem)` }}
          />
          <button
            type="button"
            aria-label={gt`Resize timeline window end`}
            onKeyDown={(event) => onHandleKeyDown(event, "end")}
            onPointerDown={(event) => beginDrag(event, "end")}
            className="absolute inset-y-0 z-20 w-2 cursor-ew-resize bg-primary/65 focus-visible:outline-2 focus-visible:outline-ring"
            style={{ left: `calc(${percent(zoom.end)} - 0.25rem)` }}
          />
        </div>
      </div>
      <div
        onScroll={onRowsScroll}
        className="group/trace min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
      >
        <div
          className="sticky top-0 z-20 grid border-b border-border bg-background text-xs text-muted-foreground"
          style={TIMELINE_COLUMN_STYLE}
        >
          <div ref={startRef} className="truncate px-5 py-2 font-mono tabular-nums">
            {axis === null
              ? loadingWithoutTrace
                ? "\u00A0"
                : gt`No timing data`
              : gt`Start ${{ timestamp: formatTraceTimestamp(axis.originMs) }}`}
          </div>
          <div ref={rulerRef} className="relative h-9 overflow-hidden border-l border-border/70">
            {ticks.map((tick) => (
              <span
                key={tick.label}
                className={cn(
                  "absolute top-1/2 -translate-y-1/2 font-mono tabular-nums",
                  tick.position < 0.03
                    ? "translate-x-1"
                    : tick.position > 0.97
                      ? "-translate-x-full"
                      : "-translate-x-1/2",
                  nowPosition !== null && Math.abs(tick.position - nowPosition) < 0.07
                    ? "opacity-0"
                    : "opacity-100",
                  scaleTransition,
                )}
                style={{ left: percent(tick.position) }}
              >
                {tick.label}
              </span>
            ))}
            {nowPosition === null || axis === null || axis.nowMs === null ? null : (
              <>
                <span
                  aria-hidden
                  className={cn("absolute inset-y-0 w-px bg-info/70", scaleTransition)}
                  style={{ left: percent(nowPosition) }}
                />
                <span
                  className={cn(
                    "absolute top-1/2 -translate-y-1/2 rounded-sm bg-info/15 px-1 font-mono tabular-nums text-info-foreground",
                    nowPosition > 0.9 ? "-translate-x-full" : "translate-x-1",
                    scaleTransition,
                  )}
                  style={{ left: percent(nowPosition) }}
                >
                  {formatTraceDuration(axis.nowMs - axis.originMs)}
                </span>
              </>
            )}
          </div>
        </div>
        {loadingWithoutTrace && provisionalTrace === null ? (
          <div role="status" aria-busy="true" aria-label={gt`Loading CI trace`}>
            {QUIET_PLACEHOLDER_ROWS.map((placeholder) => (
              <div
                key={placeholder.id}
                aria-hidden
                className="grid h-8 border-b border-border/40 text-xs"
                style={TIMELINE_COLUMN_STYLE}
              >
                <div
                  className="flex min-w-0 items-center gap-2 overflow-hidden px-3"
                  style={{ paddingLeft: `${12 + placeholder.depth * 18}px` }}
                >
                  <span className="size-4 shrink-0" />
                  <span className="size-2 shrink-0 rounded-xs bg-muted-foreground/25" />
                  <span className={cn("h-2.5 rounded-xs bg-muted/70", placeholder.nameWidth)} />
                </div>
                <div className="relative flex items-center overflow-hidden border-l border-border/50 px-0">
                  <div className="absolute inset-x-0 top-1/2 border-t border-border/40" />
                  <span
                    className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-xs bg-muted-foreground/20"
                    style={{ left: placeholder.barLeft, width: placeholder.barWidth }}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : query.error !== null && displayedTrace === null ? (
          <div role="alert" className="p-6 text-sm text-destructive">
            {query.error}
          </div>
        ) : rows.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground">
            {displayedTrace?.spans.length === 0 ? (
              <T>No workflow runs or checks were found for this commit.</T>
            ) : (
              <T>No spans match this search.</T>
            )}
          </div>
        ) : (
          <div
            key={source}
            ref={rowsRef}
            className={cn(
              "relative group-data-scrolling/trace:pointer-events-none",
              showingProvisional && "opacity-70",
            )}
            aria-busy={showingProvisional || undefined}
            aria-label={showingProvisional ? gt`Loading CI trace` : undefined}
            style={unmountedRows > 0 ? { paddingBottom: unmountedRows * ROW_HEIGHT_PX } : undefined}
          >
            {nowPosition === null ? null : (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 z-10 grid"
                style={TIMELINE_COLUMN_STYLE}
              >
                <div />
                <div className="relative">
                  <span
                    className={cn("absolute inset-y-0 w-px bg-info/50", scaleTransition)}
                    style={{ left: percent(nowPosition) }}
                  />
                </div>
              </div>
            )}
            {visibleRows.map((row, index) => {
              const hasVisibleChild = rows[index + 1]?.span.parentId === row.span.id;
              const speed = classifyTraceSpeed(row.durationMs, row.span.baselineDurationMs);
              const collapsed = search.trim().length === 0 && collapsedIds.has(row.span.id);
              const collapseLabel =
                row.childCount > 0
                  ? (() => {
                      const childCountLabel = gt`${plural(
                        { count: row.childCount },
                        {
                          one: part`${{ count: row.childCount }} child`,
                          other: part`${{ count: row.childCount }} children`,
                        },
                      )}`;
                      return collapsed
                        ? gt`Expand ${{ span: row.span.name }}; ${{ children: childCountLabel }}`
                        : gt`Collapse ${{ span: row.span.name }}; ${{ children: childCountLabel }}`;
                    })()
                  : undefined;
              const durationStyle = row.bar === null ? null : durationLabelStyle(row.bar);
              const speedLabel = speed === "slow" ? slowLabel : speed === "fast" ? fastLabel : null;
              return (
                <div
                  key={row.span.id}
                  className="grid h-8 border-b border-border/40 text-xs hover:bg-muted/25 data-fold-over:relative data-fold-over:z-1 data-fold-over:bg-background"
                  style={TIMELINE_COLUMN_STYLE}
                >
                  <div
                    className="relative flex min-w-0 items-center gap-2 overflow-hidden px-3"
                    style={{ paddingLeft: `${12 + row.depth * 18}px` }}
                  >
                    {row.depth === 0 && !hasVisibleChild ? null : (
                      <span aria-hidden className="pointer-events-none absolute inset-0">
                        {row.connectors.map(({ id, continues }, index) =>
                          // An outer branch that already ended draws nothing beside later rows.
                          continues || index === row.depth - 1 ? (
                            <span
                              key={id}
                              className="absolute border-l border-border/70"
                              style={{
                                left: `${20 + index * 18}px`,
                                top: 0,
                                bottom: continues ? 0 : "50%",
                              }}
                            />
                          ) : null,
                        )}
                        {row.depth === 0 ? null : (
                          <span
                            className="absolute top-1/2 border-t border-border/70"
                            style={{
                              left: `${20 + (row.depth - 1) * 18}px`,
                              width: row.childCount > 0 ? "9px" : "18px",
                            }}
                          />
                        )}
                        {hasVisibleChild ? (
                          <span
                            className="absolute border-l border-border/70"
                            style={{
                              left: `${20 + row.depth * 18}px`,
                              top: "calc(50% + 7px)",
                              bottom: 0,
                            }}
                          />
                        ) : null}
                      </span>
                    )}
                    {row.childCount > 0 ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={collapseLabel}
                        aria-expanded={!collapsed}
                        disabled={search.trim().length > 0}
                        onClick={() => toggleCollapsed(row.span.id)}
                        className="size-4 shrink-0 sm:size-4"
                      >
                        <ChevronDownIcon
                          aria-hidden
                          className={cn("size-3 transition-[rotate]", collapsed && "-rotate-90")}
                        />
                      </Button>
                    ) : (
                      <span aria-hidden className="size-4 shrink-0" />
                    )}
                    <span
                      aria-hidden
                      className={cn(
                        "size-2 shrink-0 rounded-xs",
                        TRACE_STATUS_TONE[row.span.status],
                      )}
                    />
                    {row.span.url === null ? (
                      <span className="min-w-0 truncate text-start font-medium text-foreground/90">
                        {row.span.name}
                      </span>
                    ) : (
                      <SharedTooltipTrigger
                        label={row.span.name}
                        render={
                          <button
                            type="button"
                            onClick={() => openSpan(row.span.url)}
                            className="min-w-0 truncate text-start font-medium text-foreground/90 hover:underline"
                          />
                        }
                      >
                        {row.span.name}
                      </SharedTooltipTrigger>
                    )}
                    <span className="shrink-0 rounded-sm border border-border px-1 text-3xs leading-4 text-muted-foreground">
                      {row.span.kind}
                    </span>
                    {speedLabel === null || row.span.baselineDurationMs === null ? null : (
                      <SharedTooltipTrigger
                        label={gt`${{ speed: speedLabel }} compared with the ${{ duration: formatTraceDuration(row.span.baselineDurationMs) }} base-branch median`}
                        render={
                          <span className="shrink-0 rounded-sm border border-border px-1 text-3xs leading-4 text-muted-foreground" />
                        }
                      >
                        {speedLabel} · {formatTraceDuration(row.span.baselineDurationMs)}{" "}
                        <T>median</T>
                      </SharedTooltipTrigger>
                    )}
                  </div>
                  <div className="relative flex items-center overflow-hidden border-l border-border/50 px-0">
                    <div
                      aria-hidden
                      className="absolute inset-x-0 top-1/2 border-t border-border/40"
                    />
                    {row.bar === null ? null : (
                      <>
                        <span
                          aria-hidden
                          className={cn(
                            "absolute top-1/2 h-1.5 min-w-px -translate-y-1/2 rounded-xs",
                            TRACE_STATUS_TONE[row.span.status],
                            scaleTransition,
                          )}
                          style={{ left: percent(row.bar.offset), width: percent(row.bar.width) }}
                        />
                        {row.durationMs === null || durationStyle === null ? null : (
                          <span
                            className={cn(
                              "absolute top-1/2 -translate-y-1/2 whitespace-nowrap px-1 font-mono text-3xs tabular-nums text-muted-foreground",
                              scaleTransition,
                            )}
                            style={durationStyle}
                          >
                            {formatTraceDuration(row.durationMs)}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {/* The bars, the scale they are read by, the overview and the count change as one. */}
      <CrossfadeMotion shows={source} target={rowsRef} />
      <CrossfadeMotion shows={source} target={rulerRef} />
      <CrossfadeMotion shows={source} target={overviewRef} />
      <CrossfadeMotion shows={source} target={startRef} />
      <CrossfadeMotion shows={source} target={countRef} />
    </>
  );
}
