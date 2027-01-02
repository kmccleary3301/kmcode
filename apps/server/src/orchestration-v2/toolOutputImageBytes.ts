import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { dynamicToolSurface } from "@t3tools/shared/toolActivity";
import {
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  readComputerUseOutput,
  readToolOutputImage,
  toolOutputImageBlocks,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";
import * as Predicate from "effect/Predicate";

const IMAGE_MIME_KEYS = ["mimeType", "mime_type", "media_type", "type"] as const;
const IMAGE_BODY_KEYS = new Set(["data", "blob", "base64"]);
const MAX_DEPTH = 32;
const MIN_BODY_LENGTH = 64;
const BASE64_BODY = /^[A-Za-z0-9+/_-]+={0,2}$/;

type UnknownRecord = Record<string, unknown>;

function hasImageMime(record: UnknownRecord): boolean {
  return IMAGE_MIME_KEYS.some((key) => {
    const mime = record[key];
    return typeof mime === "string" && mime.toLowerCase().startsWith("image/");
  });
}

function isImageBody(record: UnknownRecord, key: string | undefined): boolean {
  if (record.type === "image" || key === "image") return true;
  if (!hasImageMime(record)) return false;
  return (
    record.type === undefined ||
    record.type === "base64" ||
    (typeof record.type === "string" && record.type.toLowerCase().startsWith("image/"))
  );
}

function isBase64Body(value: unknown): value is string {
  return typeof value === "string" && value.length >= MIN_BODY_LENGTH && BASE64_BODY.test(value);
}

function base64DecodedLength(encoded: string): number {
  let length = encoded.length;
  while (length > 0 && encoded.charCodeAt(length - 1) === 0x3d) {
    length -= 1;
  }
  return Math.floor((length * 3) / 4);
}

interface StripContext {
  readonly output: unknown;
  readonly computerUse: boolean;
  served: ReadonlyArray<unknown> | undefined;
}

function isServed(context: StripContext, record: UnknownRecord): boolean {
  context.served ??= toolOutputImageBlocks(context.output);
  if (!context.served.includes(record)) return false;
  const data = readToolOutputImage(record)?.data;
  return data === undefined || data.length <= MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH;
}

function strip(
  value: unknown,
  key: string | undefined,
  context: StripContext,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH || typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    let next: Array<unknown> | undefined;
    for (let index = 0; index < value.length; index += 1) {
      const entry = value[index];
      const stripped = strip(entry, undefined, context, depth + 1);
      if (stripped !== entry) {
        next ??= value.slice();
        next[index] = stripped;
      }
    }
    return next ?? value;
  }
  const record = value as UnknownRecord;
  if (record.type === "image" && isServed(context, record)) return record;
  const imageBody = isImageBody(record, key);
  let next: UnknownRecord | undefined;
  let removedBody: string | undefined;
  for (const entryKey in record) {
    if (!Object.hasOwn(record, entryKey)) continue;
    const entry = record[entryKey];
    if (
      context.computerUse &&
      (entryKey === "imageBase64" ||
        entryKey === "computerUseFrame" ||
        (imageBody && IMAGE_BODY_KEYS.has(entryKey) && typeof entry === "string"))
    ) {
      next ??= { ...record };
      delete next[entryKey];
      continue;
    }
    if (imageBody && IMAGE_BODY_KEYS.has(entryKey) && isBase64Body(entry)) {
      next ??= { ...record };
      delete next[entryKey];
      removedBody = entry;
      continue;
    }
    const stripped = strip(entry, entryKey, context, depth + 1);
    if (stripped !== entry) {
      next ??= { ...record };
      next[entryKey] = stripped;
    }
  }
  if (next !== undefined && removedBody !== undefined) {
    next.sizeBytes = base64DecodedLength(removedBody);
  }
  return next ?? record;
}

function computerUseOutput(
  item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
  canServe: boolean,
): unknown {
  const result = readComputerUseOutput(item.toolName, item.output, true);
  const { data, evidence } = result;
  const allowed = canServe && item.status === "completed" && !result.failed && !result.suppressed;
  // A batch repeats the observation in its summary. Keep the structured receipt and
  // put bytes only in the standard block, even when MCP also serialized it as text.
  if (data?.outcome !== undefined || data?.finalObservation !== undefined) {
    const { content: _content, ...metadata } = data;
    const structuredContent = {
      ...metadata,
      ...(result.suppressed ? { sensitiveSuppressed: true } : {}),
      ...(result.failed ? { isError: true } : {}),
    };
    const body = evidence?.imageBase64;
    if (
      allowed &&
      result.targetKey &&
      typeof body === "string" &&
      body.length <= MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH &&
      body.length % 4 !== 1 &&
      BASE64_BODY.test(body) &&
      base64DecodedLength(body) <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
    ) {
      const image = { type: "image", mimeType: evidence?.imageMimeType, data: body };
      if (readToolOutputImage(image)) return { structuredContent, content: [image] };
    }
    const content =
      allowed && body === undefined && evidence ? toolOutputImageBlocks(item.output) : [];
    return content.length ? { structuredContent, content } : structuredContent;
  }
  if (result.suppressed || (!allowed && toolOutputImageBlocks(item.output).length > 0)) {
    return {
      ...data,
      content: [],
      ...(result.suppressed ? { sensitiveSuppressed: true } : {}),
      ...(result.failed ? { isError: true } : {}),
    };
  }
  return item.output;
}

/** Claude's own Read keeps its picture outside the content blocks. */
function claudeReadImage(output: unknown): unknown {
  return Predicate.isObject(output) && output.type === "image" && Predicate.isObject(output.file)
    ? output.file.base64
    : undefined;
}

/** The picture a finished view returned: what the agent saw, whatever became of the file since. */
export function viewedImage(
  item: OrchestrationV2TurnItem,
): { readonly viewedPath: string; readonly bytes: Uint8Array } | undefined {
  if (
    item.type !== "dynamic_tool" ||
    item.status !== "completed" ||
    item.viewedImageAttachmentId !== undefined
  )
    return undefined;
  const viewedPath = viewedImagePreviewPath(item.viewedImagePath);
  if (viewedPath === undefined) return undefined;
  const data = toolOutputImages(item.output)[0]?.data ?? claudeReadImage(item.output);
  return isBase64Body(data) && data.length <= MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH
    ? { viewedPath, bytes: Buffer.from(data, "base64") }
    : undefined;
}

/** Image bytes are stored twice; retain only size-limited toolOutputImageBlocks that are served.
 * A viewed image has its own copy or its file, so its item serves none; context handoffs skip tools. */
export function stripUnservedToolOutputImageBytes(
  item: OrchestrationV2TurnItem,
): OrchestrationV2TurnItem {
  if (item.type !== "dynamic_tool" || item.output == null) return item;
  const computerUse = dynamicToolSurface(item.toolName, undefined) === "computer";
  const served = viewedImagePreviewPath(item.viewedImagePath) === undefined ? undefined : [];
  const value = computerUse ? computerUseOutput(item, served === undefined) : item.output;
  const output = strip(value, undefined, { output: value, served, computerUse }, 0);
  return output === item.output ? item : { ...item, output };
}
