import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";

import { isApertureEmbedReference, type ApertureEmbedReference } from "./apertureEmbed.ts";
import {
  HTML_RENDER_TOOL_NAME,
  readHtmlRenderReference,
  type HtmlRenderReference,
} from "./htmlRender.ts";
import {
  claudeMcpToolName,
  MCP_APP_OUTPUT_KEY,
  readMcpAppReference,
  type McpAppReference,
} from "./mcpApp.ts";
import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";
import { dynamicToolSurface } from "./toolActivity.ts";

export const SEND_TO_USER_TOOL_NAME = "send_to_user";
// 4,000 UTF-16 units stay inside MAX_PARSED_BYTES even as 3-byte characters.
export const SEND_TO_USER_MAX_LENGTH = 4_000;

const MAX_PARSED_BYTES = 16_384;
const MAX_METADATA_BYTES = 8_192;
const MAX_ID_LENGTH = 256;
const MAX_THREADS = 100;
const MAX_PULL_REQUEST_ITEMS = 100;
const MAX_CONTENT_BLOCKS = 32;
const MAX_ENVELOPE_DEPTH = 4;
const MAX_ENVELOPE_NODES = 128;
const encoder = new TextEncoder();
// Antigravity's terminal tool prefixes an `acp-mcp-call` result's stdout with timestamps and exit status.
const TERMINAL_OUTPUT_MARKER = "\nCommand output:\n";

interface ResultReadBudget {
  remainingBytes: number;
  remainingNodes: number;
  exceeded: boolean;
  computerUse?: { suppressed: boolean };
}

interface ResultEnvelope {
  data?: Record<PropertyKey, unknown>;
  failed: boolean;
}

type ComputerUseFrame = { readonly targetKey: string; readonly index: number } | "suppressed";

interface CompactToolOutput {
  computerUseFrame?: ComputerUseFrame;
  isError?: true;
  threadId?: string;
  messageId?: string;
  taskId?: string;
  scheduledTaskId?: string;
  status?: "rolled_back";
  htmlRender?: HtmlRenderReference;
  apertureEmbed?: ApertureEmbedReference;
  [MCP_APP_OUTPUT_KEY]?: McpAppReference;
  thread?: { threadId: string; title?: string; link?: string };
  threads?: Array<{ threadId?: string; status?: "rolled_back" }>;
  linkedCount?: number;
  unlinkedCount?: number;
  created?: boolean;
  state?: "open" | "closed" | "merged";
  guides?: Array<{ outcome: "started" | "running" | "failed" }>;
  checks?: Array<{ rerun: boolean }>;
  sentMessage?: string;
}

