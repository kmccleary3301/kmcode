import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  makeThreadFixture,
  makeThreadProjectionFixture,
  makeStreamingTimelineFixture,
} from "../../test-fixtures";
import { expect, it } from "vite-plus/test";
import { deriveTimelineActivity, formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";

const start = "2026-03-17T19:12:28.000Z";
const environment = EnvironmentId.make("local");

it("freezes elapsed time at the provider's completion, even when the clock predates the run", () => {
  expect(formatWorkingTimerNow(start, environment, "2026-03-17T19:12:43.000Z")).toBe("15s");
  expect(formatWorkingTimerNow(start, environment, "2026-03-17T19:12:00.000Z")).toBe("0s");
});

it("distinguishes a disconnected run, a pending decision and an idle timeline", () => {
  const input = {
    shell: null,
    projection: undefined,
    isWorking: false,
    runlessWorkActive: false,
    awaitingUser: false,
    latestRun: {
      runId: RunId.make("working"),
      status: "running" as const,
      startedAt: start,
      completedAt: null,
      turnEnded: false,
    },
  };
  expect(deriveTimelineActivity(input)?.status).toBe("disconnected");
  expect(deriveTimelineActivity({ ...input, awaitingUser: true })?.status).toBe("waiting");
  expect(deriveTimelineActivity({ ...input, isWorking: true })?.status).toBe("working");
  expect(deriveTimelineActivity({ ...input, latestRun: null })).toBeNull();
});

it("shows monitoring for awaited jobs but not unattended servers", () => {
  const shell = makeThreadFixture();
  const activity = (awaited: boolean) =>
    deriveTimelineActivity({
      latestRun: null,
      isWorking: false,
      runlessWorkActive: false,
      awaitingUser: false,
      projection: undefined,
      shell: {
        ...shell,
        runtime: {
          status: "idle",
          providerInstanceId: shell.providerInstanceId,
          activeRunId: null,
          providerName: null,
          lastError: null,
          updatedAt: start,
        },
        pendingBackgroundTasks: [
          {
            kind: "command",
            taskId: "test",
            description: "Run tests",
            ...(awaited ? { awaited: true as const } : {}),
          },
        ],
      },
    });
  expect(activity(true)?.status).toBe("monitoring");
  expect(activity(false)).toBeNull();
});

function activeTurn() {
  const projection = makeThreadProjectionFixture();
  const { thread } = projection;
  const now = DateTime.makeUnsafe(start);
  const run = {
    id: RunId.make("working"),
    threadId: thread.id,
    ordinal: 1,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("prompt"),
    rootNodeId: null,
    activeAttemptId: RunAttemptId.make("attempt"),
    status: "running" as const,
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const turn = {
    id: ProviderTurnId.make("turn"),
    providerThreadId: ProviderThreadId.make("provider"),
    nodeId: NodeId.make("parent"),
    runAttemptId: run.activeAttemptId,
    nativeTurnRef: null,
    ordinal: 1,
    status: "running" as const,
    startedAt: now,
    completedAt: null,
  };
  const input = {
    isWorking: true,
    runlessWorkActive: false,
    shell: null,
    awaitingUser: false,
    latestRun: {
      runId: run.id,
      status: run.status,
      startedAt: start,
      completedAt: null,
      turnEnded: false,
    },
    projection: { ...projection, runs: [run], providerTurns: [turn] },
  };
  return { input, run, turn };
}

it("freezes work at the provider turn boundary and waits only for foreground agents", () => {
  const { input, run, turn } = activeTurn();
  const end = "2026-03-17T19:12:43.000Z";
  const agent = {
    id: NodeId.make("agent"),
    threadId: run.threadId,
    runId: run.id,
    parentNodeId: turn.nodeId,
    origin: "app_owned" as const,
    createdBy: "agent" as const,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: run.providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Review",
    title: null,
    model: null,
    status: "running" as const,
    result: null,
    startedAt: turn.startedAt,
    completedAt: null,
    updatedAt: turn.startedAt,
  };
  const activity = (background: boolean) =>
    deriveTimelineActivity({
      ...input,
      latestRun: { ...input.latestRun, turnEnded: true },
      projection: {
        ...input.projection,
        providerTurns: [{ ...turn, status: "completed", completedAt: DateTime.makeUnsafe(end) }],
        subagents: [background ? { ...agent, completionWake: "always" } : agent],
      },
    });
  expect(activity(false)).toEqual({ status: "waiting-for-agents", workCompletedAt: end });
  expect(activity(true)).toEqual({ status: "finishing", workCompletedAt: end });
});

it("reports retry only while the retry error is the last item of this turn", () => {
  const { input, run, turn } = activeTurn();
  const { base } = makeStreamingTimelineFixture();
  const item = {
    ...base("retry", run.id, 1),
    threadId: run.threadId,
    providerTurnId: turn.id,
    type: "error" as const,
    status: "failed" as const,
    failure: {
      class: "provider_error" as const,
      message: "Connection reset",
      code: null,
      retryable: true,
    },
    retry: { attempt: 1, maxAttempts: null, retryDelayMs: 1000 },
  };
  const row = {
    position: 1,
    visibility: "local" as const,
    sourceThreadId: run.threadId,
    sourceItemId: item.id,
    item,
  };
  const retry = { ...input, projection: { ...input.projection, visibleTurnItems: [row] } };
  expect(deriveTimelineActivity(retry)?.status).toBe("retry");
  expect(deriveTimelineActivity({ ...retry, awaitingUser: true })?.status).toBe("waiting");
  const next = {
    ...row,
    position: 2,
    item: { ...item, type: "command_execution" as const, input: "pwd", output: "", exitCode: 0 },
  };
  expect(
    deriveTimelineActivity({
      ...input,
      projection: { ...input.projection, visibleTurnItems: [row, next] },
    })?.status,
  ).toBe("working");
});
