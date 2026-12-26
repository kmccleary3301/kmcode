import { isLiveSubagentTurnItem } from "@t3tools/client-runtime/state/subagentRuntime";
import { classifyToolActivity, type ToolActivityAction } from "@t3tools/shared/toolActivity";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import { workLogEntryIsToolLike, type TimelineEntry, type WorkLogEntry } from "../../session-logic";

export interface TimelineActivityDecisions {
  readonly currentForegroundEntryId: string | null;
  readonly autoExpandedEntryIds: ReadonlySet<string>;
  readonly autoExpandedExcerptEntryIds: ReadonlySet<string>;
  readonly autoExpandedSubagentItemIds: ReadonlySet<string>;
  readonly heldOpenEntryIds: ReadonlySet<string>;
  readonly liveChildEntryIds: ReadonlySet<string>;
  readonly isAutoExpanded: (entryId: string, nativeItemId?: string | null) => boolean;
  readonly isGroupAutoExpanded: (groupId: string, memberIds: ReadonlyArray<string>) => boolean;
}

/** Activity bodies that open by themselves, or retain upstream's default disclosure behavior. */
export type TimelineAutoOpen = "upstream" | "foreground" | "live-excerpts" | "none";

/** Live excerpts stay open this long after their step settles. */
export const EXCERPT_FOLD_DELAY_MS = 500;

export interface DeriveTimelineActivityDecisionsInput {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly liveSubagentEntryIds?: ReadonlySet<string> | undefined;
  readonly autoOpen?: TimelineAutoOpen | undefined;
  /** Fast replay: open finished results once instead of mounting ephemeral live panels. */
  readonly revealOnCompletion?: boolean;
  /** Excerpts that settled a moment ago: they stay open until the fold delay passes. */
  readonly settlingExcerptIds?: ReadonlySet<string> | undefined;
  /** Latest excerpts in the current turn to keep open after they settle. */
  readonly excerptsKeptOpen?: number | undefined;
  /**
   * Steps of the working turn that stay in place after the agent moved on. Folding them while
   * the next text streams pulls the page from under the reader, so only steps this far back,
   * which are off screen, fold before the turn ends.
   */
  readonly stepsKeptInPlace?: number | undefined;
}

const EXCERPT_ITEM_TYPES: Partial<Record<OrchestrationV2TurnItem["type"], true>> = {
  command_execution: true,
  file_change: true,
};

const EXCERPT_ACTIONS: Record<ToolActivityAction, boolean> = {
  command: true,
  file_change: true,
  read: false,
  search: false,
  other: false,
};

const CODE_CELL_TOOL_NAMES: Record<string, true> = {
  eval: true,
  js: true,
  javascript: true,
  python: true,
  py: true,
  notebook: true,
};

const FILE_READ_STATEMENT =
  /\b(?:read|read_text|readFile|readFileSync)\s*\(|\bopen\s*\([^)]*\)\s*\.read\s*\(|\bBun\.file\s*\([^)]*\)\s*\.(?:text|json)\s*\(/;
const OUTPUT_STATEMENT = /^(?:print|console\.log|display)\s*\(/;

function activityInputHints(input: unknown): Record<string, unknown> | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const hints: Record<string, unknown> = {};
  if ("kind" in input && typeof input.kind === "string") hints.kind = input.kind;
  if ("toolName" in input && typeof input.toolName === "string") {
    hints.toolName = input.toolName;
  }
  if (
    "item" in input &&
    input.item !== null &&
    typeof input.item === "object" &&
    !Array.isArray(input.item) &&
    "tool" in input.item &&
    typeof input.item.tool === "string"
  ) {
    hints.item = { tool: input.item.tool };
  }
  return Object.keys(hints).length === 0 ? undefined : hints;
}

function codeCellOpens(toolName: string | null | undefined, rawInput: unknown): boolean {
  if (toolName == null || CODE_CELL_TOOL_NAMES[toolName.trim().toLowerCase()] !== true)
    return false;
  const code =
    typeof rawInput === "string"
      ? rawInput
      : rawInput !== null &&
          typeof rawInput === "object" &&
          !Array.isArray(rawInput) &&
          "code" in rawInput &&
          typeof rawInput.code === "string"
        ? rawInput.code
        : rawInput !== null &&
            typeof rawInput === "object" &&
            !Array.isArray(rawInput) &&
            "input" in rawInput &&
            typeof rawInput.input === "string"
          ? rawInput.input
          : undefined;
  if (code === undefined) return false;
  const statements = code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("//"));
  const readsFile = statements.some((line) => FILE_READ_STATEMENT.test(line));
  return !(
    readsFile &&
    statements.every((line) => FILE_READ_STATEMENT.test(line) || OUTPUT_STATEMENT.test(line))
  );
}

