import type { PullRequestCheck } from "@t3tools/contracts";

import { pullRequestChecksState } from "../pullRequest/pullRequestPresentation";

export interface ChecksWaterfallRow {
  readonly check: PullRequestCheck;
  /** The bar as fractions of the shared axis; null when the host did not report a start time. */
  readonly bar: { readonly offset: number; readonly width: number } | null;
  /** How long it ran, or has run so far; null until it starts or when no finish time was reported. */
  readonly durationMs: number | null;
}

export interface ChecksWaterfall {
  readonly spanMs: number;
  readonly rows: ReadonlyArray<ChecksWaterfallRow>;
}

function timeOf(value: string | undefined): number | null {
  const ms = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function checkEnd(check: PullRequestCheck, start: number, nowMs: number): number | null {
  const completed = timeOf(check.completedAt);
  if (completed !== null) return Math.max(start, completed);
  return check.status === "pending" ? Math.max(start, nowMs) : null;
}

/**
 * Places checks on one time axis so a bar's start shows what it waited for and its length can be
 * compared with the other checks. Pending checks grow to now; checks without timing remain listed
 * without inventing a bar. Null means the host did not report any start times.
 */
export function buildChecksWaterfall(
  checks: ReadonlyArray<PullRequestCheck>,
  nowMs: number,
): ChecksWaterfall | null {
  const timed = checks.map((check) => {
    const start = timeOf(check.startedAt);
    return { check, start, end: start === null ? null : checkEnd(check, start, nowMs) };
  });
  const starts = timed.flatMap(({ start }) => (start === null ? [] : [start]));
  if (starts.length === 0) return null;

  const origin = Math.min(...starts);
  const last = Math.max(
    origin,
    checks.some((check) => check.status === "pending") ? nowMs : origin,
    ...timed.map(({ start, end }) => end ?? start ?? origin),
  );
  const spanMs = Math.max(last - origin, 1_000);

  return {
    spanMs,
    rows: timed.map(({ check, start, end }) => {
      if (start === null) return { check, bar: null, durationMs: null };
      const offset = Math.min(1, Math.max(0, (start - origin) / spanMs));
      const durationMs = end === null ? null : Math.max(0, end - start);
      return {
        check,
        bar: {
          offset,
          width: durationMs === null ? 0 : Math.min(1 - offset, durationMs / spanMs),
        },
        durationMs,
      };
    }),
  };
}

export function failedChecksOf(
  checks: ReadonlyArray<PullRequestCheck>,
): ReadonlyArray<PullRequestCheck> {
  return checks.filter((check) => check.status === "failure" || check.status === "cancelled");
}

export type ChecksDockHeadline =
  | { readonly kind: "failing" }
  | { readonly kind: "pending"; readonly settled: number; readonly total: number }
  | { readonly kind: "summary" };

/** Describes which translated headline the dock should render. */
export function checksDockHeadline(checks: ReadonlyArray<PullRequestCheck>): ChecksDockHeadline {
  if (pullRequestChecksState(checks) === "failing") return { kind: "failing" };
  if (checks.some((check) => check.status === "pending")) {
    const settled = checks.filter(
      (check) => check.status !== "pending" && check.status !== "action-required",
    ).length;
    return { kind: "pending", settled, total: checks.length };
  }
  return { kind: "summary" };
}
