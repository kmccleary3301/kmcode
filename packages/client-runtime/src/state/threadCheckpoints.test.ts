import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { deriveThreadCheckpointSummaries, findRevertCheckpoint } from "./threadCheckpoints.ts";

function checkpoint(
  run: string,
  overrides: Partial<OrchestrationV2Checkpoint> = {},
): OrchestrationV2Checkpoint {
  return {
    id: CheckpointId.make(`checkpoint-${run}`),
    threadId: ThreadId.make("thread"),
    scopeId: CheckpointScopeId.make("scope"),
    runId: RunId.make(run),
    nodeId: NodeId.make(`node-${run}`),
    parentCheckpointId: null,
    ordinalWithinScope: 1,
    appRunOrdinal: 1,
    ref: CheckpointRef.make(`ref-${run}`),
    status: "ready",
    files: [],
    capturedAt: DateTime.makeUnsafe("2026-10-26T09:30:00.123+11:00"),
    ...overrides,
  };
}

function message(
  run: string,
  id: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId: ThreadId.make("thread"),
    runId: RunId.make(run),
    nodeId: null,
    role: "assistant",
    text: "Answer",
    attachments: [],
    streaming: false,
    createdBy: "agent",
    creationSource: "provider",
    createdAt: DateTime.makeUnsafe("2026-10-26T00:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-10-26T00:00:00.000Z"),
    ...overrides,
  };
}

function threadProjection(
  checkpoints: OrchestrationV2ThreadProjection["checkpoints"],
  messages: OrchestrationV2ThreadProjection["messages"],
): OrchestrationV2ThreadProjection {
  return { ...v2Projection, checkpoints, messages };
}

function deriveSummaries(
  checkpoints: OrchestrationV2ThreadProjection["checkpoints"],
  messages: OrchestrationV2ThreadProjection["messages"],
) {
  return deriveThreadCheckpointSummaries(threadProjection(checkpoints, messages));
}

