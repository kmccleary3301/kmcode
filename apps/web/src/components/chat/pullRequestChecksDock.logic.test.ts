import type { PullRequestCheck, PullRequestCheckStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildChecksWaterfall,
  checksDockHeadline,
  failedChecksOf,
} from "./pullRequestChecksDock.logic";

const BASE_MS = Date.parse("2026-11-03T10:00:00.000Z");
const at = (seconds: number) => new Date(BASE_MS + seconds * 1_000).toISOString();

function check(
  name: string,
  status: PullRequestCheckStatus,
  startedAt?: number,
  completedAt?: number,
): PullRequestCheck {
  return {
    name,
    status,
    description: null,
    url: null,
    ...(startedAt === undefined ? {} : { startedAt: at(startedAt) }),
    ...(completedAt === undefined ? {} : { completedAt: at(completedAt) }),
  };
}

describe("buildChecksWaterfall", () => {
  it("lays completed checks on one axis from the first start to the last finish", () => {
    const waterfall = buildChecksWaterfall(
      [
        check("build", "success", 0, 40),
        check("lint", "success", 10, 30),
        check("e2e", "failure", 40, 60),
      ],
      BASE_MS + 600_000,
    );

    expect(waterfall?.spanMs).toBe(60_000);
    expect(waterfall?.rows.map((row) => [row.check.name, row.bar, row.durationMs])).toEqual([
      ["build", { offset: 0, width: 40 / 60 }, 40_000],
      ["lint", { offset: 10 / 60, width: 20 / 60 }, 20_000],
      ["e2e", { offset: 40 / 60, width: 20 / 60 }, 20_000],
    ]);
  });

  it("extends the axis to now while checks are pending and leaves queued checks without bars", () => {
    const waterfall = buildChecksWaterfall(
      [check("build", "success", 0, 20), check("e2e", "pending", 10), check("deploy", "pending")],
      BASE_MS + 50_000,
    );

    expect(waterfall?.spanMs).toBe(50_000);
    expect(waterfall?.rows.map((row) => [row.check.name, row.bar, row.durationMs])).toEqual([
      ["build", { offset: 0, width: 20 / 50 }, 20_000],
      ["e2e", { offset: 10 / 50, width: 40 / 50 }, 40_000],
      ["deploy", null, null],
    ]);
  });

  it("does not draw a negative duration when the local clock trails the host", () => {
    const waterfall = buildChecksWaterfall([check("e2e", "pending", 30)], BASE_MS);

    expect(waterfall?.rows[0]?.bar?.width).toBe(0);
    expect(waterfall?.rows[0]?.durationMs).toBe(0);
  });

  it("omits the axis when no check reported a start time", () => {
    expect(
      buildChecksWaterfall([check("build", "success"), check("e2e", "pending")], BASE_MS),
    ).toBeNull();
  });
});

describe("checks dock actions and headline", () => {
  it("names failed and cancelled checks for the fix action", () => {
    const failed = [check("e2e", "failure"), check("deploy", "cancelled")];
    expect(failedChecksOf(failed).map(({ name }) => name)).toEqual(["e2e", "deploy"]);
  });

  it("uses a failure headline while other checks are running", () => {
    expect(checksDockHeadline([check("e2e", "failure"), check("build", "pending")])).toEqual({
      kind: "failing",
    });
  });

  it("counts settled checks while pending and otherwise uses the summary", () => {
    expect(
      checksDockHeadline([
        check("build", "success"),
        check("lint", "skipped"),
        check("e2e", "pending"),
      ]),
    ).toEqual({ kind: "pending", settled: 2, total: 3 });
    expect(checksDockHeadline([check("build", "success"), check("e2e", "success")])).toEqual({
      kind: "summary",
    });
  });
});
