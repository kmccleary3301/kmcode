import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const threadId = ThreadId.make("thread:scheduled-task-test");
const projectId = ProjectId.make("project:scheduled-task-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

const thread: OrchestrationV2AppThread = {
  id: threadId,
  projectId,
  title: "Scheduled task test",
  providerInstanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};

const projection: OrchestrationV2ThreadProjection = {
  thread,
  runs: [],
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: now,
};

export const threadLaunchResult: ThreadLaunchService.ThreadLaunchResult = {
  threadId,
  projection,
  resumed: false,
};

const message: OrchestrationV2ConversationMessage = {
  id: MessageId.make("message:scheduled-task-test"),
  threadId,
  runId: null,
  nodeId: null,
  role: "user",
  text: "Scheduled task test",
  attachments: [],
  streaming: false,
  createdAt: now,
  updatedAt: now,
  createdBy: "user",
  creationSource: "web",
};

const run: OrchestrationV2Run = {
  id: RunId.make("run:scheduled-task-test"),
  threadId,
  ordinal: 1,
  providerInstanceId,
  modelSelection,
  providerThreadId: null,
  userMessageId: message.id,
  rootNodeId: null,
  activeAttemptId: null,
  status: "queued",
  requestedAt: now,
  startedAt: null,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
};

export const threadManagementSendResult: ThreadManagementService.ThreadManagementSendResult = {
  dispatch: { sequence: 0, storedEvents: [] },
  projection: { thread, runs: [], messages: [], turnItems: [] },
  message,
  run,
  turnItem: null,
  delivery: "started",
};