interface WorkEntryActivityDetails {
  readonly toolName: string | null | undefined;
  readonly rawInput: unknown;
}

function workEntryActivityDetails(entry: WorkLogEntry): WorkEntryActivityDetails {
  const item = entry.projectedItem?.item;
  if (item?.type === "dynamic_tool") return { toolName: item.toolName, rawInput: item.input };
  const data = entry.toolData;
  let toolName = entry.toolTitle;
  let rawInput: unknown;
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    if ("toolName" in data && typeof data.toolName === "string") toolName = data.toolName;
    if ("input" in data) rawInput = data.input;
    else if ("rawInput" in data) rawInput = data.rawInput;
  }
  return { toolName, rawInput };
}

function isExcerptAction(input: {
  readonly itemType: string | undefined;
  readonly requestKind: string | undefined;
  readonly title: string | undefined;
  readonly toolName: string | null | undefined;
  readonly rawInput: unknown;
}): boolean {
  const action = classifyToolActivity({
    itemType: input.itemType,
    requestKind: input.requestKind,
    title: input.title,
    data: activityInputHints(input.rawInput),
  });
  if (EXCERPT_ACTIONS[action]) return true;
  if (input.toolName != null) {
    const namedAction = classifyToolActivity({ data: { toolName: input.toolName } });
    if (EXCERPT_ACTIONS[namedAction]) return true;
  }
  return codeCellOpens(input.toolName, input.rawInput);
}
function showsLiveExcerpt(entry: TimelineEntry): boolean {
  if (entry.kind === "work") {
    const work = entry.entry;
    if (work.itemType !== undefined && EXCERPT_ITEM_TYPES[work.itemType] === true) return true;
    const activity = workEntryActivityDetails(work);
    return isExcerptAction({
      itemType: work.itemType,
      requestKind: work.requestKind,
      title: work.toolTitle ?? work.label,
      toolName: activity.toolName,
      rawInput: activity.rawInput,
    });
  }
  if (entry.kind !== "event") return false;

  const item = entry.projectedItem.item;
  if (EXCERPT_ITEM_TYPES[item.type] === true) return true;
  if (item.type !== "dynamic_tool") return false;
  return isExcerptAction({
    itemType: item.type,
    requestKind: undefined,
    title: item.title ?? undefined,
    toolName: item.toolName,
    rawInput: item.input,
  });
}

function isPassiveTimelineEntry(entry: TimelineEntry): boolean {
  if (entry.kind === "work") {
    const work = entry.entry;
    if (work.itemType === "system_notice" || work.itemType === "notification") return true;
    if (
      work.sourceActivityKind === "task.progress" ||
      work.sourceActivityKind === "context-compaction" ||
      work.sourceActivityKind === "runtime.error" ||
      work.sourceActivityKind === "runtime.warning"
    ) {
      return true;
    }
    const item = work.projectedItem?.item;
    return (
      item?.type === "system_notice" || item?.type === "notification" || item?.type === "subagent"
    );
  }
  if (entry.kind === "event") {
    const type = entry.projectedItem.item.type;
    return (
      type === "run_interrupt_request" ||
      type === "run_interrupt_result" ||
      type === "system_notice" ||
      type === "notification" ||
      type === "subagent"
    );
  }
  return entry.kind === "message" && entry.message.role === "system";
}

