import {
  CommandId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ApplicationStoredEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeShellChangeLog, shellReplayFromChanges } from "./ShellChangeLog.ts";

const occurredAtIso = "2026-12-06T00:00:00.000Z";
const occurredAt = DateTime.makeUnsafe(occurredAtIso);

const threadEvent = (sequence: number, threadId: ThreadId): ApplicationStoredEvent => ({
  sequence,
  commandId: null,
  event: {
    id: EventId.make(`event:${sequence}`),
    type: "thread.deleted",
    threadId,
    providerInstanceId: ProviderInstanceId.make("codex"),
    occurredAt,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("project:shell-change-log"),
      title: "Deleted thread",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: occurredAt,
      updatedAt: occurredAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: occurredAt,
    },
  },
});

const projectEvent = (sequence: number, projectId: ProjectId): ApplicationStoredEvent => ({
  sequence,
  eventId: EventId.make(`event:${sequence}`),
  aggregateKind: "project",
  aggregateId: projectId,
  type: "project.deleted",
  occurredAt: occurredAtIso,
  commandId: CommandId.make(`command:${sequence}`),
  causationEventId: null,
  correlationId: null,
  metadata: {},
  payload: {
    projectId,
    deletedAt: occurredAtIso,
  },
});

describe("ShellChangeLog", () => {
  it("coalesces many events on a few threads across a long gap", () => {
    const log = makeShellChangeLog(5);
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    const projectA = ProjectId.make("project-a");

    log.record([
      threadEvent(10, threadA),
      ...Array.from({ length: 1_200 }, (_, i) => threadEvent(11 + i, threadA)),
      projectEvent(1_211, projectA),
      threadEvent(1_212, threadB),
    ]);

    const result = log.changesAfter(9);
    expect(result).toBeDefined();
    expect(result?.throughSequence).toBe(1_212);
    expect(shellReplayFromChanges(result?.changes ?? [], 9)).toEqual([
      { sequence: 1_210, event: { threadId: threadA } },
      {
        aggregateKind: "project",
        aggregateId: projectA,
        type: "project.deleted",
        sequence: 1_211,
      },
      { sequence: 1_212, event: { threadId: threadB } },
    ]);
  });

  it("refuses cursors older than an evicted aggregate or sequence gap", () => {
    const log = makeShellChangeLog(2);
    const t1 = ThreadId.make("t1");
    const t2 = ThreadId.make("t2");
    const t3 = ThreadId.make("t3");

    log.record([threadEvent(1, t1), threadEvent(2, t2), threadEvent(3, t3)]);
    // t1 at sequence 1 was evicted, so cursors below 1 are not covered; cursor 1 is covered.
    expect(log.changesAfter(0)).toBeUndefined();
    expect(log.changesAfter(1)?.throughSequence).toBe(3);
    expect(shellReplayFromChanges(log.changesAfter(1)?.changes ?? [], 1)).toEqual([
      { sequence: 2, event: { threadId: t2 } },
      { sequence: 3, event: { threadId: t3 } },
    ]);

    // A sequence gap moves the lower bound past the missing range.
    log.record([threadEvent(10, t2)]);
    expect(log.changesAfter(8)).toBeUndefined();
    expect(log.changesAfter(9)?.throughSequence).toBe(10);
    expect(log.changesAfter(11)).toBeUndefined();
  });
});
