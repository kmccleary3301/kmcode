import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { describe, expect, it } from "vite-plus/test";

import {
  currentThreadRowPreviewText,
  firstPlainLine,
  threadsWantingPreview,
  type ThreadRowPreview,
} from "./thread-row-previews";

const environmentId = EnvironmentId.make("env");
const run = (id: string, startedAt: string, completedAt: string | null) => ({
  runId: RunId.make(id),
  status: completedAt === null ? ("running" as const) : ("completed" as const),
  requestedAt: startedAt,
  startedAt,
  completedAt,
  assistantMessageId: null,
});
const thread = (id: string, latestRun: ReturnType<typeof run>) => ({
  environmentId,
  id: ThreadId.make(id),
  latestRun,
  runtime: {
    status: latestRun.completedAt === null ? ("running" as const) : ("completed" as const),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: latestRun.startedAt,
    activeRunId: latestRun.completedAt === null ? latestRun.runId : null,
  },
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  interactionMode: "default" as const,
  hasActionableProposedPlan: false,
});

describe("firstPlainLine", () => {
  it.each([
    ["## Fixed\n\nThe rest", "Fixed"],
    ["**Done:** rows show `SessionRow.tsx` now.", "Done: rows show SessionRow.tsx now."],
    ["```ts\nconst a = 1;\n```\nThat is the fix.", "That is the fix."],
    ["---\n\n- [the PR](https://x.test/a_(b)) is open", "the PR is open"],
    ["Set `use_thread_list` and a * b", "Set use_thread_list and a * b"],
    ["Renamed snake_case_name to camelCase", "Renamed snake_case_name to camelCase"],
    ["if a < b and c > d, stop", "if a < b and c > d, stop"],
    ["***\n```\nonly code", ""],
  ])("reads %j as %j", (markdown, line) => {
    expect(firstPlainLine(markdown)).toBe(line);
  });
});

describe("currentThreadRowPreviewText", () => {
  const preview = (runId: string, asOf: string): ThreadRowPreview => ({
    text: "Line",
    runId: RunId.make(runId),
    asOf: Date.parse(asOf),
  });
  it("drops a line from before the current run", () => {
    const working = thread("a", run("run-2", "2026-01-01T00:10:00Z", null));
    expect(currentThreadRowPreviewText(working, preview("run-1", "2026-01-01T00:05:00Z"))).toBe(
      null,
    );
    expect(currentThreadRowPreviewText(working, preview("run-2", "2026-01-01T00:11:00Z"))).toBe(
      "Line",
    );
  });
  it("keeps the earlier line when a later run finished without a reply", () => {
    const quiet = thread("a", run("run-2", "2026-01-01T00:10:00Z", "2026-01-01T00:12:00Z"));
    expect(currentThreadRowPreviewText(quiet, preview("run-1", "2026-01-01T00:12:00Z"))).toBe(
      "Line",
    );
    expect(currentThreadRowPreviewText(quiet, preview("run-1", "2026-01-01T00:11:00Z"))).toBe(null);
  });
});

it("asks for missing lines once per run and for working threads on an interval", () => {
  const now = Date.parse("2026-01-01T02:00:00Z");
  const working = thread("working", run("w", "2026-01-01T01:00:00Z", null));
  const finished = thread("done", run("d", "2026-01-01T00:30:00Z", "2026-01-01T00:40:00Z"));
  const known = thread("known", run("k", "2026-01-01T00:20:00Z", "2026-01-01T00:25:00Z"));
  const key = (id: string) => threadKey({ environmentId, threadId: ThreadId.make(id) });
  const wanted = (requested: Map<string, { at: number; runId: string | null }>) =>
    threadsWantingPreview({
      threads: [known, finished, working],
      previewOf: (candidate) =>
        candidate === key("known") ? { text: "Line", runId: RunId.make("k"), asOf: 0 } : null,
      requested,
      now,
    }).map((entry) => entry.id);

  expect(wanted(new Map())).toEqual(["working", "done"]);
  const asked = (at: number) =>
    new Map([
      [key("working"), { at, runId: "w" }],
      [key("done"), { at, runId: "d" }],
    ]);
  expect(wanted(asked(now - 10_000))).toEqual([]);
  expect(wanted(asked(now - 120_000))).toEqual(["working"]);
});
