import type { PullRequestTrace } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTraceAxis,
  buildTraceAxisTicks,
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

describe("pull request CI trace logic", () => {
  it("builds one axis and a nested timeline, with running durations ending at now", () => {
    const axis = buildTraceAxis(trace, BASE_MS + 70_000);
    expect(axis).toEqual({ originMs: BASE_MS, spanMs: 60_000, nowMs: null });

    const rows = buildTraceRows(trace, BASE_MS + 70_000, "", new Set(), FULL_WINDOW);
    expect(rows.map((row) => [row.span.name, row.depth, row.childCount])).toEqual([
      ["Frontend CI", 0, 2],
      ["Queued", 1, 0],
      ["Build", 1, 1],
      ["Compile", 2, 0],
    ]);
    expect(rows.map((row) => row.connectorContinues)).toEqual([
      [],
      [true],
      [false],
      [false, false],
    ]);
    expect(rows[2]?.bar).toEqual({ offset: 10 / 60, width: 30 / 60 });
    expect(rows[2]?.durationMs).toBe(30_000);
  });

  it("keeps live runs short of the axis end and grows the scale as time passes", () => {
    const live: PullRequestTrace = {
      ...trace,
      spans: trace.spans.map((span) =>
        span.id === "run:1" ? { ...span, status: "pending", completedAt: null } : span,
      ),
    };
    const axisAt = (source: PullRequestTrace, nowMs: number) => {
      const axis = buildTraceAxis(source, nowMs);
      if (axis === null) throw new Error("expected a timed trace");
      return axis;
    };
    const early = axisAt(live, BASE_MS + 94_000);
    expect(early.nowMs).toBe(BASE_MS + 94_000);
    expect(early.spanMs).toBeCloseTo(100_000);
    expect(axisAt(live, BASE_MS + 188_000).spanMs).toBeCloseTo(200_000);
    expect(traceNowPosition(early, FULL_WINDOW)).toBeCloseTo(0.94);
    // The finished build bar shrinks as the running workflow stretches the scale.
    const earlyBuild = buildTraceRows(live, BASE_MS + 94_000, "", new Set(), FULL_WINDOW)[2];
    const laterBuild = buildTraceRows(live, BASE_MS + 188_000, "", new Set(), FULL_WINDOW)[2];
    expect(earlyBuild?.bar?.width).toBeCloseTo(0.3);
    expect(laterBuild?.bar?.width).toBeCloseTo(0.15);
    expect(traceNowPosition(early, { start: 0, end: 0.5 })).toBeNull();
    expect(traceNowPosition(early, { start: 0.5, end: 1 })).toBeCloseTo(0.88);
    expect(traceNowPosition(axisAt(trace, BASE_MS + 94_000), FULL_WINDOW)).toBeNull();
  });

  it("filters matching spans while retaining ancestors and respects collapsed groups", () => {
    expect(
      buildTraceRows(trace, BASE_MS + 60_000, "compile", new Set(), FULL_WINDOW).map(
        (row) => row.span.name,
      ),
    ).toEqual(["Frontend CI", "Build", "Compile"]);
    expect(
      buildTraceRows(trace, BASE_MS + 60_000, "", new Set(["run:1"]), FULL_WINDOW),
    ).toHaveLength(1);
  });
  it("keeps workflow children side by side and exposes their tree connectors", () => {
    const rows = buildTraceRows(trace, BASE_MS + 60_000, "", new Set(), FULL_WINDOW);
    expect(rows.map((row) => row.span.name)).toEqual(["Frontend CI", "Queued", "Build", "Compile"]);
    expect(rows[1]?.connectorContinues).toEqual([true]);
    expect(rows[2]?.connectorContinues).toEqual([false]);
    expect(rows[3]?.connectorContinues).toEqual([false, false]);
  });

  it("clips row bars and tick labels to the selected minimap window", () => {
    const window = { start: 0.25, end: 0.75 };
    const rows = buildTraceRows(trace, BASE_MS + 60_000, "", new Set(), window);
    expect(rows[2]?.bar).toEqual({ offset: 0, width: 25 / 30 });
    expect(
      buildTraceAxisTicks({ originMs: BASE_MS, spanMs: 60_000, nowMs: null }, window).map(
        (tick) => tick.label,
      ),
    ).toEqual(["15s", "20s", "25s", "30s", "35s", "40s", "45s"]);
  });

  it("keeps a draggable zoom window in bounds and lets either edge resize", () => {
    expect(moveTraceWindow({ start: 0.2, end: 0.5 }, 0.7)).toEqual({ start: 0.7, end: 1 });
    const resized = resizeTraceWindow({ start: 0.2, end: 0.5 }, "start", 0.9);
    expect(resized.start).toBeCloseTo(0.46);
    expect(resized.end).toBeCloseTo(0.5);
    expect(traceWindowAtPointer({ start: 0.2, end: 0.5 }, 0.5, "move", 0.2)).toEqual({
      start: 0.5,
      end: 0.8,
    });
    const normalized = normalizeTraceWindow({ start: 0.99, end: 1 });
    expect(normalized.start).toBeCloseTo(0.975);
    expect(normalized.end).toBe(1);
  });

  it("classifies only changes outside the baseline ratio and five-second threshold", () => {
    expect(classifyTraceSpeed(35_000, 20_000)).toBe("slow");
    expect(classifyTraceSpeed(14_000, 21_000)).toBe("fast");
    expect(classifyTraceSpeed(24_999, 20_000)).toBeNull();
    expect(classifyTraceSpeed(16_000, 20_000)).toBeNull();
    expect(classifyTraceSpeed(100_000, null)).toBeNull();
  });

  it("formats durations with compact minute and hour labels", () => {
    expect(formatTraceDuration(85_000)).toBe("1m25s");
    expect(formatTraceDuration(3_721_000)).toBe("1h2m");
    expect(formatTraceDuration(900)).toBe("1s");
  });
});
