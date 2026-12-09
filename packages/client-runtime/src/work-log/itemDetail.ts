import type { AssetResource, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { viewedImagePreviewPath } from "@t3tools/shared/filePreview";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { toolOutputImageBlocks, toolOutputImages } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";

const MAX_TEXT_BLOCK_DEPTH = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Wire projection replaces a large dynamic input with `{ summary, truncated: true }`. */
function isSummarizedValue(value: unknown): boolean {
  return isRecord(value) && value.truncated === true && typeof value.summary === "string";
}

function textFromBlocks(
  value: unknown,
  depth: number,
  imageBlocks: ReadonlyArray<unknown>,
): string | null {
  if (depth > MAX_TEXT_BLOCK_DEPTH) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts = value.map((block) => textFromBlocks(block, depth + 1, imageBlocks));
    return parts.every((part) => part !== null)
      ? parts.filter((part) => part !== "").join("\n")
      : null;
  }
  if (!isRecord(value)) return null;
  if (value.type === "text" && typeof value.text === "string") return value.text;
  // ACP tool calls wrap each content block in a `content` entry.
  if (value.type === "content" && isRecord(value.content)) {
    return textFromBlocks(value.content, depth + 1, imageBlocks);
  }
  // Images clients can show render on their own (see turnItemOutputImages / viewedImagePath).
  if (value.type === "image") return imageBlocks.includes(value) ? "" : "[image]";
  if (value.type === "resource_link" && typeof value.uri === "string") return value.uri;
  if (value.type === "resource" && isRecord(value.resource)) {
    const resource = value.resource;
    if (typeof resource.text === "string") return resource.text;
    if (typeof resource.uri === "string") return resource.uri;
  }
  const keys = Object.keys(value).filter((key) => key !== "isError" && key !== "is_error");
  // MCP results and provider tool results wrap their text in `content`.
  // `structuredContent` usually repeats it as data, so it only shows when the
  // text is empty.
  if (keys.length === 1 && keys[0] === "content") {
    return textFromBlocks(value.content, depth + 1, imageBlocks);
  }
  if (keys.length === 2 && keys.includes("content") && keys.includes("structuredContent")) {
    const text = textFromBlocks(value.content, depth + 1, imageBlocks);
    return text?.trim() ? text : null;
  }
  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** MCP tools often return JSON as minified text, one document per line. Indent each. */
function prettyJsonText(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  const whole = parseJson(trimmed);
  if (whole !== undefined) return JSON.stringify(whole, null, 2);
  const lines = trimmed.split("\n").filter((line) => line.trim());
  const documents = lines.map((line) => parseJson(line.trim()));
  if (documents.some((document) => document === undefined)) return text;
  return documents.map((document) => JSON.stringify(document, null, 2)).join("\n\n");
}

/** Formats a tool input or output for display: text blocks as text, the rest as JSON. */
function formatToolValue(
  value: unknown,
  hasImagePreview = false,
  previewedImageBlocks = toolOutputImageBlocks(value),
): string | null {
  if (value === undefined || value === null) return null;
  if (hasImagePreview && isRecord(value)) {
    if (value.type === "image") return null;
    // Claude pairs a structured Read image with the tool_result blocks it came from.
    if (isRecord(value.structuredContent) && value.structuredContent.type === "image") {
      return formatToolValue(value.content, true, previewedImageBlocks);
    }
  }
  const text = textFromBlocks(value, 0, previewedImageBlocks);
  if (text !== null) return text.trim() ? prettyJsonText(text) : null;
  let json: string | undefined;
  try {
    json = JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
  if (json === undefined || json === "{}" || json === "[]") return null;
  return json;
}

/**
 * The call a tool row's body shows above its result: the full command, the
 * arguments as `key value` pairs, or formatted text when they are not flat.
 */
export function toolCallLines(input: {
  readonly command?: string | undefined;
  readonly args?: unknown;
}): {
  readonly command: string | null;
  readonly args: ReadonlyArray<readonly [string, string]> | null;
  readonly argsText: string | null;
} {
  if (input.command !== undefined) {
    // The row title truncates to its width, so the body always has the full command.
    const command = input.command.trim();
    return { command: command || null, args: null, argsText: null };
  }
  const args = input.args;
  if (isRecord(args) && !isSummarizedValue(args)) {
    const entries = Object.entries(args).flatMap(
      ([key, value]): Array<readonly [string, string]> => {
        if (value === undefined) return [];
        // An empty string or null can be the point of a call (a clear or reset), so show it.
        return [
          [
            key,
            typeof value === "string" && value !== ""
              ? value
              : (JSON.stringify(value) ?? String(value)),
          ],
        ];
      },
    );
    return { command: null, args: entries.length > 0 ? entries : null, argsText: null };
  }
  return { command: null, args: null, argsText: formatToolValue(args) };
}

function toolCallHasLines(lines: ReturnType<typeof toolCallLines>): boolean {
  return lines.command !== null || lines.args !== null || lines.argsText !== null;
}

const LIVE_TURN_ITEM_STATUSES: ReadonlySet<OrchestrationV2TurnItem["status"]> = new Set([
  "idle",
  "pending",
  "running",
  "waiting",
]);

/**
 * Cache key for a fetched item. A running item keeps one key, so an open row
 * fetches once while it streams and again when it finishes, not on every update.
 */
export function turnItemDetailRevision(item: OrchestrationV2TurnItem): string {
  return LIVE_TURN_ITEM_STATUSES.has(item.status) ? "live" : DateTime.formatIso(item.updatedAt);
}

/** True when the timeline item withholds content that `getTurnItem` returns. */
export function turnItemNeedsDetailFetch(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "reasoning":
      return item.textOmitted === true;
    case "subagent":
      return item.promptOmitted === true || item.resultOmitted === true;
    case "checkpoint":
      return item.filesOmitted === true;
    case "command_execution":
      return item.outputOmitted === true;
    case "dynamic_tool":
      return item.outputOmitted === true || isSummarizedValue(item.input);
    default:
      return false;
  }
}

/** Older Claude bash rows stored the raw `{ stdout, stderr, interrupted, ... }` result. */
function commandOutputText(output: string): string {
  if (!output.trimStart().startsWith('{"stdout"')) return output;
  const parsed = parseJson(output.trim());
  if (
    !isRecord(parsed) ||
    typeof parsed.stdout !== "string" ||
    typeof parsed.stderr !== "string" ||
    typeof parsed.interrupted !== "boolean"
  ) {
    return output;
  }
  return [parsed.stdout, parsed.stderr]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join("\n");
}

const MAX_FILE_READ_LINES = 2_000;

export interface FileReadExcerpt {
  readonly path: string;
  readonly startLine: number | null;
  readonly lines: ReadonlyArray<string>;
  readonly note?: string;
}

function positiveReadLine(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function splitFileReadLines(text: string, expectedCount?: number) {
  const lines = text.split(/\r?\n/, MAX_FILE_READ_LINES + 2);
  if (lines.at(-1) === "" && lines.length !== expectedCount) lines.pop();
  if (
    lines.length > MAX_FILE_READ_LINES ||
    (expectedCount !== undefined && lines.length !== expectedCount)
  ) {
    return null;
  }
  return lines;
}

function numberedFileReadLines(lines: ReadonlyArray<string>, prefix: RegExp, startLine: number) {
  if (
    !Number.isSafeInteger(startLine) ||
    startLine < 1 ||
    !Number.isSafeInteger(startLine + lines.length - 1)
  ) {
    return null;
  }
  const code: string[] = [];
  for (const line of lines) {
    const match = prefix.exec(line);
    if (!match || Number(match[1]) !== startLine + code.length) return null;
    code.push(match[2] ?? "");
  }
  return code;
}

const COLON_READ_LINE = /^ *(\d+): ?(.*)$/s;
const TAB_READ_LINE = /^ *(\d+) *\t(.*)$/s;

export function fileReadExcerpt(item: OrchestrationV2TurnItem): FileReadExcerpt | null {
  if (item.type !== "dynamic_tool" || item.status !== "completed" || item.outputOmitted) {
    return null;
  }
  const input = isRecord(item.input) ? item.input : undefined;
  const paths = collectToolFilePaths({ input: item.input });
  const path = paths.length === 1 ? paths[0] : undefined;
  const start =
    positiveReadLine(input?.offset) ??
    positiveReadLine(input?.startLine) ??
    positiveReadLine(input?.start_line) ??
    positiveReadLine(input?.line) ??
    1;
  const bounded =
    start > 1 ||
    [input?.limit, input?.endLine, input?.end_line, input?.line_count].some(
      (value) => positiveReadLine(value) !== undefined,
    );
  const output = isRecord(item.output) ? item.output : undefined;
  const grokFile =
    output?.type === "ReadFile" && isRecord(output.FileContent) ? output.FileContent : undefined;
  if (
    grokFile &&
    typeof grokFile.absolute_path === "string" &&
    grokFile.absolute_path &&
    typeof grokFile.raw_output === "string"
  ) {
    const lines = splitFileReadLines(grokFile.raw_output);
    if (!lines) return null;
    const first = positiveReadLine(grokFile.offset) ?? start;
    if (!Number.isSafeInteger(first + lines.length - 1)) return null;
    // Grok includes the empty line after a trailing newline in total_lines.
    const returned = lines.length + Number(grokFile.raw_output.endsWith("\n"));
    const total = positiveReadLine(grokFile.total_lines);
    const partial =
      lines.length > 0 && (first > 1 || (total === undefined ? bounded : returned < total));
    return { path: grokFile.absolute_path, startLine: partial ? first : null, lines };
  }

  const file = output?.type === "text" && isRecord(output.file) ? output.file : undefined;
  if (
    file &&
    typeof file.filePath === "string" &&
    file.filePath &&
    typeof file.content === "string"
  ) {
    const startLine = positiveReadLine(file.startLine);
    const count = typeof file.numLines === "number" ? file.numLines : undefined;
    const lines = splitFileReadLines(file.content, count);
    if (!startLine || !lines || !Number.isSafeInteger(startLine + lines.length - 1)) return null;
    const total = positiveReadLine(file.totalLines);
    const partial = startLine > 1 || (total !== undefined ? lines.length < total : bounded);
    return { path: file.filePath, startLine: partial ? startLine : null, lines };
  }

  if (
    path &&
    typeof output?.content === "string" &&
    typeof output.totalLines === "number" &&
    typeof output.fileSize === "number"
  ) {
    const lines = splitFileReadLines(output.content);
    return lines ? { path, startLine: null, lines } : null;
  }

  const raw = textFromBlocks(item.output, 0, toolOutputImageBlocks(item.output));
  const envelope =
    /^<file name="([^"\r\n]+)"(?: language="[^"\r\n]+")?[ \t]*>\r?\n<content>\r?\n([\s\S]*)\r?\n<\/content>\r?\n<\/file>\r?\n?$/.exec(
      typeof output?.message === "string" ? output.message : (raw ?? ""),
    );
  if (envelope?.[1] !== undefined && envelope[2] !== undefined) {
    const lines = splitFileReadLines(envelope[2]);
    return lines ? { path: path ?? envelope[1], startLine: bounded ? start : null, lines } : null;
  }
  if (raw === null) return null;

  const header = /^Read file (.+), lines (\d+)-(\d+)\r?\n/.exec(raw);
  if (header?.[1] !== undefined) {
    const first = Number(header[2]);
    const text = splitFileReadLines(raw.slice(header[0].length), Number(header[3]) - first + 1);
    const lines = text ? numberedFileReadLines(text, COLON_READ_LINE, first) : null;
    return lines
      ? { path: header[1], startLine: first > 1 || bounded ? first : null, lines }
      : null;
  }

  const pathHeader = /^<path>([^\r\n]+)<\/path>\r?\n<content>\r?\n/.exec(raw);
  if (pathHeader?.[1] !== undefined) {
    const closed = /(?:\r?\n)?<\/content>(?:\r?\n)?$/.exec(raw);
    const body = raw.slice(pathHeader[0].length, closed?.index);
    const note = /(?:^|\r?\n)(\.\.\. \[showing [^\r\n]+\])\r?\n?$/.exec(body);
    const text = splitFileReadLines(body.slice(0, note?.index));
    const first = Number(TAB_READ_LINE.exec(text?.[0] ?? "")?.[1] ?? start);
    const lines = text ? numberedFileReadLines(text, TAB_READ_LINE, first) : null;
    return lines
      ? {
          path: path ?? pathHeader[1],
          startLine: first > 1 || !closed || note ? first : null,
          lines,
          ...(note?.[1] ? { note: note[1] } : {}),
        }
      : null;
  }
  if (!path) return null;

  const eof = /\r?\n\r?\n\(End of file - total (\d+) lines\)([\s\S]*)$/.exec(raw);
  const continuation =
    /\r?\n\r?\n(\[(?:Showing lines (\d+)-\d+ of \d+(?: \([^)\r\n]*\))?\.|\d+ more lines in file\.) Use offset=\d+ to continue\.\])\r?\n?$/.exec(
      raw,
    );
  const note = continuation?.[1] ?? eof?.[2]?.trim();
  const text = splitFileReadLines(raw.slice(0, eof?.index ?? continuation?.index));
  if (!text) return null;

  const openCodeRead =
    item.nativeItemRef?.driver === "opencode" &&
    item.toolName === "read" &&
    typeof input?.filePath === "string";
  const prefix =
    eof ||
    openCodeRead ||
    typeof input?.Path === "string" ||
    typeof input?.AbsolutePath === "string" ||
    typeof input?.absolute_path === "string"
      ? COLON_READ_LINE
      : item.toolName === "Read" && typeof input?.file_path === "string"
        ? TAB_READ_LINE
        : undefined;
  const first = Number(prefix?.exec(text[0] ?? "")?.[1] ?? continuation?.[2] ?? start);
  const numbered = prefix ? numberedFileReadLines(text, prefix, first) : null;
  const lines = numbered ?? text;
  const partial =
    first > 1 || continuation !== null || (eof ? lines.length < Number(eof[1]) : bounded);
  const startLine = partial && Number.isSafeInteger(first + lines.length - 1) ? first : null;
  return { path, startLine, lines, ...(note ? { note } : {}) };
}