function isForegroundCandidateActivity(entry: TimelineEntry): boolean {
  if (isPassiveTimelineEntry(entry)) return false;
  if (entry.kind === "work") {
    const work = entry.entry;
    return (
      work.itemType === "reasoning" ||
      work.tone === "thinking" ||
      workLogEntryIsToolLike(work) ||
      work.command !== undefined ||
      work.requestKind !== undefined
    );
  }
  if (entry.kind !== "event") return false;
  const type = entry.projectedItem.item.type;
  return (
    type === "dynamic_tool" ||
    type === "command_execution" ||
    type === "file_change" ||
    type === "file_search" ||
    type === "web_search" ||
    type === "reasoning"
  );
}

function isTimelineEntryLive(
  entry: TimelineEntry,
  liveSubagentEntryIds?: ReadonlySet<string>,
): boolean {
  const item =
    entry.kind === "event"
      ? entry.projectedItem.item
      : entry.kind === "work"
        ? entry.entry.projectedItem?.item
        : undefined;
  if (item?.type === "subagent") {
    return liveSubagentEntryIds?.has(entry.id) === true || isLiveSubagentTurnItem(item);
  }
  if (isPassiveTimelineEntry(entry)) return false;

  if (entry.kind === "work") {
    const work = entry.entry;
    if (item !== undefined) {
      return item.status === "running" || item.status === "pending" || item.status === "waiting";
    }
    return work.toolLifecycleStatus === "inProgress";
  }
  if (entry.kind === "event") {
    return item?.status === "running" || item?.status === "pending" || item?.status === "waiting";
  }
  return entry.kind === "message" && Boolean(entry.message.streaming);
}

function isWorkflowAdvancement(entry: TimelineEntry): boolean {
  if (isPassiveTimelineEntry(entry)) return false;
  if (entry.kind === "message") {
    if (entry.message.role === "user") return true;
    if (entry.message.role === "assistant") return (entry.message.text ?? "").trim().length > 0;
    return false;
  }
  if (entry.kind === "proposed-plan") {
    return (entry.proposedPlan.planMarkdown ?? "").trim().length > 0;
  }
  if (entry.kind === "html-render" || entry.kind === "mcp-app") return true;
  if (entry.kind === "work") {
    const work = entry.entry;
    if (work.itemType === "reasoning" || work.tone === "thinking") {
      return work.toolLifecycleStatus === "inProgress" || Boolean(work.detail?.trim());
    }
    return isForegroundCandidateActivity(entry);
  }
  if (entry.kind === "event") {
    const item = entry.projectedItem.item;
    if (item.type === "reasoning") return item.streaming || Boolean(item.text.trim());
    return isForegroundCandidateActivity(entry);
  }
  return false;
}

function extractNativeTurnItemId(entry: TimelineEntry): string | null {
  if (entry.kind === "work") {
    return entry.entry.projectedItem?.item.id ?? entry.entry.structuredPayload?.id ?? null;
  }
  if (entry.kind === "event") return entry.projectedItem.item.id;
  return null;
}

function addEntryIds(target: Set<string>, entry: TimelineEntry, nativeItemId: string | null): void {
  target.add(entry.id);
  if (entry.kind === "work") target.add(entry.entry.id);
  if (nativeItemId !== null) target.add(nativeItemId);
}

