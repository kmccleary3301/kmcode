import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { ProjectId, RunId, ThreadId } from "./baseSchemas.ts";
import { OrchestrationProjectShell } from "./orchestrationProject.ts";
import {
  OrchestrationV2ArchivedShellSnapshot,
  OrchestrationV2GetArchivedShellSnapshotInput,
  OrchestrationV2ShellHttpSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellPatch,
} from "./orchestrationV2.ts";
import { PROJECT_SHELL_WIRE_POLICY, THREAD_SHELL_WIRE_POLICY } from "./orchestrationV2ShellWire.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const encodeHttp = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot));
const decodeHttp = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot));
const encodeStreamItem = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellStreamItem));
const decodeStreamItem = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ShellStreamItem),
);
const encodeArchived = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ArchivedShellSnapshot));
const decodeArchived = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ArchivedShellSnapshot),
);
const decodePatch = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadShellPatch));
const decodeArchivedInput = Schema.decodeUnknownSync(OrchestrationV2GetArchivedShellSnapshotInput);

const t0 = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
const t1 = DateTime.makeUnsafe("2026-10-02T12:30:00.000Z");
const projectA = ProjectId.make("project:alpha-workspace");
const projectB = ProjectId.make("project:beta-workspace");
const codexInstance = ProviderInstanceId.make("codex-default-instance");
const claudeInstance = ProviderInstanceId.make("claudeAgent-default-instance");

