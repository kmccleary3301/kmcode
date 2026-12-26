import type { PullRequestTrace } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProvisionalTraceFromChecks,
  buildTraceAxis,
  buildTraceAxisTicks,
  buildTraceOverviewBars,
  buildTraceRows,
  classifyTraceSpeed,
  formatTraceDuration,
  moveTraceWindow,
  normalizeTraceWindow,
  resizeTraceWindow,
  traceNowPosition,
  traceWindowAtPointer,
} from "./PullRequestTrace.logic";

const BASE_MS = Date.parse("2026-10-14T20:33:51.000Z");
const at = (seconds: number) => new Date(BASE_MS + seconds * 1_000).toISOString();

const trace: PullRequestTrace = {
  headSha: "abc123",
  spans: [
    {
      id: "run:1",
      parentId: null,
      kind: "workflow",
      name: "Frontend CI",
      workflowId: "7",
      workflowName: "Frontend CI",
      status: "success",
      startedAt: at(0),
      completedAt: at(60),
      url: "https://github.com/acme/web/actions/runs/1",
      baselineDurationMs: null,
    },
    {
      id: "queue:1",
      parentId: "run:1",
      kind: "queue",
      name: "Queued",
      workflowId: "7",
      workflowName: "Frontend CI",
      status: "success",
      startedAt: at(0),
      completedAt: at(10),
      url: "https://github.com/acme/web/actions/runs/1/job/2",
      baselineDurationMs: null,
    },
    {
      id: "job:1",
      parentId: "run:1",
      kind: "job",
      name: "Build",
      workflowId: "7",
      workflowName: "Frontend CI",
      status: "success",
      startedAt: at(10),
      completedAt: at(40),
      url: "https://github.com/acme/web/actions/runs/1/job/2",
      baselineDurationMs: 20_000,
    },
    {
      id: "step:1",
      parentId: "job:1",
      kind: "step",
      name: "Compile",
      workflowId: "7",
      workflowName: "Frontend CI",
      status: "success",
      startedAt: at(20),
      completedAt: at(30),
      url: "https://github.com/acme/web/actions/runs/1/job/2",
      baselineDurationMs: 10_000,
    },
  ],
};

const FULL_WINDOW = { start: 0, end: 1 };

function axisAt(source: PullRequestTrace, nowMs: number) {
  const axis = buildTraceAxis(source, nowMs);
  if (axis === null) throw new Error("expected a timed trace");
  return axis;
}

