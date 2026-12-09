import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  adjacentGroupMembers,
  groupDifferences,
  placeInboxGroups,
  threadGroups,
} from "./threadGroups.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projA = ProjectId.make("proj-a");
const projB = ProjectId.make("proj-b");

function makeShell(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const base = presentThreadShell(envA, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    projectId: projA,
  });
  return { ...base, ...overrides };
}

describe("threadGroups state helpers", () => {
  it("groups members adjacently at the highest member's position", () => {
    const g = { id: "g1", name: "Launch" };
    const a = makeShell("a", { group: g });
    const solo = makeShell("solo");
    const b = makeShell("b", { group: g });
    expect(adjacentGroupMembers([a, solo, b]).map((t) => t.id)).toEqual(["a", "b", "solo"]);
    expect(
      threadGroups([a, solo, b])
        .get("g1")
        ?.map((t) => t.id),
    ).toEqual(["a", "b"]);
  });

  it("places inbox groups together across pinned, active, and working shelves", () => {
    const gPinned = { id: "g-pin", name: "Pinned" };
    const gWork = { id: "g-work", name: "Working" };
    const gAttention = { id: "g-attn", name: "Attention" };

    const p1 = makeShell("p1", { group: gPinned });
    const p2 = makeShell("p2", { group: gPinned });
    const w1 = makeShell("w1", { group: gWork });
    const w2 = makeShell("w2", { group: gWork });
    const a1 = makeShell("a1", { group: gAttention, hasPendingApprovals: true });
    const a2 = makeShell("a2", { group: gAttention });
    const soloActive = makeShell("solo-active");

    const pinned = [p1];
    const active = [soloActive, p2, w1, a1];
    const working = [w2, a2];
    placeInboxGroups(pinned, active, working);

    expect(pinned.map((t) => t.id)).toEqual(["p1", "p2"]);
    expect(active.map((t) => t.id)).toEqual(["solo-active", "a1", "a2"]);
    expect(working.map((t) => t.id)).toEqual(["w1", "w2"]);
  });

  it("pulls a working group into active when a member has an unseen failed run", () => {
    const g = { id: "g-fail", name: "Failure" };
    const failed = makeShell("failed", {
      group: g,
      lastVisitedAt: "2026-06-20T00:00:00.000Z",
      latestRun: {
        runId: RunId.make("r1"),
        status: "failed",
        requestedAt: "2026-06-20T00:01:00.000Z",
        startedAt: "2026-06-20T00:01:00.000Z",
        completedAt: "2026-06-20T00:02:00.000Z",
        assistantMessageId: null,
      },
    });
    const running = makeShell("running", { group: g });
    const pinned: EnvironmentThreadShell[] = [];
    const active = [failed];
    const working = [running];
    placeInboxGroups(pinned, active, working);
    expect(active.map((t) => t.id)).toEqual(["failed", "running"]);
    expect(working).toEqual([]);
  });

  it("computes stable cached GroupDifferences across traits", () => {
    const t1 = makeShell("t1", { environmentId: envA, projectId: projA });
    const t2 = makeShell("t2", {
      environmentId: envB,
      projectId: projB,
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex-2"),
        model: "gpt-5.4",
      },
    });
    const d1 = groupDifferences([t1, t2], (t) => `${t.environmentId}:${t.projectId}`);
    const d2 = groupDifferences([t1, t2], (t) => `${t.environmentId}:${t.projectId}`);
    expect(d1).toBe(d2);
    expect(d1).toEqual({
      environment: true,
      model: true,
      pullRequest: false,
      project: true,
      multiline: true,
    });
  });
});
