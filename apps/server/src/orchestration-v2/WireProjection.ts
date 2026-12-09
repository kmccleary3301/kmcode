import {
  isIntermediateCheckpointBaseline,
  type OrchestrationV2DomainEvent,
  OrchestrationV2ContextHandoff,
  OrchestrationV2Checkpoint,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  compactDynamicToolOutput,
  omitToolOutputImageData,
  toolOutputImages,
  toolOutputIndicatesFailure,
} from "@t3tools/shared/toolOutput";
import { parseToolDeviceArguments, parseToolDeviceName } from "@t3tools/shared/toolDevice";

// Keep large checkpoint metadata from bloating snapshots and live event payloads.
const MAX_WIRE_CHECKPOINT_FILES = 200;
const MAX_DETAIL_STRING_BYTES = 32_768;
const MAX_DYNAMIC_VALUE_BYTES = 16_384;
const MAX_ON_DEMAND_BYTES = 256 * 1024;

function truncateDetail(
  value: string | undefined,
  maxBytes = MAX_DETAIL_STRING_BYTES,
): string | undefined {
  if (
    value === undefined ||
    (value.length <= maxBytes && Buffer.byteLength(value, "utf8") <= maxBytes)
  ) {
    return value;
  }
  // UTF-8 needs at least one byte per UTF-16 code unit. Only encode the prefix
  // that could fit, rather than allocating a buffer for the complete output.
  // Streaming without a flush drops only a split final sequence, not a literal U+FFFD.
  const prefix = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    Buffer.from(value.slice(0, maxBytes), "utf8").subarray(0, maxBytes),
    { stream: true },
  );
  return `${prefix}\n… output truncated for transport`;
}

const previewGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function cutPreviewGraphemes(text: string, limit: number): string {
  const boundaries = [0];
  for (const { index, segment } of previewGraphemes.segment(text)) {
    if (index + segment.length > limit) break;
    boundaries.push(index + segment.length);
  }
  // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
  let end = boundaries.pop() ?? 0;
  while (end > 0 && /^\p{M}/u.test(text.slice(end, end + 2))) end = boundaries.pop() ?? 0;
  return `${text.slice(0, end).trimEnd()}…`;
}

function summarizeDynamicValue(value: unknown): unknown {
  let serialized: string;
  try {
    if (typeof value === "string" && value.length > MAX_DYNAMIC_VALUE_BYTES) {
      serialized = value;
    } else {
      const json = JSON.stringify(value) ?? String(value);
      if (Buffer.byteLength(json, "utf8") <= MAX_DYNAMIC_VALUE_BYTES) {
        return value;
      }
      serialized = typeof value === "string" ? value : json;
    }
  } catch {
    serialized = "Unserializable tool output";
  }

  // Preserve the first nonblank normalized line, but stop after the preview.
  // Splitting and normalizing every line can allocate far more than the input.
  const start = /\S/u.exec(serialized)?.index;
  let firstLine = start === undefined ? "Large tool output" : "";
  let pendingSpace = false;
  for (let index = start ?? serialized.length; index < serialized.length; index += 1) {
    const character = serialized[index]!;
    if (character === "\n") break;
    if (/\s/u.test(character)) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace) firstLine += " ";
    firstLine += character;
    pendingSpace = false;
    if (firstLine.length > 160) break;
  }
  return {
    summary: firstLine.length <= 160 ? firstLine : cutPreviewGraphemes(firstLine, 159),
    truncated: true,
  };
}

type CheckpointFiles = Pick<OrchestrationV2Checkpoint, "files" | "filesTotal">;
type CheckpointTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "checkpoint" }>;

const cappedCheckpoints = new WeakMap<OrchestrationV2Checkpoint, OrchestrationV2Checkpoint>();
const cappedCheckpointItems = new WeakMap<CheckpointTurnItem, CheckpointTurnItem>();

function computeCheckpointFilesTotal(
  files: CheckpointFiles["files"],
): NonNullable<CheckpointFiles["filesTotal"]> {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { count: files.length, additions, deletions };
}

function capCheckpointFiles<T extends CheckpointFiles>(value: T): T {
  if (value.files.length <= MAX_WIRE_CHECKPOINT_FILES || value.filesTotal !== undefined) {
    return value;
  }
  return {
    ...value,
    files: value.files.slice(0, MAX_WIRE_CHECKPOINT_FILES),
    filesTotal: computeCheckpointFilesTotal(value.files),
  };
}

function omitCheckpointRecordFiles(
  checkpoint: OrchestrationV2Checkpoint,
): OrchestrationV2Checkpoint {
  if (checkpoint.files.length === 0) return checkpoint;
  return {
    ...checkpoint,
    files: [],
    filesTotal: checkpoint.filesTotal ?? computeCheckpointFilesTotal(checkpoint.files),
  };
}