function readResult(value: unknown, budget: ResultReadBudget, depth = 0): ResultEnvelope {
  if (depth > MAX_ENVELOPE_DEPTH || budget.remainingNodes-- <= 0) {
    budget.exceeded = true;
    return { failed: false };
  }
  if (typeof value === "string") {
    if (budget.computerUse && !/^\s*[[{"]/u.test(value)) return { failed: false };
    if (value.length > budget.remainingBytes) {
      budget.exceeded = true;
      return { failed: false };
    }
    const bytes = encoder.encode(value).byteLength;
    if (bytes > budget.remainingBytes) {
      budget.exceeded = true;
      return { failed: false };
    }
    budget.remainingBytes -= bytes;
    try {
      return readResult(JSON.parse(value), budget, depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CONTENT_BLOCKS) {
      budget.exceeded = true;
      return { failed: false };
    }
    let data: ResultEnvelope["data"];
    let failed = false;
    for (const block of value) {
      const text = Predicate.isObject(block) ? block.text : undefined;
      const result = readResult(
        Predicate.isObject(text) ? (text.text ?? text) : text,
        budget,
        depth + 1,
      );
      data ??= result.data;
      failed ||= result.failed;
      if (budget.exceeded) break;
    }
    return { ...(data === undefined ? {} : { data }), failed };
  }
  if (!Predicate.isObject(value)) return { failed: false };
  if (budget.computerUse) {
    budget.computerUse.suppressed ||= computerUseSuppressed(value);
  }
  const failed =
    (budget.computerUse !== undefined &&
      (value.success === false ||
        value.ok === false ||
        value.status === "failed" ||
        (Predicate.isObject(value.outcome) && value.outcome.status !== "delivered"))) ||
    value.isError === true ||
    value.is_error === true ||
    value._tag === "OrchestratorMcpFailure" ||
    value.error != null;
  if (budget.computerUse && value.outcome !== undefined) return { data: value, failed };
  const terminal = typeof value.output === "string" ? value.output : "";
  const marker = terminal.indexOf(TERMINAL_OUTPUT_MARKER);
  const content =
    value.structuredContent ??
    value.content ??
    (marker === -1 ? undefined : terminal.slice(marker + TERMINAL_OUTPUT_MARKER.length)) ??
    (budget.computerUse ? (value.result ?? value.text ?? value.output) : undefined);
  if (content !== undefined) {
    const nested = readResult(content, budget, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  return { data: value, failed };
}

function boundedId(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_ID_LENGTH || value.trim() === "") {
    return undefined;
  }
  return Array.from(value).join("");
}

// All or nothing: a partial list would make the summary report wrong counts.
function readEntries<T>(
  value: unknown,
  read: (entry: { readonly [key: string]: unknown }) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PULL_REQUEST_ITEMS) return undefined;
  const entries: T[] = [];
  for (const entry of value) {
    const compact = Predicate.isObject(entry) ? read(entry) : undefined;
    if (compact === undefined) return undefined;
    entries.push(compact);
  }
  return entries;
}

export function compactDynamicToolOutput(
  value: unknown,
  toolName?: string | null,
): CompactToolOutput | undefined {
  if (dynamicToolSurface(toolName, undefined) === "computer") {
    const result = readComputerUseOutput(toolName, value);
    const frame = frameFromImages(result, value, false);
    if (frame !== undefined) return { computerUseFrame: frame };
    return result.failed ? { isError: true } : undefined;
  }
  const readsThread = resolveT3McpToolId(toolName) === "t3_thread_read";
  const budget: ResultReadBudget = {
    // Thread-read pages can exceed the generic envelope budget before JSON escaping.
    remainingBytes: readsThread ? 128 * 1024 : MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(value, budget);
  const output: CompactToolOutput = result.failed ? { isError: true } : {};
  const data = budget.exceeded ? undefined : result.data;
  if (data !== undefined) {
    for (const key of ["threadId", "messageId", "taskId", "scheduledTaskId"] as const) {
      const id = boundedId(data[key]);
      if (id !== undefined) output[key] = id;
    }
    if (data.status === "rolled_back") output.status = "rolled_back";
    for (const key of ["linkedCount", "unlinkedCount"] as const) {
      const count = data[key];
      if (typeof count === "number" && Number.isSafeInteger(count)) output[key] = count;
    }
    if (typeof data.created === "boolean") output.created = data.created;
    if (data.state === "open" || data.state === "closed" || data.state === "merged") {
      output.state = data.state;
    }
    const guides = readEntries(data.guides, (entry) =>
      entry.outcome === "started" || entry.outcome === "running" || entry.outcome === "failed"
        ? ({ outcome: entry.outcome } as const)
        : undefined,
    );
    if (guides !== undefined) output.guides = guides;
    const checks = readEntries(data.checks, (entry) =>
      typeof entry.rerun === "boolean" ? { rerun: entry.rerun } : undefined,
    );
    if (checks !== undefined) output.checks = checks;
    if (
      typeof data.sentMessage === "string" &&
      data.sentMessage.trim() !== "" &&
      data.sentMessage.length <= SEND_TO_USER_MAX_LENGTH
    ) {
      output.sentMessage = data.sentMessage;
    }
    const htmlRender = readHtmlRenderReference(data.htmlRender);
    if (htmlRender !== undefined) output.htmlRender = htmlRender;
    const apertureTool = resolveT3McpToolId(toolName);
    if (
      (apertureTool === "aperture_figure_render" || apertureTool === "aperture_widget_render") &&
      isApertureEmbedReference(data.apertureEmbed)
    ) {
      output.apertureEmbed = data.apertureEmbed;
    }
    const mcpApp = readMcpAppReference(data[MCP_APP_OUTPUT_KEY]);
    if (mcpApp !== undefined) output[MCP_APP_OUTPUT_KEY] = mcpApp;
    const thread = Predicate.isObject(data.thread) ? data.thread : undefined;
    const nestedThreadId = boundedId(thread?.threadId);
    if (nestedThreadId !== undefined) {
      output.thread = { threadId: nestedThreadId };
      if (readsThread && !result.failed && thread !== undefined) {
        const title = typeof thread.title === "string" ? thread.title.trim() : "";
        if (title.length > 0 && title.length <= 1024) output.thread.title = title;
        if (typeof thread.link === "string" && thread.link.length <= 2048) {
          output.thread.link = thread.link;
        }
      }
    }

    if (Array.isArray(data.threads)) {
      let complete = data.threads.length <= MAX_THREADS;
      const threads: NonNullable<CompactToolOutput["threads"]> = [];
      if (complete) {
        for (const entry of data.threads) {
          if (!Predicate.isObject(entry)) {
            complete = false;
            break;
          }
          const threadId = boundedId(entry.threadId);
          const rolledBack = entry.status === "rolled_back";
          if (threadId === undefined && !rolledBack) {
            complete = false;
            break;
          }
          threads.push({
            ...(threadId === undefined ? {} : { threadId }),
            ...(rolledBack ? { status: "rolled_back" as const } : {}),
          });
        }
      }
      if (complete) output.threads = threads;
      else {
        // Partial batches or top-level ids make the summary parser report a false creation count.
        delete output.threadId;
        delete output.status;
      }
    }
  }
  const oversized = () => encoder.encode(JSON.stringify(output)).byteLength > MAX_METADATA_BYTES;
  if (oversized()) {
    delete output.threads;
    delete output.threadId;
    delete output.status;
    delete output.guides;
    delete output.checks;
  }
  const app = output[MCP_APP_OUTPUT_KEY];
  if (app?.csp !== undefined && oversized()) {
    const { csp: _csp, ...rest } = app;
    output[MCP_APP_OUTPUT_KEY] = rest;
  }
  if (oversized()) delete output[MCP_APP_OUTPUT_KEY];
  if (readsThread && output.thread && oversized()) {
    output.thread = { threadId: output.thread.threadId };
  }
  if (oversized()) delete output.apertureEmbed;
  return Object.keys(output).length === 0 ? undefined : output;
}

// OpenCode 2 Code Mode reports a script's nested T3 tool calls as one item with the script's result.
const OPENCODE_CODE_MODE_TOOL_NAME = "execute";

export function htmlRenderFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): HtmlRenderReference | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveT3McpToolId(item.toolName) !== HTML_RENDER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.htmlRender;
}

/** The inline Aperture figure/widget produced by a completed render tool call. */
export function apertureEmbedFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ApertureEmbedReference | undefined {
  const toolId = resolveT3McpToolId(item.toolName);
  if (toolId !== "aperture_figure_render" && toolId !== "aperture_widget_render") {
    return undefined;
  }
  const budget: ResultReadBudget = {
    remainingBytes: MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(item.output, budget);
  if (result.failed || budget.exceeded || result.data === undefined) return undefined;
  const reference = result.data.apertureEmbed;
  return isApertureEmbedReference(reference) ? reference : undefined;
}

/** The text `send_to_user` showed the user, which clients render as the agent's own words. */
export function sentMessageFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveT3McpToolId(item.toolName) !== SEND_TO_USER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.sentMessage;
}

/** The thread-owned file `preview_recording_stop` stored for the agent. */
export function previewRecordingIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveT3McpToolId(item.toolName) !== "preview_recording_stop") return undefined;
  const budget: ResultReadBudget = {
    remainingBytes: MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(item.output, budget);
  return result.failed || budget.exceeded ? undefined : boundedId(result.data?.id);
}

/**
 * Compact structured result a T3 MCP tool carries on its turn item.
 * Preserves every metadata field clients, summaries, and attachment retention read.
 */
export function compactT3McpToolOutput(
  toolName: string | null | undefined,
  value: unknown,
): Record<string, unknown> | undefined {
  const resolved = resolveT3McpToolId(toolName);
  if (resolved === null) return undefined;
  const compact = compactDynamicToolOutput(value, resolved);
  if (resolved === "preview_recording_stop" && !compact?.isError) {
    const recordingId = previewRecordingIdFromToolItem({ toolName: resolved, output: value });
    if (recordingId !== undefined) {
      return { ...compact, id: recordingId };
    }
  }
  return compact === undefined ? undefined : { ...compact };
}

/** Accept app references only when server and tool match the item, so tools cannot impersonate another app source. */
export function mcpAppFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): McpAppReference | undefined {
  // Valid MCP app tool names always carry a server qualifier (`server.tool` or `mcp__server__tool`).
  const toolName = item.toolName;
  if (
    item.output == null ||
    !toolName ||
    (!toolName.includes(".") && !toolName.startsWith("mcp__"))
  ) {
    return undefined;
  }
  const app = compactDynamicToolOutput(item.output)?.[MCP_APP_OUTPUT_KEY];
  return app !== undefined &&
    (toolName === `${app.server}.${app.tool}` ||
      toolName === claudeMcpToolName(app.server, app.tool))
    ? app
    : undefined;
}

// A superset of every needle below, so most outputs are rejected by this single scan.
const FAILURE_HINT =
  /enoent|no such|no files found|not found|commandnotfound|not recognized|cannot (?:find path|be found)|exit/i;

/** Some providers report completion even when command output describes a failure. */
export function toolOutputIndicatesFailure(text: string): boolean {
  return (
    FAILURE_HINT.test(text) &&
    (/file not found|no files found|enoent|no such file|commandnotfoundexception|command not found|is not recognized as the name of a cmdlet|a parameter cannot be found that matches parameter name/i.test(
      text,
    ) ||
      (/cannot find path/i.test(text) && /because it does not exist/i.test(text)) ||
      (/is not recognized/i.test(text) && /the term '/i.test(text)) ||
      /exit(?:ed)? with exit code\s+[1-9]\d*/i.test(text) ||
      /^[ \t]*(?:(?:command|process)[ \t]+)?exit(?:ed)? with code[ \t]+[1-9]\d*\.?[ \t]*\r?$/im.test(
        text,
      ) ||
      /exit code\s*[:\s]\s*[1-9]\d*\b/i.test(text))
  );
}

/** Whether a command failed. A reported exit code outranks text in its output. */
export function commandIndicatesFailure(command: {
  readonly exitCode?: number | undefined;
  readonly outputIndicatesFailure?: boolean | undefined;
  readonly output?: string | undefined;
}): boolean {
  if (command.exitCode !== undefined) return command.exitCode !== 0;
  const output = command.output ?? "";
  // Exit markers print last, so check the tail as well as the head.
  return (
    command.outputIndicatesFailure === true ||
    toolOutputIndicatesFailure(output.slice(0, 32_768)) ||
    (output.length > 32_768 && toolOutputIndicatesFailure(output.slice(-32_768)))
  );
}

export interface ToolOutputImage {
  readonly mimeType: string;
  readonly data?: string;
}

/** Raster types only, so agent SVG/HTML cannot be served inline. */
export function readToolOutputImage(block: unknown): ToolOutputImage | null {
  if (!Predicate.isObject(block) || block.type !== "image") return null;
  const source = Predicate.isObject(block.source) ? block.source : undefined;
  if (source !== undefined && source.type !== "base64") return null;
  const mimeType = source === undefined ? block.mimeType : source.media_type;
  const data = source === undefined ? block.data : source.data;
  if (typeof mimeType !== "string" || !isProviderSendTurnSupportedImageMimeType(mimeType)) {
    return null;
  }
  const image = { mimeType: mimeType.toLowerCase() };
  return typeof data === "string" ? { ...image, data } : image;
}

function outputBlocks(value: unknown): ReadonlyArray<unknown> {
  if (Array.isArray(value)) return value;
  if (Predicate.isObject(value) && Array.isArray(value.content)) return value.content;
  return [value];
}

export const MAX_TOOL_OUTPUT_IMAGES = 8;

export const MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH =
  Math.ceil(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 3) * 4;

export function toolOutputImageBlocks(value: unknown): ReadonlyArray<unknown> {
  const blocks: unknown[] = [];
  for (const block of outputBlocks(value)) {
    if (readToolOutputImage(block) === null) continue;
    blocks.push(block);
    if (blocks.length === MAX_TOOL_OUTPUT_IMAGES) break;
  }
  return blocks;
}

/** Order defines the shared tool-output-image asset index. */
export function toolOutputImages(value: unknown): ReadonlyArray<ToolOutputImage> {
  return toolOutputImageBlocks(value).flatMap((block) => readToolOutputImage(block) ?? []);
}

function suppressed(value: unknown): boolean {
  return (
    Predicate.isObject(value) &&
    (value.sensitiveSuppressed === true ||
      value.finalObservationSuppressed === true ||
      value.evidenceSuppressed === true ||
      value.sensitive === true ||
      value.refusalReason === "sensitive_egress_locked" ||
      value.remoteTag === "BrowserSensitiveLockError" ||
      value.sensitiveLocked === true ||
      value.sensitiveLock === true ||
      value.refusalCode === "egress_blocked_sensitive" ||
      value.refusalCode === "egress_blocked_secret_taint" ||
      value._tag === "BrowserSensitiveLockError")
  );
}

function computerUseSuppressed(value: Record<PropertyKey, unknown>): boolean {
  const outcome = Predicate.isObject(value.outcome) ? value.outcome : undefined;
  const data = Predicate.isObject(outcome?.data) ? outcome.data : undefined;
  const final = Predicate.isObject(value.finalObservation) ? value.finalObservation : undefined;
  return (
    suppressed(value) ||
    suppressed(value.error) ||
    suppressed(outcome) ||
    suppressed(data) ||
    suppressed(data?.evidence) ||
    suppressed(final) ||
    suppressed(final?.evidence) ||
    suppressed(value.finalObservationSuppressionOutcome)
  );
}

/** Only ingestion needs to parse JSON containing the screenshot and its batch summary copy. */
export function readComputerUseOutput(
  toolName: string | null | undefined,
  value: unknown,
  forIngestion = false,
) {
  const computerUse = { suppressed: false };
  const budget: ResultReadBudget = {
    remainingBytes: forIngestion ? 4 * MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH : MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
    computerUse,
  };
  const { data, failed } = readResult(value, budget);
  const outcome = Predicate.isObject(data?.outcome) ? data.outcome : undefined;
  const name = toolName?.toLowerCase();
  const observation = name?.endsWith("cua_batch")
    ? data?.finalObservation
    : name?.endsWith("cua_desktop") && data?.action === "observe"
      ? outcome?.data
      : undefined;
  const evidence =
    Predicate.isObject(observation) && Predicate.isObject(observation.evidence)
      ? observation.evidence
      : undefined;
  const surface = boundedId(evidence?.surface);
  const host = boundedId(evidence?.hostId);
  const target = boundedId(evidence?.targetId);
  const targetKey =
    boundedId(data?.targetKey) ??
    (surface && host && target ? boundedId(`${surface}:${host}:${target}`) : undefined) ??
    (Predicate.isObject(value) ? boundedId(value.targetKey) : undefined);
  return {
    data,
    failed: failed || budget.exceeded,
    suppressed: computerUse.suppressed,
    targetKey,
    evidence:
      outcome?.status === "delivered" &&
      data?.sensitiveSuppressed === false &&
      (!name?.endsWith("cua_batch") || data.finalObservationSuppressed === false)
        ? evidence
        : undefined,
  };
}

function frameFromImages(
  result: ReturnType<typeof readComputerUseOutput>,
  value: unknown,
  allowOmitted: boolean,
): ComputerUseFrame | undefined {
  if (result.suppressed) return "suppressed";
  if (result.failed) return undefined;
  const blocks = toolOutputImageBlocks(value);
  const index = blocks.length - 1;
  const block = blocks[index];
  const image = readToolOutputImage(block);
  if (
    !image ||
    (image.data === undefined
      ? !allowOmitted || (Predicate.isObject(block) && block.sizeBytes !== undefined)
      : image.data.length === 0 || image.data.length > MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH)
  ) {
    return undefined;
  }
  return { targetKey: result.targetKey ?? "computer", index };
}

/** Asset identity always comes from the owning turn item, never from tool output. */
export function computerUseFrame(
  toolName: string | null | undefined,
  output: unknown,
): ComputerUseFrame | undefined {
  if (dynamicToolSurface(toolName, undefined) !== "computer") return undefined;
  if (
    Predicate.isObject(output) &&
    Object.hasOwn(output, "computerUseFrame") &&
    Object.keys(output).length === 1
  ) {
    const frame = output.computerUseFrame;
    if (frame === "suppressed") return frame;
    if (!Predicate.isObject(frame) || Object.keys(frame).length !== 2) return undefined;
    const targetKey = boundedId(frame.targetKey);
    const index = frame.index;
    return targetKey &&
      typeof index === "number" &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < MAX_TOOL_OUTPUT_IMAGES
      ? { targetKey, index }
      : undefined;
  }
  return frameFromImages(readComputerUseOutput(toolName, output), output, true);
}

export function mcpToolResultOutput(result: {
  readonly content?: unknown;
  readonly structuredContent?: unknown;
}): unknown {
  const structuredContent =
    (Array.isArray(result.structuredContent) || Predicate.isObject(result.structuredContent)) &&
    Object.keys(result.structuredContent).length === 0
      ? undefined
      : result.structuredContent;
  if (structuredContent != null && toolOutputImages(result.content).length > 0) {
    return { content: result.content, structuredContent };
  }
  return structuredContent ?? result.content;
}

export function omitToolOutputImageData(value: unknown): unknown {
  const omit = (block: unknown) => {
    const image = readToolOutputImage(block);
    return image?.data === undefined ? block : { type: "image", mimeType: image.mimeType };
  };
  if (Array.isArray(value)) return value.map(omit);
  if (Predicate.isObject(value) && Array.isArray(value.content)) {
    return { ...value, content: value.content.map(omit) };
  }
  return omit(value);
}