describe("deriveThreadCheckpointSummaries", () => {
  it("preserves checkpoint order, status, file references and ISO dates while filtering null keys", () => {
    const files = Object.freeze([
      { path: "src/one.ts", kind: "modified", additions: 10, deletions: 2 },
    ]);
    const eligible = ["stale", "error", "missing", "ready"].map((status, index) =>
      checkpoint(`run-${index}`, {
        status: status as OrchestrationV2Checkpoint["status"],
        appRunOrdinal: 4 - index,
        files,
      }),
    );
    const checkpoints = Object.freeze([
      checkpoint("no-ordinal", { appRunOrdinal: null }),
      ...eligible.slice(0, 2),
      checkpoint("no-run", { runId: null }),
      ...eligible.slice(2),
    ]);
    const summaries = deriveSummaries(checkpoints, []);

    expect(summaries).toEqual(
      eligible.map((entry) => ({
        checkpointId: entry.id,
        scopeId: entry.scopeId,
        runId: entry.runId,
        checkpointTurnCount: entry.appRunOrdinal,
        checkpointRef: entry.ref,
        status: entry.status,
        files,
        assistantMessageId: null,
        completedAt: "2026-10-25T22:30:00.123Z",
      })),
    );
    for (const summary of summaries) expect(summary.files).toBe(files);
  });
  it("recovers an overwritten root checkpoint's run association from its ordinal", () => {
    const runId = RunId.make("run-two");
    const scopeId = CheckpointScopeId.make("root-scope");
    const providerThreadId = ProviderThreadId.make("provider-thread");
    const run = {
      id: runId,
      threadId: ThreadId.make("thread"),
      ordinal: 2,
      providerInstanceId: ProviderInstanceId.make("provider"),
      modelSelection: { instanceId: ProviderInstanceId.make("provider"), model: "test" },
      providerThreadId,
      userMessageId: MessageId.make("user-run-two"),
      rootNodeId: NodeId.make("root-run-two"),
      activeAttemptId: null,
      status: "completed",
      requestedAt: DateTime.makeUnsafe("2026-10-26T00:00:00.000Z"),
      startedAt: DateTime.makeUnsafe("2026-10-26T00:00:00.000Z"),
      completedAt: DateTime.makeUnsafe("2026-10-26T00:01:00.000Z"),
      checkpointId: CheckpointId.make("checkpoint-run-two"),
      contextHandoffId: null,
    } satisfies OrchestrationV2ThreadProjection["runs"][number];
    const rootScope = {
      id: scopeId,
      threadId: run.threadId,
      runId,
      nodeId: run.rootNodeId,
      parentScopeId: null,
      providerThreadId,
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: "/workspace",
      createdAt: run.requestedAt,
    } satisfies OrchestrationV2ThreadProjection["checkpointScopes"][number];
    const overwrittenCheckpoint = checkpoint("overwritten", {
      scopeId,
      runId: null,
      ordinalWithinScope: 2,
      appRunOrdinal: null,
      status: "missing",
    });
    const projection = {
      ...threadProjection([overwrittenCheckpoint], [message("run-two", "assistant-run-two")]),
      runs: [run],
      checkpointScopes: [rootScope],
    };

    expect(deriveThreadCheckpointSummaries(projection)).toMatchObject([
      {
        runId,
        checkpointTurnCount: 2,
        status: "missing",
        runStatus: "completed",
        assistantMessageId: "assistant-run-two",
      },
    ]);
  });

  it("selects the last assistant in array order across interleaved runs and duplicate checkpoints", () => {
    const newer = DateTime.makeUnsafe("2026-10-26T01:00:00.000Z");
    const messages = Object.freeze([
      message("a", "newer-timestamp", { createdAt: newer, updatedAt: newer }),
      message("b", "b-first"),
      message("a", "last-in-array"),
      message("b", "b-last"),
      message("a", "user-tail", { role: "user" }),
      message("a", "system-tail", { role: "system" }),
      message("a", "unscoped-tail", { runId: null }),
    ]);
    const summaries = deriveSummaries(
      [checkpoint("b"), checkpoint("a"), checkpoint("b", { appRunOrdinal: 3 })],
      messages,
    );

    expect(summaries.map((summary) => summary.assistantMessageId)).toEqual([
      "b-last",
      "last-in-array",
      "b-last",
    ]);
    expect(messages.map((entry) => entry.id)).toEqual([
      "newer-timestamp",
      "b-first",
      "last-in-array",
      "b-last",
      "user-tail",
      "system-tail",
      "unscoped-tail",
    ]);
  });

  it("returns null for absent runs and runs containing only user or system messages", () => {
    const summaries = deriveSummaries(
      [checkpoint("absent"), checkpoint("user-only"), checkpoint("system-only")],
      [
        message("other", "other-assistant"),
        message("user-only", "user", { role: "user" }),
        message("system-only", "system", { role: "system" }),
      ],
    );
    expect(summaries.map((summary) => summary.assistantMessageId)).toEqual([null, null, null]);
  });

  it.each([null, undefined])("does not fall back past a last assistant with ID %s", (id) => {
    const { id: _id, ...withoutId } = message("a", "last");
    // Preserve the runtime fallback even for legacy objects outside the decoded schema.
    const last = (
      id === undefined ? withoutId : { ...withoutId, id }
    ) as OrchestrationV2ConversationMessage;
    const summaries = deriveSummaries(
      [checkpoint("a"), checkpoint("a")],
      [message("a", "earlier-valid-id"), last],
    );
    expect(summaries.map((summary) => summary.assistantMessageId)).toEqual([null, null]);
  });

  it.each([
    { checkpoints: [] },
    {
      checkpoints: [
        checkpoint("no-ordinal", { appRunOrdinal: null }),
        checkpoint("no-run", { runId: null }),
      ],
    },
  ])("does not read messages with no eligible checkpoints: %j", ({ checkpoints }) => {
    expect(
      deriveThreadCheckpointSummaries({
        ...v2Projection,
        checkpoints,
        get messages(): ReadonlyArray<OrchestrationV2ConversationMessage> {
          throw new Error("Ineligible checkpoints must not read message history");
        },
      }),
    ).toEqual([]);
  });

  it("rebuilds associations for message and checkpoint replacements without retaining stale IDs", () => {
    const original = message("a", "original");
    const checkpoints = [checkpoint("a")];
    const first = deriveSummaries(checkpoints, [original]);
    expect(first[0]?.assistantMessageId).toBe("original");
    expect(
      deriveSummaries(checkpoints, [original, message("a", "replacement")])[0]?.assistantMessageId,
    ).toBe("replacement");
    expect(deriveSummaries(checkpoints, [])[0]?.assistantMessageId).toBeNull();
    expect(
      deriveSummaries([checkpoint("b")], [original, message("b", "new-checkpoint")])[0]
        ?.assistantMessageId,
    ).toBe("new-checkpoint");
    expect(first[0]?.assistantMessageId).toBe("original");
  });

  it("stops at the newest requested assistant when only tail checkpoints are needed", () => {
    const history = Array.from({ length: 1_000 }, (_, index) => ({
      ...message(`old-${index}`, `old-${index}`),
      get runId(): RunId {
        throw new Error("Tail checkpoints must not traverse older history");
      },
    }));
    const summaries = deriveSummaries(
      [checkpoint("latest"), checkpoint("latest")],
      [...history, message("latest", "latest-answer")],
    );
    expect(summaries.map((summary) => summary.assistantMessageId)).toEqual([
      "latest-answer",
      "latest-answer",
    ]);
  });

  it("does not index assistant IDs from unrelated runs", () => {
    const unrelated = Array.from({ length: 1_000 }, (_, index) => ({
      ...message(`other-${index}`, `other-${index}`),
      get id(): MessageId {
        throw new Error("Unrequested runs must not be indexed");
      },
    }));
    const summaries = deriveSummaries(
      [checkpoint("requested")],
      [message("requested", "requested-answer"), ...unrelated],
    );
    expect(summaries[0]?.assistantMessageId).toBe("requested-answer");
  });

  it.each([20, 100, 1_000])(
    "visits message run metadata at most once for %i eligible checkpoints",
    (count) => {
      let metadataVisits = 0;
      const messages = Array.from({ length: count }, (_, index) => [
        message(`run-${index}`, `user-${index}`, { role: "user" }),
        message(`run-${index}`, `assistant-${index}`),
      ])
        .flat()
        .concat(message("active-run", "active-assistant"))
        .map((entry) => ({
          ...entry,
          get runId() {
            metadataVisits++;
            return entry.runId;
          },
          get text(): string {
            throw new Error("Checkpoint summaries must not read message bodies");
          },
        }));
      const summaries = deriveSummaries(
        Array.from({ length: count }, (_, index) => checkpoint(`run-${index}`)),
        messages,
      );

      expect(summaries.map((summary) => summary.assistantMessageId)).toEqual(
        Array.from({ length: count }, (_, index) => `assistant-${index}`),
      );
      expect(metadataVisits).toBeLessThanOrEqual(messages.length);
    },
  );
});