function omitCheckpointTurnItemFiles(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "checkpoint" || item.files.length === 0) return item;
  return {
    ...item,
    files: [],
    filesTotal: item.filesTotal ?? computeCheckpointFilesTotal(item.files),
  };
}

export function omitProjectionCheckpointFilesForWire(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  let checkpointsChanged = false;
  const checkpoints = projection.checkpoints.map((checkpoint) => {
    const next = omitCheckpointRecordFiles(checkpoint);
    if (next !== checkpoint) checkpointsChanged = true;
    return next;
  });

  const mapped = new Map<OrchestrationV2TurnItem, OrchestrationV2TurnItem>();
  let itemsChanged = false;
  const once = (item: OrchestrationV2TurnItem) => {
    let next = mapped.get(item);
    if (next === undefined) {
      next = omitCheckpointTurnItemFiles(item);
      mapped.set(item, next);
      if (next !== item) itemsChanged = true;
    }
    return next;
  };
  const visibleTurnItems = projection.visibleTurnItems.map((row) => {
    const item = once(row.item);
    return item === row.item ? row : { ...row, item };
  });
  const turnItems = projection.turnItems.map(once);

  if (!checkpointsChanged && !itemsChanged) return projection;
  return {
    ...projection,
    ...(checkpointsChanged ? { checkpoints } : {}),
    ...(itemsChanged ? { turnItems, visibleTurnItems } : {}),
  };
}

function capCheckpoint(checkpoint: OrchestrationV2Checkpoint): OrchestrationV2Checkpoint {
  const cached = cappedCheckpoints.get(checkpoint);
  if (cached !== undefined) return cached;
  const capped = capCheckpointFiles(checkpoint);
  if (capped !== checkpoint) cappedCheckpoints.set(checkpoint, capped);
  return capped;
}

// Older servers interpret every runless checkpoint as ordinal zero. Only advertise a
// positive baseline to clients when this server honors its conversation boundary.
function projectRewindCheckpoint(checkpoint: OrchestrationV2Checkpoint): OrchestrationV2Checkpoint {
  const capped = capCheckpoint(checkpoint);
  return isIntermediateCheckpointBaseline(capped) && !capped.conversationOnly
    ? { ...capped, conversationOnly: true as const }
    : capped;
}

function capCheckpointItem(item: CheckpointTurnItem): CheckpointTurnItem {
  const cached = cappedCheckpointItems.get(item);
  if (cached !== undefined) return cached;
  const capped = capCheckpointFiles(item);
  if (capped !== item) cappedCheckpointItems.set(item, capped);
  return capped;
}

export function projectTurnItemForWire(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "checkpoint":
      return capCheckpointItem(item);
    case "handoff": {
      const { summary: _summary, ...projected } = item;
      return projected;
    }
    case "command_execution": {
      const { output, ...projected } = item;
      // Clients used this preview to recognize provider-reported failures. Keep
      // the outcome without retaining or serializing the output that proved it.
      // A successful command can print "ENOENT" or "exit code 2", so output text
      // decides only when the provider reported no exit code.
      const failed =
        item.exitCode === undefined
          ? item.outputIndicatesFailure === true ||
            (output !== undefined &&
              toolOutputIndicatesFailure(output.slice(0, MAX_DETAIL_STRING_BYTES)))
          : item.exitCode !== 0;
      return {
        ...projected,
        ...(failed ? { outputIndicatesFailure: true } : {}),
        ...(output?.trim() ? { outputOmitted: true } : {}),
      };
    }
    case "file_change": {
      // File identity and counts are enough for ordinary activity; full diffs
      // have a dedicated read path and remain intact in persistence.
      // For xd devices, newStr is serialized tool input, not a file body.
      // Bound the serialized arguments just like live dynamic-tool input.
      const { diffStr, oldStr: _old, newStr, ...projected } = item;
      if (parseToolDeviceName(item.fileName) !== undefined) {
        const deviceArguments = summarizeDynamicValue(parseToolDeviceArguments(newStr));
        return { ...projected, newStr: JSON.stringify(deviceArguments) ?? "{}" };
      }
      // A failed edit stores the provider's error where the diff would be.
      return item.status === "failed" && diffStr?.trim()
        ? { ...projected, diffStr: truncateDetail(diffStr) }
        : projected;
    }
    case "subagent":
      return {
        ...item,
        prompt: truncateDetail(item.prompt) ?? "",
        progress: truncateDetail(item.progress),
        result: item.result === null ? null : (truncateDetail(item.result) ?? null),
      };
    case "dynamic_tool": {
      const { output: rawOutput, ...projected } = item;
      const output = compactDynamicToolOutput(rawOutput);
      return {
        ...projected,
        input: summarizeDynamicValue(item.input),
        ...(item.details === undefined ? {} : { details: summarizeDynamicValue(item.details) }),
        ...(output === undefined ? {} : { output }),
        ...(hasDynamicValue(rawOutput) || hasDynamicValue(item.details)
          ? { outputOmitted: true }
          : {}),
      };
    }
    default:
      return item;
  }
}

function hasDynamicValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value !== "object" || Object.keys(value).length > 0;
}

function boundDynamicValue(value: unknown): unknown {
  if (value === undefined) return value;
  if (typeof value === "string") return truncateDetail(value, MAX_ON_DEMAND_BYTES);
  let json: string;
  try {
    // Compact, so measuring does not inflate the value; clients indent it.
    json = JSON.stringify(value) ?? String(value);
  } catch {
    return "Unserializable tool value";
  }
  return Buffer.byteLength(json, "utf8") <= MAX_ON_DEMAND_BYTES
    ? value
    : truncateDetail(json, MAX_ON_DEMAND_BYTES);
}

/**
 * A tool output for a detail read, without image bytes. When the rest is too
 * large to send whole, its truncated text still comes with the image markers,
 * in order, so clients can load each image by index.
 */
function boundToolOutput(output: unknown): unknown {
  const omitted = omitToolOutputImageData(output);
  const bounded = boundDynamicValue(omitted);
  if (typeof bounded !== "string" || typeof omitted === "string") return bounded;
  const images = toolOutputImages(omitted);
  return images.length === 0
    ? bounded
    : [
        { type: "text", text: bounded },
        ...images.map((image) => ({ type: "image", mimeType: image.mimeType })),
      ];
}

/**
 * Projects one item for an on-demand detail read: keeps the input and output
 * the timeline withholds, bounded so a huge result cannot stall the socket.
 * Image bytes are left out; clients load them as `tool-output-image` assets.
 */
export function projectTurnItemForDetail(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "command_execution":
      return {
        ...item,
        input: truncateDetail(item.input, MAX_ON_DEMAND_BYTES) ?? "",
        output: truncateDetail(item.output, MAX_ON_DEMAND_BYTES),
      };
    case "dynamic_tool":
      return {
        ...item,
        input: boundDynamicValue(item.input),
        output: boundToolOutput(item.output),
        ...(item.details === undefined ? {} : { details: boundDynamicValue(item.details) }),
      };
    case "subagent":
      return {
        ...item,
        prompt: truncateDetail(item.prompt, MAX_ON_DEMAND_BYTES) ?? "",
        progress: truncateDetail(item.progress, MAX_ON_DEMAND_BYTES),
        result:
          item.result === null ? null : (truncateDetail(item.result, MAX_ON_DEMAND_BYTES) ?? null),
      };
    case "file_change":
      // An opened edit pane draws the diff (live while the call streams).
      return {
        ...item,
        diffStr: truncateDetail(item.diffStr, MAX_ON_DEMAND_BYTES),
        oldStr: truncateDetail(item.oldStr, MAX_ON_DEMAND_BYTES),
        newStr: truncateDetail(item.newStr, MAX_ON_DEMAND_BYTES),
      };
    case "handoff":
      return projectTurnItemForWire(item);
    default:
      return item;
  }
}

export function projectContextHandoffForWire(
  handoff: OrchestrationV2ContextHandoff,
): OrchestrationV2ContextHandoff {
  const { history: _history, delivery, ...projected } = handoff;
  // Clients read the delivery status to offer a rewind the server accepts; item ids stay server-side.
  return {
    ...projected,
    summaryText: "",
    ...(delivery === undefined
      ? {}
      : {
          delivery: {
            nativeThreadId: delivery.nativeThreadId,
            status: delivery.status,
            itemIds: [],
          },
        }),
  };
}

export function projectThreadProjectionForWire(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  const projectedById = new Map<string, OrchestrationV2TurnItem>();
  const project = (item: OrchestrationV2TurnItem) => {
    const key = `${item.threadId}:${item.id}`;
    const existing = projectedById.get(key);
    if (existing !== undefined) return existing;
    const projected = projectTurnItemForWire(item);
    projectedById.set(key, projected);
    return projected;
  };
  return {
    ...projection,
    checkpoints: projection.checkpoints.map(projectRewindCheckpoint),
    contextHandoffs: projection.contextHandoffs.map(projectContextHandoffForWire),
    turnItems: projection.turnItems.map(project),
    visibleTurnItems: projection.visibleTurnItems.map((row) => ({
      ...row,
      item: project(row.item),
    })),
  };
}

export function projectDomainEventForWire(
  event: OrchestrationV2DomainEvent,
): OrchestrationV2DomainEvent {
  return event.type === "turn-item.updated"
    ? { ...event, payload: projectTurnItemForWire(event.payload) }
    : event.type === "context-handoff.updated"
      ? { ...event, payload: projectContextHandoffForWire(event.payload) }
      : event.type === "checkpoint.captured"
        ? { ...event, payload: projectRewindCheckpoint(event.payload) }
        : event;
}