/** The tool output carried by a fetched item, formatted for display. */
export function turnItemOutputText(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "command_execution":
      return item.output?.trim() ? commandOutputText(item.output) || null : null;
    case "dynamic_tool":
      return item.outputOmitted === true
        ? null
        : formatToolValue(item.output, viewedImagePreviewPath(item.viewedImagePath) !== undefined);
    case "file_search":
      return item.results?.length
        ? item.results
            .map((result) =>
              [
                `${result.fileName}${result.line === undefined ? "" : `:${result.line}`}`,
                result.preview?.trim(),
              ]
                .filter(Boolean)
                .join("\n"),
            )
            .join("\n")
        : null;
    case "web_search":
      return item.results?.length
        ? item.results
            .map((result) =>
              [
                result.title?.trim() || result.url,
                result.title ? result.url : undefined,
                result.snippet?.trim(),
              ]
                .filter(Boolean)
                .join("\n"),
            )
            .join("\n\n")
        : null;
    default:
      return null;
  }
}

/**
 * Images in a fetched item's tool output, as assets. The detail read leaves
 * the bytes out, so each loads over HTTP by its index.
 */
export function turnItemOutputImages(
  item: OrchestrationV2TurnItem,
): ReadonlyArray<Extract<AssetResource, { readonly _tag: "tool-output-image" }>> {
  if (
    item.type !== "dynamic_tool" ||
    item.outputOmitted === true ||
    viewedImagePreviewPath(item.viewedImagePath) !== undefined
  ) {
    return [];
  }
  return toolOutputImages(item.output).map((_, index) => ({
    _tag: "tool-output-image",
    threadId: item.threadId,
    itemId: item.id,
    index,
  }));
}

