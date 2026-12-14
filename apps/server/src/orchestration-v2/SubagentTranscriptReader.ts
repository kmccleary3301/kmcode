// oxlint-disable effecttsgo/node-builtin-import -- reads provider transcript files outside Effect's FileSystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as SqlClient from "effect/sql/SqlClient";
import {
  type OrchestrationV2GetSubagentTranscriptInput,
  type OrchestrationV2GetSubagentTranscriptResult,
  type OrchestrationV2SubagentTranscriptEntry,
  type OrchestrationV2SubagentTranscriptEntryKind,
  ORCHESTRATION_V2_SUBAGENT_TRANSCRIPT_TEXT_MAX_LENGTH,
  OrchestrationV2GetSubagentTranscriptError,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const TranscriptRecordSchema = Schema.Record(Schema.String, Schema.Unknown);
const decodeTranscriptRecord = Schema.decodeUnknownOption(TranscriptRecordSchema);

function boundText(text: string): { readonly text: string; readonly truncated?: boolean } {
  if (text.length <= ORCHESTRATION_V2_SUBAGENT_TRANSCRIPT_TEXT_MAX_LENGTH) return { text };
  return {
    text: text.slice(0, ORCHESTRATION_V2_SUBAGENT_TRANSCRIPT_TEXT_MAX_LENGTH),
    truncated: true,
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function textParts(items: ReadonlyArray<unknown>): ReadonlyArray<string> {
  const texts: string[] = [];
  for (const item of items) {
    if (typeof item === "string" && item.length > 0) {
      texts.push(item);
      continue;
    }
    const itemRecord = Option.getOrNull(decodeTranscriptRecord(item));
    if (itemRecord === null) continue;
    const text =
      nonEmptyString(itemRecord.text) ??
      nonEmptyString(itemRecord.thinking) ??
      nonEmptyString(itemRecord.content) ??
      nonEmptyString(itemRecord.summary);
    if (text !== undefined) texts.push(text);
  }
  return texts;
}

function parseSubagentTranscriptLines(
  lines: ReadonlyArray<string>,
  driver: string | undefined,
): ReadonlyArray<OrchestrationV2SubagentTranscriptEntry> {
  const entries: OrchestrationV2SubagentTranscriptEntry[] = [];

  for (const [entryIndex, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const entryRecord = Option.getOrNull(decodeTranscriptRecord(parsed));
    if (entryRecord === null || entryRecord.type !== "message") continue;
    const message = Option.getOrNull(decodeTranscriptRecord(entryRecord.message));
    if (message === null) continue;
    const baseId = nonEmptyString(entryRecord.id) ?? `message-${entryIndex}`;
    const candidateTimestamp = nonEmptyString(entryRecord.timestamp);
    const timestamp =
      candidateTimestamp !== undefined && !Number.isNaN(Date.parse(candidateTimestamp))
        ? candidateTimestamp
        : DateTime.formatIso(DateTime.nowUnsafe());
    const role = nonEmptyString(message.role) ?? "system";
    const content = message.content;
    const parts: ReadonlyArray<unknown> = Array.isArray(content) ? content : [content];

    if (role === "toolResult" || role === "tool") {
      const toolCallId = nonEmptyString(message.toolCallId) ?? nonEmptyString(message.tool_call_id);
      const toolName =
        nonEmptyString(message.toolName) ??
        nonEmptyString(message.name) ??
        parts.reduce<string | undefined>((name, part) => {
          if (name !== undefined) return name;
          const partRecord = Option.getOrNull(decodeTranscriptRecord(part));
          return partRecord === null
            ? undefined
            : (nonEmptyString(partRecord.name) ?? nonEmptyString(partRecord.toolName));
        }, undefined);
      const resultText = textParts(parts);
      const rawText =
        resultText.length > 0
          ? resultText.join("")
          : (nonEmptyString(message.summary) ??
            nonEmptyString(message.text) ??
            nonEmptyString(message.message) ??
            JSON.stringify(message, null, 2) ??
            "");
      const bounded = boundText(rawText);
      entries.push({
        id: `${baseId}:0`,
        kind: "tool",
        text: bounded.text,
        timestamp,
        ...(toolName === undefined ? {} : { toolName }),
        ...(message.isError === true ? { isError: true } : {}),
        ...(bounded.truncated ? { truncated: true } : {}),
        tool: {
          phase: "result",
          ...(toolCallId === undefined ? {} : { callId: toolCallId }),
          result: message.result === undefined ? message : message.result,
        },
      });
      continue;
    }

    let emittedPart = 0;
    for (const part of parts) {
      const partRecord = Option.getOrNull(decodeTranscriptRecord(part));
      const partType = nonEmptyString(partRecord?.type);
      const toolName =
        nonEmptyString(partRecord?.name) ??
        nonEmptyString(partRecord?.toolName) ??
        nonEmptyString(message.toolName);

      if (role === "assistant" && (partType === "toolCall" || partType === "tool_call")) {
        const argumentsValue =
          partRecord !== null && "arguments" in partRecord
            ? partRecord.arguments
            : partRecord?.input;
        const serializedArguments =
          argumentsValue === undefined ? undefined : JSON.stringify(argumentsValue, null, 2);
        const toolCallId =
          nonEmptyString(partRecord?.id) ??
          nonEmptyString(partRecord?.toolCallId) ??
          nonEmptyString(partRecord?.tool_call_id);
        const bounded = boundText(
          `Called ${toolName ?? "tool"}${
            serializedArguments === undefined ? "" : `\n${serializedArguments}`
          }`,
        );
        entries.push({
          id: `${baseId}:${emittedPart++}`,
          kind: "tool",
          text: bounded.text,
          timestamp,
          ...(toolName === undefined ? {} : { toolName }),
          ...(bounded.truncated ? { truncated: true } : {}),
          tool: {
            phase: "call",
            ...(toolCallId === undefined ? {} : { callId: toolCallId }),
            ...(argumentsValue === undefined ? {} : { arguments: argumentsValue }),
          },
        });
        continue;
      }

      const isReasoningPart =
        partType === "reasoning" ||
        (partType === "thinking" && !(driver === "omp" && partRecord?.narration === true));
      for (const text of textParts([part])) {
        const kind: OrchestrationV2SubagentTranscriptEntryKind =
          role === "user"
            ? "user"
            : role === "reasoning" || (role === "assistant" && isReasoningPart)
              ? "reasoning"
              : role === "assistant"
                ? "assistant"
                : "system";
        const bounded = boundText(text);
        entries.push({
          id: `${baseId}:${emittedPart++}`,
          kind,
          text: bounded.text,
          timestamp,
          ...(toolName === undefined ? {} : { toolName }),
          ...(bounded.truncated ? { truncated: true } : {}),
        });
      }
    }

    if (emittedPart > 0) continue;
    const summary =
      nonEmptyString(message.summary) ??
      nonEmptyString(message.text) ??
      nonEmptyString(message.message);
    if (summary === undefined) continue;
    const summaryKind: OrchestrationV2SubagentTranscriptEntryKind =
      role === "user"
        ? "user"
        : role === "assistant"
          ? "assistant"
          : role === "reasoning"
            ? "reasoning"
            : "system";
    const bounded = boundText(summary);
    entries.push({
      id: `${baseId}:0`,
      kind: summaryKind,
      text: bounded.text,
      timestamp,
      ...(bounded.truncated ? { truncated: true } : {}),
    });
  }

  return entries;
}

const TRANSCRIPT_PAGE_BYTES = 512 * 1024;

export function readSubagentTranscriptFile(
  transcriptFile: string,
  cursor?: string,
  threadId: ThreadId = ThreadId.make("thread:subagent-transcript"),
  driver?: string,
): Effect.Effect<
  OrchestrationV2GetSubagentTranscriptResult,
  OrchestrationV2GetSubagentTranscriptError
> {
  const readFailed = (message: string) => (cause: unknown) =>
    new OrchestrationV2GetSubagentTranscriptError({
      reason: "read-failed",
      threadId,
      message: `${message}: ${transcriptFile}`,
      cause,
    });

  return Effect.gen(function* () {
    const stat = yield* Effect.tryPromise({
      try: () => NodeFSP.stat(transcriptFile),
      catch: (cause) =>
        new OrchestrationV2GetSubagentTranscriptError({
          reason: "file-not-found",
          threadId,
          message: `Transcript file not found on disk: ${transcriptFile}`,
          cause,
        }),
    });

    const size = stat.size;
    let startByte =
      cursor !== undefined && Number.isFinite(Number(cursor))
        ? Math.max(0, Math.trunc(Number(cursor)))
        : 0;
    const reset = startByte > size;
    if (reset) startByte = 0;
    if (startByte >= size) return { entries: [], nextCursor: String(size), reset };

    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => NodeFSP.open(transcriptFile, "r"),
        catch: readFailed("Failed to open transcript file"),
      }),
      (handle) =>
        Effect.gen(function* () {
          let windowBytes = Math.min(TRANSCRIPT_PAGE_BYTES, size - startByte);
          for (;;) {
            const buffer = Buffer.alloc(windowBytes);
            const { bytesRead } = yield* Effect.tryPromise({
              try: () => handle.read(buffer, 0, windowBytes, startByte),
              catch: readFailed("Failed to read transcript file"),
            });
            const readBuffer = buffer.subarray(0, bytesRead);
            const lastNewlineIndex = readBuffer.lastIndexOf(0x0a);
            if (lastNewlineIndex !== -1) {
              const completeSlice = readBuffer.subarray(0, lastNewlineIndex + 1);
              return {
                entries: parseSubagentTranscriptLines(
                  completeSlice.toString("utf8").split("\n"),
                  driver,
                ),
                nextCursor: String(startByte + completeSlice.byteLength),
                reset,
              };
            }
            if (startByte + bytesRead >= size)
              return { entries: [], nextCursor: String(startByte), reset };
            windowBytes = Math.min(windowBytes * 2, size - startByte);
          }
        }),
      (handle) => Effect.promise(() => handle.close()),
    );
  });
}

const TranscriptTurnItemRef = Schema.Struct({
  type: Schema.String,
  driver: Schema.optional(Schema.NullOr(Schema.String)),
  transcriptFile: Schema.optional(Schema.String),
});
type TranscriptTurnItemRef = typeof TranscriptTurnItemRef.Type;
const decodeTranscriptTurnItem = Schema.decodeUnknownOption(
  Schema.fromJsonString(TranscriptTurnItemRef),
);

export interface SubagentTranscriptReaderOptions {
  readonly lookupTurnItem?: (
    input: OrchestrationV2GetSubagentTranscriptInput,
  ) => Effect.Effect<TranscriptTurnItemRef | null>;
}

export const readSubagentTranscript = Effect.fn("orchestration.readSubagentTranscript")(function* (
  input: OrchestrationV2GetSubagentTranscriptInput,
  options?: SubagentTranscriptReaderOptions,
) {
  let turnItem: TranscriptTurnItemRef | null = null;

  if (options?.lookupTurnItem !== undefined) {
    turnItem = yield* options.lookupTurnItem(input);
  } else {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${input.threadId}
          AND ${
            input.turnItemId !== undefined && input.subagentId !== undefined
              ? sql`(turn_item_id = ${input.turnItemId} OR json_extract(payload_json, '$.subagentId') = ${input.subagentId} OR turn_item_id = ${input.subagentId})`
              : input.turnItemId !== undefined
                ? sql`turn_item_id = ${input.turnItemId}`
                : input.subagentId !== undefined
                  ? sql`(json_extract(payload_json, '$.subagentId') = ${input.subagentId} OR turn_item_id = ${input.subagentId})`
                  : sql`1=0`
          }
        ORDER BY ordinal DESC
        LIMIT 1
      `.pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetSubagentTranscriptError({
            reason: "read-failed",
            threadId: input.threadId,
            turnItemId: input.turnItemId,
            subagentId: input.subagentId,
            message: "Failed to look up the subagent turn item.",
            cause,
          }),
      ),
    );
    const row = rows[0];
    if (row !== undefined) turnItem = Option.getOrNull(decodeTranscriptTurnItem(row.payload_json));
  }

  if (turnItem === null || turnItem.type !== "subagent") {
    return yield* new OrchestrationV2GetSubagentTranscriptError({
      reason: "not-found",
      threadId: input.threadId,
      turnItemId: input.turnItemId,
      subagentId: input.subagentId,
      message: "Subagent turn item not found.",
    });
  }

  const transcriptFile = turnItem.transcriptFile;
  if (transcriptFile === undefined || transcriptFile.trim().length === 0) {
    return yield* new OrchestrationV2GetSubagentTranscriptError({
      reason: "no-transcript-file",
      threadId: input.threadId,
      turnItemId: input.turnItemId,
      subagentId: input.subagentId,
      message: "Subagent has no recorded transcript file.",
    });
  }

  return yield* readSubagentTranscriptFile(
    transcriptFile,
    input.cursor,
    input.threadId,
    turnItem.driver ?? undefined,
  );
});
