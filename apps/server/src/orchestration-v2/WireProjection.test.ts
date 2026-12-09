import {
  ContextHandoffId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  ProviderThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  compactHistoryPageForWire,
  compactProjectionItemBodiesForWire,
  compactThreadStreamItemForWire,
  projectTurnItemForWire,
  projectTurnItemForDetail,
  projectDomainEventForWire,
  projectThreadProjectionForWire,
} from "./WireProjection.ts";
import { threadShellFromProjection } from "./ProjectionStore.ts";
import { MAX_TOOL_OUTPUT_IMAGES, toolOutputImages } from "@t3tools/shared/toolOutput";

const decodeTurnItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);
const encodeTurnItemJson = Schema.encodeSync(OrchestrationV2TurnItemJson);
const decodeTurnItemJson = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson);

const base = {
  id: TurnItemId.make("tool-1"),
  type: "dynamic_tool" as const,
  threadId: ThreadId.make("thread-1"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: "MCP tool",
  toolName: "mcp__github__fetch_pr",
  input: { pr: 42 },
  startedAt: DateTime.makeUnsafe("2026-08-13T00:00:00.000Z"),
  completedAt: DateTime.makeUnsafe("2026-08-13T00:00:01.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-08-13T00:00:01.000Z"),
};

describe("orchestration V2 wire projection", () => {
  it("keeps copied handoff transcripts out of activity items and live events", () => {
    const item = {
      ...base,
      type: "handoff" as const,
      contextHandoffId: ContextHandoffId.make("handoff:wire"),
      fromProviderThreadIds: [],
      toProviderThreadId: ProviderThreadId.make("target"),
      fromProviderInstanceIds: [],
      toProviderInstanceId: ProviderInstanceId.make("codex"),
      strategy: "full_thread_summary" as const,
      summary: "PRIVATE_HANDOFF_TRANSCRIPT",
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("summary");
    expect(decodeTurnItem(projected)).toMatchObject({ contextHandoffId: item.contextHandoffId });
    const event = {
      id: EventId.make("handoff:wire"),
      type: "turn-item.updated" as const,
      threadId: base.threadId,
      occurredAt: base.updatedAt,
      payload: item,
    };
    expect(JSON.stringify(projectDomainEventForWire(event))).not.toContain(item.summary);
    expect(item.summary).toBe("PRIVATE_HANDOFF_TRANSCRIPT");
  });

  it("caps checkpoint files in projections and live events while reporting full totals", () => {
    const now = DateTime.makeUnsafe("2026-08-13T00:00:00.000Z");
    const threadId = ThreadId.make("thread-large-checkpoint");
    const checkpointId = CheckpointId.make("checkpoint-large");
    const scopeId = CheckpointScopeId.make("scope-large");
    const files = Array.from({ length: 250 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      kind: "modified" as const,
      additions: 2,
      deletions: 1,
    }));
    const checkpoint = {
      id: checkpointId,
      threadId,
      scopeId,
      runId: null,
      nodeId: NodeId.make("node-large-checkpoint"),
      parentCheckpointId: null,
      ordinalWithinScope: 1,
      appRunOrdinal: null,
      ref: CheckpointRef.make("checkpoint-ref-large"),
      status: "ready" as const,
      files,
      capturedAt: now,
    };
    const checkpointItem = {
      ...base,
      id: TurnItemId.make("checkpoint-item-large"),
      type: "checkpoint" as const,
      checkpointId,
      scopeId,
      files,
    };
    const projection = {
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project-large-checkpoint"),
        title: "Large checkpoint",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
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
        lastVisitedAt: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
      },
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
      turnItems: [checkpointItem],
      checkpointScopes: [],
      checkpoints: [checkpoint],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: [],
      updatedAt: now,
    } satisfies OrchestrationV2ThreadProjection;

    const expectedTotals = { count: 250, additions: 500, deletions: 250 };
    const projected = projectThreadProjectionForWire(projection);
    expect(projected.checkpoints[0]).toMatchObject({
      files: files.slice(0, 200),
      filesTotal: expectedTotals,
    });
    expect(projected.turnItems[0]).toMatchObject({
      files: files.slice(0, 200),
      filesTotal: expectedTotals,
    });

    const event = {
      id: EventId.make("checkpoint-large-event"),
      type: "checkpoint.captured" as const,
      threadId,
      occurredAt: now,
      payload: checkpoint,
    };
    expect(projectDomainEventForWire(event)).toMatchObject({
      payload: { files: files.slice(0, 200), filesTotal: expectedTotals },
    });
  });

  it("preserves image metadata through wire and JSON contracts while redacting output", () => {
    const item = {
      ...base,
      toolName: "Read",
      input: { file_path: "/workspace/reference.png" },
      viewedImagePath: "/workspace/reference.png",
      output: { data: "private-image-data" },
    } satisfies OrchestrationV2TurnItem;
    const projected = projectTurnItemForWire(item);
    const live = decodeTurnItem(projected);
    const encoded = encodeTurnItemJson(live);
    const json = decodeTurnItemJson(encoded);
    const decoded = decodeTurnItem(json);
    expect(decoded).toMatchObject({ viewedImagePath: "/workspace/reference.png" });
    expect(decoded).not.toHaveProperty("output");
    expect(item.output.data).toBe("private-image-data");
  });

  it("preserves provider notices in bounded items and live events", () => {
    const item = {
      ...base,
      type: "system_notice" as const,
      message: "Safeguards flagged this message. Switched to Opus 4.8.",
    };
    expect(projectTurnItemForWire(item)).toEqual(item);
    const event = {
      id: EventId.make("notice-wire-event"),
      type: "turn-item.updated" as const,
      threadId: item.threadId,
      occurredAt: item.updatedAt,
      payload: item,
    };
    expect(projectDomainEventForWire(event)).toEqual(event);
  });

  it("keeps transcript bodies out of shell rows", () => {
    const now = DateTime.makeUnsafe("2026-08-13T00:00:00.000Z");
    const threadId = ThreadId.make("thread-shell-budget");
    const projection = {
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project-shell-budget"),
        title: "Shell payload budget",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: null,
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
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
      },
      runs: [],
      runtimeRequests: [],
      messages: [
        {
          id: MessageId.make("message-shell-budget"),
          role: "assistant",
          text: "x".repeat(1_000_000),
          updatedAt: now,
        },
      ],
      providerSessions: [],
      providerThreads: [],
      turnItems: [],
      visibleTurnItems: [],
      plans: [],
      updatedAt: now,
    } as unknown as OrchestrationV2ThreadProjection;

    const shell = threadShellFromProjection(projection);

    expect(shell.latestVisibleMessage).toBeNull();
    expect(JSON.stringify(shell).length).toBeLessThan(2_000);
  });

  it("omits oversized dynamic tool results without mutating persistence data", () => {
    const output = { content: [{ type: "text", text: "first line\n" + "x".repeat(100_000) }] };
    const item = { ...base, output } satisfies OrchestrationV2TurnItem;
    const projected = projectTurnItemForWire(item);

    expect(item.output).toBe(output);
    expect(projected).not.toBe(item);
    expect(JSON.stringify(projected).length).toBeLessThan(2_000);
    expect(projected).not.toHaveProperty("output");
  });

  it("omits even small dynamic tool results while retaining input", () => {
    const item = { ...base, output: { ok: true } } satisfies OrchestrationV2TurnItem;
    expect(projectTurnItemForWire(item)).toEqual({ ...base, outputOmitted: true });
    expect(item.output).toEqual({ ok: true });
  });

  it("keeps undefined dynamic input intact", () => {
    const item = { ...base, input: undefined } satisfies OrchestrationV2TurnItem;
    expect(projectTurnItemForWire(item)).toEqual(item);
  });

  it.each([
    [" \t\r\n\n  first\t line  \r\n" + "x\n".repeat(10_000), "first line"],
    [" \n".repeat(10_000), "Large tool output"],
    ["a".repeat(160) + "\n" + "x".repeat(20_000), "a".repeat(160)],
    ["a".repeat(161) + "\n" + "x".repeat(20_000), "a".repeat(159) + "…"],
    ["a".repeat(159) + "\t b" + "x".repeat(20_000), "a".repeat(159) + "…"],
    ["  café\u00a0\u2003😀 \t\r\n" + "x".repeat(20_000), "café 😀"],
  ])("preserves bounded input summary normalization for case %#", (input, summary) => {
    const projected = projectTurnItemForWire({ ...base, input });
    expect(projected.type === "dynamic_tool" ? projected.input : null).toEqual({
      summary,
      truncated: true,
    });
  });

  it("uses encoded JSON bytes for strings near the dynamic-value limit", () => {
    const small = '"'.repeat(8_191);
    const large = '"'.repeat(8_192);
    const smallItem = { ...base, input: small };
    expect(projectTurnItemForWire(smallItem)).toEqual(smallItem);
    const projected = projectTurnItemForWire({ ...base, input: large });
    expect(projected.type === "dynamic_tool" ? projected.input : null).toEqual({
      summary: '"'.repeat(159) + "…",
      truncated: true,
    });
  });

  it("keeps intent when summarizing a large dynamic input", () => {
    const intent = "Inspect remote result";
    const item = {
      ...base,
      intent,
      input: "x".repeat(100_000),
    } satisfies OrchestrationV2TurnItem;
    const projected = projectTurnItemForWire(item);
    expect(projected).toMatchObject({ intent });
    expect(projected.type === "dynamic_tool" ? projected.input : null).toMatchObject({
      truncated: true,
    });
  });

  it("serializes an oversized structured input only once for its summary", () => {
    let serializations = 0;
    const input = {
      toJSON() {
        serializations += 1;
        return { text: "x".repeat(100_000) };
      },
    };
    const projected = projectTurnItemForWire({ ...base, input });
    expect(serializations).toBe(1);
    expect(projected.type === "dynamic_tool" ? projected.input : null).toMatchObject({
      truncated: true,
    });
  });

  it("truncates detail at a UTF-8 boundary without changing the source", () => {
    const progress = "a".repeat(32_767) + "😀" + "x".repeat(100_000);
    const item = {
      ...base,
      type: "subagent" as const,
      subagentId: NodeId.make("child-agent"),
      origin: "app_owned" as const,
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "Inspect code",
      result: null,
      progress,
    };
    const projected = projectTurnItemForWire(item);
    expect(projected.type === "subagent" ? projected.progress : null).toBe(
      "a".repeat(32_767) + "\n… output truncated for transport",
    );
    expect(item.progress).toBe(progress);

    const literal = "a".repeat(32_768 - 3) + "\uFFFD";
    const withLiteral = projectTurnItemForWire({ ...item, progress: literal + "x".repeat(100) });
    expect(withLiteral.type === "subagent" ? withLiteral.progress : null).toBe(
      literal + "\n… output truncated for transport",
    );
  });

  it("keeps grapheme clusters whole when summarizing oversized dynamic input", () => {
    for (const [prefixLength, cluster] of [
      [157, "🇺🇸"],
      [156, "👩‍💻"],
      [158, "e\u0301"],
      [158, "\u1000\u102b"],
    ] as const) {
      const projected = projectTurnItemForWire({
        ...base,
        input: `${"a".repeat(prefixLength)}${cluster}${"b".repeat(20_000)}`,
      });
      expect(projected.type === "dynamic_tool" ? projected.input : null).toEqual({
        summary: `${"a".repeat(prefixLength)}…`,
        truncated: true,
      });
    }
  });

  it.each(["", "small output", "x".repeat(1_048_576)])(
    "omits command output of every size, case %#",
    (output) => {
      const item = { ...base, type: "command_execution" as const, input: "test", output };
      const projected = projectTurnItemForWire(item);
      expect(projected).not.toHaveProperty("output");
      expect(projected).toMatchObject({ input: "test", status: "completed" });
      // Clients fetch withheld output on demand, so they need to know it exists.
      expect(projected.type === "command_execution" ? projected.outputOmitted : null).toBe(
        output ? true : undefined,
      );
      expect(item.output).toBe(output);
    },
  );

  it.each([
    ["echo ok", "echo ok"],
    ["a".repeat(262_143) + "😀", "a".repeat(262_143) + "\n… output truncated for transport"],
  ])("bounds fetched command input without changing persistence, case %#", (input, expected) => {
    const item = { ...base, type: "command_execution" as const, input, output: "ok" };
    const projected = projectTurnItemForDetail(item);
    expect(projected).toMatchObject({ input: expected, output: "ok" });
    expect(item.input).toBe(input);
  });

  it("leaves a screenshot's bytes out of the fetched tool output", () => {
    const data = "A".repeat(600_000);
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      toolName: "mcp__t3-code__device_screenshot",
      input: { deviceId: "phone" },
      output: {
        content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }],
      },
    };
    expect(projectTurnItemForDetail(item)).toMatchObject({
      output: { content: [{ type: "image", mimeType: "image/png" }] },
    });
    expect(item.output.content[0]?.source.data).toBe(data);
  });

  it("keeps image markers when the rest of a tool output is too large to send", () => {
    const image = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AAAA" },
    };
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      output: { content: [{ type: "text", text: "x".repeat(300_000) }, image] },
    };
    const projected = projectTurnItemForDetail(item);
    const output = projected.type === "dynamic_tool" ? projected.output : null;
    expect(Array.isArray(output) ? output.slice(1) : null).toEqual([
      { type: "image", mimeType: "image/png" },
    ]);
    expect(JSON.stringify(output).length).toBeLessThan(270_000);
  });

  it("bounds a tool output made of many images", () => {
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    const item = {
      ...base,
      type: "dynamic_tool" as const,
      output: Array.from({ length: 10_000 }, () => image),
    };
    const projected = projectTurnItemForDetail(item);
    const output = projected.type === "dynamic_tool" ? projected.output : null;
    // The truncated text block plus a fixed number of markers, however many images there are.
    expect(Array.isArray(output) ? output.length : null).toBe(1 + MAX_TOOL_OUTPUT_IMAGES);
    expect(Array.isArray(output) ? String(output[0]?.text).length : null).toBeLessThan(263_000);
    expect(toolOutputImages(output)).toHaveLength(MAX_TOOL_OUTPUT_IMAGES);
  });

  it("keeps failure evidence without retaining command output", () => {
    const item = {
      ...base,
      type: "command_execution" as const,
      input: "cat missing-file",
      output: "cat: missing-file: No such file or directory",
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("output");
    expect(projected).toMatchObject({ outputIndicatesFailure: true });
    expect(projectTurnItemForWire(projected)).toEqual(projected);
    expect(projectTurnItemForWire({ ...item, output: "", exitCode: 2 })).toMatchObject({
      outputIndicatesFailure: true,
      exitCode: 2,
    });
  });

  it.each([
    "logs/app.log:12: Error: ENOENT: no such file or directory",
    "fixtures/ci.txt:3: Process exited with exit code 2",
  ])("trusts a zero exit code over failure text in the output: %s", (output) => {
    const projected = projectTurnItemForWire({
      ...base,
      type: "command_execution" as const,
      input: "rg -n error logs fixtures",
      output,
      exitCode: 0,
    });
    expect(projected).not.toHaveProperty("outputIndicatesFailure");
    expect(projected).toMatchObject({ exitCode: 0, outputOmitted: true });
  });

  it("omits inline file bodies but preserves file identity and change counts", () => {
    const item = {
      ...base,
      type: "file_change" as const,
      fileName: "src/main.ts",
      additions: 3,
      deletions: 1,
      diffStr: "+new code",
      oldStr: "old code",
      newStr: "new code",
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("diffStr");
    expect(projected).not.toHaveProperty("oldStr");
    expect(projected).not.toHaveProperty("newStr");
    expect(projected).toMatchObject({ fileName: "src/main.ts", additions: 3, deletions: 1 });
    expect(item.diffStr).toBe("+new code");
    // A failed edit keeps the provider's error so expanding the row can show it.
    const failed = projectTurnItemForWire({
      ...item,
      status: "failed",
      diffStr: "String to replace not found",
    });
    expect(failed).toMatchObject({ diffStr: "String to replace not found" });
    expect(failed).not.toHaveProperty("newStr");
  });

  it("preserves tool arguments for historical xd-device writes", () => {
    const args = { threadId: "thread-agent" };
    const input = JSON.stringify(args);
    const projected = projectTurnItemForWire({
      ...base,
      type: "file_change" as const,
      fileName: "xd://mcp__t3-code__t3_thread_wait",
      additions: 12,
      newStr: input,
    });
    expect(projected).toMatchObject({
      fileName: "xd://mcp__t3-code__t3_thread_wait",
      additions: 12,
      newStr: input,
    });
  });

  it("retains only result identities and failure metadata in live tool events", () => {
    const output = {
      isError: true,
      structuredContent: { threadId: "child-thread", messageId: "message", text: "PRIVATE_BODY" },
      content: [{ type: "text", text: "PRIVATE_BODY" }],
    };
    const event = {
      id: EventId.make("result-event"),
      type: "turn-item.updated" as const,
      threadId: base.threadId,
      occurredAt: base.updatedAt,
      payload: { ...base, output },
    };
    const projected = projectDomainEventForWire(event);
    expect(projected.payload).toMatchObject({
      output: { isError: true, threadId: "child-thread", messageId: "message" },
    });
    expect(JSON.stringify(projected)).not.toContain("PRIVATE_BODY");
    expect(event.payload.output).toBe(output);
    expect(projectDomainEventForWire(projected)).toEqual(projected);
  });

  it("does not serialize raw dynamic output to discard it", () => {
    const output = {
      toJSON: () => {
        throw new Error("Raw output must not be serialized");
      },
    };
    expect(projectTurnItemForWire({ ...base, output })).not.toHaveProperty("output");
  });

  it("marks positive runless baseline checkpoints conversationOnly on the wire (#49762)", () => {
    const now = DateTime.makeUnsafe("2026-12-08T00:00:00.000Z");
    const threadId = ThreadId.make("thread-conv-only-wire");
    const scopeId = CheckpointScopeId.make("scope-conv-only-wire");
    const baseline0 = {
      id: CheckpointId.make("cp-base-0"),
      threadId,
      scopeId,
      runId: null,
      nodeId: NodeId.make("node-0"),
      parentCheckpointId: null,
      ordinalWithinScope: 0,
      appRunOrdinal: null,
      ref: CheckpointRef.make("ref-0"),
      status: "ready" as const,
      files: [],
      capturedAt: now,
    };
    const baseline1 = {
      ...baseline0,
      id: CheckpointId.make("cp-base-1"),
      ordinalWithinScope: 1,
      ref: CheckpointRef.make("ref-1"),
    };
    const projectedEvent0 = projectDomainEventForWire({
      id: EventId.make("ev-0"),
      type: "checkpoint.captured",
      threadId,
      occurredAt: now,
      payload: baseline0,
    });
    const projectedEvent1 = projectDomainEventForWire({
      id: EventId.make("ev-1"),
      type: "checkpoint.captured",
      threadId,
      occurredAt: now,
      payload: baseline1,
    });
    expect(
      projectedEvent0.type === "checkpoint.captured"
        ? projectedEvent0.payload.conversationOnly
        : null,
    ).toBeUndefined();
    expect(
      projectedEvent1.type === "checkpoint.captured"
        ? projectedEvent1.payload.conversationOnly
        : null,
    ).toBe(true);
  });

  describe("compactItemBodies", () => {
    const makeReasoning = (
      text: string,
      overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "reasoning" }>> = {},
    ): Extract<OrchestrationV2TurnItem, { readonly type: "reasoning" }> => ({
      ...base,
      id: TurnItemId.make("reasoning-compact-1"),
      type: "reasoning",
      text,
      streaming: false,
      status: "completed",
      ...overrides,
    });

    const makeSubagentItem = (
      overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>> = {},
    ): Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }> => ({
      ...base,
      id: TurnItemId.make("subagent-compact-1"),
      type: "subagent",
      subagentId: NodeId.make("sub-compact-1"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      title: "Review changes",
      prompt: "Inspect every module in detail. ".repeat(20),
      result: "All checks succeeded across the codebase. ".repeat(20),
      ...overrides,
    });

    const makeCheckpointItem = (
      fileCount = 3,
    ): Extract<OrchestrationV2TurnItem, { readonly type: "checkpoint" }> => ({
      ...base,
      id: TurnItemId.make("checkpoint-compact-1"),
      type: "checkpoint",
      checkpointId: CheckpointId.make("cp-1"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: Array.from({ length: fileCount }, (_, index) => ({
        path: `src/file-${index}.ts`,
        kind: "modified" as const,
        additions: index + 1,
        deletions: index,
      })),
    });

    it("compacts settled long reasoning with textOmitted while leaving short or live reasoning untouched", () => {
      const longText =
        "**Investigating stream**\n" + "Checking every boundary carefully. ".repeat(15);
      const settled = makeReasoning(longText);

      // Default wire projection leaves settled reasoning untouched for older clients.
      expect(projectTurnItemForWire(settled)).toBe(settled);

      const compacted = projectTurnItemForWire(settled, { compactItemBodies: true });
      expect(compacted.type).toBe("reasoning");
      if (compacted.type === "reasoning") {
        expect(compacted.textOmitted).toBe(true);
        expect(compacted.text.startsWith("**Investigating stream**\n")).toBe(true);
        expect(compacted.text.endsWith("…")).toBe(true);
        expect(compacted.text.length).toBeLessThanOrEqual(200);
        // Round-trips cleanly through OrchestrationV2TurnItemJson.
        const decoded = decodeTurnItemJson(encodeTurnItemJson(compacted));
        expect(decoded.type === "reasoning" ? decoded.textOmitted : undefined).toBe(true);
      }

      // Streaming or running reasoning is never compacted.
      const streaming = makeReasoning(longText, { streaming: true, status: "running" });
      expect(projectTurnItemForWire(streaming, { compactItemBodies: true })).toBe(streaming);

      // Short settled reasoning below threshold is left untouched.
      const short = makeReasoning("Short reasoning body");
      expect(projectTurnItemForWire(short, { compactItemBodies: true })).toBe(short);

      // Detail projection strips textOmitted so the client renders full text without refetching.
      if (compacted.type === "reasoning") {
        const detail = projectTurnItemForDetail({ ...compacted, text: longText });
        expect(detail.type === "reasoning" ? detail.textOmitted : "wrong").toBeUndefined();
      }
    });

    it.each([
      ["flag emoji", "a".repeat(198) + "🇺🇸" + "b".repeat(80), "a".repeat(198)],
      ["ZWJ emoji", "a".repeat(196) + "👩‍💻" + "b".repeat(80), "a".repeat(196)],
      ["combining mark", "a".repeat(198) + "e\u0301" + "b".repeat(80), "a".repeat(198)],
      [
        "Myanmar dependent vowel",
        "a".repeat(198) + "\u1000\u102b" + "b".repeat(80),
        "a".repeat(198),
      ],
    ])(
      "keeps %s whole when cutting compacted reasoning previews (#50815)",
      (_, text, expectedPrefix) => {
        const compacted = projectTurnItemForWire(makeReasoning(text), { compactItemBodies: true });
        expect(compacted.type).toBe("reasoning");
        if (compacted.type === "reasoning") {
          expect(compacted.textOmitted).toBe(true);
          expect(compacted.text).toBe(`${expectedPrefix}…`);
        }
      },
    );

    it("compacts settled subagent prompts and results, strips long markdown links (#50828), and preserves failed diagnostics", () => {
      const linkUrl = "https://example.com/" + "segment/".repeat(60);
      const item = makeSubagentItem({
        result: `See [the architecture spec](${linkUrl}) for details. Follow-up summary preserved after link. ${"extra ".repeat(60)}`,
      });
      const compacted = projectTurnItemForWire(item, { compactItemBodies: true });
      expect(compacted.type).toBe("subagent");
      if (compacted.type === "subagent") {
        // Title + result present => prompt blanked with promptOmitted: true.
        expect(compacted.prompt).toBe("");
        expect(compacted.promptOmitted).toBe(true);
        expect(compacted.resultOmitted).toBe(true);
        expect(compacted.result).toContain("See the architecture spec for details.");
        expect(compacted.result).toContain("Follow-up summary preserved after link.");
        expect(compacted.result).not.toContain("https://example.com/");
        expect(compacted.result!.length).toBeLessThanOrEqual(320);

        const detail = projectTurnItemForDetail({
          ...compacted,
          prompt: item.prompt,
          result: item.result,
        });
        expect(detail.type === "subagent" ? detail.promptOmitted : "wrong").toBeUndefined();
        expect(detail.type === "subagent" ? detail.resultOmitted : "wrong").toBeUndefined();
      }

      // Failed subagent keeps full error diagnostic in result (resultOmitted is not set).
      const failedResult = "Failure stack trace: " + "frame\n".repeat(100);
      const failed = makeSubagentItem({ status: "failed", result: failedResult });
      const compactedFailed = projectTurnItemForWire(failed, { compactItemBodies: true });
      expect(compactedFailed.type).toBe("subagent");
      if (compactedFailed.type === "subagent") {
        expect(compactedFailed.result).toBe(failedResult);
        expect(compactedFailed.resultOmitted).toBeUndefined();
      }

      // Running subagent is untouched.
      const running = makeSubagentItem({ status: "running" });
      expect(projectTurnItemForWire(running, { compactItemBodies: true })).toEqual(running);
    });

    it("withholds checkpoint file lists with filesTotal and filesOmitted and strips marker on detail", () => {
      const checkpoint = makeCheckpointItem(3);
      const compacted = projectTurnItemForWire(checkpoint, { compactItemBodies: true });
      expect(compacted.type).toBe("checkpoint");
      if (compacted.type === "checkpoint") {
        expect(compacted.files).toEqual([]);
        expect(compacted.filesTotal).toEqual({ count: 3, additions: 6, deletions: 3 });
        expect(compacted.filesOmitted).toBe(true);
        const decoded = decodeTurnItemJson(encodeTurnItemJson(compacted));
        expect(decoded.type === "checkpoint" ? decoded.filesOmitted : undefined).toBe(true);
        expect(decoded.type === "checkpoint" ? decoded.filesTotal : undefined).toEqual({
          count: 3,
          additions: 6,
          deletions: 3,
        });

        const detail = projectTurnItemForDetail({ ...compacted, files: checkpoint.files });
        expect(detail.type === "checkpoint" ? detail.filesOmitted : "wrong").toBeUndefined();
      }
    });

    it("compacts projection, history pages, and stream items consistently", () => {
      const reasoning = makeReasoning("Reasoning detail ".repeat(30));
      const checkpoint = makeCheckpointItem(2);
      const now = base.updatedAt;
      const projection = {
        thread: { id: base.threadId, projectId: ProjectId.make("project-1") },
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [
          {
            id: NodeId.make("sub-rec-1"),
            threadId: base.threadId,
            runId: null,
            parentNodeId: NodeId.make("parent-1"),
            origin: "app_owned" as const,
            createdBy: "agent" as const,
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            title: "Subagent",
            prompt: "Long prompt ".repeat(40),
            status: "completed" as const,
            result: "Long result ".repeat(40),
            model: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        ],
        providerSessions: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        turnItems: [reasoning, checkpoint],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        contextTransfers: [],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local" as const,
            sourceThreadId: base.threadId,
            sourceItemId: reasoning.id,
            item: reasoning,
          },
          {
            position: 1,
            visibility: "local" as const,
            sourceThreadId: base.threadId,
            sourceItemId: checkpoint.id,
            item: checkpoint,
          },
        ],
        updatedAt: now,
      } as unknown as OrchestrationV2ThreadProjection;

      const compactedProjection = compactProjectionItemBodiesForWire(projection);
      expect(compactedProjection.subagents[0]?.promptOmitted).toBe(true);
      expect(compactedProjection.subagents[0]?.resultOmitted).toBe(true);
      expect(compactedProjection.turnItems[0]).toBe(compactedProjection.visibleTurnItems[0]?.item);
      expect(compactedProjection.turnItems[1]).toBe(compactedProjection.visibleTurnItems[1]?.item);

      const compactedPage = compactHistoryPageForWire({
        items: projection.visibleTurnItems,
        subagents: projection.subagents,
      });
      expect(
        compactedPage.items[0]?.item.type === "reasoning" &&
          compactedPage.items[0].item.textOmitted,
      ).toBe(true);
      expect(
        compactedPage.items[1]?.item.type === "checkpoint" &&
          compactedPage.items[1].item.filesOmitted,
      ).toBe(true);
      expect(compactedPage.subagents?.[0]?.promptOmitted).toBe(true);

      const streamItem = compactThreadStreamItemForWire({
        kind: "event",
        sequence: 5,
        event: {
          id: EventId.make("ev-compact"),
          type: "turn-item.updated",
          threadId: base.threadId,
          occurredAt: now,
          payload: reasoning,
        },
      });
      expect(
        streamItem.kind === "event" &&
          streamItem.event.type === "turn-item.updated" &&
          streamItem.event.payload.type === "reasoning" &&
          streamItem.event.payload.textOmitted,
      ).toBe(true);
    });
  });
});