/**
 * Whether expanding the item shows anything. Rows without content must not
 * offer a disclosure, otherwise they open to an empty panel.
 */
export function turnItemHasDetail(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "reasoning":
      return item.text.trim().length > 0 || item.textOmitted === true;
    case "command_execution":
      return (
        toolCallLines({ command: item.input }).command !== null ||
        item.outputOmitted === true ||
        Boolean(item.output?.trim()) ||
        (item.exitCode !== undefined && item.exitCode !== 0)
      );
    case "file_change":
    case "checkpoint":
    case "fork":
    case "handoff":
      return true;
    case "file_search":
      return (item.results?.length ?? 0) > 0 || Boolean(item.pattern?.trim());
    case "web_search":
      return (item.results?.length ?? 0) > 0 || (item.patterns?.length ?? 0) > 0;
    case "dynamic_tool":
      return item.outputOmitted === true || toolCallHasLines(toolCallLines({ args: item.input }));
    case "approval_request":
      return Boolean(item.prompt?.trim());
    case "user_input_request":
      return item.questions.length > 0;
    case "notification":
      return Boolean(item.detail?.trim());
    case "system_notice":
      return item.message.trim().length > 0;
    case "error":
      return item.failure.message.trim().length > 0;
    case "proposed_plan":
      return item.markdown.trim().length > 0;
    case "todo_list":
      return item.steps.length > 0;
    case "subagent":
      return (
        item.childThreadId !== null || item.promptOmitted === true || item.resultOmitted === true
      );
    default:
      return false;
  }
}
