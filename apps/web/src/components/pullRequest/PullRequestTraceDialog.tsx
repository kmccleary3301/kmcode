import type {
  EnvironmentId,
  PullRequestCheckStatus,
  PullRequestTrace,
  PullRequestRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { T, Var, part, plural, useGT } from "gt-react";
import {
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
import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  buildTraceAxis,
  buildTraceAxisTicks,
  buildTraceRows,
  classifyTraceSpeed,
  formatTraceDuration,
  formatTraceTimestamp,
  moveTraceWindow,
  normalizeTraceWindow,
  resizeTraceWindow,
  traceNowPosition,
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
const EMPTY_TRACE_TICKS: ReadonlyArray<TraceAxisTick> = [];
const EMPTY_TRACE_IDS: ReadonlySet<string> = new Set<string>();

interface TraceDrag {
  readonly pointerId: number;
  readonly traceKey: string;
  readonly mode: "move" | "start" | "end";
  lastX: number;
}
interface TraceDialogViewState {
  readonly traceKey: string | null;
  readonly search: string;
  readonly collapsedIds: ReadonlySet<string>;
  readonly zoomWindow: TraceWindow;
  readonly zoomChangedAtMs: number;
}

const EMPTY_TRACE_DIALOG_VIEW_STATE: TraceDialogViewState = {
  traceKey: null,
  search: "",
  collapsedIds: EMPTY_TRACE_IDS,
  zoomWindow: FULL_WINDOW,
  zoomChangedAtMs: 0,
};

function createTraceDialogViewState(traceKey: string): TraceDialogViewState {
  return {
    traceKey,
    search: "",
    collapsedIds: new Set(),
    zoomWindow: FULL_WINDOW,
    zoomChangedAtMs: 0,
  };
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

export function PullRequestTraceDialog({
  open,
  onOpenChange,
  environmentId,
  reference,
  threadRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: EnvironmentId;
  reference: PullRequestRef | null;
  threadRef?: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const titleId = useId();
  const openLink = useOpenLink(threadRef);
  const query = useEnvironmentQuery<PullRequestTrace, unknown>(
    open && reference !== null
      ? pullRequestEnvironment.trace({ environmentId, input: reference })
      : null,
  );
  const trace = query.data;
  const traceKey = JSON.stringify([
    environmentId,
    reference?.projectId ?? null,
    reference?.host ?? null,
    reference?.repository ?? null,
    reference?.number ?? null,
  ]);
  const [viewState, setViewState] = useState(() => createTraceDialogViewState(traceKey));
  const currentViewState =
    viewState.traceKey === traceKey ? viewState : EMPTY_TRACE_DIALOG_VIEW_STATE;
  const { search, collapsedIds, zoomChangedAtMs, zoomWindow: zoomWindowState } = currentViewState;
  const overviewRef = useRef<HTMLDivElement>(null);
  const drag = useRef<TraceDrag | null>(null);
  const scrollSettled = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasPending =
    trace?.spans.some(
      (span) =>
        span.completedAt === null &&
        (span.status === "pending" || span.status === "action-required"),
    ) ?? false;
  const nowMs = useNowSecond(open && hasPending);
  const updateViewState = (update: (current: TraceDialogViewState) => TraceDialogViewState) => {
    setViewState((current) =>
      update(current.traceKey === traceKey ? current : createTraceDialogViewState(traceKey)),
    );
  };
  const zoomWindow = (next: SetStateAction<TraceWindow>) => {
    updateViewState((current) => ({
      ...current,
      zoomWindow: typeof next === "function" ? next(current.zoomWindow) : next,
      zoomChangedAtMs: Date.now(),
    }));
  };

  useLiveRefresh(query.isPending ? null : query.refresh, {
    enabled: open && hasPending,
    key: `pull-request-trace:${traceKey}`,
    intervalMs: 45_000,
  });

  const axis = trace === null ? null : buildTraceAxis(trace, nowMs);
  const rows =
    trace === null
      ? EMPTY_TRACE_ROWS
      : buildTraceRows(trace, nowMs, search, collapsedIds, zoomWindowState);
  const overviewRows =
    trace === null
      ? EMPTY_TRACE_ROWS
      : buildTraceRows(trace, nowMs, "", EMPTY_TRACE_IDS, FULL_WINDOW);
  const visibleParentIds =
    rows.length === 0
      ? EMPTY_TRACE_IDS
      : new Set(rows.flatMap((row) => (row.span.parentId === null ? [] : [row.span.parentId])));
  const expandableIds =
    trace === null
      ? EMPTY_TRACE_IDS
      : new Set(trace.spans.flatMap((span) => (span.parentId === null ? [] : [span.parentId])));
  let allCollapsed = expandableIds.size > 0;
  for (const id of expandableIds) {
    if (!collapsedIds.has(id)) {
      allCollapsed = false;
      break;
    }
  }
  const allSpansLabel = allCollapsed ? gt`Expand all spans` : gt`Collapse all spans`;
  const ticks = axis === null ? EMPTY_TRACE_TICKS : buildTraceAxisTicks(axis, zoomWindowState);
  const nowPosition = axis === null ? null : traceNowPosition(axis, zoomWindowState);
  const overviewNowPosition = axis === null ? null : traceNowPosition(axis, FULL_WINDOW);
  const animateScale = axis !== null && axis.nowMs !== null && nowMs > zoomChangedAtMs;
  const scaleTransition = animateScale ? LIVE_SCALE_TRANSITION : "transition-none";
  const zoom = normalizeTraceWindow(zoomWindowState);
  const workflowName = trace?.headSha ?? reference?.repository ?? "CI";
  const spanCount = trace?.spans.length ?? 0;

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
      traceKey,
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
      active.traceKey !== traceKey ||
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

  const toggleCollapsed = (id: string) => {
    updateViewState((current) => {
      const next = new Set(current.collapsedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { ...current, collapsedIds: next };
    });
  };

  const openSpan = (url: string | null) => {
    if (url === null) return;
    void openLink(url).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: gt`Unable to open CI details` });
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) drag.current = null;
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup
        aria-labelledby={titleId}
        className="flex max-w-none flex-col overflow-hidden sm:max-w-none"
        style={TRACE_DIALOG_STYLE}
      >
        <div className="shrink-0 border-b border-border">
          <DialogHeader variant="compact">
            <DialogTitle id={titleId} variant="code">
              <T>
                CI trace · <Var>{workflowName}</Var> · <Var>{spanCount}</Var> spans
              </T>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <T>
                Search and explore workflow, job, queue, and step timings for this pull request.
              </T>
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
              onChange={(event) => {
                const value = event.currentTarget.value;
                updateViewState((current) => ({ ...current, search: value }));
              }}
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
                  onClick={() =>
                    updateViewState((current) => ({
                      ...current,
                      collapsedIds: allCollapsed ? new Set<string>() : expandableIds,
                    }))
                  }
                  className="shrink-0"
                />
              }
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3.5", allCollapsed && "-rotate-90")}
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
            {overviewRows.map((row, index) =>
              row.bar === null ? null : (
                <span
                  key={row.span.id}
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute h-px min-w-px",
                    TRACE_STATUS_TONE[row.span.status],
                    scaleTransition,
                  )}
                  style={{
                    left: percent(row.bar.offset),
                    width: percent(row.bar.width),
                    top: `${Math.min(96, Math.max(4, ((index + 1) / (overviewRows.length + 1)) * 100))}%`,
                  }}
                />
              ),
            )}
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
            <div className="truncate px-5 py-2 font-mono tabular-nums">
              {axis === null
                ? gt`No timing data`
                : gt`Start ${{ timestamp: formatTraceTimestamp(axis.originMs) }}`}
            </div>
            <div className="relative h-9 overflow-hidden border-l border-border/70">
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
          {query.isPending && trace === null ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner /> <T>Loading CI trace</T>
            </div>
          ) : query.error !== null && trace === null ? (
            <div role="alert" className="p-6 text-sm text-destructive">
              {query.error}
            </div>
          ) : rows.length === 0 ? (
            <div className="p-6 text-sm text-muted-foreground">
              {trace?.spans.length === 0 ? (
                <T>No workflow runs or checks were found for this commit.</T>
              ) : (
                <T>No spans match this search.</T>
              )}
            </div>
          ) : (
            <div className="relative group-data-scrolling/trace:pointer-events-none">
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
              {rows.map((row) => {
                const speed = classifyTraceSpeed(row.durationMs, row.span.baselineDurationMs);
                const collapsed = search.trim().length === 0 && collapsedIds.has(row.span.id);
                const childCountLabel = gt`${plural(
                  { count: row.childCount },
                  {
                    one: part`${{ count: row.childCount }} child`,
                    other: part`${{ count: row.childCount }} children`,
                  },
                )}`;
                const collapseLabel = collapsed
                  ? gt`Expand ${{ span: row.span.name }}; ${{ children: childCountLabel }}`
                  : gt`Collapse ${{ span: row.span.name }}; ${{ children: childCountLabel }}`;
                const durationStyle = row.bar === null ? null : durationLabelStyle(row.bar);
                const speedLabel = speed === "slow" ? gt`Slow` : speed === "fast" ? gt`Fast` : null;
                return (
                  <div
                    key={row.span.id}
                    className="grid min-h-8 border-b border-border/40 text-xs hover:bg-muted/25"
                    style={TIMELINE_COLUMN_STYLE}
                  >
                    <div
                      className="relative flex min-w-0 items-center gap-2 overflow-hidden px-3"
                      style={{ paddingLeft: `${12 + row.depth * 18}px` }}
                    >
                      {row.depth === 0 && !visibleParentIds.has(row.span.id) ? null : (
                        <span aria-hidden className="pointer-events-none absolute inset-0">
                          {row.connectors.map(({ id, continues }, index) => (
                            <span
                              key={id}
                              className="absolute border-l border-border/70"
                              style={{
                                left: `${20 + index * 18}px`,
                                top: 0,
                                bottom: continues ? 0 : "50%",
                              }}
                            />
                          ))}
                          {row.depth === 0 ? null : (
                            <span
                              className="absolute top-1/2 border-t border-border/70"
                              style={{ left: `${20 + (row.depth - 1) * 18}px`, width: "18px" }}
                            />
                          )}
                          {visibleParentIds.has(row.span.id) ? (
                            <span
                              className="absolute border-l border-border/70"
                              style={{ left: `${20 + row.depth * 18}px`, top: "50%", bottom: 0 }}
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
                          className="size-4 shrink-0"
                        >
                          {collapsed ? (
                            <ChevronRightIcon aria-hidden className="size-3" />
                          ) : (
                            <ChevronDownIcon aria-hidden className="size-3" />
                          )}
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
                      <SharedTooltipTrigger
                        label={row.span.name}
                        disabled={row.span.url === null}
                        render={
                          <button
                            type="button"
                            disabled={row.span.url === null}
                            onClick={() => openSpan(row.span.url)}
                            className="min-w-0 truncate text-start font-medium text-foreground/90 enabled:hover:underline disabled:cursor-default"
                          />
                        }
                      >
                        {row.span.name}
                      </SharedTooltipTrigger>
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
      </DialogPopup>
    </Dialog>
  );
}