export function deriveTimelineActivityDecisions(
  input: DeriveTimelineActivityDecisionsInput,
): TimelineActivityDecisions {
  const autoOpen = input.autoOpen ?? "none";
  const excerptsKeptOpen = input.excerptsKeptOpen ?? 0;
  const autoExpandedEntryIds = new Set<string>();
  const autoExpandedExcerptEntryIds = new Set<string>();
  const autoExpandedSubagentItemIds = new Set<string>();
  const heldOpenEntryIds = new Set<string>();
  const liveChildEntryIds = new Set<string>();
  let currentForegroundEntryId: string | null = null;
  let workflowHasAdvanced = false;
  let recentExcerptCount = 0;
  let recentStepCount = 0;
  let pastCurrentTurn = false;

  for (let index = input.timelineEntries.length - 1; index >= 0; index -= 1) {
    const entry = input.timelineEntries[index];
    if (entry === undefined) continue;

    const isLive = isTimelineEntryLive(entry, input.liveSubagentEntryIds);
    const isForeground = isForegroundCandidateActivity(entry);
    const advances = isWorkflowAdvancement(entry);
    const nativeItemId = extractNativeTurnItemId(entry);
    const isSubagent =
      (entry.kind === "event" && entry.projectedItem.item.type === "subagent") ||
      (entry.kind === "work" && entry.entry.projectedItem?.item.type === "subagent");
    const isSettling =
      input.settlingExcerptIds?.has(entry.id) === true ||
      (nativeItemId !== null && input.settlingExcerptIds?.has(nativeItemId) === true);
    const isExcerpt =
      autoOpen === "live-excerpts" &&
      ((isSubagent && nativeItemId !== null) || (isForeground && showsLiveExcerpt(entry)));
    // At accelerated speeds the enter transition can outlast a whole command.
    // Disclose the result once, without pulling it out from under later rows.
    if (input.revealOnCompletion) {
      if (isExcerpt && !isLive) {
        addEntryIds(autoExpandedEntryIds, entry, nativeItemId);
        addEntryIds(heldOpenEntryIds, entry, nativeItemId);
      }
      continue;
    }
    const keptOpen = isExcerpt && !pastCurrentTurn && recentExcerptCount < excerptsKeptOpen;
    if (isExcerpt) recentExcerptCount += 1;

    if (isExcerpt && (isLive || isSettling || keptOpen)) {
      autoExpandedExcerptEntryIds.add(entry.id);
      addEntryIds(autoExpandedEntryIds, entry, nativeItemId);
      if (isSubagent && nativeItemId !== null) {
        autoExpandedSubagentItemIds.add(nativeItemId);
      }
    }

    if (isLive) addEntryIds(liveChildEntryIds, entry, nativeItemId);
    const opensAsExcerpt =
      autoOpen === "live-excerpts" &&
      isForeground &&
      (isLive || isSettling || keptOpen) &&
      showsLiveExcerpt(entry);
    const keptInPlace =
      isForeground && !pastCurrentTurn && recentStepCount < (input.stepsKeptInPlace ?? 0);
    if (isForeground) recentStepCount += 1;
    if (
      autoOpen !== "upstream" &&
      (opensAsExcerpt || keptInPlace || (isForeground && (isLive || !workflowHasAdvanced)))
    ) {
      addEntryIds(heldOpenEntryIds, entry, nativeItemId);
      if (autoOpen === "foreground" || opensAsExcerpt) {
        addEntryIds(autoExpandedEntryIds, entry, nativeItemId);
        if (currentForegroundEntryId === null) currentForegroundEntryId = entry.id;
      }
    }

    if (advances) workflowHasAdvanced = true;
    if (entry.kind === "message" && entry.message.role === "user") pastCurrentTurn = true;
  }

  const isAutoExpanded = (entryId: string, nativeItemId?: string | null): boolean =>
    autoExpandedEntryIds.has(entryId) ||
    (nativeItemId != null && autoExpandedEntryIds.has(nativeItemId));
  const isGroupAutoExpanded = (_groupId: string, memberIds: ReadonlyArray<string>): boolean =>
    memberIds.some((id) => heldOpenEntryIds.has(id) || liveChildEntryIds.has(id));

  return {
    currentForegroundEntryId,
    autoExpandedEntryIds,
    autoExpandedExcerptEntryIds,
    autoExpandedSubagentItemIds,
    heldOpenEntryIds,
    liveChildEntryIds,
    isAutoExpanded,
    isGroupAutoExpanded,
  };
}
