import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { OrchestrationV2SubagentWorkflow } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import {
  subagentNotificationLabel,
  compareAgentLaunches,
  agentDestination,
  agentPreview,
  agentClock,
  agentCounts,
  agentDetailLines,
  minimalAgentState,
  resolveSubagentRowPresentation,
  workflowRail,
} from "./threadAgentsPresentation";

const base = {
  title: null,
  prompt: "Audit the timestamps",
  status: "running" as const,
  result: null,
  childThreadId: "thread-child" as never,
};

describe("subagentNotificationLabel", () => {
  it("uses a named task and keeps its outcome even if the agent has resumed", () => {
    expect(subagentNotificationLabel({ ...base, title: "/root/map_rows" }, "completed")).toBe(
      "Map Rows · Completed",
    );
    expect(subagentNotificationLabel(base, "failed")).toBe("Audit the timestamps · Failed");
    expect(subagentNotificationLabel(null, "completed")).toBe("Subagent · Completed");
  });
});

describe("resolveSubagentRowPresentation", () => {
  it("leads with the result once the agent has settled", () => {
    const row = resolveSubagentRowPresentation({
      ...base,
      status: "completed",
      progress: "Reading files",
      result: "Found two\n  problems",
    });

    expect(row.detail).toBe("Found two problems");
    expect(row.tone).toBe("completed");
    expect(row.statusLabel).toBe("Completed");
  });
});

type WorkflowAgent = OrchestrationV2SubagentWorkflow["agents"][number];

const workflowRailOf = (
  agents: ReadonlyArray<WorkflowAgent>,
  status: "running" | "completed" = "running",
) =>
  workflowRail(
    deriveWorkflowGroups(
      projectedSubagentsToRuntime([
        {
          id: "workflow",
          title: "Mobile Stop review",
          prompt: "",
          model: null,
          status,
          result: null,
          startedAt: DateTime.makeUnsafe("2026-08-01T10:00:00.000Z"),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-08-01T10:00:05.000Z"),
          workflow: {
            phases: [
              { index: 0, title: "Inspect" },
              { index: 1, title: "Verify" },
              { index: 2, title: "Report" },
            ],
            agents,
          },
        },
      ]),
    )[0]!,
  );

const agent = (
  index: number,
  phaseIndex: number | undefined,
  state: WorkflowAgent["state"],
  overrides: Partial<WorkflowAgent> = {},
): WorkflowAgent => ({
  index,
  label: `agent ${index}`,
  state,
  ...(phaseIndex === undefined ? {} : { phaseIndex }),
  ...overrides,
});

describe("workflowRail", () => {
  it("keeps declared phases without agents and gives unphased agents a stop", () => {
    const rail = workflowRailOf([
      agent(1, 0, "completed"),
      agent(2, 1, "running"),
      agent(3, undefined, "queued"),
    ]);

    expect(rail.map((item) => [item.title, item.tone, item.members.length])).toEqual([
      ["Inspect", "completed", 1],
      ["Verify", "working", 1],
      ["Report", "queued", 0],
      ["Other", "queued", 1],
    ]);
  });
});

describe("Minimal delegation", () => {
  it("distinguishes working from queued, waiting, parked, and disconnected", () => {
    const agents = Array.from({ length: 7 }, () => minimalAgentState(base));
    expect(agentCounts(agents)).toMatchObject({
      label: "7/7 working",
      accessibilityLabel: "7 of 7 agents working",
    });
    expect(
      agentCounts([
        ...agents.slice(0, 2),
        minimalAgentState({ status: "pending" }),
        minimalAgentState({ status: "waiting" }),
        minimalAgentState({ status: "idle", parked: true }),
        minimalAgentState(base, "approval"),
        minimalAgentState(base, "disconnected"),
      ]),
    ).toMatchObject({ working: 2, waiting: 2, pending: 1, approval: 1, disconnected: 1 });
  });
  it("keeps an earlier child in place when a later child is still active", () => {
    const positions = new Map([
      ["first", 0],
      ["second", 1],
    ]);
    const rows = ["second", "first"].map((key) => ({
      key,
      subagent: { id: key },
      startedAt: null,
      status: key === "first" ? "completed" : "running",
    }));
    expect(
      rows.sort((a, b) => compareAgentLaunches(a, b, positions)).map((row) => row.key),
    ).toEqual(["first", "second"]);
    expect(agentCounts(["approval", "input", "completed"]).label).toBe(
      "1 needs approval · 1 needs input",
    );
  });
  it("keeps hidden failures and prompts visible without changing the other children", () => {
    const rows = ["a", "b", "c", "d", "e"].map((id) => ({
      activity: { id },
      state: minimalAgentState(base),
    }));
    const ids = ["a", "b"];
    expect(agentPreview(rows, ids)).toEqual({
      visible: [true, true, false, false, false],
      remaining: 3,
    });
    expect(
      agentPreview(
        rows.map((row) => (row.activity.id === "d" ? { ...row, state: "failed" } : row)),
        ids,
      ),
    ).toEqual({ visible: [true, true, false, true, false], remaining: 2 });
    expect(
      agentPreview(
        rows.map((row) => (row.activity.id === "e" ? { ...row, state: "input" } : row)),
        ids,
      ),
    ).toEqual({ visible: [true, true, false, false, true], remaining: 2 });
  });
  it("offers navigation only to a reachable child and preserves linked read-only access", () => {
    const host = EnvironmentId.make("host");
    const remoteChild = {
      environmentId: EnvironmentId.make("worker"),
      threadId: ThreadId.make("job"),
      label: "Worker",
    };
    const task = { ...base, childThreadId: null, remoteChild };
    const reach = { ownConnection: () => undefined, isLinked: () => false };
    expect(agentDestination({ ...base, childThreadId: null }, host, reach, [])).toMatchObject({
      target: null,
      state: "working",
      offline: false,
    });
    expect(agentDestination(task, host, reach, [])).toMatchObject({
      target: null,
      state: "disconnected",
      offline: true,
    });
    const input = {
      id: remoteChild.threadId,
      environmentId: remoteChild.environmentId,
      hasPendingApprovals: true,
    };
    expect(agentDestination(task, host, { ...reach, isLinked: () => true }, [input])).toMatchObject(
      { target: { linked: { viaEnvironmentId: host, label: "Worker" } }, state: "approval" },
    );
    const direct = agentDestination(
      task,
      host,
      { ...reach, ownConnection: () => ({ connected: true }) },
      [{ ...input, environmentId: host }],
    );
    expect(direct.target).toEqual({
      environmentId: remoteChild.environmentId,
      threadId: remoteChild.threadId,
    });
    expect(direct.state).toBe("working");
  });
  it("never labels a failed or cancelled launch done", () => {
    expect(agentCounts(["failed", "completed", "stopped"]).label).toBe("1 failed · 1 stopped");
    expect(agentCounts(["completed", "completed"]).label).toBe("2 done");
    expect(minimalAgentState({ status: "failed" }, "disconnected")).toBe("failed");
    expect(minimalAgentState({ status: "interrupted" })).toBe("stopped");
  });
  it("keeps full diagnostics and does not repeat a progress line", () => {
    const reason = "The test runner did not start.\n" + "trace ".repeat(100);
    expect(agentDetailLines({ prompt: "Test", progress: "Test", result: reason })).toEqual([
      "Test",
      reason,
    ]);
  });
  it("uses a whole elapsed unit without rounding up", () => {
    expect([9900, 10000, 59999, 60000, 3600000].map((ms) => agentClock(ms))).toEqual([
      "9s",
      "10s",
      "59s",
      "1m",
      "1h",
    ]);
  });
});