describe("findRevertCheckpoint", () => {
  it("matches ordinary, thread-start, and conversation-only intermediate baseline checkpoints", () => {
    const scopeId = CheckpointScopeId.make("scope-root");
    const nonAdvancingScopeId = CheckpointScopeId.make("scope-side");
    const projection = {
      checkpointScopes: [
        { id: scopeId, advancesAppRunCount: true },
        { id: nonAdvancingScopeId, advancesAppRunCount: false },
      ],
      checkpoints: [
        checkpoint("base-0", {
          scopeId,
          runId: null,
          ordinalWithinScope: 0,
          appRunOrdinal: null,
        }),
        checkpoint("base-1-unmarked", {
          scopeId,
          runId: null,
          ordinalWithinScope: 1,
          appRunOrdinal: null,
        }),
        checkpoint("base-1-conv-only", {
          scopeId,
          runId: null,
          ordinalWithinScope: 1,
          appRunOrdinal: null,
          conversationOnly: true,
        }),
        checkpoint("run-2-stale", {
          scopeId,
          ordinalWithinScope: 2,
          appRunOrdinal: 2,
          status: "stale",
        }),
        checkpoint("run-3-side", {
          scopeId: nonAdvancingScopeId,
          ordinalWithinScope: 3,
          appRunOrdinal: 3,
        }),
        checkpoint("run-3-ready", {
          scopeId,
          ordinalWithinScope: 3,
          appRunOrdinal: 3,
        }),
      ],
    } as unknown as NonNullable<Parameters<typeof findRevertCheckpoint>[0]>;

    expect(findRevertCheckpoint(projection, 0)?.id).toBe("checkpoint-base-0");
    expect(findRevertCheckpoint(projection, 1)?.id).toBe("checkpoint-base-1-conv-only");
    expect(findRevertCheckpoint(projection, 2)).toBeUndefined();
    expect(findRevertCheckpoint(projection, 3)?.id).toBe("checkpoint-run-3-ready");

    const withoutConversationOnly = {
      ...projection,
      checkpoints: projection.checkpoints.filter((c) => !c.conversationOnly),
    };
    expect(findRevertCheckpoint(withoutConversationOnly, 1)).toBeUndefined();
  });
});