describe("pull request CI trace logic", () => {
  it("builds one time axis and nested rows with their durations and connectors", () => {
    const axis = buildTraceAxis(trace, BASE_MS + 70_000);
    expect(axis).toEqual({ originMs: BASE_MS, spanMs: 60_000, nowMs: null });

    const rows = buildTraceRows(trace, BASE_MS + 70_000, "", new Set(), FULL_WINDOW);
    expect(rows.map((row) => [row.span.name, row.depth, row.childCount])).toEqual([
      ["Frontend CI", 0, 2],
      ["Queued", 1, 0],
      ["Build", 1, 1],
      ["Compile", 2, 0],
    ]);
    expect(rows.map((row) => row.connectors)).toEqual([
      [],
      [{ id: "run:1", continues: true }],
      [{ id: "run:1", continues: false }],
      [
        { id: "run:1", continues: false },
        { id: "job:1", continues: false },
      ],
    ]);
    expect(rows[2]?.bar).toEqual({ offset: 10 / 60, width: 30 / 60 });
    expect(rows[2]?.durationMs).toBe(30_000);
  });

  it("keeps matching descendants with their ancestors and respects collapsed groups", () => {
    expect(
      buildTraceRows(trace, BASE_MS + 60_000, "compile", new Set(), FULL_WINDOW).map(
        (row) => row.span.name,
      ),
    ).toEqual(["Frontend CI", "Build", "Compile"]);
    const collapsedRows = buildTraceRows(
      trace,
      BASE_MS + 60_000,
      "",
      new Set(["run:1"]),
      FULL_WINDOW,
    );
    expect(collapsedRows).toHaveLength(1);
  });

  it("clips bars and tick labels to the selected zoom window", () => {
    const window = { start: 0.25, end: 0.75 };
    const rows = buildTraceRows(trace, BASE_MS + 60_000, "", new Set(), window);
    expect(rows[2]?.bar).toEqual({ offset: 0, width: 25 / 30 });
    expect(
      buildTraceAxisTicks(axisAt(trace, BASE_MS + 60_000), window).map((tick) => tick.label),
    ).toEqual(["15s", "20s", "25s", "30s", "35s", "40s", "45s"]);
  });

  it("keeps a draggable window in bounds and enforces its minimum width at the edges", () => {
    expect(moveTraceWindow({ start: 0.2, end: 0.5 }, 0.7)).toEqual({ start: 0.7, end: 1 });
    expect(resizeTraceWindow({ start: 0.2, end: 0.5 }, "start", 0.9)).toEqual({
      start: 0.46,
      end: 0.5,
    });
    expect(traceWindowAtPointer({ start: 0.2, end: 0.5 }, 0.5, "move", 0.2)).toEqual({
      start: 0.5,
      end: 0.8,
    });
    const edgeWindow = normalizeTraceWindow({ start: 0.99, end: 1 });
    expect(edgeWindow.end - edgeWindow.start).toBeCloseTo(0.04);
    expect(edgeWindow.end).toBe(1);
  });

  it("reserves headroom for live runs and moves the now marker with the scale", () => {
    const live: PullRequestTrace = {
      ...trace,
      spans: trace.spans.map((span) =>
        span.id === "run:1" ? { ...span, status: "pending", completedAt: null } : span,
      ),
    };
    const early = axisAt(live, BASE_MS + 94_000);
    expect(early.nowMs).toBe(BASE_MS + 94_000);
    expect(early.spanMs).toBeCloseTo(100_000);
    expect(axisAt(live, BASE_MS + 188_000).spanMs).toBeCloseTo(200_000);
    expect(traceNowPosition(early, FULL_WINDOW)).toBeCloseTo(0.94);
    expect(traceNowPosition(early, { start: 0, end: 0.5 })).toBeNull();
    expect(traceNowPosition(early, { start: 0.5, end: 1 })).toBeCloseTo(0.88);

    const earlyBuild = buildTraceRows(live, BASE_MS + 94_000, "", new Set(), FULL_WINDOW)[2];
    const laterBuild = buildTraceRows(live, BASE_MS + 188_000, "", new Set(), FULL_WINDOW)[2];
    expect(earlyBuild?.bar?.width).toBeCloseTo(0.3);
    expect(laterBuild?.bar?.width).toBeCloseTo(0.15);
    expect(traceNowPosition(axisAt(trace, BASE_MS + 94_000), FULL_WINDOW)).toBeNull();
  });

  it("compares spans to their branch baseline and formats durations for the timeline", () => {
    expect(classifyTraceSpeed(30_000, 20_000)).toBe("slow");
    expect(classifyTraceSpeed(10_000, 20_000)).toBe("fast");
    expect(classifyTraceSpeed(23_000, 20_000)).toBeNull();
    expect(classifyTraceSpeed(30_000, null)).toBeNull();
    expect(formatTraceDuration(3_723_000)).toBe("1h2m");
    expect(formatTraceDuration(124_000)).toBe("2m4s");
  });

  it("returns no time axis for spans whose start times are absent", () => {
    const untimed: PullRequestTrace = {
      ...trace,
      spans: trace.spans.map((span) => ({ ...span, startedAt: null, completedAt: null })),
    };
    expect(buildTraceAxis(untimed, BASE_MS)).toBeNull();
    const untimedRows = buildTraceRows(untimed, BASE_MS, "", new Set(), FULL_WINDOW);
    expect(untimedRows.every((row) => row.bar === null)).toBe(true);
    expect(buildTraceOverviewBars(untimed, null, BASE_MS)).toEqual([]);
  });

  it("builds provisional check rows without placeholders and derives overview bars directly", () => {
    const provisional = buildProvisionalTraceFromChecks("abc123", [
      {
        name: "Tests",
        status: "success",
        description: null,
        url: "https://github.com/acme/web/actions/runs/1",
        startedAt: at(0),
        completedAt: at(30),
      },
      {
        name: "Placeholder",
        status: "action-required",
        description: null,
        url: null,
        placeholder: true,
      },
    ]);
    expect(provisional?.headSha).toBe("abc123");
    expect(provisional?.spans).toHaveLength(1);
    expect(provisional?.spans[0]).toMatchObject({ kind: "check", name: "Tests" });
    expect(
      buildTraceOverviewBars(trace, axisAt(trace, BASE_MS + 70_000), BASE_MS + 70_000),
    ).toHaveLength(4);
  });
});
