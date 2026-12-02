import { describe, expect, it } from "vite-plus/test";
import type {
  WorkflowQuestion,
  WorkflowRun,
  WorkflowStep,
  WorkflowSummary,
} from "@t3tools/contracts";

import {
  buildWorkflowFeed,
  buildWorkflowTimeline,
  groupWorkflowRuns,
  readWorkflowQuestion,
  workflowOneLine,
  workflowQuestionKinds,
  workflowStepTime,
} from "./workflows.ts";

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId: "run-1",
    workflow: "review",
    version: 1,
    title: "Review change",
    status: "running",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    endedAt: null,
    ...overrides,
  };
}

function question(overrides: Partial<WorkflowQuestion> = {}): WorkflowQuestion {
  return {
    runId: "run-1",
    name: "approval",
    request: { title: "Approve release?", choices: ["ship", "hold"] },
    askedAt: "2026-01-01T00:00:02.000Z",
    thread: null,
    ...overrides,
  };
}

function step(overrides: Partial<WorkflowStep> = {}): WorkflowStep {
  return {
    name: "prepare",
    kind: "step",
    status: "completed",
    attempts: 1,
    detail: null,
    threadId: null,
    environmentId: null,
    result: null,
    said: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:00.200Z",
    ...overrides,
  };
}

const workflow: WorkflowSummary = {
  name: "review",
  version: 1,
  triggers: [],
  asks: [{ kind: "approval", label: "Approval" }],
};

describe("durable workflow presentation", () => {
  it("shows a parent run as waiting when an invoked run asks a declared question", () => {
    const parent = run({ status: "waiting", detail: "wait deployment" });
    const child = run({
      runId: "child",
      workflow: "deployment",
      title: "Deploy",
      status: "waiting",
      parentRunId: parent.runId,
      parentStep: "deployment",
    });
    // A question's kind is read against the workflow of the run that asks it.
    const workflows = [workflow, { ...workflow, name: "deployment" }];
    const groups = groupWorkflowRuns(
      workflows,
      [parent, child],
      [question({ runId: child.runId, kind: "approval" })],
    );

    expect(groups.needsYou[0]?.run.runId).toBe(parent.runId);
    expect(groups.needsYou[0]?.children[0]?.run.runId).toBe(child.runId);
    expect(workflowQuestionKinds([{ workflows, nodes: groups.needsYou }])).toEqual([
      { kind: "approval", label: "Approval", count: 1 },
    ]);
  });

  it("keeps unknown question kinds in Other and rejects unsafe question links", () => {
    const parsed = readWorkflowQuestion(
      question({
        request: {
          title: "Deploy?",
          choices: ["ship", 1],
          choiceDetails: [{ value: "ship", description: "Publish", requireReason: true }],
          data: { body: "Ready to deploy" },
          links: [
            { label: "Release", url: "https://example.test/releases" },
            { label: "Local", url: "file:///tmp/release" },
            { label: "Bad", url: 5 },
          ],
        },
      }),
    );
    expect(parsed).toEqual({
      title: "Deploy?",
      choices: [{ value: "ship", description: "Publish", requireReason: true }],
      body: "Ready to deploy",
      links: [{ label: "Release", url: "https://example.test/releases" }],
    });

    const waiting = run({ status: "waiting" });
    const groups = groupWorkflowRuns(
      [workflow],
      [waiting],
      [question({ kind: "unregistered-kind" })],
    );
    // Only kinds nobody declares: nothing to tell apart, and no filter.
    expect(workflowQuestionKinds([{ workflows: [workflow], nodes: groups.needsYou }])).toEqual([]);
    expect(
      workflowQuestionKinds([
        { workflows: [workflow], nodes: groups.needsYou },
        {
          workflows: [workflow],
          nodes: groupWorkflowRuns(
            [workflow],
            [run({ runId: "declared", status: "waiting" })],
            [question({ runId: "declared", kind: "approval" })],
          ).needsYou,
        },
      ]),
    ).toEqual([
      { kind: "approval", label: "Approval", count: 1 },
      { kind: "", label: null, count: 1 },
    ]);
  });

  it("folds short bookkeeping steps and keeps long or failed work visible", () => {
    const timeline = buildWorkflowTimeline({
      run: {
        runId: "run-1",
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: null,
      },
      steps: [
        step({
          name: "first",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:00:00.100Z",
        }),
        step({
          name: "second",
          startedAt: "2026-01-01T00:00:00.100Z",
          endedAt: "2026-01-01T00:00:00.200Z",
        }),
        step({
          name: "agent",
          kind: "agent",
          status: "running",
          startedAt: "2026-01-01T00:00:00.200Z",
          endedAt: null,
        }),
      ],
      children: [],
      nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
    });
    const feed = buildWorkflowFeed(timeline);

    expect(feed).toHaveLength(2);
    expect(feed[0]).toMatchObject({
      kind: "quick",
      steps: [{ name: "first" }, { name: "second" }],
    });
    expect(feed[1]).toMatchObject({ kind: "agent", name: "agent", status: "running" });
  });

  it("extracts prose through CRLF fences and preserves glob paths while stripping links", () => {
    expect(
      workflowOneLine(
        "> ## Quoted heading\r\n> ```text\r\n> not a summary\r\n> ```\r\n\r\nThe `src/**/*.ts` files are **ready**. [Read the run](https://example.test/path_(part)). More details follow.",
      ),
    ).toBe("The src/**/*.ts files are ready.");
  });

  it("formats rounded workflow step durations without showing 60 seconds", () => {
    expect(workflowStepTime(9_960)).toBe("10s");
    expect(workflowStepTime(59_500)).toBe("1m 0s");
  });
});