function makeProjectShell(
  id: ProjectId,
  overrides: Partial<OrchestrationProjectShell> = {},
): OrchestrationProjectShell {
  return {
    id,
    title: "Project",
    workspaceRoot: "/Users/dev/workspaces/monorepo-project",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeFullThreadShell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: projectA,
    title: `Thread ${id}`,
    providerInstanceId: codexInstance,
    modelSelection: { instanceId: codexInstance, model: "gpt-5.4-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestRunWorkCompletedAt: null,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunWorkCompletedAt: null,
    activityRunStatus: null,
    status: "idle",
    lastError: null,
    lastErrorClass: null,
    usageLimitResetAt: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: t0,
    updatedAt: t0,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastSnoozeWakeAt: null,
    limitRecovery: null,
    pinnedAt: null,
    autoSettleDisabledAt: null,
    pinOrderKey: null,
    lastVisitedAt: null,
    opens: null,
    titleRegeneration: null,
    deletedAt: null,
    ...overrides,
  };
}

describe("orchestrationV2ShellWire", () => {
  it("covers every field of OrchestrationV2ThreadShell and OrchestrationProjectShell", () => {
    expect(Object.keys(THREAD_SHELL_WIRE_POLICY).toSorted()).toEqual(
      Object.keys(OrchestrationV2ThreadShell.fields).toSorted(),
    );
    expect(Object.keys(PROJECT_SHELL_WIRE_POLICY).toSorted()).toEqual(
      Object.keys(OrchestrationProjectShell.fields).toSorted(),
    );
  });

  it("round-trips compact HTTP shell snapshots with string interning and shrinks wire bytes", () => {
    const baseSnapshot = {
      schemaVersion: 1,
      snapshotSequence: 42,
      projects: [
        makeProjectShell(projectA),
        makeProjectShell(projectB, { workspaceRoot: "/Users/dev/workspaces/beta" }),
      ],
      threads: Array.from({ length: 12 }, (_, index) =>
        makeFullThreadShell(`thread-${index}`, {
          projectId: index % 2 === 0 ? projectA : projectB,
          itemCount: 8,
          visibleItemCount: 8,
          settledAt: t1,
          updatedAt: t1,
          providerInstanceHistory: [codexInstance],
        }),
      ),
      archivedThreads: [],
    };

    const plainWire = encodeHttp(baseSnapshot) as Record<string, unknown>;
    const compactWire = encodeHttp({
      ...baseSnapshot,
      compactShell: true,
      idTable: true,
    }) as Record<string, unknown>;

    expect(plainWire.compactShell).toBeUndefined();
    expect(plainWire.ids).toBeUndefined();
    expect(compactWire.compactShell).toBe(true);
    expect(Array.isArray(compactWire.ids)).toBe(true);
    expect(compactWire.archivedThreads).toBeUndefined();

    const firstCompactThread = (compactWire.threads as Array<Record<string, unknown>>)[0]!;
    expect(firstCompactThread.createdBy).toBeUndefined();
    expect(firstCompactThread.creationSource).toBeUndefined();
    expect(firstCompactThread.providerInstanceId).toBeUndefined();
    expect(firstCompactThread.visibleItemCount).toBeUndefined();
    expect(firstCompactThread.updatedAt).toBeUndefined();
    expect(firstCompactThread.lineage).toBeUndefined();
    expect(firstCompactThread.branch).toBeUndefined();
    expect(firstCompactThread.latestRunWorkCompletedAt).toBeUndefined();
    expect(firstCompactThread.activityRunWorkCompletedAt).toBeUndefined();
    expect(firstCompactThread.lastSnoozeWakeAt).toBeUndefined();
    expect(typeof firstCompactThread.projectId).toBe("number");

    const plainBytes = JSON.stringify(plainWire).length;
    const compactBytes = JSON.stringify(compactWire).length;
    expect(compactBytes).toBeLessThan(plainBytes * 0.45);

    expect(decodeHttp(JSON.parse(JSON.stringify(compactWire)))).toEqual(baseSnapshot);
    expect(decodeHttp(JSON.parse(JSON.stringify(plainWire)))).toEqual(baseSnapshot);
  });

  it("preserves non-default derived values and workflowStep lineage through compaction", () => {
    const parentId = ThreadId.make("thread-parent");
    const childId = ThreadId.make("thread-child");
    const rootWorkflowId = ThreadId.make("thread-workflow-root");
    const snapshot = {
      schemaVersion: 1,
      snapshotSequence: 9,
      projects: [
        makeProjectShell(projectA, {
          updatedAt: "2026-10-02T12:30:00.000Z",
          defaultModelSelection: { instanceId: claudeInstance, model: "claude-sonnet-4-6" },
        }),
      ],
      threads: [
        makeFullThreadShell(childId, {
          createdBy: "agent",
          creationSource: "mcp",
          providerInstanceId: claudeInstance,
          modelSelection: { instanceId: codexInstance, model: "gpt-5.4-codex" },
          itemCount: 10,
          visibleItemCount: 7,
          settledAt: t0,
          updatedAt: t1,
          latestRunId: RunId.make("run-1"),
          latestRunWorkCompletedAt: t1,
          activityRunWorkCompletedAt: t1,
          lastSnoozeWakeAt: t1,
          pinOrderKey: "a0",
          activeOrderKey: "b0",
          lineage: {
            parentThreadId: parentId,
            relationshipToParent: "subagent",
            rootThreadId: parentId,
            workflowStep: true,
          },
        }),
        makeFullThreadShell(rootWorkflowId, {
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: rootWorkflowId,
            workflowStep: true,
          },
        }),
      ],
      archivedThreads: [],
    };

    const wire = encodeHttp({ ...snapshot, compactShell: true, idTable: true });
    expect(decodeHttp(JSON.parse(JSON.stringify(wire)))).toEqual(snapshot);
  });

  it("round-trips compact WS stream items, cursor heartbeats, and sparse thread patches", () => {
    const thread = makeFullThreadShell("thread-live", { status: "running" });
    const project = makeProjectShell(projectA);

    const compactThreadUpdate = encodeStreamItem({
      kind: "thread.updated",
      sequence: 5,
      location: "active",
      thread,
      compactShell: true,
    }) as Record<string, unknown>;
    expect(compactThreadUpdate.compactShell).toBe(true);
    expect((compactThreadUpdate.thread as Record<string, unknown>).branch).toBeUndefined();
    expect(decodeStreamItem(JSON.parse(JSON.stringify(compactThreadUpdate)))).toEqual({
      kind: "thread.updated",
      sequence: 5,
      location: "active",
      thread,
    });

    const compactProjectUpdate = encodeStreamItem({
      kind: "project.updated",
      sequence: 6,
      project,
      compactShell: true,
    }) as Record<string, unknown>;
    expect(compactProjectUpdate.compactShell).toBe(true);
    expect((compactProjectUpdate.project as Record<string, unknown>).scripts).toBeUndefined();
    expect(decodeStreamItem(JSON.parse(JSON.stringify(compactProjectUpdate)))).toEqual({
      kind: "project.updated",
      sequence: 6,
      project,
    });

    const cursorWire = encodeStreamItem({ kind: "cursor", sequence: 7 });
    expect(decodeStreamItem(JSON.parse(JSON.stringify(cursorWire)))).toEqual({
      kind: "cursor",
      sequence: 7,
    });

    const patchItem = {
      kind: "thread.patched" as const,
      sequence: 8,
      location: "active" as const,
      threadId: thread.id,
      patch: {
        title: "Renamed",
        updatedAt: t1,
        status: "idle" as const,
      },
    };
    const patchWire = encodeStreamItem(patchItem);
    expect(decodeStreamItem(JSON.parse(JSON.stringify(patchWire)))).toEqual(patchItem);
  });

  it("does not materialize default empty arrays when decoding a sparse thread patch", () => {
    const decoded = decodePatch({ title: "Only title" });
    expect(decoded).toEqual({ title: "Only title" });
    expect("pendingBackgroundTasks" in decoded).toBe(false);
    expect("providerInstanceHistory" in decoded).toBe(false);
  });

  it("round-trips compact archived shell snapshots and optional input flags", () => {
    expect(decodeArchivedInput({})).toEqual({});
    expect(decodeArchivedInput({ compactShell: true, compactIds: true })).toEqual({
      compactShell: true,
      compactIds: true,
    });

    const archived = {
      schemaVersion: 1,
      snapshotSequence: 12,
      projects: [makeProjectShell(projectA)],
      threads: [
        makeFullThreadShell("archived-1", { archivedAt: t1 }),
        makeFullThreadShell("archived-2", { archivedAt: t1 }),
      ],
    };
    const wire = encodeArchived({ ...archived, compactShell: true, idTable: true }) as Record<
      string,
      unknown
    >;
    expect(wire.compactShell).toBe(true);
    expect(Array.isArray(wire.ids)).toBe(true);
    expect(decodeArchived(JSON.parse(JSON.stringify(wire)))).toEqual(archived);
  });
});
