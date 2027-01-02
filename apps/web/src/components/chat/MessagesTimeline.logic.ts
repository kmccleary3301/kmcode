import * as DateTime from "effect/DateTime";
import { msg, plural, part } from "gt-react";
import {
  selectRetainedTurnFoldAssistantIds,
  turnItemFoldReplyEntry,
  type TurnFoldReplyEntry,
} from "@t3tools/client-runtime/turn-fold-replies";
import {
  worktreeSetupAgentStarted,
  worktreeSetupSettledTurn,
} from "@t3tools/client-runtime/worktree-setup";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import {
  isLiveSubagentTurnItem,
  createSubagentWakeMatcher,
  waitingOnSubagentsLabel,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import * as Equal from "effect/Equal";
import { shallow } from "zustand/vanilla/shallow";
import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";
import {
  IDLE_COMPACTING_LABELS,
  IDLE_COMPACTION_TITLES,
} from "@t3tools/client-runtime/user-message";
import type { HandoffTimelineRun } from "@t3tools/client-runtime/handoff";
import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";
import {
  commandDisplayText,
  commandProgramName,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  commandlessCommandLabel,
  delegatedAgentNames,
  genericCommandStatusLabel,
  liveActivityToolStatus,
  normalizeCompactToolLabel,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  workEntryMedia,
  workEntryMediaLabel,
  workEntryCoalesceCategory,
  type ToolCoalesceCategory,
  contextCompactionTokenCounts,
  workEntriesOpenedMedia,
  workEntryShownMedia,
  type ToolGroupSummaryKind,
  type OpenedMedia,
  liveThoughtLine,
  workEntryHiddenByToolCallVisibility,
  workEntryIsFoldableTrailingActivity,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  deriveRevertTurnCountByUserMessageId,
  isStreamingMessageTextUpdate,
  isStreamingTurnItemTextUpdate,
  timelineEntryIsPersistentResourceCard,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolSuccess,
  workEntryIndicatesToolNeutralStatus,
  workLogEntryIsToolLike,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import { type ChatMessage, type ProposedPlan, type TurnDiffSummary } from "../../types";
import {
  idleCompactionOf,
  isCompactionCommandMessage,
  isOrchestrationV2WorkActive,
  type MessageId,
  type OrchestrationV2IdleCompaction,
  type WorktreeSetupSnapshot,
  type OrchestrationV2ProjectedTurnItem,
  type RunAttemptId,
  type OrchestrationV2TurnItem,
  type RuntimeRequestId,
  RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/shell";
import type { TimelineActivityStatus } from "./TimelineWorkGroupRows.logic";
import type { ThreadHistoryGapSeam } from "@t3tools/client-runtime/state/threads";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import type { ApertureEmbedReference } from "@t3tools/shared/apertureEmbed";
import { htmlRenderReferencesEqual, type HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { mcpAppReferencesEqual, type McpAppReference } from "@t3tools/shared/mcpApp";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { m, type MessageResolver } from "../../i18n/messages";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import {
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@t3tools/shared/toolActivityCopy";
import { isHostPath } from "@t3tools/shared/path";
import type { ToolMediaKind } from "@t3tools/shared/toolMedia";

import {
  nativeTodoPlanTasks,
  readNativeTodoPlan,
  type NativeTodoPlan,
  type NativeTodoTask,
} from "./todoPlan";
import { workEntryPresentation } from "./toolWorkEntryCompactSummary";
export function timelineEntryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") {
    return entry.message.role === "assistant" ? (entry.message.runId ?? null) : null;
  }
  if (entry.kind === "proposed-plan") {
    return entry.proposedPlan.runId;
  }
  if (
    entry.kind === "html-render" ||
    entry.kind === "mcp-app" ||
    entry.kind === "sent-message" ||
    entry.kind === "aperture-embed"
  ) {
    return entry.runId;
  }
  return entry.kind === "work" ? (entry.entry.runId ?? null) : null;
}

function workEntryIsActiveTurnActivity(entry: WorkLogEntry): boolean {
  return (
    entry.toolLifecycleStatus === "inProgress" ||
    (entry.toolLifecycleStatus === undefined &&
      (entry.sourceActivityKind === "task.progress" || workLogEntryIsToolLike(entry)))
  );
}

// Undefined leaves the label to the row, which knows the workspace root to shorten paths with.
function singleToolCallLabel(entry: WorkLogEntry, resolve: MessageResolver): string | undefined {
  if (entry.itemType === "reasoning") {
    return entry.detail?.trim().replace(/\s+/g, " ") || resolve(msg("Thought"));
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry, "completed", resolve);
  if (toolPresentation) return toolPresentation.displayName;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool"
      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)
      : null;
  if (title) return title;
  if (entry.itemType === "web_search") return entry.toolTitle ?? resolve(msg("Web search"));
  return undefined;
}

function workEntryToolDataRecord(entry: WorkLogEntry): Record<string, unknown> | undefined {
  return entry.toolData !== null &&
    typeof entry.toolData === "object" &&
    !Array.isArray(entry.toolData)
    ? (entry.toolData as Record<string, unknown>)
    : undefined;
}

function workEntryReadRawPaths(entry: WorkLogEntry): readonly string[] {
  const fromChanged = entry.changedFiles ?? [];
  if (fromChanged.length > 0) return fromChanged;
  const structured = entry.structuredPayload;
  if (structured?.type === "dynamic_tool") {
    const structuredPaths = collectToolFilePaths({ input: structured.input });
    if (structuredPaths.length > 0) return structuredPaths;
  }
  return collectToolFilePaths(workEntryToolDataRecord(entry));
}

function workEntryReadPaths(entry: WorkLogEntry, workspaceRoot: string | undefined): string[] {
  return workEntryReadRawPaths(entry).map((filePath) =>
    formatWorkspaceRelativePath(filePath, workspaceRoot),
  );
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function workEntryDisplayLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = m,
) {
  if (entry.itemType === "system_notice") return entry.label;
  if (entry.itemType === "reasoning" || entry.tone === "thinking") {
    const thought = entry.detail?.trim().replace(/\s+/g, " ");
    return thought || entry.label;
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry, undefined, resolve);
  if (toolPresentation) return toolPresentation.displayName;
  if (entry.command?.trim()) return commandDisplayText(entry.command);
  const commandless = commandlessCommandLabel(
    entry,
    liveActivityToolStatus(entry.toolLifecycleStatus, false),
    resolve,
  );
  if (commandless) return commandless;
  const action = toolGroupAction(entry);
  const isSearch = action === "file-search" || action === "code-search" || action === "search";
  if (isSearch) {
    const searchLabel =
      entry.itemType === "file_search"
        ? entry.label
        : formatSearchToolLabel(workEntryToolDataRecord(entry), resolve);
    if (searchLabel) return searchLabel;
  }
  const mediaLabel = workEntryMediaLabel(entry, resolve);
  if (mediaLabel) return mediaLabel;
  const readPaths = action === "read" ? workEntryReadPaths(entry, workspaceRoot) : [];
  if (action === "read" && readPaths[0]) {
    return formatReadToolLabel(readPaths[0], readPaths.length - 1, resolve);
  }
  const providerRetry =
    entry.projectedItem?.item.type === "error" && entry.projectedItem.item.retry !== undefined;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool"
      ? dynamicToolTitle(item.toolName, item.input, item.title, resolve)
      : null;
  if (title) return title;
  const compactDetail = entry.detail?.trim();
  const detailIsSearchOutput = isSearch && /[\r\n]/.test(compactDetail ?? "");
  if (compactDetail && !providerRetry && action !== "read" && !detailIsSearchOutput) {
    return compactDetail;
  }
  const [firstPath] = entry.changedFiles ?? [];
  if (firstPath) {
    const path = formatWorkspaceRelativePath(firstPath, workspaceRoot);
    return entry.changedFiles!.length === 1
      ? path
      : resolve(
          msg`${plural(
            { count: entry.changedFiles!.length - 1 },
            {
              one: part`${{ path }} +${{ count: entry.changedFiles!.length - 1 }} more`,
              other: part`${{ path }} +${{ count: entry.changedFiles!.length - 1 }} more`,
            },
          )}`,
        );
  }
  if (action === "read" && !entry.viewedImagePath) {
    return resolve(msg("Read file"));
  }
  const heading = normalizeCompactToolLabel(entry.toolTitle || entry.label);
  return `${heading.charAt(0).toUpperCase()}${heading.slice(1)}`;
}

export function workEntryReadOutput(
  entry: Pick<
    WorkLogEntry,
    "changedFiles" | "detail" | "viewedImagePath" | "structuredPayload" | "toolData"
  >,
  workspaceRoot: string | undefined,
): string | null {
  const paths = [
    ...new Set(
      workEntryReadRawPaths(entry as WorkLogEntry)
        .map((path) => {
          const trimmed = path.trim().replaceAll("\\", "/");
          if (!workspaceRoot || isHostPath(trimmed)) {
            return trimmed;
          }
          const root = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
          const relative = trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
          return `${root}/${relative}`;
        })
        .filter((path) => path.length > 0),
    ),
  ];
  if (paths.length > 0) {
    return paths.join("\n");
  }
  return null;
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function liveWorkEntryLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  active: boolean,
  resolve: MessageResolver = m,
  windowsHost = false,
) {
  const status = liveActivityToolStatus(entry.toolLifecycleStatus, active);
  if (entry.itemType === "reasoning") {
    return (
      entry.detail?.trim().replace(/\s+/g, " ") ||
      (status === "inProgress" ? resolve(msg("Thinking")) : resolve(msg("Thought")))
    );
  }
  const toolPresentation = resolveWorkEntryToolPresentation(
    { ...entry, toolLifecycleStatus: status },
    undefined,
    resolve,
  );
  if (toolPresentation) return toolPresentation.displayName;
  const command = entry.command?.trim();
  if (command) {
    const program = commandProgramName(command, windowsHost);
    if (program == null) {
      return genericCommandStatusLabel(status, resolve);
    }
    return resolve(
      status === "inProgress"
        ? msg`Running ${{ program }}`
        : status === "failed"
          ? msg`Failed ${{ program }}`
          : status === "declined"
            ? msg`Declined ${{ program }}`
            : status === "stopped"
              ? msg`Stopped ${{ program }}`
              : msg`Ran ${{ program }}`,
    );
  }
  return (
    commandlessCommandLabel(entry, status, resolve) ??
    workEntryDisplayLabel(entry, workspaceRoot, resolve)
  );
}

export function workEntryIsVisibleInGroup(
  entry: WorkLogEntry,
  expandedToolGroupEntry = false,
): boolean {
  if (entry.itemType === "reasoning") {
    return Boolean(
      entry.detail?.trim() ||
      (entry.projectedItem?.item.type === "reasoning" &&
        entry.projectedItem.item.textOmitted === true),
    );
  }
  return (
    (expandedToolGroupEntry &&
      (entry.toolLifecycleStatus === "inProgress" ||
        entry.sourceActivityKind === "task.progress")) ||
    entry.toolLifecycleStatus === "stopped" ||
    !workEntryIndicatesToolNeutralStatus(entry)
  );
}
const TIMELINE_MINIMAP_ITEM_SPACING = 8;
export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_TARGET_OFFSET = 24;
// Relative to the timeline, not the viewport, so an open terminal shrinks the rail and
// endpoint previews (centered on their strip) still fit above and below it.
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "max(4rem, calc(100% - 14.75rem))";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;

export interface WorkGroupScrollAnchor {
  readonly entryId: string;
  readonly offset: number;
}

export function resolveWorkGroupScrollIndex(
  entries: ReadonlyArray<{ readonly id: string }>,
  anchor: WorkGroupScrollAnchor | undefined,
): { index: number; viewOffset: number } | undefined {
  if (!anchor) return undefined;
  const index = entries.findIndex((entry) => entry.id === anchor.entryId);
  return index < 0 ? undefined : { index, viewOffset: -anchor.offset };
}

export function shouldFollowWorkGroupAppend(
  previous: ReadonlyArray<{ readonly id: string }>,
  entries: ReadonlyArray<{ readonly id: string }>,
  distanceFromEnd: number,
): boolean {
  return (
    previous.length > 0 &&
    entries.length > previous.length &&
    distanceFromEnd <= 1 &&
    previous.every((entry, index) => entry.id === entries[index]?.id)
  );
}

interface TimelineEndState {
  readonly isAtEnd?: boolean;
  readonly isNearEnd?: boolean;
  readonly contentLength?: number;
  readonly scroll?: number;
  readonly scrollLength?: number;
}

// Streaming can briefly unset isAtEnd; re-arm near the content bottom.
const TIMELINE_FOLLOW_REARM_THRESHOLD_PX = 40;

export function resolveTimelineIsAtEnd(state: TimelineEndState | undefined): boolean | undefined {
  if (!state) {
    return undefined;
  }
  const { contentLength, scroll, scrollLength } = state;
  if (contentLength === undefined || scroll === undefined || scrollLength === undefined) {
    return state.isAtEnd;
  }
  // LegendList double-subtracts the composer inset, so its isAtEnd is only a fallback.
  return contentLength - scroll - scrollLength <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

// Strips are 2px tall; centers 4px apart or closer merge into one bar once layout
// rounds their positions.
const TIMELINE_MINIMAP_MIN_MARK_SPACING = 5;

/** Strips that fit the measured rail; past that, neighbouring items share one. */
export function resolveTimelineMinimapMarkCount(itemCount: number, railHeight: number): number {
  if (railHeight <= 0) return itemCount;
  const capacity = Math.floor(railHeight / TIMELINE_MINIMAP_MIN_MARK_SPACING) + 1;
  return Math.min(itemCount, Math.max(2, capacity));
}

/** The strip nearest the item's own position on the rail. */
export function resolveTimelineMinimapMarkIndex(
  itemIndex: number,
  itemCount: number,
  markCount: number,
): number {
  if (markCount >= itemCount) return itemIndex;
  return Math.round((itemIndex / (itemCount - 1)) * (markCount - 1));
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }

  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

/** Recheck the rendered buffer: LegendList's unbuffered range can lag during scrolling. */
export function resolveTimelineMinimapVisibleRange(state: {
  readonly startBuffered: number | null | undefined;
  readonly endBuffered: number | null | undefined;
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}) {
  let start: number | null = null;
  let end: number | null = null;
  if (state.startBuffered == null || state.endBuffered == null || state.startBuffered < 0) {
    return { start, end };
  }
  const bottom = state.scroll + state.scrollLength;
  for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
    const top = state.positionAtIndex(index);
    const height = state.sizeAtIndex(index);
    if (
      top != null &&
      Number.isFinite(top) &&
      top < bottom &&
      top + Math.max(1, height != null && Number.isFinite(height) ? height : 1) > state.scroll
    ) {
      start ??= index;
      end = index;
    }
  }
  return { start, end };
}

/** A turn spans its user message up to the next one, so a long reply keeps its strip lit. */
export function isTimelineMinimapTurnVisible(
  turnStartRowIndex: number,
  nextTurnStartRowIndex: number | undefined,
  visibleStart: number | null | undefined,
  visibleEnd: number | null | undefined,
): boolean {
  return (
    visibleStart != null &&
    visibleEnd != null &&
    turnStartRowIndex <= visibleEnd &&
    (nextTurnStartRowIndex === undefined || nextTurnStartRowIndex > visibleStart)
  );
}

export function resolveTimelineMinimapCurrentIndex(input: {
  readonly visibleStart: number | null | undefined;
  readonly visibleEnd: number | null | undefined;
  readonly rowIndices: ReadonlyArray<number>;
}): number | null {
  if (input.visibleStart == null || input.visibleEnd == null) {
    return null;
  }
  let precedingIndex: number | null = null;
  for (const [index, rowIndex] of input.rowIndices.entries()) {
    if (rowIndex >= input.visibleStart) {
      // Prefer the first visible user message, otherwise the turn being read.
      return rowIndex <= input.visibleEnd ? index : precedingIndex;
    }
    precedingIndex = index;
  }
  return precedingIndex;
}

export function resolveTimelineMinimapHasPersistentGutter(sideGutter: number): boolean {
  return sideGutter >= TIMELINE_MINIMAP_PERSISTENT_GUTTER;
}

const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 32;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;
const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;

export function resolveTimelineMinimapHitStrip(measuredSideGutter: number) {
  const sideGutter = Number.isFinite(measuredSideGutter)
    ? Math.max(0, Math.floor(measuredSideGutter))
    : 0;
  if (sideGutter < TIMELINE_MINIMAP_HIT_STRIP_LEFT + TIMELINE_MINIMAP_NAVIGATION_REACH) {
    // Keep a hover target in the gutter, to the left of the sidebar restore handle.
    return { left: 0, width: Math.min(8, sideGutter) };
  }
  return {
    left: TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    width: Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      sideGutter - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  };
}

export function resolveTimelineMinimapNavigationInteractive(collapsedWidth: number): boolean {
  return collapsedWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

function computeElapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (!Number.isFinite(aMs)) return b;
  if (!Number.isFinite(bMs)) return a;
  return bMs > aMs ? b : a;
}

export type TimelineLatestRun = Pick<
  ThreadRunSummary,
  "runId" | "status" | "startedAt" | "completedAt" | "turnEnded"
>;
export interface TurnRecapFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface TurnRecap {
  readonly runId: RunId;
  readonly todos: ReadonlyArray<NativeTodoTask>;
  readonly files: ReadonlyArray<TurnRecapFile>;
  readonly checkpoint: boolean;
}

type NativeNoticeItem = Extract<OrchestrationV2TurnItem, { type: "system_notice" }>;
type NativeNoticeRepeat = {
  readonly count: number;
  readonly firstUpdatedAt: NativeNoticeItem["updatedAt"];
  readonly lastUpdatedAt: NativeNoticeItem["updatedAt"];
};
const INLINE_AGENT_LIMIT = 3;

type TurnAgents = {
  readonly running: number;
};

type AgentDisclosure = {
  readonly groupId: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly preview: ReadonlyArray<SubagentTurnItem> | null;
};

export const LIVE_ACTIVITY_ROW_ID = "live-activity-row";

export type MessagesTimelineRow = MessagesTimelineRowContent & {
  readonly continuesWorkLog?: boolean;
  readonly historyEndOrdinal?: number | undefined;
};

export function timelineRowHistoryEndOrdinal(row: MessagesTimelineRow): number | undefined {
  switch (row.kind) {
    case "message":
      return row.projectedItem?.item.ordinal;
    case "event":
      return row.subagents?.at(-1)?.item.ordinal ?? row.projectedItem.item.ordinal;
    case "work":
    case "work-live":
      return row.groupedEntries.findLast((entry) => entry.projectedItem)?.projectedItem?.item
        .ordinal;
    default:
      return row.historyEndOrdinal;
  }
}

function timelineEntryHistoryOrdinal(entry: TimelineEntry | undefined): number | undefined {
  if (entry?.kind === "work") return entry.entry.projectedItem?.item.ordinal;
  if (entry?.kind === "message" || entry?.kind === "event") {
    return entry.projectedItem?.item.ordinal;
  }
  return entry?.historyOrdinal;
}

type MessagesTimelineRowContent =
  | {
      kind: "worktree-setup";
      id: string;
      createdAt: string | null;
      snapshot: WorktreeSetupSnapshot;
      embedded: boolean;
    }
  | {
      kind: "work";
      id: string;
      createdAt: string;
      groupedEntries: WorkLogEntry[];
      isExpandedToolGroup: boolean;
      /** Set while this step is one line of an open live group, whose summary will replace it. */
      liveGroupId?: string;
      displayLabel?: string;
      nativeNoticeRepeat?: NativeNoticeRepeat;
    }
  | {
      kind: "work-live";
      id: string;
      createdAt: string;
      entry: WorkLogEntry;
      groupedEntries: WorkLogEntry[];
      groupId: string;
      expanded: boolean;
      active: boolean;
      thought?: WorkLogEntry;
    }
  | {
      kind: "working";
      agents?: TurnAgents & { groupId: string; expanded: boolean };
      status?: TimelineActivityStatus;
      workCompletedAt?: string | null;
      /** Its run waits for an agent that is still starting. */
      unstarted?: true;
      id: string;
      createdAt: string | null;
      /** A running compaction owns the working row, so its divider appears only once it ends. */
      compacting?: true;
    }
  | {
      kind: "thinking";
      /** The room kept for the response while its message is on the way. */
      reserved?: number;
      deliveryStartedAt?: number;
      /** The server has the message; its agent has not said that it does. */
      deliverySaved?: true;
      id: string;
      createdAt: string | null;
      /** Replaces "Thinking" while the run has done nothing since launching children that still run. */
      label?: string;
      groupId?: string;
      expanded?: boolean;
      /** Follows a step or a reply, which the next one may replace at once: it waits a moment. */
      waits?: true;
    }
  | {
      kind: "work-toggle";
      id: string;
      createdAt: string;
      runId?: RunId | null;
      groupId: string;
      hiddenCount: number;
      expanded: boolean;
      summary: string;
      summaryKind: ToolGroupSummaryKind;
      intent?: string;
      toolSurface?: WorkLogEntry["toolSurface"];
      toolIcon?: WorkLogEntry["toolIcon"];
      /** The group's tool source, so a client can show an icon the provider didn't send. */
      toolSourceKey?: string;
      failedCount: number;
    }
  | {
      /**
       * Images, videos and audio the agent opened. Untitled, they belong to the tool group above
       * and stay visible while it is collapsed. Titled, they stand for the steps that opened them
       * and are all of one kind.
       */
      kind: "opened-media";
      id: string;
      createdAt: string;
      runId: RunId | null;
      media: ReadonlyArray<OpenedMedia>;
      titled: boolean;
    }
  | {
      kind: "turn-fold";
      agents?: TurnAgents | undefined;
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      label: string;
      expanded: boolean;
    }
  | {
      kind: "background-runs-fold";
      id: string;
      createdAt: string;
      groupId: string;
      count: number;
      previews: ReadonlyArray<{ runId: RunId; text: string }>;
      expanded: boolean;
    }
  | {
      kind: "attempt-fold";
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      attemptId: RunAttemptId;
      label: string;
      expanded: boolean;
    }
  | {
      kind: "context-compaction";
      id: string;
      createdAt: string;
      label: string;
      tokenCounts: ReturnType<typeof contextCompactionTokenCounts>;
      active: boolean;
      /** Replaces "Context compacted" when T3 Code compacted without being asked. */
      title?: string;
      /** The compaction finished, so `title` names it. */
      compacted?: true;
      failed?: true;
      /** The provider's reason, when a failed compaction gave one. */
      failure?: string;
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: ChatMessage;
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      showAssistantMeta: boolean;
      /** The footer moved to an assistant-meta row below this run's trailing rows. */
      assistantMetaBelow?: boolean;
      suppressEmptyResponse?: boolean;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
      revertTurnCount?: number | undefined;
      /** Another of your messages follows directly, so the two sit closer together. */
      groupedWithNext?: boolean;
      /** Another of your messages sits directly above, so the joined corners tighten. */
      groupedWithPrevious?: boolean;
      /** Set when the message above is a steer too, so the label shows once. */
      continuesSteer?: boolean;
      plan?: OrchestrationV2ProjectedTurnItem;
      planRunLive?: boolean;
      turnRecap?: TurnRecap;
    }
  | {
      kind: "assistant-meta";
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      id: string;
      createdAt: string;
      message: ChatMessage;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
    }
  | {
      kind: "event";
      id: string;
      createdAt: string;
      projectedItem: OrchestrationV2ProjectedTurnItem;
      subagents?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
      /** The agents as their delegation lists them, also those not here yet. */
      agentNames?: ReadonlyArray<string> | undefined;
      agentDisclosure?: AgentDisclosure | undefined;
      resourceSummary?: boolean;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      kind: "html-render";
      id: string;
      createdAt: string;
      htmlRender: HtmlRenderReference;
    }
  | {
      kind: "sent-message";
      id: string;
      createdAt: string;
      text: string;
    }
  | {
      kind: "mcp-app";
      id: string;
      createdAt: string;
      sourceThreadId: ThreadId;
      itemId: TurnItemId;
      revision: string;
      mcpApp: McpAppReference;
    }
  | {
      kind: "aperture-embed";
      id: string;
      createdAt: string;
      sourceThreadId: ThreadId;
      apertureEmbed: ApertureEmbedReference;
    };

export interface StableMessagesTimelineRowsState {
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

function workGroupId(timelineEntryId: string): string {
  return `work-group:${timelineEntryId}`;
}

/** "live" is open on its own while its steps are current; "open" and "closed" are otherwise. */
function workGroupState(
  groupId: string,
  entries: ReadonlyArray<WorkLogEntry>,
  input: {
    readonly expandedWorkGroupIds?: ReadonlySet<string>;
    readonly collapsedWorkGroupIds?: ReadonlySet<string>;
    readonly heldOpenEntryIds?: ReadonlySet<string>;
    readonly liveChildEntryIds?: ReadonlySet<string>;
  },
): "open" | "live" | "closed" {
  if (input.expandedWorkGroupIds?.has(groupId) === true) return "open";
  if (input.collapsedWorkGroupIds?.has(groupId) === true) return "closed";
  return entries.some(
    (entry) =>
      input.heldOpenEntryIds?.has(entry.id) === true ||
      input.liveChildEntryIds?.has(entry.id) === true,
  )
    ? "live"
    : "closed";
}

function expandedWorkGroupRow(
  groupId: string,
  createdAt: string,
  groupedEntries: WorkLogEntry[],
): Extract<MessagesTimelineRow, { kind: "work" }> {
  return {
    kind: "work",
    id: `${groupId}:details`,
    createdAt,
    groupedEntries,
    isExpandedToolGroup: true,
  };
}

/** A finished step's own label; undefined leaves it to the row. */
function finishedStepLabel(
  entry: WorkLogEntry,
  resolve: MessageResolver,
  locale: string | undefined,
): string | undefined {
  return toolGroupAction(entry) === "edit"
    ? summarizeToolGroup([entry], resolve, locale).summary
    : singleToolCallLabel(entry, resolve);
}

interface KeptThought {
  readonly id: string;
  /** Nothing follows it, so the agent is still on it. */
  readonly last: boolean;
}

type LiveStepRow = Extract<MessagesTimelineRow, { kind: "work" | "work-live" | "opened-media" }>;

/**
 * An open live group is its steps: each keeps one row and one place from start to finish, and a
 * new one only ever lands below. The latest thinking shows its text under a heading. Images,
 * videos or audio opened one after another share a gallery that grows in place.
 */
function liveStepRows(
  groupId: string,
  steps: ReadonlyArray<Extract<TimelineEntry, { kind: "work" }>>,
  input: Parameters<typeof workGroupState>[2] & { readonly locale?: string | undefined },
  keptThought: KeptThought | undefined,
  resolve: MessageResolver,
): LiveStepRow[] {
  const galleries = new Map(
    mediaRuns(steps.map((step) => step.entry)).map((run) => [run[0]!, run] as const),
  );
  return steps.flatMap(({ id, createdAt, entry }): LiveStepRow | LiveStepRow[] => {
    if (workEntryShownMedia(entry)) return openedMediaRows(galleries.get(entry) ?? [], true);
    const thoughtGroupId = workGroupId(id);
    const groupedEntries = [entry];
    const arriving = entry.toolLifecycleStatus === "inProgress";
    const kept = keptThought?.id === id;
    const state =
      entry.itemType === "reasoning"
        ? workGroupState(thoughtGroupId, groupedEntries, input)
        : "closed";
    const expanded = state === "open" || (state === "live" && (arriving || kept));
    if (entry.itemType !== "reasoning" || !(arriving || kept || expanded)) {
      const displayLabel = workEntryIsActiveTurnActivity(entry)
        ? undefined
        : finishedStepLabel(entry, resolve, input.locale);
      return {
        kind: "work",
        id,
        createdAt,
        groupedEntries,
        isExpandedToolGroup: false,
        liveGroupId: groupId,
        ...(displayLabel === undefined ? {} : { displayLabel }),
      };
    }
    const active = arriving || (kept && keptThought.last);
    const heading = {
      kind: "work-live",
      id: `work-live:${id}`,
      createdAt,
      entry,
      groupedEntries,
      groupId: thoughtGroupId,
      expanded,
      active,
      ...(active || expanded ? { thought: entry } : {}),
    } as const;
    return expanded
      ? [heading, expandedWorkGroupRow(thoughtGroupId, createdAt, groupedEntries)]
      : heading;
  });
}

/** Consecutive steps that opened media of one kind. */
function mediaRuns(entries: ReadonlyArray<WorkLogEntry>): WorkLogEntry[][] {
  const runs: WorkLogEntry[][] = [];
  let last: ToolMediaKind | null = null;
  for (const entry of entries) {
    const kind = workEntryShownMedia(entry);
    if (kind !== null && kind === last) runs.at(-1)!.push(entry);
    else if (kind !== null) runs.push([entry]);
    last = kind;
  }
  return runs;
}

/**
 * The gallery takes the id of the first step it stands for, so it is one row from that step's
 * start, through every file that joins it, to the strip its group leaves when it folds.
 */
function openedMediaRows(
  entries: ReadonlyArray<WorkLogEntry>,
  titled = false,
): Array<Extract<MessagesTimelineRow, { kind: "opened-media" }>> {
  const media = workEntriesOpenedMedia(entries);
  const first = entries.find(workEntryShownMedia) ?? entries[0];
  return media.length === 0 || first === undefined
    ? []
    : [
        {
          kind: "opened-media",
          id: workEntryShownMedia(first) ? first.id : `${first.id}:opened-media`,
          createdAt: first.createdAt,
          historyEndOrdinal: entries.at(-1)?.projectedItem?.item.ordinal,
          runId: first.runId ?? null,
          media,
          titled,
        },
      ];
}

export function resolveAssistantMessageCopyState({
  text,
  showCopyButton,
  streaming,
}: {
  text: string | null;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const hasText = text !== null && text.trim().length > 0;
  const visible = showCopyButton && hasText && !streaming;
  return {
    text: hasText ? (visible ? renderCodexDirectivesForCopy(text) : text) : null,
    visible,
  };
}

function deriveTerminalAssistantMessageIds(timelineEntries: ReadonlyArray<TimelineEntry>) {
  const lastAssistantMessageIdByResponseKey = new Map<string, string>();
  let nullTurnResponseIndex = 0;

  for (const timelineEntry of timelineEntries) {
    if (timelineEntry.kind !== "message") {
      continue;
    }
    const { message } = timelineEntry;
    if (message.role === "user") {
      nullTurnResponseIndex += 1;
      continue;
    }
    if (
      message.role !== "assistant" ||
      (timelineEntry.projectedItem?.item.type === "assistant_message" &&
        timelineEntry.projectedItem.item.delivery === "async")
    ) {
      continue;
    }

    const responseKey = message.runId
      ? `turn:${message.runId}`
      : `unkeyed:${nullTurnResponseIndex}`;
    lastAssistantMessageIdByResponseKey.set(responseKey, message.id);
  }

  return new Set(lastAssistantMessageIdByResponseKey.values());
}

interface TurnFold {
  runId: RunId;
  anchorEntryId: string;
  createdAt: string;
  hiddenEntryIds: ReadonlySet<string>;
  /** Every entry in the segment, including the cards a fold never hides. */
  entryIds: ReadonlySet<string>;
  label: string;
  /** An earlier, fuller reply that stays visible beside the terminal tail. */
  keptReplyMessageId?: string;
}

interface SupersededAttemptFold {
  readonly deferredWorkItemIds: ReadonlyArray<string>;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly anchorEntryId: string;
  readonly createdAt: string;
  readonly hiddenEntryIds: ReadonlySet<string>;
}

// Old OMP persisted setWidget notices are runtime side effects, not user-facing prompts.
function isLegacyOmpSetWidgetNotice(entry: TimelineEntry): boolean {
  if (entry.kind !== "work" || entry.entry.itemType !== "system_notice") return false;
  const fallback = entry.entry.nativeTerminalFallback;
  return fallback?.runtime === "omp" && fallback.feature === "setWidget";
}

function isLegacyOmpAnswerBeforeSetWidgetNotice(
  entry: TimelineEntry,
  following: TimelineEntry | undefined,
): boolean {
  if (
    entry.kind !== "message" ||
    entry.message.role !== "assistant" ||
    entry.message.runId === null ||
    entry.message.streaming
  ) {
    return false;
  }
  const item = entry.projectedItem?.item;
  return (
    item?.type === "assistant_message" &&
    item.phase == null &&
    item.delivery !== "async" &&
    item.status === "completed" &&
    following?.kind === "work" &&
    isLegacyOmpSetWidgetNotice(following) &&
    following.entry.runId === entry.message.runId
  );
}

// Explicit final phases and the adjacent legacy OMP setWidget marker identify replies
// without interpreting their text.
function retainedAssistantReplyEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const replyEntryIds = new Set<string>();
  const lastOutputByAttemptId = new Map<RunAttemptId, TimelineEntry>();
  for (const [index, entry] of timelineEntries.entries()) {
    if (
      entry.kind === "message" &&
      ((entry.projectedItem?.item.type === "assistant_message" &&
        entry.projectedItem.item.phase === "final_answer") ||
        isLegacyOmpAnswerBeforeSetWidgetNotice(entry, timelineEntries[index + 1]))
    )
      replyEntryIds.add(entry.id);

    if (
      entry.attempt?.status !== "superseded" ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "work" &&
        (entry.entry.itemType === "system_notice" || entry.entry.itemType === "notification")) ||
      (entry.kind !== "message" && entry.kind !== "work")
    ) {
      continue;
    }
    const previous = lastOutputByAttemptId.get(entry.attempt.id);
    const deferredEnd =
      previous?.kind === "work"
        ? previous.entry.projectedItem?.item.deferredWork?.lastOrdinal
        : undefined;
    const ordinal =
      entry.kind === "work"
        ? entry.entry.projectedItem?.item.ordinal
        : entry.kind === "message"
          ? entry.projectedItem?.item.ordinal
          : undefined;
    if (deferredEnd !== undefined && ordinal !== undefined && deferredEnd > ordinal) continue;
    lastOutputByAttemptId.set(entry.attempt.id, entry);
  }
  for (const entry of lastOutputByAttemptId.values()) {
    const item = entry.kind === "message" ? entry.projectedItem?.item : undefined;
    const supersededAt = entry.attempt?.completedAt ?? null;
    if (
      entry.kind === "message" &&
      !entry.message.streaming &&
      item?.type === "assistant_message" &&
      item.phase === undefined &&
      item.status === "completed" &&
      item.completedAt !== null &&
      supersededAt !== null &&
      DateTime.isLessThan(item.completedAt, supersededAt)
    ) {
      replyEntryIds.add(entry.id);
    }
  }
  return replyEntryIds;
}

function deriveSupersededAttemptFolds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  unfoldedRunIds: ReadonlySet<RunId>,
  liveSubagentEntryIds: ReadonlySet<string>,
  retainedReplyEntryIds: ReadonlySet<string>,
): ReadonlyMap<string, SupersededAttemptFold> {
  const retainedAttemptIds = new Set(
    timelineEntries.flatMap((entry) =>
      entry.attempt !== undefined && retainedReplyEntryIds.has(entry.id) ? [entry.attempt.id] : [],
    ),
  );
  const entriesByAttemptId = new Map<RunAttemptId, TimelineEntry[]>();
  for (const entry of timelineEntries) {
    if (
      entry.attempt?.status !== "superseded" ||
      retainedAttemptIds.has(entry.attempt.id) ||
      unfoldedRunIds.has(entry.attempt.runId) ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "event" && entry.projectedItem.item.type === "handoff") ||
      entry.kind === "html-render" ||
      entry.kind === "mcp-app" ||
      entry.kind === "sent-message" ||
      entry.kind === "aperture-embed" ||
      timelineEntryIsPersistentResourceCard(entry) ||
      liveSubagentEntryIds.has(entry.id) ||
      (entry.kind === "work" && entry.entry.itemType === "system_notice")
    ) {
      continue;
    }
    const entries = entriesByAttemptId.get(entry.attempt.id) ?? [];
    entries.push(entry);
    entriesByAttemptId.set(entry.attempt.id, entries);
  }

  const foldsByAnchorEntryId = new Map<string, SupersededAttemptFold>();
  for (const entries of entriesByAttemptId.values()) {
    const firstEntry = entries[0];
    const attempt = firstEntry?.attempt;
    if (firstEntry === undefined || attempt === undefined) continue;
    foldsByAnchorEntryId.set(firstEntry.id, {
      deferredWorkItemIds: entries.flatMap((entry) =>
        entry.kind === "work" && entry.entry.projectedItem?.item.deferredWork
          ? [String(entry.entry.projectedItem.sourceItemId)]
          : [],
      ),
      runId: attempt.runId,
      attemptId: attempt.id,
      anchorEntryId: firstEntry.id,
      createdAt: firstEntry.createdAt,
      hiddenEntryIds: new Set(entries.map((entry) => entry.id)),
    });
  }
  return foldsByAnchorEntryId;
}

// After send, the previous turn stays active until the server creates its replacement.
function deriveUnsettledRunId(
  latestRun: TimelineLatestRun | null,
  runningRunId: RunId | null = null,
): RunId | null {
  if (runningRunId !== null) return runningRunId;
  if (!latestRun) {
    return null;
  }
  const isSettled =
    latestRun.completedAt !== null &&
    latestRun.status !== "running" &&
    latestRun.status !== "starting" &&
    latestRun.status !== "waiting";
  return isSettled ? null : latestRun.runId;
}

// Keep small live batches visible when their launching turn settles.
function liveSubagentCardEntryIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const visible = new Set<string>();
  let batch: Array<Extract<TimelineEntry, { kind: "event" }>> = [];
  const flush = () => {
    if (batch.length === 0) return;
    if (
      batch.length <= INLINE_AGENT_LIMIT &&
      batch.some((entry) => isLiveSubagentTurnItem(entry.projectedItem.item))
    ) {
      for (const entry of batch) visible.add(entry.id);
    }
    batch = [];
  };
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") {
      flush();
      continue;
    }
    const item = entry.projectedItem.item;
    const previous = batch.at(-1)?.projectedItem.item;
    if (
      previous !== undefined &&
      (previous.runId !== item.runId || previous.providerTurnId !== item.providerTurnId)
    ) {
      flush();
    }
    batch.push(entry);
  }
  flush();
  return visible;
}

function timelineEntryFoldRunId(entry: TimelineEntry, runlessKey: RunId | null): RunId | null {
  if (entry.kind === "work" && entry.entry.itemType === "system_notice") return null;
  if (entry.kind === "message" && entry.message.role === "assistant") {
    return entry.message.runId ?? runlessKey;
  }
  if (entry.kind === "work") {
    return entry.entry.runId ?? runlessKey;
  }
  if (
    entry.kind === "event" &&
    (timelineEntryIsPersistentResourceCard(entry) || entry.projectedItem.item.type === "subagent")
  ) {
    return entry.projectedItem.item.runId ?? runlessKey;
  }
  return null;
}

function timelineEntryIsSteer(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    (entry.message.inputIntent === "steer" ||
      entry.message.inputIntent === "promoted_queued_to_steer")
  );
}

export function timelineEntryStartsResponse(entry: TimelineEntry): boolean {
  return (
    (entry.kind === "message" && entry.message.role === "user" && !timelineEntryIsSteer(entry)) ||
    (entry.kind === "work" && entry.entry.itemType === "notification")
  );
}

function timelineEntryEnd(entry: TimelineEntry): string {
  if (entry.kind === "message") return entry.message.updatedAt;
  // Work cut short by Stop or a restart ends when it stopped, not when it started.
  const item = entry.kind === "work" ? entry.entry.projectedItem?.item : undefined;
  if (!item?.completedAt || (item.status !== "interrupted" && item.status !== "cancelled")) {
    return entry.createdAt;
  }
  return maxIsoTimestamp(entry.createdAt, DateTime.formatIso(item.completedAt)) ?? entry.createdAt;
}

function timelineEntryIsCompaction(entry: TimelineEntry): boolean {
  return entry.kind === "work" && entry.entry.sourceActivityKind === "context-compaction";
}

function timelineEntryIsTodoUpdate(entry: TimelineEntry): boolean {
  if (entry.kind === "work" && entry.entry.itemType === "todo_list") return true;
  const projectedItem =
    entry.kind === "event"
      ? entry.projectedItem
      : entry.kind === "work"
        ? entry.entry.projectedItem
        : undefined;
  const item = projectedItem?.item;
  return item?.type === "todo_list" || (item?.type === "dynamic_tool" && item.toolName === "todo");
}
function timelineEntryPlan(entry: TimelineEntry): OrchestrationV2ProjectedTurnItem | undefined {
  const projected =
    entry.kind === "event"
      ? entry.projectedItem
      : entry.kind === "work"
        ? entry.entry.projectedItem
        : undefined;
  const item = projected?.item;
  return item?.type === "todo_list" || (item?.type === "dynamic_tool" && item.toolName === "todo")
    ? projected
    : undefined;
}

const todoUpdateInFlight = ({ item }: OrchestrationV2ProjectedTurnItem) =>
  item.status === "pending" || item.status === "running";

function responseBoundaryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") return entry.message.runId ?? null;
  if (entry.kind === "work") return entry.entry.runId ?? null;
  return null;
}

// Group promptless restarts under the initiating prompt until settled.
function lastResponseBoundaryIndex(timelineEntries: ReadonlyArray<TimelineEntry>): number {
  return timelineEntries.findLastIndex(timelineEntryStartsResponse);
}

function deriveActiveVisualResponseRunIds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  unsettledRunId: RunId | null;
  isWorking: boolean;
}): ReadonlySet<RunId> {
  const runIds = new Set<RunId>();
  if (input.unsettledRunId === null) {
    return runIds;
  }

  runIds.add(input.unsettledRunId);
  if (!input.isWorking) {
    return runIds;
  }

  const latestResponseBoundaryIndex = lastResponseBoundaryIndex(input.timelineEntries);
  for (
    let index = latestResponseBoundaryIndex + 1;
    index < input.timelineEntries.length;
    index += 1
  ) {
    const runId = timelineEntryRunId(input.timelineEntries[index]!);
    if (runId !== null) {
      runIds.add(runId);
    }
  }
  return runIds;
}

function timelineEntryFailedItem(entry: TimelineEntry) {
  const item =
    entry.kind === "event"
      ? entry.projectedItem.item
      : entry.kind === "work"
        ? entry.entry.projectedItem?.item
        : null;
  return item?.type === "error" && item.status === "failed" && item.parentItemId === null
    ? item
    : null;
}

function failedTimelineRunIds(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: TimelineLatestRun | null,
) {
  const failed = new Set<RunId>();
  if (latestRun?.status === "failed") failed.add(latestRun.runId);
  for (const entry of entries) {
    const runId = timelineEntryFailedItem(entry)?.runId;
    if (runId) failed.add(runId);
  }
  return failed;
}

function isBlankSettledReply(message: ChatMessage): boolean {
  return (
    message.role === "assistant" &&
    !message.streaming &&
    (message.attachments?.length ?? 0) === 0 &&
    !/\S/.test(message.text)
  );
}

/** A settled empty reply says nothing once its run has a real one. */
function withoutSupersededBlankReplies(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  const isBlank = (entry: TimelineEntry) =>
    entry.kind === "message" && isBlankSettledReply(entry.message);
  if (!timelineEntries.some(isBlank)) return timelineEntries;
  const answeredRunIds = new Set<RunId>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      entry.message.runId != null &&
      !isBlank(entry)
    ) {
      answeredRunIds.add(entry.message.runId);
    }
  }
  const kept = timelineEntries.filter(
    (entry) =>
      entry.kind !== "message" ||
      entry.message.runId == null ||
      !answeredRunIds.has(entry.message.runId) ||
      !isBlank(entry),
  );
  return kept.length === timelineEntries.length ? timelineEntries : kept;
}

function timelineEntryToTurnFoldReplyEntry(entry: TimelineEntry): TurnFoldReplyEntry | null {
  if (entry.kind === "message" && entry.message.role === "assistant") {
    if (isBlankSettledReply(entry.message)) return null;
    const assistantItem =
      entry.projectedItem?.item.type === "assistant_message" ? entry.projectedItem.item : undefined;
    return {
      kind: "assistant",
      id: entry.id,
      text: entry.message.text,
      phase: assistantItem?.phase,
      delivery: assistantItem?.delivery,
    };
  }
  if (entry.kind === "work") {
    if (entry.entry.questionAnswer !== undefined) return { kind: "question-answer" };
    if (entry.entry.itemType === "reasoning") return { kind: "reasoning" };
    return turnItemFoldReplyEntry(entry.entry.projectedItem?.item);
  }
  return turnItemFoldReplyEntry(entry.kind === "event" ? entry.projectedItem.item : undefined);
}

interface TurnGroup {
  entries: Array<TimelineEntry>;
  /** An imported V1 turn, keyed by its prompt instead of a run. */
  runless: boolean;
  // Entry timestamps omit startup and can collapse steered turns to an instant.
  startBoundary: string | null;
  anchorEntryId: string;
  /**
   * Each steer after the turn has produced output starts a new segment at
   * this index into `entries`, so the steer sits between the work it split.
   */
  steerSegments: Array<{ startIndex: number; steer: TimelineEntry }>;
}

/**
 * Groups each turn's output under the run it folds with. `foldRunId` picks the
 * entries that take part. Also returns the last prompt's runless key.
 */
function groupTimelineEntriesByTurn(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  foldRunId: (
    entry: TimelineEntry,
    runlessKey: RunId | null,
    responseKey: RunId | null,
  ) => RunId | null = timelineEntryFoldRunId,
  separateWakeRunIds: ReadonlySet<RunId> = new Set(),
) {
  const promptIndexByRunId = new Map<RunId, number>();
  for (const [index, entry] of timelineEntries.entries()) {
    if (!timelineEntryStartsResponse(entry)) continue;
    const runId = responseBoundaryRunId(entry);
    if (runId !== null && !promptIndexByRunId.has(runId)) promptIndexByRunId.set(runId, index);
  }
  const groupsByRunId = new Map<RunId, TurnGroup>();
  // Key runless responses per prompt to prevent V2 runs unfolding imported turns.
  let runlessKey: RunId | null = null;
  let responseKey: RunId | null = null;
  let pendingBoundary: { createdAt: string; anchorEntryId: string } | null = null;
  const wakeTargetByRunId = new Map<RunId, RunId>();
  const completedWakeIds = new Set<string>();
  const wakes = createSubagentWakeMatcher();
  let previousKey: RunId | null = null;
  for (const [index, entry] of timelineEntries.entries()) {
    const wake =
      entry.kind === "work" && entry.entry.itemType === "notification" ? entry.entry : null;
    if (
      previousKey !== null &&
      wake?.runId != null &&
      wake.runId !== previousKey &&
      !separateWakeRunIds.has(wake.runId) &&
      wakes.matches(wake.projectedItem?.item, previousKey)
    ) {
      wakeTargetByRunId.set(wake.runId, previousKey);
      // The launching turn already shows the result for every matched task.
      const item = wake.projectedItem?.item;
      if (
        item?.type === "notification" &&
        item.outcome === "completed" &&
        item.source.kind === "delegated_task"
      ) {
        completedWakeIds.add(entry.id);
      }
    } else if (timelineEntryStartsResponse(entry)) {
      const nextEntry = timelineEntries[index + 1];
      pendingBoundary = nextEntry
        ? { createdAt: entry.createdAt, anchorEntryId: nextEntry.id }
        : null;
      const boundaryRunId = responseBoundaryRunId(entry);
      runlessKey = boundaryRunId == null ? RunId.make(`runless:${entry.id}`) : null;
      responseKey = boundaryRunId ?? runlessKey;
      previousKey = responseKey;
      continue;
    }
    if (entry.kind === "message" && timelineEntryIsSteer(entry)) {
      const ownSteerRunId = entry.message.runId ?? responseKey;
      const steerRunId =
        ownSteerRunId === null ? null : (wakeTargetByRunId.get(ownSteerRunId) ?? ownSteerRunId);
      const group = steerRunId === null ? undefined : groupsByRunId.get(steerRunId);
      if (group !== undefined && group.entries.length > 0) {
        // Back-to-back steers split once, after the last of them.
        if (group.steerSegments.at(-1)?.startIndex === group.entries.length) {
          group.steerSegments.pop();
        }
        group.steerSegments.push({ startIndex: group.entries.length, steer: entry });
      }
      continue;
    }
    const ownRunId = foldRunId(entry, runlessKey, responseKey);
    if (!ownRunId) {
      continue;
    }
    // Resumed subagents keep their position and fold with their original turn.
    const resolvedRunId =
      responseKey !== null && (promptIndexByRunId.get(ownRunId) ?? -1) > index
        ? responseKey
        : ownRunId;
    const runId = wakeTargetByRunId.get(resolvedRunId) ?? resolvedRunId;
    if (entry.kind === "event") wakes.record(entry.projectedItem.item, runId);
    previousKey = runId;
    let group = groupsByRunId.get(runId);
    if (!group) {
      group = {
        entries: [],
        runless: runId === runlessKey,
        startBoundary: pendingBoundary?.createdAt ?? null,
        anchorEntryId: pendingBoundary?.anchorEntryId ?? entry.id,
        steerSegments: [],
      };
      pendingBoundary = null;
      groupsByRunId.set(runId, group);
    }
    group.entries.push(entry);
  }
  return { groupsByRunId, runlessKey, completedWakeIds };
}

function turnGroupIsStreaming(group: TurnGroup): boolean {
  return group.entries.some((entry) => entry.kind === "message" && entry.message.streaming);
}

/**
 * Replies the shared fold rules keep visible in settled turns. Pass the entries
 * before tool visibility filtering: hidden tools still count as work.
 */
function deriveFoldRetainedAssistantEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  separateWakeRunIds?: ReadonlySet<RunId>,
): ReadonlySet<string> {
  // Cards and events that never fold are still work in the response they sit in.
  const { groupsByRunId } = groupTimelineEntriesByTurn(
    timelineEntries,
    (entry, runlessKey, responseKey) =>
      timelineEntryFoldRunId(entry, runlessKey) ??
      (entry.kind === "work" || entry.kind === "message" ? null : responseKey),
    separateWakeRunIds,
  );
  const retained = new Set<string>();
  for (const group of groupsByRunId.values()) {
    if (turnGroupIsStreaming(group)) continue;
    const steerIndexes = new Set(group.steerSegments.map((segment) => segment.startIndex));
    const replies: TurnFoldReplyEntry[] = [];
    for (let index = 0; index <= group.entries.length; index += 1) {
      if (steerIndexes.has(index)) replies.push({ kind: "steer" });
      const entry = group.entries[index];
      const reply = entry === undefined ? null : timelineEntryToTurnFoldReplyEntry(entry);
      if (reply !== null) replies.push(reply);
    }
    for (const id of selectRetainedTurnFoldAssistantIds(replies)) retained.add(id);
  }
  return retained;
}

function deriveStandaloneTrailingWorkEntryIds(input: {
  turnGroups: ReturnType<typeof groupTimelineEntriesByTurn>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  unfoldedRunIds: ReadonlySet<RunId>;
  runlessWorkActive: boolean;
}): ReadonlySet<string> {
  const standaloneIds = new Set<string>();
  for (const [runId, group] of input.turnGroups.groupsByRunId) {
    if (
      input.unfoldedRunIds.has(runId) ||
      (input.runlessWorkActive && runId === input.turnGroups.runlessKey) ||
      turnGroupIsStreaming(group)
    ) {
      continue;
    }
    const terminalEntryIndex = group.entries.findLastIndex(
      (entry) =>
        entry.kind === "message" && input.terminalAssistantMessageIds.has(entry.message.id),
    );
    if (terminalEntryIndex < 0) continue;
    for (let index = terminalEntryIndex + 1; index < group.entries.length; index += 1) {
      const entry = group.entries[index]!;
      if (
        entry.kind === "work" &&
        !timelineEntryIsCompaction(entry) &&
        !workEntryIsFoldableTrailingActivity(entry.entry)
      ) {
        standaloneIds.add(entry.id);
      }
    }
  }
  return standaloneIds;
}

/** Steps a fuller reply may sit behind before the terminal message buries it. */
const BURIED_REPLY_MAX_TRAILING_STEPS = 2;
/** Below this, an earlier message is commentary, not a reply worth surfacing. */
const BURIED_REPLY_MIN_CHARS = 800;

/**
 * Agents often answer in full, then get nudged into a little more work (todo
 * updates, say) and sign off with a one-line tail. Keep a longer answer visible
 * when only todo updates and thoughts separate it from the tail, or when a
 * long answer is within two other steps. Returns its entry index, or null.
 */
function findBuriedReplyIndex(
  entries: ReadonlyArray<TimelineEntry>,
  terminalIndex: number,
): number | null {
  const terminal = entries[terminalIndex];
  if (terminal?.kind !== "message") return null;
  const tailLength = terminal.message.text.trim().length;
  let steps = 0;
  let crossedTodoUpdate = false;
  for (let index = terminalIndex - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) return null;
    if (entry.kind === "work" && entry.entry.itemType === "reasoning") continue;
    if (timelineEntryIsTodoUpdate(entry)) {
      crossedTodoUpdate = true;
      continue;
    }
    if (entry.kind === "message") {
      if (entry.message.role !== "assistant") return null;
      const length = entry.message.text.trim().length;
      const throughTodosOnly = crossedTodoUpdate && steps === 0;
      const longReply = length >= BURIED_REPLY_MIN_CHARS && length >= 2 * tailLength;
      if (length > tailLength && (throughTodosOnly || longReply)) return index;
    }
    steps += 1;
    if (steps > BURIED_REPLY_MAX_TRAILING_STEPS) return null;
  }
  return null;
}
interface RepeatedNativeNoticeRun extends NativeNoticeRepeat {
  readonly firstIndex: number;
  readonly lastIndex: number;
}

function timelineEntryNativeNotice(entry: TimelineEntry): NativeNoticeItem | null {
  if (entry.kind !== "work") return null;
  const item = entry.entry.projectedItem?.item;
  return item?.type === "system_notice" ? item : null;
}

function deriveRepeatedNativeNoticeRuns(
  entries: ReadonlyArray<TimelineEntry>,
): RepeatedNativeNoticeRun[] {
  const runs: RepeatedNativeNoticeRun[] = [];
  let current:
    | {
        readonly firstIndex: number;
        lastIndex: number;
        count: number;
        readonly item: NativeNoticeItem;
        lastUpdatedAt: NativeNoticeItem["updatedAt"];
      }
    | undefined;

  const flush = () => {
    if (current !== undefined && current.count > 1) {
      runs.push({
        firstIndex: current.firstIndex,
        lastIndex: current.lastIndex,
        count: current.count,
        firstUpdatedAt: current.item.updatedAt,
        lastUpdatedAt: current.lastUpdatedAt,
      });
    }
    current = undefined;
  };

  for (let index = 0; index < entries.length; index += 1) {
    const item = timelineEntryNativeNotice(entries[index]!);
    if (
      item === null ||
      item.mcpSignIn !== undefined ||
      item.nativeTerminalFallback !== undefined
    ) {
      flush();
      continue;
    }
    if (
      current !== undefined &&
      current.item.level === item.level &&
      current.item.message === item.message
    ) {
      current.lastIndex = index;
      current.lastUpdatedAt = item.updatedAt;
      current.count += 1;
      continue;
    }
    flush();
    current = {
      firstIndex: index,
      lastIndex: index,
      count: 1,
      item,
      lastUpdatedAt: item.updatedAt,
    };
  }
  flush();
  return runs;
}

interface BackgroundRunGroup {
  readonly runId: RunId;
  readonly entries: TimelineEntry[];
  readonly entryIds: Set<string>;
  readonly createdAt: string;
  startedByUserPrompt: boolean;
  hasAutomaticBoundary: boolean;
  hasStreamingMessage: boolean;
}

interface BackgroundRunFold {
  readonly row: Extract<MessagesTimelineRow, { kind: "background-runs-fold" }>;
  readonly runIds: ReadonlySet<RunId>;
}

function timelineEntryIsUserAuthoredPrompt(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    entry.message.createdBy !== "agent" &&
    resolveUserMessagePresentation(entry.message).attribution !== "automation"
  );
}

function timelineEntryIsAutomaticPrompt(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    !timelineEntryIsUserAuthoredPrompt(entry)
  );
}

function timelineEntryResponseRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message" && entry.message.role === "user") {
    return entry.message.runId ?? null;
  }
  return timelineEntryFoldRunId(entry, null);
}

const backgroundRunGroupId = (firstRunId: RunId) => `work-group:background-runs:${firstRunId}`;

function deriveBackgroundRunFolds(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly terminalAssistantMessageIds: ReadonlySet<string>;
  readonly activeRunIds: ReadonlySet<RunId>;
  readonly failedRunIds: ReadonlySet<RunId>;
  readonly waitingRunId: RunId | null;
  readonly pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>;
  readonly expandedRunIds?: ReadonlySet<RunId>;
  readonly expandedWorkGroupIds?: ReadonlySet<string>;
  readonly collapsedWorkGroupIds?: ReadonlySet<string>;
  readonly liveSubagentEntryIds: ReadonlySet<string>;
  readonly liveChildEntryIds?: ReadonlySet<string>;
  readonly subagentRequests?: ReadonlyMap<ThreadId, "approval" | "user_input">;
}): {
  readonly folds: ReadonlyArray<BackgroundRunFold>;
  readonly runIdByEntryId: ReadonlyMap<string, RunId>;
} {
  const groupsByRunId = new Map<RunId, BackgroundRunGroup>();
  const runIdByEntryId = new Map<string, RunId>();
  let pendingBoundary: {
    readonly entry: TimelineEntry;
    readonly userAuthored: boolean;
    readonly automatic: boolean;
  } | null = null;

  const addEntry = (group: BackgroundRunGroup, entry: TimelineEntry) => {
    if (group.entryIds.has(entry.id)) return;
    group.entryIds.add(entry.id);
    group.entries.push(entry);
    runIdByEntryId.set(entry.id, group.runId);
    if (entry.kind === "message" && entry.message.streaming) {
      group.hasStreamingMessage = true;
    }
  };

  for (const entry of input.timelineEntries) {
    const isBoundary = timelineEntryStartsResponse(entry);
    const isUserAuthored = timelineEntryIsUserAuthoredPrompt(entry);
    if (isBoundary || isUserAuthored) {
      pendingBoundary = {
        entry,
        userAuthored: isUserAuthored,
        automatic: timelineEntryIsAutomaticPrompt(entry),
      };
    }
    const runId = timelineEntryResponseRunId(entry);
    if (runId === null) continue;

    let group = groupsByRunId.get(runId);
    if (group === undefined) {
      group = {
        runId,
        entries: [],
        entryIds: new Set(),
        createdAt: pendingBoundary?.entry.createdAt ?? entry.createdAt,
        startedByUserPrompt: false,
        hasAutomaticBoundary: false,
        hasStreamingMessage: false,
      };
      groupsByRunId.set(runId, group);
    }

    if (pendingBoundary !== null) {
      group.startedByUserPrompt ||= pendingBoundary.userAuthored;
      group.hasAutomaticBoundary ||= pendingBoundary.automatic;
      if (pendingBoundary.entry.id !== entry.id) addEntry(group, pendingBoundary.entry);
      pendingBoundary = null;
    }
    addEntry(group, entry);
  }

  const protectedRunIds = new Set([...input.activeRunIds, ...input.failedRunIds]);
  if (input.waitingRunId !== null) protectedRunIds.add(input.waitingRunId);
  for (const entry of input.timelineEntries) {
    const runId = timelineEntryResponseRunId(entry);
    if (runId === null) continue;
    const item =
      entry.kind === "work"
        ? entry.entry.projectedItem?.item
        : entry.kind === "event"
          ? entry.projectedItem.item
          : undefined;
    const pendingApproval =
      item?.type === "approval_request" &&
      input.pendingApprovalRequestIds?.has(item.requestId) === true;
    const liveChild =
      item?.type === "subagent" &&
      item.childThreadId !== null &&
      input.subagentRequests?.has(item.childThreadId) === true;
    if (
      pendingApproval ||
      liveChild ||
      input.liveSubagentEntryIds.has(entry.id) ||
      input.liveChildEntryIds?.has(entry.id) === true ||
      (entry.kind === "work" && entry.entry.toolLifecycleStatus === "inProgress")
    ) {
      protectedRunIds.add(runId);
    }
  }

  const foldCandidates: Array<{
    readonly group: BackgroundRunGroup;
    readonly representative: Extract<TimelineEntry, { kind: "message" }>;
  }> = [];
  const folds: BackgroundRunFold[] = [];
  const flushCandidates = () => {
    if (foldCandidates.length < 2) {
      foldCandidates.length = 0;
      return;
    }
    const collapsedRuns = foldCandidates.slice(0, -1);
    const first = collapsedRuns[0]?.group;
    if (first === undefined) {
      foldCandidates.length = 0;
      return;
    }
    const groupId = backgroundRunGroupId(first.runId);
    const previews = collapsedRuns.map(({ group, representative }) => ({
      runId: group.runId,
      text: representative.message.text.trim(),
    }));
    const runIds = new Set(collapsedRuns.map(({ group }) => group.runId));
    folds.push({
      row: {
        kind: "background-runs-fold",
        id: `background-run-fold:${first.runId}`,
        createdAt: first.createdAt,
        groupId,
        count: collapsedRuns.length,
        previews,
        expanded: workGroupState(groupId, [], input) !== "closed",
      },
      runIds,
    });
    foldCandidates.length = 0;
  };

  for (const group of groupsByRunId.values()) {
    const terminalIndex = group.entries.findLastIndex(
      (entry) =>
        entry.kind === "message" &&
        entry.message.role === "assistant" &&
        input.terminalAssistantMessageIds.has(entry.message.id),
    );
    const terminalEntry = group.entries[terminalIndex];
    const representativeIndex =
      terminalIndex < 0 ? null : findBuriedReplyIndex(group.entries, terminalIndex);
    const representative =
      representativeIndex === null ? terminalEntry : group.entries[representativeIndex];
    if (
      group.startedByUserPrompt ||
      !group.hasAutomaticBoundary ||
      protectedRunIds.has(group.runId) ||
      group.hasStreamingMessage ||
      terminalEntry?.kind !== "message" ||
      representative?.kind !== "message"
    ) {
      flushCandidates();
      continue;
    }
    foldCandidates.push({ group, representative });
    // A run the reader opened stays in view when a newer one arrives, and the runs before it stay
    // folded. In an open group it is in view already.
    if (
      input.expandedRunIds?.has(group.runId) === true &&
      workGroupState(backgroundRunGroupId(foldCandidates[0]!.group.runId), [], input) === "closed"
    ) {
      flushCandidates();
    }
  }
  flushCandidates();

  return { folds, runIdByEntryId };
}

function timelineRowRunId(
  row: MessagesTimelineRow,
  runIdByEntryId: ReadonlyMap<string, RunId>,
): RunId | null {
  const entryRunId = runIdByEntryId.get(row.id);
  if (row.kind === "turn-fold" || row.kind === "attempt-fold") return row.runId;
  if (row.kind === "message" || row.kind === "assistant-meta") {
    return row.message.runId ?? entryRunId ?? null;
  }
  if (row.kind === "event") {
    return row.projectedItem.item.runId ?? entryRunId ?? null;
  }
  if (row.kind === "work-live") return row.entry.runId ?? entryRunId ?? null;
  if (row.kind === "work-toggle" || row.kind === "opened-media")
    return row.runId ?? entryRunId ?? null;
  if (row.kind === "work") {
    return row.groupedEntries.find((entry) => entry.runId != null)?.runId ?? entryRunId ?? null;
  }
  return entryRunId ?? null;
}

function attachBackgroundRunFolds(
  rows: ReadonlyArray<MessagesTimelineRow>,
  folds: ReadonlyArray<BackgroundRunFold>,
  runIdByEntryId: ReadonlyMap<string, RunId>,
): MessagesTimelineRow[] {
  if (folds.length === 0) return [...rows];
  const foldByRunId = new Map<RunId, BackgroundRunFold>();
  for (const fold of folds) {
    for (const runId of fold.runIds) foldByRunId.set(runId, fold);
  }

  const result: MessagesTimelineRow[] = [];
  const renderedFoldIds = new Set<string>();
  for (const row of rows) {
    const runId = timelineRowRunId(row, runIdByEntryId);
    const fold = runId === null ? undefined : foldByRunId.get(runId);
    if (fold === undefined) {
      result.push(row);
      continue;
    }
    if (!renderedFoldIds.has(fold.row.id)) {
      renderedFoldIds.add(fold.row.id);
      result.push(fold.row);
    }
    if (fold.row.expanded) result.push(row);
  }
  return result;
}
/** Wakes that keep their own response: the one still answering, and a latest run that did not complete. */
function separateSubagentWakeRunIds(
  latestRun: TimelineLatestRun | null,
  unfoldedRunIds: ReadonlySet<RunId>,
): ReadonlySet<RunId> {
  if (latestRun === null || latestRun.status === "completed") return unfoldedRunIds;
  return new Set(unfoldedRunIds).add(latestRun.runId);
}

function deriveTurnFolds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  turnGroups?: ReturnType<typeof groupTimelineEntriesByTurn>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  latestRun: TimelineLatestRun | null;
  unfoldedRunIds: ReadonlySet<RunId>;
  runlessWorkActive: boolean;
  liveSubagentEntryIds: ReadonlySet<string>;
  retainedAssistantReplyEntryIds: ReadonlySet<string>;
  settledRunMs?: Map<RunId, number> | undefined;
  resolve: MessageResolver;
}): ReadonlyMap<string, TurnFold> {
  const interruptedRunIds = new Set<RunId>();
  // Interrupt events stay out of turn groups, but a stopped turn ran until its stop landed.
  const stoppedAtByRunId = new Map<RunId, string>();
  for (const entry of input.timelineEntries) {
    if (
      entry.kind === "event" &&
      entry.projectedItem.item.runId !== null &&
      (entry.projectedItem.item.type === "run_interrupt_request" ||
        entry.projectedItem.item.type === "run_interrupt_result")
    ) {
      const { runId } = entry.projectedItem.item;
      interruptedRunIds.add(runId);
      if (entry.projectedItem.item.type === "run_interrupt_result") {
        stoppedAtByRunId.set(
          runId,
          maxIsoTimestamp(stoppedAtByRunId.get(runId) ?? null, entry.createdAt) ?? entry.createdAt,
        );
      }
    }
  }
  const { groupsByRunId, runlessKey } =
    input.turnGroups ??
    groupTimelineEntriesByTurn(
      input.timelineEntries,
      undefined,
      separateSubagentWakeRunIds(input.latestRun, input.unfoldedRunIds),
    );

  const foldsByAnchorEntryId = new Map<string, TurnFold>();
  for (const [runId, group] of groupsByRunId) {
    if (
      input.unfoldedRunIds.has(runId) ||
      // A stopped run stays itemized only until a newer run starts.
      (interruptedRunIds.has(runId) &&
        (input.latestRun === null || input.latestRun.runId === runId)) ||
      (input.runlessWorkActive && runId === runlessKey)
    ) {
      continue;
    }
    if (turnGroupIsStreaming(group)) {
      continue;
    }
    const hiddenEntryIds = new Set<string>();
    const terminalEntry = group.entries.findLast(
      (entry): entry is Extract<TimelineEntry, { kind: "message" }> =>
        entry.kind === "message" && input.terminalAssistantMessageIds.has(entry.message.id),
    );
    const terminalEntryIndex = terminalEntry
      ? group.entries.indexOf(terminalEntry)
      : group.entries.length;
    const keptReplyIndex =
      terminalEntry === undefined ? null : findBuriedReplyIndex(group.entries, terminalEntryIndex);
    const keptReply = keptReplyIndex === null ? undefined : group.entries[keptReplyIndex];
    // Folded dividers lose their place in the turn, so only the latest stays visible.
    const visibleCompactionId = group.entries.findLast(timelineEntryIsCompaction)?.id;
    for (const [index, entry] of group.entries.entries()) {
      if (entry === terminalEntry || entry === keptReply) {
        continue;
      }
      const isCompaction = timelineEntryIsCompaction(entry);
      const isFoldableTrailingActivity =
        entry.kind === "work" && workEntryIsFoldableTrailingActivity(entry.entry);
      if (!isCompaction && index > terminalEntryIndex && !isFoldableTrailingActivity) {
        continue;
      }
      if (
        entry.id === visibleCompactionId ||
        timelineEntryIsPersistentResourceCard(entry) ||
        input.liveSubagentEntryIds.has(entry.id) ||
        input.retainedAssistantReplyEntryIds.has(entry.id)
      ) {
        continue;
      }
      if (timelineEntryFailedItem(entry) !== null) continue;
      if (
        entry.kind === "work" &&
        entry.entry.itemType === "notification" &&
        entry.entry.runId === runId
      ) {
        continue;
      }
      if (entry.kind === "work" && entry.entry.questionAnswer !== undefined) continue;
      hiddenEntryIds.add(entry.id);
    }
    if (hiddenEntryIds.size === 0) {
      continue;
    }
    const hidesNonCompactionWork = (entries: ReadonlyArray<TimelineEntry>) =>
      entries.some((entry) => hiddenEntryIds.has(entry.id) && !timelineEntryIsCompaction(entry));
    if (!hidesNonCompactionWork(group.entries)) {
      continue;
    }

    const firstEntry = group.entries[0];
    const lastEntry = group.entries.at(-1);
    if (!firstEntry || !lastEntry) {
      continue;
    }

    const isStoppedTurn =
      interruptedRunIds.has(runId) ||
      (input.latestRun?.runId === runId && input.latestRun.status === "interrupted");
    // A turn cut short by a steer leaves trailing work entries behind its
    // terminal message — take whichever ended last. A subagent card after it was
    // spawned by background work once the turn settled, so it adds no turn time.
    const lateSubagentIds = new Set(
      group.entries.flatMap((entry, index) =>
        index > terminalEntryIndex &&
        entry.kind === "event" &&
        entry.projectedItem.item.type === "subagent"
          ? [entry.id]
          : [],
      ),
    );
    const lastTurnEntry =
      group.entries.findLast((entry) => !lateSubagentIds.has(entry.id)) ?? lastEntry;
    const stoppedAt = stoppedAtByRunId.get(runId) ?? null;
    const lastWorkEnd = timelineEntryEnd(lastTurnEntry);
    const lastEntryEnd = maxIsoTimestamp(lastWorkEnd, stoppedAt) ?? lastWorkEnd;
    if (
      input.latestRun?.runId === runId &&
      input.latestRun.startedAt &&
      input.latestRun.completedAt
    ) {
      const tookMs = computeElapsedMs(input.latestRun.startedAt, input.latestRun.completedAt);
      if (tookMs !== null) input.settledRunMs?.set(runId, tookMs);
    }
    const elapsedMs =
      input.settledRunMs?.get(runId) ??
      computeElapsedMs(
        group.startBoundary ?? firstEntry.createdAt,
        maxIsoTimestamp(terminalEntry?.message.updatedAt ?? null, lastEntryEnd) ?? lastEntryEnd,
      );
    const { resolve } = input;
    // Counted like the live line, which this one replaces: "7s" must not become "7.6s".
    const duration =
      elapsedMs !== null
        ? formatDuration(elapsedMs < 1000 ? elapsedMs : elapsedMs - (elapsedMs % 1000), resolve)
        : null;
    const label = isStoppedTurn
      ? duration
        ? resolve(msg`You stopped after ${{ duration }}`)
        : resolve(msg("You stopped this response"))
      : duration
        ? resolve(msg`Worked for ${{ duration }}`)
        : resolve(msg("Worked"));

    // The top row keeps the whole turn's time, steers included. Work after a
    // steer folds under its own row below that steer, keyed apart from the run
    // so each segment opens on its own.
    const segmentHiddenIds = (entries: ReadonlyArray<TimelineEntry>) =>
      new Set(entries.flatMap((entry) => (hiddenEntryIds.has(entry.id) ? [entry.id] : [])));
    const firstSegment = group.entries.slice(0, group.steerSegments[0]?.startIndex);
    foldsByAnchorEntryId.set(group.anchorEntryId, {
      runId,
      anchorEntryId: group.anchorEntryId,
      createdAt: group.startBoundary ?? firstEntry.createdAt,
      hiddenEntryIds: segmentHiddenIds(firstSegment),
      entryIds: new Set(firstSegment.map((entry) => entry.id)),
      label,
      ...(keptReply?.kind === "message" ? { keptReplyMessageId: keptReply.message.id } : {}),
    });
    for (const [index, { startIndex, steer }] of group.steerSegments.entries()) {
      const entries = group.entries.slice(startIndex, group.steerSegments[index + 1]?.startIndex);
      const anchorEntry = entries[0];
      if (anchorEntry === undefined || !hidesNonCompactionWork(entries)) continue;
      const segmentMs = computeElapsedMs(
        steer.createdAt,
        entries
          .filter((entry) => !lateSubagentIds.has(entry.id))
          .map(timelineEntryEnd)
          .reduce<string | null>(
            maxIsoTimestamp,
            index === group.steerSegments.length - 1 ? stoppedAt : null,
          ) ?? steer.createdAt,
      );
      foldsByAnchorEntryId.set(anchorEntry.id, {
        runId: RunId.make(`${runId}:steer:${steer.id}`),
        anchorEntryId: anchorEntry.id,
        createdAt: steer.createdAt,
        hiddenEntryIds: segmentHiddenIds(entries),
        entryIds: new Set(entries.map((entry) => entry.id)),
        label:
          segmentMs !== null
            ? resolve(msg`Continued for ${{ duration: formatDuration(segmentMs, resolve) }}`)
            : resolve(msg("Continued")),
      });
    }
  }
  return foldsByAnchorEntryId;
}

function attachTrailingToolGroupsToAssistant(
  rows: ReadonlyArray<MessagesTimelineRow>,
): ReadonlyArray<MessagesTimelineRow> {
  const messageRowsWithoutMeta = new Set<string>();
  const metaRowsAfterIndex = new Map<
    number,
    Extract<MessagesTimelineRow, { kind: "assistant-meta" }>
  >();

  for (const [messageIndex, row] of rows.entries()) {
    const runId = row.kind === "message" ? (row.message.runId ?? null) : null;
    if (
      row.kind !== "message" ||
      row.message.role !== "assistant" ||
      !row.showAssistantMeta ||
      runId === null
    ) {
      continue;
    }

    let lastTrailingWorkIndex = -1;
    let hasTrailingToolGroup = false;
    for (let index = messageIndex + 1; index < rows.length; index += 1) {
      const candidate = rows[index];
      if (!candidate || candidate.kind === "message") {
        break;
      }
      if (candidate.kind === "work-toggle" && candidate.runId === runId) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (candidate.kind === "opened-media" && candidate.runId === runId) {
        hasTrailingToolGroup ||=
          candidate.titled && !candidate.media.some(({ pending }) => pending);
        if (hasTrailingToolGroup) lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "event" &&
        (candidate.resourceSummary ||
          candidate.projectedItem.item.type === "run_interrupt_result") &&
        candidate.projectedItem.item.runId === runId
      ) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "work" &&
        candidate.groupedEntries.some((entry) => entry.runId === runId)
      ) {
        if (
          !candidate.isExpandedToolGroup &&
          (candidate.liveGroupId === undefined ||
            !candidate.groupedEntries.some(workEntryIsActiveTurnActivity)) &&
          candidate.groupedEntries.some(
            (entry) =>
              workLogEntryIsToolLike(entry) ||
              (entry.projectedItem?.item.type === "error" &&
                entry.projectedItem.item.status === "failed"),
          )
        ) {
          hasTrailingToolGroup = true;
        }
        if (hasTrailingToolGroup) {
          lastTrailingWorkIndex = index;
        }
      }
    }

    if (lastTrailingWorkIndex < 0) {
      continue;
    }

    messageRowsWithoutMeta.add(row.id);
    metaRowsAfterIndex.set(lastTrailingWorkIndex, {
      kind: "assistant-meta",
      id: `assistant-meta:${row.message.id}`,
      ...(row.projectedItem === undefined ? {} : { projectedItem: row.projectedItem }),
      createdAt: rows[lastTrailingWorkIndex]?.createdAt ?? row.message.updatedAt,
      message: row.message,
      showAssistantCopyButton: row.showAssistantCopyButton,
      assistantCopyStreaming: row.assistantCopyStreaming,
    });
  }

  if (metaRowsAfterIndex.size === 0) return rows;

  const result: MessagesTimelineRow[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && messageRowsWithoutMeta.has(row.id)) {
      result.push({
        ...row,
        showAssistantMeta: false,
        showAssistantCopyButton: false,
        assistantMetaBelow: true,
      });
    } else {
      result.push(row);
    }
    const metaRow = metaRowsAfterIndex.get(index);
    if (metaRow) {
      result.push(metaRow);
    }
  }
  return result;
}

/** The call that started a provider's own agent, then the agent's name or its place in that call. */
const NATIVE_SUBAGENT_ID = /^(.+):subagent:(.*)$/u;

// Hide delegation rows only when task ids identify durable child cards; prompts can repeat.
function withoutSubagentDelegationRows(entries: ReadonlyArray<TimelineEntry>) {
  const childrenByRun = new Map<RunId, Set<string>>();
  // A provider's own agents carry the id of the call that started them.
  const launchingCallIds = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") continue;
    const item = entry.projectedItem.item;
    const callId = launchingCallId(item);
    if (callId !== undefined) launchingCallIds.add(callId);
    if (item.origin !== "app_owned" || item.runId === null) continue;
    const children = childrenByRun.get(item.runId) ?? new Set<string>();
    children.add(item.subagentId);
    childrenByRun.set(item.runId, children);
  }
  if (childrenByRun.size === 0 && launchingCallIds.size === 0) return entries;

  return entries.filter((entry) => {
    if (entry.kind !== "work" || workEntryDisplayIndicatesToolFailure(entry.entry)) return true;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    const nativeId = item?.nativeItemRef?.nativeId;
    if (nativeId != null && launchingCallIds.has(nativeId)) return false;
    if (
      item?.type !== "dynamic_tool" ||
      item.runId === null ||
      (item.status !== "running" && item.status !== "completed") ||
      resolveT3McpToolDefinition(item.toolName)?.summaryAction !== "delegate"
    )
      return true;
    const output = compactDynamicToolOutput(item.output);
    if (output?.isError) return true;
    if (output?.taskId !== undefined) {
      return !childrenByRun.get(item.runId)?.has(output.taskId);
    }
    return true;
  });
}

const supersededReasoningEntries = new WeakMap<TimelineEntry, TimelineEntry>();

function settleSupersededReasoning(entries: ReadonlyArray<TimelineEntry>) {
  return entries.map((entry, index) => {
    if (
      index === entries.length - 1 ||
      entry.kind !== "work" ||
      entry.entry.itemType !== "reasoning" ||
      entry.entry.toolLifecycleStatus !== "inProgress"
    ) {
      return entry;
    }
    let settled = supersededReasoningEntries.get(entry);
    if (!settled) {
      settled = { ...entry, entry: { ...entry.entry, toolLifecycleStatus: "completed" } };
      supersededReasoningEntries.set(entry, settled);
    }
    return settled;
  });
}

function workShownAsFinalAnswerOnly(
  entry: TimelineEntry,
  pendingApprovalRequestIds: ReadonlySet<RuntimeRequestId> | undefined,
): boolean {
  if (entry.kind === "event") return entry.projectedItem.item.type !== "subagent";
  if (entry.kind !== "work") return true;
  const work = entry.entry;
  const item = work.projectedItem?.item;
  return (
    (item?.type === "approval_request" &&
      pendingApprovalRequestIds?.has(item.requestId) === true) ||
    work.questionAnswer !== undefined ||
    timelineEntryIsCompaction(entry) ||
    timelineEntryStartsResponse(entry) ||
    work.tone === "error" ||
    work.sourceActivityKind === "runtime.error" ||
    (work.itemType === "error" && work.toolLifecycleStatus !== "completed")
  );
}

function deriveInFlightSteerAnswerIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const ids = new Set<string>();
  let awaitingReply = false;
  let candidate: string | null = null;
  for (const entry of entries) {
    if (entry.kind === "work" && entry.entry.itemType === "reasoning") continue;
    const reply = entry.kind === "message" && entry.message.role === "assistant" ? entry : null;
    if (candidate !== null && reply !== null) ids.add(candidate);
    candidate = null;
    if (timelineEntryIsSteer(entry)) {
      awaitingReply = true;
    } else if (entry.kind === "message" && entry.message.role === "user") {
      awaitingReply = false;
    } else if (reply !== null && awaitingReply) {
      candidate = reply.message.id;
      awaitingReply = false;
    }
  }
  return ids;
}

export function liveAnswerPreview(entries: ReadonlyArray<TimelineEntry>): string | null {
  const boundary = lastResponseBoundaryIndex(entries);
  for (let index = entries.length - 1; index > boundary; index -= 1) {
    const entry = entries[index]!;
    if (timelineEntryIsSteer(entry)) return null;
    const text =
      entry.kind === "message" && entry.message.role === "assistant"
        ? entry.message.text
        : entry.kind === "work" && entry.entry.itemType === "reasoning"
          ? (entry.entry.detail ?? "")
          : "";
    const line = liveThoughtLine(text);
    if (line !== "") return line;
  }
  return null;
}

type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

/** Agents that follow each other in one provider turn share a card. */
function agentCards(entries: ReadonlyArray<TimelineEntry>) {
  const cards: Array<Array<{ readonly id: string; readonly item: SubagentTurnItem }>> = [];
  let card: (typeof cards)[number] | undefined;
  for (const entry of entries) {
    const item = entry.kind === "event" ? entry.projectedItem.item : undefined;
    if (item?.type !== "subagent") {
      card = undefined;
      continue;
    }
    if (card?.[0]?.item.providerTurnId !== item.providerTurnId) card = undefined;
    if (card === undefined) cards.push((card = []));
    card.push({ id: entry.id, item });
  }
  return cards;
}

interface LaunchCall {
  readonly names: ReadonlyArray<string>;
  readonly running: boolean;
}

/** The tool calls by the id an agent they start carries. */
function launchCallsById(entries: ReadonlyArray<TimelineEntry>): ReadonlyMap<string, LaunchCall> {
  const calls = new Map<string, LaunchCall>();
  for (const entry of entries) {
    if (entry.kind !== "work") continue;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    const id = item?.nativeItemRef?.nativeId;
    if (id == null) continue;
    calls.set(id, {
      names: delegatedAgentNames(entry.entry),
      running: entry.entry.toolLifecycleStatus === "inProgress",
    });
  }
  return calls;
}

const launchingCallId = (item: OrchestrationV2TurnItem) =>
  NATIVE_SUBAGENT_ID.exec(item.nativeItemRef?.nativeId ?? "")?.[1];

/**
 * A card names its agents in the order their delegation lists them. While the turn works that
 * includes those still to report in, so the line reads the same however they arrive.
 */
function agentCardNames(
  members: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  calls: ReadonlyMap<string, LaunchCall>,
  awaits: boolean,
  resolve: MessageResolver,
): ReadonlyArray<string> | undefined {
  const cards = new Map<
    string | undefined,
    {
      readonly declared: ReadonlyArray<string>;
      readonly arrived: Map<number, string>;
      readonly unlisted: string[];
    }
  >();
  for (const { item } of members) {
    if (item.type !== "subagent") continue;
    const [, call, key = ""] = NATIVE_SUBAGENT_ID.exec(item.nativeItemRef?.nativeId ?? "") ?? [];
    let card = cards.get(call);
    if (!card) {
      const declared = (call === undefined ? undefined : calls.get(call)?.names) ?? [];
      cards.set(call, (card = { declared, arrived: new Map(), unlisted: [] }));
    }
    const { declared, arrived, unlisted } = card;
    const name = formatSubagentDisplayTitle(item.title || resolve(msg("Subagent")));
    const place = /^\d+$/u.test(key)
      ? Number(key)
      : declared.findIndex(
          (each, index) => !arrived.has(index) && (each === key || each === item.title),
        );
    if (place >= 0 && place < declared.length && !arrived.has(place)) arrived.set(place, name);
    else unlisted.push(name);
  }
  if ([...cards.values()].every(({ declared }) => declared.length === 0)) return undefined;
  return [...cards.values()].flatMap(({ declared, arrived, unlisted }) => [
    // An agent the list does not name stands for one it does.
    ...declared.flatMap((name, index) => {
      const shown = arrived.get(index) ?? unlisted.shift() ?? (awaits ? name : undefined);
      return shown === undefined ? [] : [shown];
    }),
    ...unlisted,
  ]);
}

/**
 * Reads entries before tool visibility filters them, so hidden newer parent work still counts.
 * Agents started in the background keep nobody waiting until the parent has said its part. OMP's
 * all are: its call stays open until they end, and a parent that waits for them says so in a step.
 */
function runningSubagentsAtRunTail(
  entries: ReadonlyArray<TimelineEntry>,
  runId: RunId,
  calls: ReadonlyMap<string, LaunchCall>,
): number {
  let running = 0;
  let parked = false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    // The run's own finished reply is the parent parking on the children, not new work.
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      !entry.message.streaming &&
      entry.message.runId === runId
    ) {
      parked = true;
      continue;
    }
    if (entry.kind !== "event") break;
    const { item } = entry.projectedItem;
    if (item.type !== "subagent" || item.runId !== runId) break;
    const inBackground =
      item.driver === "omp" || calls.get(launchingCallId(item) ?? "")?.running === false;
    if (isLiveSubagentTurnItem(item) && (parked || !inBackground)) running += 1;
  }
  return running;
}

function timelineRowEntries(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "toolCallVisibility"
    | "revealedMessageId"
    | "isWorking"
    | "latestRun"
    | "runningRunId"
    | "pendingApprovalRequestIds"
  >,
) {
  const visibility = input.toolCallVisibility ?? "showAll";
  const entries = withoutSupersededBlankReplies(input.timelineEntries);
  let shown = entries;
  if (visibility === "zen") {
    const answering = input.isWorking && input.latestRun?.turnEnded !== true;
    const answeringRunId = answering
      ? deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null)
      : null;
    const answeringFrom = answering ? lastResponseBoundaryIndex(entries) + 1 : entries.length;
    const terminalIds = deriveTerminalAssistantMessageIds(entries);
    const steerAnswerIds = deriveInFlightSteerAnswerIds(entries);
    const retainedReplyIds = retainedAssistantReplyEntryIds(entries);
    const foldRetainedIds = deriveFoldRetainedAssistantEntryIds(entries);
    shown = entries.filter((entry, index) => {
      if (entry.kind !== "message") {
        return workShownAsFinalAnswerOnly(entry, input.pendingApprovalRequestIds);
      }
      const { message } = entry;
      return (
        message.role !== "assistant" ||
        message.id === input.revealedMessageId ||
        steerAnswerIds.has(message.id) ||
        retainedReplyIds.has(entry.id) ||
        ((terminalIds.has(message.id) || foldRetainedIds.has(entry.id)) &&
          index < answeringFrom &&
          (answeringRunId === null || message.runId !== answeringRunId))
      );
    });
  } else if (visibility !== "showAll") {
    shown = entries.filter(
      (entry) =>
        entry.kind !== "work" ||
        !workEntryHiddenByToolCallVisibility(entry.entry, visibility) ||
        // Keep deferred-turn anchors so their fold stays reachable even when tool calls are hidden.
        entry.entry.projectedItem?.item.deferredWork?.deferredTurn === true,
    );
  }
  return withoutSubagentDelegationRows(settleSupersededReasoning(shown));
}

function deriveTimelineTurnFolds(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "latestRun"
    | "isWorking"
    | "runlessWorkActive"
    | "runningRunId"
    | "toolCallVisibility"
    | "revealedMessageId"
  >,
) {
  if (input.toolCallVisibility === "zen") return new Map<string, TurnFold>();
  const timelineEntries = timelineRowEntries(input);
  const unsettledRunId = deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null);
  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries,
    unsettledRunId,
    isWorking: input.isWorking,
  });
  return deriveTurnFolds({
    timelineEntries,
    terminalAssistantMessageIds: deriveTerminalAssistantMessageIds(timelineEntries),
    latestRun: input.latestRun ?? null,
    unfoldedRunIds: activeVisualResponseRunIds,
    runlessWorkActive: input.isWorking && input.runlessWorkActive === true,
    liveSubagentEntryIds: liveSubagentCardEntryIds(timelineEntries),
    retainedAssistantReplyEntryIds: new Set([
      ...retainedAssistantReplyEntryIds(timelineEntries),
      ...deriveFoldRetainedAssistantEntryIds(
        input.timelineEntries,
        separateSubagentWakeRunIds(input.latestRun ?? null, activeVisualResponseRunIds),
      ),
    ]),
    resolve: m,
  });
}

export function deriveMessagesTimelineRows(
  input: {
    locale?: string;
    timelineEntries: ReadonlyArray<TimelineEntry>;
    pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>;
    latestRun?: TimelineLatestRun | null;
    runningRunId?: RunId | null;
    expandedRunIds?: ReadonlySet<RunId>;
    subagentRequests?: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
    expandedAttemptIds?: ReadonlySet<RunAttemptId>;
    expandedWorkGroupIds?: ReadonlySet<string>;
    collapsedWorkGroupIds?: ReadonlySet<string>;
    heldOpenEntryIds?: ReadonlySet<string>;
    liveChildEntryIds?: ReadonlySet<string>;
    isWorking: boolean;
    layout?: "flat" | "grouped";
    activityStatus?: TimelineActivityStatus | undefined;
    workingRowId?: string | undefined;
    holdThoughtClosed?: boolean;
    workCompletedAt?: string | null | undefined;
    /** How long each run took by its own clock. Once another follows, only its entries are left. */
    settledRunMs?: Map<RunId, number> | undefined;
    /** Native subagent work has no app run; runless entries form the live response. */
    runlessWorkActive?: boolean;
    activeTurnStartedAt?: string | null;
    turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
    supportsConversationRollback: boolean;
    threadStartCheckpointAvailable?: boolean;
    historyGaps?: ReadonlyArray<ThreadHistoryGapSeam> | undefined;
    availableRevertTurnCounts?: ReadonlyMap<RunId | null, number> | undefined;
    worktreeSetup?: WorktreeSetupSnapshot | null;
    toolCallVisibility?: ToolCallVisibility;
    revealedMessageId?: MessageId | null;
  },
  resolve: MessageResolver = m,
): MessagesTimelineRow[] {
  const timelineEntries = timelineRowEntries(input);
  const repeatedNativeNoticeByFirstIndex = new Map<number, RepeatedNativeNoticeRun>();
  const flat = input.layout === "flat";
  const hasActivity = input.isWorking || input.activityStatus !== undefined;
  const executing =
    input.isWorking && (input.activityStatus === undefined || input.activityStatus === "working");
  for (const run of deriveRepeatedNativeNoticeRuns(timelineEntries)) {
    repeatedNativeNoticeByFirstIndex.set(run.firstIndex, run);
  }
  const embeddedResultRunIds = new Set<RunId>();
  for (const entry of timelineEntries) {
    if ((entry.kind === "html-render" || entry.kind === "mcp-app") && entry.runId !== null) {
      embeddedResultRunIds.add(entry.runId);
    }
  }
  const isPendingApproval = (entry: WorkLogEntry) => {
    const item = entry.projectedItem?.item;
    return (
      item?.type === "approval_request" &&
      input.pendingApprovalRequestIds?.has(item.requestId) === true
    );
  };
  const unsettledRunId = deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null);
  const revertTurnCountByUserMessageId = input.supportsConversationRollback
    ? deriveRevertTurnCountByUserMessageId({
        timelineEntries: input.timelineEntries,
        checkpoints: input.turnDiffSummaries,
        historyGaps: input.historyGaps,
        threadStartCheckpointAvailable: input.threadStartCheckpointAvailable === true,
        unsettledRunId,
        availableRevertTurnCounts: input.availableRevertTurnCounts,
      })
    : new Map<MessageId, number>();
  const nextRows: MessagesTimelineRow[] = [];
  const terminalAssistantMessageIds = deriveTerminalAssistantMessageIds(timelineEntries);
  const failedRunIds = failedTimelineRunIds(timelineEntries, input.latestRun ?? null);
  const liveSubagentEntryIds = liveSubagentCardEntryIds(timelineEntries);
  const retainedAssistantReplyIds = retainedAssistantReplyEntryIds(timelineEntries);
  const supersededFoldsByAnchorEntryId = flat
    ? new Map<string, SupersededAttemptFold>()
    : deriveSupersededAttemptFolds(
        timelineEntries,
        failedRunIds,
        liveSubagentEntryIds,
        retainedAssistantReplyIds,
      );
  const supersededWorkItemIds = new Set(
    [...supersededFoldsByAnchorEntryId.values()].flatMap((fold) => fold.deferredWorkItemIds),
  );
  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries: timelineEntries,
    unsettledRunId,
    isWorking: input.isWorking,
  });
  const runlessWorkActive = input.isWorking && input.runlessWorkActive === true;
  const separateWakeRunIds = separateSubagentWakeRunIds(
    input.latestRun ?? null,
    activeVisualResponseRunIds,
  );
  const turnGroups =
    flat || input.toolCallVisibility === "zen"
      ? null
      : groupTimelineEntriesByTurn(timelineEntries, undefined, separateWakeRunIds);
  const foldsByAnchorEntryId =
    turnGroups === null
      ? new Map<string, TurnFold>()
      : deriveTurnFolds({
          timelineEntries: timelineEntries,
          turnGroups,
          terminalAssistantMessageIds,
          latestRun: input.latestRun ?? null,
          unfoldedRunIds: activeVisualResponseRunIds,
          runlessWorkActive,
          liveSubagentEntryIds,
          retainedAssistantReplyEntryIds: new Set([
            ...retainedAssistantReplyIds,
            ...deriveFoldRetainedAssistantEntryIds(input.timelineEntries, separateWakeRunIds),
          ]),
          settledRunMs: input.settledRunMs,
          resolve,
        });

  const keptReplyMessageIds = new Set<string>();
  for (const fold of foldsByAnchorEntryId.values()) {
    if (fold.keptReplyMessageId !== undefined) keptReplyMessageIds.add(fold.keptReplyMessageId);
  }
  const standaloneTrailingWorkEntryIds =
    turnGroups === null
      ? new Set<string>()
      : deriveStandaloneTrailingWorkEntryIds({
          turnGroups,
          terminalAssistantMessageIds,
          unfoldedRunIds: activeVisualResponseRunIds,
          runlessWorkActive,
        });
  const timelineEntryById = new Map<string, TimelineEntry>();
  if (foldsByAnchorEntryId.size > 0 || supersededFoldsByAnchorEntryId.size > 0) {
    for (const entry of timelineEntries) timelineEntryById.set(entry.id, entry);
  }
  const collapsedEntryIds = new Set(turnGroups?.completedWakeIds);
  const collapsedFoldMemberIds = new Set<string>();
  const deferredByFold = new Map<TurnFold, string[]>();
  for (const fold of foldsByAnchorEntryId.values()) {
    const deferredWorkItemIds = [...fold.entryIds].flatMap((entryId) => {
      const entry = timelineEntryById.get(entryId);
      return entry?.kind === "work" &&
        entry.entry.projectedItem?.item.deferredWork &&
        !supersededWorkItemIds.has(String(entry.entry.projectedItem.sourceItemId))
        ? [String(entry.entry.projectedItem.sourceItemId)]
        : [];
    });
    if (deferredWorkItemIds.length) deferredByFold.set(fold, deferredWorkItemIds);
    // The header owns the request. Keep the collapsed rows until the last anchor is replaced,
    // or a partial set of steps displaces the answer before the first screen is available.
    if (!input.expandedRunIds?.has(fold.runId) || deferredWorkItemIds.length) {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedEntryIds.add(entryId);
      }
      for (const entryId of fold.entryIds) {
        collapsedFoldMemberIds.add(entryId);
      }
    }
  }
  const collapsedSupersededEntryIds = new Set<string>();
  for (const fold of supersededFoldsByAnchorEntryId.values()) {
    if (!input.expandedAttemptIds?.has(fold.attemptId)) {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedSupersededEntryIds.add(entryId);
      }
    }
  }
  if (input.pendingApprovalRequestIds?.size) {
    for (const entry of timelineEntries) {
      if (entry.kind === "work" && isPendingApproval(entry.entry)) {
        collapsedEntryIds.delete(entry.id);
        collapsedSupersededEntryIds.delete(entry.id);
      }
    }
  }
  const runIdIsActiveResponse = (runId: RunId | null | undefined) =>
    runId == null ? runlessWorkActive : activeVisualResponseRunIds.has(runId);
  const workEntryIsInActiveRun = (entry: WorkLogEntry) =>
    executing &&
    entry.toolLifecycleStatus === "inProgress" &&
    (entry.runId == null ? runlessWorkActive : entry.runId === unsettledRunId);
  const turnDiffSummaryByAssistantMessageId = new Map<MessageId, TurnDiffSummary>();
  for (const summary of input.turnDiffSummaries) {
    if (summary.assistantMessageId !== null) {
      turnDiffSummaryByAssistantMessageId.set(summary.assistantMessageId, summary);
    }
  }
  const reportedPlanByRun = new Map<string, NativeTodoPlan>();
  for (const entry of timelineEntries) {
    const plan = timelineEntryPlan(entry);
    if (plan === undefined) continue;
    const runKey = plan.item.runId ?? entry.id;
    const inFlight = todoUpdateInFlight(plan);
    const reported =
      inFlight || (plan.item.type !== "todo_list" && plan.item.type !== "dynamic_tool")
        ? null
        : readNativeTodoPlan(plan.item);
    if (reported !== null) reportedPlanByRun.set(runKey, reported);
  }
  const lastAnswerByRun = new Map<RunId, Extract<TimelineEntry, { kind: "message" }>>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      entry.message.runId !== null
    ) {
      lastAnswerByRun.set(entry.message.runId, entry);
    }
  }
  // Each message keeps the to-dos as they were when its request ended, at the next message or with
  // the turn. Only the newest message of a turn still at work follows the list.
  const planByUserMessageEntryId = new Map<
    string,
    { readonly plan: OrchestrationV2ProjectedTurnItem; readonly live: boolean }
  >();
  const messagesListTodosOf = new Set<RunId>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index];
    if (!entry || entry.kind !== "message" || entry.message.role !== "user") continue;
    // These fold to one line, with no room for a list.
    const { attribution } = resolveUserMessagePresentation(entry.message);
    if (attribution === "agent" || attribution === "automation") continue;
    let turnRunId: RunId | null = entry.message.runId ?? null;
    let plan: OrchestrationV2ProjectedTurnItem | undefined;
    let newest = true;
    for (let nextIndex = index + 1; nextIndex < timelineEntries.length; nextIndex += 1) {
      const follower = timelineEntries[nextIndex];
      if (!follower) continue;
      if (timelineEntryStartsResponse(follower)) break;
      if (follower.kind === "message" && follower.message.role === "user") {
        newest = false;
        break;
      }
      if (turnRunId === null) {
        const followerRunId =
          follower.kind === "work"
            ? follower.entry.runId
            : follower.kind === "event"
              ? follower.projectedItem.item.runId
              : follower.kind === "message"
                ? follower.message.runId
                : null;
        if (followerRunId != null) turnRunId = followerRunId;
      }
      const followerPlan = timelineEntryPlan(follower);
      if (followerPlan !== undefined && (plan === undefined || !todoUpdateInFlight(followerPlan)))
        plan = followerPlan;
    }
    const live =
      newest && (turnRunId === null ? runlessWorkActive : runIdIsActiveResponse(turnRunId));
    if (plan === undefined) continue;
    planByUserMessageEntryId.set(entry.id, { plan, live });
    if (plan.item.runId !== null) messagesListTodosOf.add(plan.item.runId);
  }
  const turnRecapByEntryId = new Map<string, TurnRecap>();
  for (const [runId, answer] of lastAnswerByRun) {
    if (runIdIsActiveResponse(runId) || answer.message.streaming) continue;
    const checkpointFiles = turnDiffSummaryByAssistantMessageId.get(answer.message.id)?.files ?? [];
    const files = checkpointFiles.map(({ path, additions, deletions }) => ({
      path,
      additions,
      deletions,
    }));
    const checkpoint = files.length > 0;
    const reported = messagesListTodosOf.has(runId) ? undefined : reportedPlanByRun.get(runId);
    const todos = reported === undefined ? [] : nativeTodoPlanTasks(reported);
    if (todos.length > 0 || files.length > 0) {
      turnRecapByEntryId.set(answer.id, { runId, todos, files, checkpoint });
    }
  }

  const activeTurnHeaderIndex =
    hasActivity && input.activityStatus !== "monitoring"
      ? lastResponseBoundaryIndex(timelineEntries) + 1
      : timelineEntries.length;

  let calls: ReadonlyMap<string, LaunchCall> | undefined;
  const launchCalls = () => (calls ??= launchCallsById(input.timelineEntries));
  const agentNames = (members: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => {
    const runId = members[0]?.item.runId;
    return agentCardNames(
      members,
      launchCalls(),
      runId != null && runIdIsActiveResponse(runId),
      resolve,
    );
  };
  const needsReader = (item: SubagentTurnItem) =>
    item.status === "failed" ||
    item.status === "waiting" ||
    (item.childThreadId !== null && input.subagentRequests?.has(item.childThreadId) === true);

  // Only the final row knows which launches share a card after tool rows are folded.
  const cardDisclosure = (
    id: string,
    members: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  ): AgentDisclosure | undefined => {
    const running: SubagentTurnItem[] = [];
    const settled: SubagentTurnItem[] = [];
    for (const { item } of members) {
      if (item.type !== "subagent" || needsReader(item)) continue;
      (isLiveSubagentTurnItem(item) ? running : settled).push(item);
    }
    const count = running.length + settled.length - INLINE_AGENT_LIMIT;
    if (count <= 0) return undefined;
    const groupId = `agents:${id}`;
    const expanded =
      input.expandedWorkGroupIds?.has(groupId) === true ||
      (input.collapsedWorkGroupIds?.has(groupId) !== true &&
        members.some(({ item }) => input.heldOpenEntryIds?.has(item.id) === true));
    if (expanded) return { groupId, count, expanded, preview: null };
    const hidden = new Set([...running, ...settled].slice(INLINE_AGENT_LIMIT));
    const preview = members.flatMap(({ item }) =>
      item.type === "subagent" && !hidden.has(item) ? [item] : [],
    );
    return { groupId, count, expanded, preview };
  };
  const agentsByRun = new Map<RunId, TurnAgents>();
  let workingAgents: Extract<MessagesTimelineRow, { kind: "working" }>["agents"];
  for (const [runId, group] of turnGroups?.groupsByRunId ?? []) {
    const active =
      input.isWorking &&
      (runId === unsettledRunId || (runlessWorkActive && turnGroups?.runlessKey === runId));
    const cards = agentCards(group.entries);
    if (cards.length === 0) continue;
    const groupId = `collapsed-work:${runId}`;
    const collapsed =
      active &&
      input.collapsedWorkGroupIds?.has(groupId) === true &&
      input.expandedWorkGroupIds?.has(groupId) !== true;
    let live = 0;
    for (const card of cards) {
      // Keep a card needing attention together when the completed turn folds.
      const attention = card.some(({ item }) => needsReader(item));
      for (const { id, item } of card) {
        if (isLiveSubagentTurnItem(item)) live++;
        if (attention) {
          collapsedEntryIds.delete(id);
          collapsedSupersededEntryIds.delete(id);
        }
        if (collapsed && !needsReader(item)) collapsedEntryIds.add(id);
      }
    }
    const agents = { running: live };
    if (active) workingAgents = { ...agents, groupId, expanded: !collapsed };
    else agentsByRun.set(runId, agents);
    if (collapsed) {
      for (const entry of group.entries) {
        if (
          entry.kind === "work" &&
          !workShownAsFinalAnswerOnly(entry, input.pendingApprovalRequestIds) &&
          !workEntryDisplayIndicatesToolFailure(entry.entry)
        )
          collapsedEntryIds.add(entry.id);
      }
    }
  }

  const isHiddenDeferredTurnAnchor = (entry: WorkLogEntry) =>
    input.toolCallVisibility !== undefined &&
    input.toolCallVisibility !== "showAll" &&
    input.toolCallVisibility !== "zen" &&
    workEntryHiddenByToolCallVisibility(entry, input.toolCallVisibility);

  const activeToolEntries: Array<Extract<TimelineEntry, { kind: "work" }>> = [];
  if (
    !flat &&
    executing &&
    workingAgents?.expanded !== false &&
    (unsettledRunId !== null || runlessWorkActive)
  ) {
    let tailAttemptId: string | null | undefined;
    let tailCategory: ToolCoalesceCategory | undefined;
    for (let index = timelineEntries.length - 1; index >= activeTurnHeaderIndex; index -= 1) {
      const entry = timelineEntries[index]!;
      if (
        entry.kind !== "work" ||
        isHiddenDeferredTurnAnchor(entry.entry) ||
        entry.entry.tone === "error" ||
        entry.entry.sourceActivityKind === "runtime.error" ||
        entry.entry.itemType === "system_notice" ||
        entry.entry.itemType === "notification" ||
        entry.entry.itemType === "todo_list" ||
        entry.entry.questionAnswer !== undefined ||
        isPendingApproval(entry.entry) ||
        !runIdIsActiveResponse(entry.entry.runId) ||
        entry.entry.sourceActivityKind === "context-compaction" ||
        collapsedEntryIds.has(entry.id) ||
        collapsedSupersededEntryIds.has(entry.id) ||
        foldsByAnchorEntryId.has(entry.id) ||
        supersededFoldsByAnchorEntryId.has(entry.id)
      ) {
        break;
      }
      if (tailAttemptId === undefined) {
        tailAttemptId = entry.attempt?.id ?? null;
      } else if ((entry.attempt?.id ?? null) !== tailAttemptId) {
        break;
      }
      if (entry.entry.itemType !== "reasoning") {
        const category = workEntryCoalesceCategory(entry.entry);
        if (tailCategory !== undefined && (category === "individual" || category !== tailCategory))
          break;
        tailCategory = category;
      }
      activeToolEntries.push(entry);
    }
  }
  activeToolEntries.reverse();
  const visibleActiveToolEntries = activeToolEntries.filter((entry) =>
    workEntryIsVisibleInGroup(entry.entry, true),
  );
  const activeWorkAnchor = activeToolEntries[0];
  const latestVisibleToolEntry = visibleActiveToolEntries.at(-1);
  const latestRunningToolEntry = visibleActiveToolEntries.findLast((entry) =>
    workEntryIsActiveTurnActivity(entry.entry),
  );
  const latestToolKeepsActivityLive =
    latestRunningToolEntry !== undefined ||
    (latestVisibleToolEntry !== undefined &&
      workEntryIndicatesToolSuccess(latestVisibleToolEntry.entry) &&
      !input.pendingApprovalRequestIds?.size);
  const latestToolFailed =
    latestRunningToolEntry === undefined &&
    latestVisibleToolEntry !== undefined &&
    latestVisibleToolEntry.entry.toolLifecycleStatus !== "declined" &&
    workEntryDisplayIndicatesToolFailure(latestVisibleToolEntry.entry);

  const latestThoughtEntry = visibleActiveToolEntries.findLast(
    (entry) => entry.entry.itemType === "reasoning" && (entry.entry.detail?.trim() ?? "") !== "",
  );
  const activeWorkPlacementEntryId = latestVisibleToolEntry?.id;
  const activeGroupId = activeWorkAnchor ? workGroupId(activeWorkAnchor.id) : undefined;
  const activeGroupEntries = visibleActiveToolEntries.map((entry) => entry.entry);
  const activeGroupState =
    activeGroupId === undefined
      ? "closed"
      : workGroupState(activeGroupId, activeGroupEntries, input);
  const activeStepsShown = activeGroupState === "live" && latestVisibleToolEntry !== undefined;
  const failedGroupHeading = latestToolFailed && !activeStepsShown;
  const activeWorkRow =
    activeWorkAnchor &&
    activeGroupId !== undefined &&
    latestVisibleToolEntry &&
    !activeStepsShown &&
    !failedGroupHeading
      ? {
          kind: "work-live" as const,
          id:
            latestToolKeepsActivityLive && activeWorkAnchor.entry.itemType !== "reasoning"
              ? LIVE_ACTIVITY_ROW_ID
              : `work-live:${activeWorkAnchor.id}`,
          createdAt: activeWorkAnchor.createdAt,
          entry: (latestRunningToolEntry ?? latestVisibleToolEntry).entry,
          groupedEntries: activeGroupEntries,
          groupId: activeGroupId,
          expanded: activeGroupState !== "closed",
          active: latestToolKeepsActivityLive,
          ...(latestThoughtEntry ? { thought: latestThoughtEntry.entry } : {}),
        }
      : null;
  const activeWorkEntryIds = new Set(
    activeWorkRow !== null || activeStepsShown || failedGroupHeading
      ? activeToolEntries.map((entry) => entry.id)
      : [],
  );
  // A bare `/compact` turn is the compaction itself: one compaction row stands in for its prompt
  // and working indicator, from the moment the turn starts. Likewise an answered "compact before
  // continuing?" question folds into the compaction it asked for.
  const compactionRuns = new Map<RunId, OrchestrationV2IdleCompaction | undefined>();
  const compactedRunIds = new Set<RunId>();
  const pendingResumeCompactionAgeByRunId = new Map<RunId, string>();
  const resumeCompactionAgeByEntryId = new Map<string, string>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.message.runId !== null &&
      isCompactionCommandMessage(entry.message)
    ) {
      compactionRuns.set(entry.message.runId, idleCompactionOf(entry.message));
    } else if (entry.kind === "work" && entry.entry.runId) {
      if (timelineEntryIsCompaction(entry)) {
        compactedRunIds.add(entry.entry.runId);
        const age = pendingResumeCompactionAgeByRunId.get(entry.entry.runId);
        if (age !== undefined) {
          resumeCompactionAgeByEntryId.set(entry.id, age);
          pendingResumeCompactionAgeByRunId.delete(entry.entry.runId);
        }
      }
      const age = entry.entry.questionAnswer
        ? claudeResumeCompactionAge(entry.entry.questionAnswer)
        : null;
      if (age !== null) pendingResumeCompactionAgeByRunId.set(entry.entry.runId, age);
    }
  }
  const compactionTitle = (runId: RunId | null | undefined, entryId: string) => {
    if (runId == null) return undefined;
    const reason = compactionRuns.get(runId);
    if (reason !== undefined) return resolve(IDLE_COMPACTION_TITLES[reason]);
    const age = resumeCompactionAgeByEntryId.get(entryId);
    return age ? resolve(msg`Context compacted after ${{ age }} idle`) : undefined;
  };
  const activeCompactionEntry = timelineEntries.find(
    (entry): entry is Extract<TimelineEntry, { kind: "work" }> =>
      timelineEntryIsCompaction(entry) &&
      entry.kind === "work" &&
      workEntryIsInActiveRun(entry.entry),
  );
  const activeRunIsCompaction =
    input.isWorking && unsettledRunId !== null && compactionRuns.has(unsettledRunId);
  // The item can finish before its run settles; only other work should keep activity visible.
  const compactionRunFinished =
    activeRunIsCompaction &&
    compactedRunIds.has(unsettledRunId) &&
    activeCompactionEntry === undefined;
  const compactionOnlyRunFinished =
    compactionRunFinished &&
    !timelineEntries.some(
      (entry) =>
        timelineEntryRunId(entry) === unsettledRunId &&
        !timelineEntryIsCompaction(entry) &&
        !(entry.kind === "message" && isCompactionCommandMessage(entry.message)),
    );
  const runningCompactionRunId =
    activeRunIsCompaction && !compactionRunFinished ? unsettledRunId : null;
  // Compacting on return holds back the message the user just sent, so the working row says why
  // it is waiting. Any other compaction shows only its live divider, never both.
  const compactsOnReturn =
    runningCompactionRunId !== null && compactionRuns.get(runningCompactionRunId) === "onReturn";
  // The question is answered mid-turn, so the row times this compaction, not the turn.
  const resumeCompactionEntry =
    activeCompactionEntry?.entry.runId != null &&
    resumeCompactionAgeByEntryId.has(activeCompactionEntry.id)
      ? activeCompactionEntry
      : undefined;
  const activeCompactionRunId = compactsOnReturn
    ? runningCompactionRunId
    : (resumeCompactionEntry?.entry.runId ?? null);
  const endedRunId = input.latestRun?.turnEnded === true ? input.latestRun.runId : null;
  const zenAnswerLanded =
    input.toolCallVisibility === "zen" &&
    endedRunId !== null &&
    timelineEntries.findLastIndex((entry) => timelineEntryRunId(entry) === endedRunId) >=
      activeTurnHeaderIndex;
  const workingRowSuppressed =
    compactionOnlyRunFinished ||
    zenAnswerLanded ||
    (runningCompactionRunId !== null && activeCompactionRunId === null);
  const appendWorkingRow = () => {
    if (workingRowSuppressed) return;
    const createdAt =
      (compactsOnReturn ? undefined : resumeCompactionEntry?.entry.createdAt) ??
      input.activeTurnStartedAt ??
      input.latestRun?.startedAt ??
      null;
    // Work that has yet to start is timed from the request, and its clock would fall back to zero
    // when it does. It stands at zero until then.
    const run = input.latestRun;
    const unstarted =
      executing &&
      !input.runlessWorkActive &&
      activeCompactionRunId === null &&
      createdAt === input.activeTurnStartedAt &&
      (run === null || (run !== undefined && (run.startedAt === null || run.completedAt !== null)));
    const workCompletedAt = input.workCompletedAt ?? (unstarted ? createdAt : null);
    nextRows.push({
      kind: "working",
      id: input.workingRowId ?? "working-indicator-row",
      ...(workingAgents ? { agents: workingAgents } : {}),
      ...(input.activityStatus ? { status: input.activityStatus } : {}),
      ...(workCompletedAt ? { workCompletedAt } : {}),
      ...(unstarted ? { unstarted: true as const } : {}),
      createdAt,
      ...(activeCompactionRunId !== null ? { compacting: true as const } : {}),
    });
  };
  // The last thought stays open to be read until another has words or the turn folds.
  let keptThought: KeptThought | undefined;
  if (input.isWorking) {
    const index = timelineEntries.findLastIndex(
      (entry) =>
        entry.kind === "work" &&
        entry.entry.itemType === "reasoning" &&
        Boolean(entry.entry.detail?.trim()),
    );
    if (index >= activeTurnHeaderIndex && !input.holdThoughtClosed)
      keptThought = {
        id: timelineEntries[index]!.id,
        last:
          executing && index === timelineEntries.length - 1 && input.latestRun?.turnEnded !== true,
      };
  }
  let hasActivityRow = false;
  const hasActiveCompaction =
    activeCompactionEntry !== undefined || (activeRunIsCompaction && !compactionRunFinished);
  const appendActiveWorkRows = () => {
    if (activeStepsShown && activeWorkAnchor && activeGroupId !== undefined) {
      const steps = liveStepRows(
        activeGroupId,
        visibleActiveToolEntries,
        input,
        keptThought,
        resolve,
      );
      nextRows.push(
        ...steps,
        ...openedMediaRows(activeGroupEntries.filter((entry) => !workEntryShownMedia(entry))),
      );
      hasActivityRow ||=
        latestRunningToolEntry !== undefined ||
        steps.some((row) => row.kind === "work-live" && row.active);
      return;
    }
    if (activeWorkRow === null) return;
    if (activeWorkRow.groupedEntries.every(workEntryShownMedia)) {
      nextRows.push(
        ...mediaRuns(activeWorkRow.groupedEntries).flatMap((run) => openedMediaRows(run, true)),
      );
      hasActivityRow ||= activeWorkRow.active;
      return;
    }
    nextRows.push(activeWorkRow);
    hasActivityRow ||= activeWorkRow.active;
    if (activeWorkRow.expanded) {
      nextRows.push(
        expandedWorkGroupRow(
          activeWorkRow.groupId,
          activeWorkRow.createdAt,
          activeWorkRow.groupedEntries,
        ),
      );
    }
    nextRows.push(...openedMediaRows(activeWorkRow.groupedEntries));
  };

  let skipNativeNoticeThrough = -1;
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const timelineEntry = timelineEntries[index];
    if (!timelineEntry) {
      continue;
    }
    if (index <= skipNativeNoticeThrough) continue;
    const repeatedNativeNotice = repeatedNativeNoticeByFirstIndex.get(index);
    if (repeatedNativeNotice !== undefined) {
      skipNativeNoticeThrough = repeatedNativeNotice.lastIndex;
    }

    if (hasActivity && index === activeTurnHeaderIndex) {
      appendWorkingRow();
    }

    if (timelineEntry.id === activeWorkPlacementEntryId) {
      appendActiveWorkRows();
    }

    const turnFold = foldsByAnchorEntryId.get(timelineEntry.id);
    if (turnFold) {
      const expanded = input.expandedRunIds?.has(turnFold.runId) ?? false;
      const deferredWorkItemIds = deferredByFold.get(turnFold);
      nextRows.push({
        kind: "turn-fold",
        id: `turn-fold:${turnFold.runId}`,
        ...(deferredWorkItemIds ? { deferredWorkItemIds } : {}),
        createdAt: turnFold.createdAt,
        historyEndOrdinal:
          expanded && !deferredWorkItemIds
            ? timelineEntryHistoryOrdinal(timelineEntry)
            : timelineEntryHistoryOrdinal(
                timelineEntryById.get([...turnFold.hiddenEntryIds].at(-1)!),
              ),
        runId: turnFold.runId,
        label: turnFold.label,
        agents: agentsByRun.get(turnFold.runId),
        expanded,
      });
    }

    if (isLegacyOmpSetWidgetNotice(timelineEntry)) continue;

    // A stopped compaction's own divider already says it stopped.
    if (
      timelineEntry.kind === "event" &&
      (timelineEntry.projectedItem.item.type === "run_interrupt_request" ||
        (timelineEntry.projectedItem.item.type === "run_interrupt_result" &&
          timelineEntry.projectedItem.item.runId !== null &&
          compactionRuns.has(timelineEntry.projectedItem.item.runId) &&
          compactedRunIds.has(timelineEntry.projectedItem.item.runId)))
    ) {
      continue;
    }

    if (collapsedEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (timelineEntry.kind === "work" && isHiddenDeferredTurnAnchor(timelineEntry.entry)) {
      continue;
    }

    const supersededFold = supersededFoldsByAnchorEntryId.get(timelineEntry.id);
    if (supersededFold) {
      const expanded = input.expandedAttemptIds?.has(supersededFold.attemptId) ?? false;
      nextRows.push({
        kind: "attempt-fold",
        deferredWorkItemIds: supersededFold.deferredWorkItemIds,
        id: `attempt-fold:${supersededFold.attemptId}`,
        createdAt: supersededFold.createdAt,
        historyEndOrdinal: expanded
          ? timelineEntryHistoryOrdinal(timelineEntry)
          : timelineEntryHistoryOrdinal(
              timelineEntryById.get([...supersededFold.hiddenEntryIds].at(-1)!),
            ),
        runId: supersededFold.runId,
        attemptId: supersededFold.attemptId,
        label: resolve(msg("Superseded attempt")),
        expanded,
      });
    }

    if (collapsedSupersededEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (activeWorkEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.sourceActivityKind === "context-compaction"
    ) {
      const active = workEntryIsInActiveRun(timelineEntry.entry);
      if (
        active &&
        activeCompactionRunId !== null &&
        timelineEntry.entry.runId === activeCompactionRunId
      )
        continue;
      const compaction = timelineEntry.entry.structuredPayload;
      const compactionRunId = timelineEntry.entry.runId;
      const title = compactionTitle(compactionRunId, timelineEntry.id);
      const reason = compactionRunId == null ? undefined : compactionRuns.get(compactionRunId);
      const failed = compaction?.type === "compaction" && compaction.status === "failed";
      const failure = failed ? compaction.summary?.trim() || undefined : undefined;
      const compacted =
        !(active && reason) &&
        compaction?.type === "compaction" &&
        compaction.status !== "failed" &&
        compaction.status !== "cancelled" &&
        compaction.status !== "interrupted" &&
        !isOrchestrationV2WorkActive(compaction.status);
      nextRows.push({
        kind: "context-compaction",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntryHistoryOrdinal(timelineEntry),
        ...(title ? { title } : {}),
        ...(compacted ? { compacted: true } : {}),
        ...(failed ? { failed: true } : {}),
        ...(failure ? { failure } : {}),
        createdAt: timelineEntry.createdAt,
        label:
          active && reason ? resolve(IDLE_COMPACTING_LABELS[reason]) : timelineEntry.entry.label,
        tokenCounts:
          compaction?.type === "compaction" ? contextCompactionTokenCounts(compaction) : null,
        active,
      });
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.runId != null &&
      compactedRunIds.has(timelineEntry.entry.runId) &&
      timelineEntry.entry.questionAnswer !== undefined &&
      claudeResumeCompactionAge(timelineEntry.entry.questionAnswer) !== null
    ) {
      continue;
    }

    if (timelineEntry.kind === "work") {
      if (
        flat ||
        isPendingApproval(timelineEntry.entry) ||
        (timelineEntry.entry.itemType === "error" &&
          timelineEntry.entry.toolLifecycleStatus === "failed") ||
        timelineEntry.entry.tone === "error" ||
        timelineEntry.entry.sourceActivityKind === "runtime.error" ||
        timelineEntry.entry.itemType === "system_notice" ||
        timelineEntry.entry.itemType === "notification" ||
        timelineEntry.entry.itemType === "todo_list" ||
        timelineEntry.entry.nativeTerminalFallback !== undefined ||
        timelineEntry.entry.questionAnswer !== undefined
      ) {
        nextRows.push({
          kind: "work",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          groupedEntries: [timelineEntry.entry],
          isExpandedToolGroup: false,
          ...(repeatedNativeNotice === undefined
            ? {}
            : {
                nativeNoticeRepeat: {
                  count: repeatedNativeNotice.count,
                  firstUpdatedAt: repeatedNativeNotice.firstUpdatedAt,
                  lastUpdatedAt: repeatedNativeNotice.lastUpdatedAt,
                },
              }),
        });
        continue;
      }
      // A group is tools of one kind with the thoughts between them, or a run of thoughts. The
      // thought before or after a tool is its own row: "Ran 1 command" over one command and one
      // thought would hide both the command and how it ended.
      const groupSteps = [timelineEntry];
      const category =
        timelineEntry.entry.itemType === "reasoning"
          ? null
          : workEntryCoalesceCategory(timelineEntry.entry);
      let cursor = index + 1;
      let groupLength = 1;
      if (!standaloneTrailingWorkEntryIds.has(timelineEntry.id)) {
        while (cursor < timelineEntries.length) {
          const nextEntry = timelineEntries[cursor];
          if (
            !nextEntry ||
            nextEntry.kind !== "work" ||
            standaloneTrailingWorkEntryIds.has(nextEntry.id) ||
            isHiddenDeferredTurnAnchor(nextEntry.entry) ||
            nextEntry.entry.sourceActivityKind === "context-compaction" ||
            (nextEntry.entry.itemType === "error" &&
              nextEntry.entry.toolLifecycleStatus === "failed") ||
            nextEntry.entry.tone === "error" ||
            nextEntry.entry.sourceActivityKind === "runtime.error" ||
            nextEntry.entry.itemType === "system_notice" ||
            nextEntry.entry.itemType === "notification" ||
            nextEntry.entry.itemType === "todo_list" ||
            nextEntry.entry.nativeTerminalFallback !== undefined ||
            nextEntry.entry.questionAnswer !== undefined ||
            isPendingApproval(nextEntry.entry) ||
            activeWorkEntryIds.has(nextEntry.id) ||
            collapsedEntryIds.has(nextEntry.id) ||
            collapsedSupersededEntryIds.has(nextEntry.id) ||
            foldsByAnchorEntryId.has(nextEntry.id) ||
            supersededFoldsByAnchorEntryId.has(nextEntry.id) ||
            (nextEntry.entry.runId ?? null) !== (timelineEntry.entry.runId ?? null) ||
            nextEntry.attempt?.id !== timelineEntry.attempt?.id
          ) {
            break;
          }
          const isThought = nextEntry.entry.itemType === "reasoning";
          if (!isThought) {
            if (category === null || category === "individual") break;
            if (workEntryCoalesceCategory(nextEntry.entry) !== category) break;
          }
          groupSteps.push(nextEntry);
          cursor += 1;
          if (!isThought || category === null) groupLength = groupSteps.length;
        }
        cursor -= groupSteps.length - groupLength;
        groupSteps.length = groupLength;
      }
      const visibleGroupSteps = groupSteps.filter(({ entry }) =>
        workEntryIsVisibleInGroup(
          entry,
          workEntryIsInActiveRun(entry) ||
            (entry.toolLifecycleStatus === "inProgress" &&
              entry.runId != null &&
              entry.runId !== unsettledRunId &&
              failedRunIds.has(entry.runId)),
        ),
      );
      const visibleGroupedEntries = visibleGroupSteps.map((step) => step.entry);
      if (visibleGroupedEntries.length > 0) {
        const groupId = workGroupId(timelineEntry.id);
        const groupState = workGroupState(groupId, visibleGroupedEntries, input);
        const expanded = groupState !== "closed";
        const activeInProgressToolEntries = visibleGroupedEntries.filter(workEntryIsInActiveRun);
        const loneEntry = visibleGroupedEntries.length === 1 ? visibleGroupedEntries[0]! : null;
        const isOpenThought =
          loneEntry?.itemType === "reasoning" &&
          (keptThought?.id === loneEntry.id ||
            (groupState === "open" &&
              loneEntry.runId != null &&
              runIdIsActiveResponse(loneEntry.runId)));
        if (visibleGroupedEntries.every(workEntryShownMedia)) {
          nextRows.push(
            ...mediaRuns(visibleGroupedEntries).flatMap((run) => openedMediaRows(run, true)),
          );
          hasActivityRow ||= activeInProgressToolEntries.length > 0;
          index = cursor - 1;
          continue;
        }
        const showsSteps =
          groupState === "live" && (activeInProgressToolEntries.length > 0 || loneEntry === null);
        if (activeInProgressToolEntries.length > 0 && groupState === "live") {
          nextRows.push(...liveStepRows(groupId, visibleGroupSteps, input, keptThought, resolve));
          hasActivityRow = true;
        } else if (activeInProgressToolEntries.length > 0) {
          const latestActiveToolEntry = activeInProgressToolEntries.at(-1)!;
          nextRows.push({
            kind: "work-live",
            id: `work-live:${timelineEntry.id}`,
            createdAt: timelineEntry.createdAt,
            entry: latestActiveToolEntry,
            groupedEntries: visibleGroupedEntries,
            groupId,
            expanded,
            active: true,
          });
          hasActivityRow = true;
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(groupId, timelineEntry.createdAt, visibleGroupedEntries),
            );
          }
        } else if (loneEntry && !isOpenThought && workLogEntryIsToolLike(loneEntry)) {
          const displayLabel = finishedStepLabel(loneEntry, resolve, input.locale);
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: visibleGroupedEntries,
            isExpandedToolGroup: false,
            ...(displayLabel === undefined ? {} : { displayLabel }),
          });
        } else if (groupState === "live" || isOpenThought) {
          nextRows.push(...liveStepRows(groupId, visibleGroupSteps, input, keptThought, resolve));
        } else {
          const summaryKind = toolGroupSummaryKind(visibleGroupedEntries);
          const primarySourceEntry = visibleGroupedEntries.find(
            (entry) => entry.toolSource !== undefined && workEntryMedia(entry) === undefined,
          );
          const primarySourceKey = primarySourceEntry?.toolSource?.key;
          const primarySourceIcon = primarySourceKey
            ? (visibleGroupedEntries.find(
                (entry) =>
                  entry.toolSource?.key === primarySourceKey && entry.toolIcon !== undefined,
              )?.toolIcon ?? primarySourceEntry?.toolSource?.icon)
            : undefined;
          const groupToolSurface =
            primarySourceEntry?.toolSurface ??
            visibleGroupedEntries.findLast((entry) => entry.toolSurface !== undefined)?.toolSurface;
          const groupToolIcon =
            primarySourceIcon ??
            visibleGroupedEntries.findLast((entry) => entry.toolIcon !== undefined)?.toolIcon;
          let groupIntent: string | undefined;
          for (const entry of visibleGroupedEntries) {
            const intent = workLogEntryIsToolLike(entry)
              ? workEntryPresentation(entry).intent
              : undefined;
            if (intent === undefined || intent === groupIntent) continue;
            if (groupIntent !== undefined) {
              groupIntent = undefined;
              break;
            }
            groupIntent = intent;
          }
          nextRows.push({
            kind: "work-toggle",
            id: `work-toggle:${timelineEntry.id}`,
            historyEndOrdinal: visibleGroupedEntries.at(-1)?.projectedItem?.item.ordinal,
            createdAt: timelineEntry.createdAt,
            runId: timelineEntry.entry.runId ?? null,
            groupId,
            hiddenCount: visibleGroupedEntries.length,
            expanded,
            ...(groupIntent === undefined ? {} : { intent: groupIntent }),
            summary:
              loneEntry !== null && !workLogEntryIsToolLike(loneEntry)
                ? loneEntry.label
                : summarizeToolGroup(visibleGroupedEntries, resolve, input.locale).summary,
            summaryKind,
            ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),
            ...(groupToolIcon ? { toolIcon: groupToolIcon } : {}),
            ...(primarySourceKey ? { toolSourceKey: primarySourceKey } : {}),
            failedCount: visibleGroupedEntries.filter(
              (entry) =>
                workLogEntryIsToolLike(entry) && workEntryDisplayIndicatesToolFailure(entry),
            ).length,
          });
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(groupId, timelineEntry.createdAt, visibleGroupedEntries),
            );
          }
        }
        nextRows.push(
          ...openedMediaRows(
            showsSteps
              ? visibleGroupedEntries.filter((entry) => !workEntryShownMedia(entry))
              : visibleGroupedEntries,
          ),
        );
      }
      index = cursor - 1;
      continue;
    }

    if (timelineEntry.kind === "proposed-plan") {
      nextRows.push({
        kind: "proposed-plan",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        proposedPlan: timelineEntry.proposedPlan,
      });
      continue;
    }

    if (timelineEntry.kind === "html-render") {
      nextRows.push({
        kind: "html-render",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        htmlRender: timelineEntry.htmlRender,
      });
      continue;
    }

    if (timelineEntry.kind === "aperture-embed") {
      nextRows.push({
        kind: "aperture-embed",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        sourceThreadId: timelineEntry.sourceThreadId,
        apertureEmbed: timelineEntry.apertureEmbed,
      });
      continue;
    }

    if (timelineEntry.kind === "sent-message") {
      nextRows.push({
        kind: "sent-message",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        text: timelineEntry.text,
      });
      continue;
    }

    if (timelineEntry.kind === "mcp-app") {
      nextRows.push({
        kind: "mcp-app",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        sourceThreadId: timelineEntry.sourceThreadId,
        itemId: timelineEntry.itemId,
        revision: timelineEntry.revision,
        mcpApp: timelineEntry.mcpApp,
      });
      continue;
    }

    if (timelineEntry.kind === "event") {
      const previous = nextRows.at(-1);
      if (
        timelineEntry.projectedItem.item.type === "subagent" &&
        previous?.kind === "event" &&
        previous.projectedItem.item.type === "subagent" &&
        previous.projectedItem.item.runId === timelineEntry.projectedItem.item.runId &&
        previous.projectedItem.item.providerTurnId ===
          timelineEntry.projectedItem.item.providerTurnId
      ) {
        const subagents = [
          ...(previous.subagents ?? [previous.projectedItem]),
          timelineEntry.projectedItem,
        ];
        nextRows[nextRows.length - 1] = {
          ...previous,
          subagents,
        };
        continue;
      }
      nextRows.push({
        kind: "event",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        projectedItem: timelineEntry.projectedItem,
      });
      continue;
    }

    const compactionRunId = timelineEntry.message.runId;
    const compactionRun =
      compactionRunId !== null && isCompactionCommandMessage(timelineEntry.message);
    if (compactionRun) {
      if (!compactedRunIds.has(compactionRunId) && compactionRunId !== activeCompactionRunId) {
        const pending = compactionRunId === runningCompactionRunId;
        const reason = compactionRuns.get(compactionRunId);
        nextRows.push({
          kind: "context-compaction",
          id: `compaction:${compactionRunId}`,
          historyEndOrdinal: timelineEntryHistoryOrdinal(timelineEntry),
          createdAt: timelineEntry.createdAt,
          label: pending
            ? reason
              ? resolve(IDLE_COMPACTING_LABELS[reason])
              : resolve(msg("Compacting context"))
            : resolve(msg("Context compaction")),
          tokenCounts: null,
          active: pending,
        });
      }
      continue;
    }

    const assistantResponseStillInProgress =
      timelineEntry.message.role === "assistant" &&
      runIdIsActiveResponse(timelineEntry.message.runId);

    const showAssistantMeta =
      timelineEntry.message.role === "assistant" &&
      (terminalAssistantMessageIds.has(timelineEntry.message.id) ||
        keptReplyMessageIds.has(timelineEntry.message.id)) &&
      !assistantResponseStillInProgress;
    const userPlan =
      timelineEntry.message.role === "user"
        ? planByUserMessageEntryId.get(timelineEntry.id)
        : undefined;
    const turnRecap = turnRecapByEntryId.get(timelineEntry.id);

    nextRows.push({
      kind: "message",
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message: timelineEntry.message,
      ...(timelineEntry.projectedItem === undefined
        ? {}
        : { projectedItem: timelineEntry.projectedItem }),
      showAssistantMeta,
      suppressEmptyResponse:
        timelineEntry.message.role === "assistant" &&
        timelineEntry.message.runId != null &&
        embeddedResultRunIds.has(timelineEntry.message.runId),
      showAssistantCopyButton: showAssistantMeta,
      assistantCopyStreaming: timelineEntry.message.streaming || assistantResponseStillInProgress,
      revertTurnCount:
        timelineEntry.message.role === "user"
          ? revertTurnCountByUserMessageId.get(timelineEntry.message.id)
          : undefined,
      ...(turnRecap === undefined ? {} : { turnRecap }),
      ...(userPlan === undefined
        ? {}
        : {
            plan: userPlan.plan,
            planRunLive: userPlan.live,
          }),
    });
  }

  const setupHandedOff =
    input.worktreeSetup !== null &&
    input.worktreeSetup !== undefined &&
    worktreeSetupAgentStarted(input.worktreeSetup) &&
    input.latestRun?.startedAt != null;
  const setupOwnsWorkingSlot =
    !setupHandedOff &&
    (input.worktreeSetup?.phase === "running" || input.worktreeSetup?.phase === "done");
  // A working row carries running background setup as a chip, so the card shows only without one.
  const workingRowCarriesSetup =
    nextRows.some((row) => row.kind === "working") ||
    (hasActivity && !workingRowSuppressed && activeTurnHeaderIndex === timelineEntries.length);
  if (
    input.worktreeSetup &&
    (!setupHandedOff || input.worktreeSetup.phase !== "running" || !workingRowCarriesSetup)
  ) {
    const setupRow = {
      kind: "worktree-setup",
      id: WORKTREE_SETUP_ROW_ID,
      createdAt: input.worktreeSetup.startedAt,
      snapshot: input.worktreeSetup,
      embedded: setupHandedOff,
    } as const;
    const userRows = nextRows.flatMap((row, index) =>
      row.kind === "message" && row.message.role === "user"
        ? [{ index, sentAt: row.createdAt }]
        : [],
    );
    const firstUserRowIndex = userRows[0]?.index ?? -1;
    const workingRowIndex = setupOwnsWorkingSlot
      ? nextRows.findIndex((row) => row.kind === "working")
      : -1;
    // A background setup that settles after a follow-up belongs at the end of that turn.
    const lateTurn = setupHandedOff
      ? worktreeSetupSettledTurn(
          input.worktreeSetup,
          userRows.map((row) => row.sentAt),
        )
      : -1;
    if (lateTurn > 0) {
      nextRows.splice(userRows[lateTurn + 1]?.index ?? nextRows.length, 0, setupRow);
    } else if (workingRowIndex >= 0) {
      nextRows.splice(workingRowIndex + 1, 0, setupRow);
    } else {
      const insertAt = firstUserRowIndex >= 0 ? firstUserRowIndex + 1 : nextRows.length;
      nextRows.splice(
        insertAt,
        0,
        ...(setupOwnsWorkingSlot
          ? [
              {
                kind: "working",
                id: input.workingRowId ?? "working-indicator-row",
                createdAt: input.worktreeSetup.startedAt,
              } as const,
              setupRow,
            ]
          : [setupRow]),
      );
    }
  }

  const latestTimelineEntry = timelineEntries.at(-1);
  const replyIsStreaming =
    latestTimelineEntry?.kind === "message" &&
    latestTimelineEntry.message.role === "assistant" &&
    latestTimelineEntry.message.streaming;
  const hasWorkingRow = nextRows.some((row) => row.kind === "working");
  if (hasActivity && !hasWorkingRow && activeTurnHeaderIndex === timelineEntries.length) {
    appendWorkingRow();
  }
  if (
    executing &&
    input.latestRun?.turnEnded !== true &&
    workingAgents?.expanded !== false &&
    !replyIsStreaming &&
    !setupOwnsWorkingSlot &&
    !hasActiveCompaction &&
    !compactionOnlyRunFinished &&
    (failedGroupHeading || (!hasActivityRow && !input.pendingApprovalRequestIds?.size))
  ) {
    if (failedGroupHeading && activeWorkAnchor && activeGroupId !== undefined) {
      const { createdAt } = activeWorkAnchor;
      const expanded = activeGroupState !== "closed";
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        groupId: activeGroupId,
        expanded,
      });
      if (expanded) {
        nextRows.push(expandedWorkGroupRow(activeGroupId, createdAt, activeGroupEntries));
      }
      nextRows.push(...openedMediaRows(activeGroupEntries));
    } else {
      const waitingOn =
        unsettledRunId === null
          ? 0
          : runningSubagentsAtRunTail(
              withoutSubagentDelegationRows(input.timelineEntries),
              unsettledRunId,
              launchCalls(),
            );
      const previous = nextRows.at(-1);
      const waits =
        previous?.kind === "work" ||
        (previous?.kind === "opened-media" && previous.titled) ||
        (previous?.kind === "message" && previous.message.role === "assistant");
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        ...(waits ? { waits } : {}),
        ...(waitingOn > 0 ? { label: waitingOnSubagentsLabel(waitingOn, resolve) } : {}),
      });
    }
  }

  const rowsWithTrailingGroups = attachTrailingToolGroupsToAssistant(
    attachCreatedThreadSummaries(nextRows, timelineEntries, collapsedFoldMemberIds),
  );
  const backgroundRunFoldState =
    flat || input.toolCallVisibility === "zen"
      ? null
      : deriveBackgroundRunFolds({
          timelineEntries,
          terminalAssistantMessageIds,
          activeRunIds: activeVisualResponseRunIds,
          failedRunIds,
          waitingRunId: input.latestRun?.status === "waiting" ? input.latestRun.runId : null,
          ...(input.pendingApprovalRequestIds === undefined
            ? {}
            : { pendingApprovalRequestIds: input.pendingApprovalRequestIds }),
          ...(input.expandedRunIds === undefined ? {} : { expandedRunIds: input.expandedRunIds }),
          ...(input.expandedWorkGroupIds === undefined
            ? {}
            : { expandedWorkGroupIds: input.expandedWorkGroupIds }),
          ...(input.collapsedWorkGroupIds === undefined
            ? {}
            : { collapsedWorkGroupIds: input.collapsedWorkGroupIds }),
          liveSubagentEntryIds,
          ...(input.liveChildEntryIds === undefined
            ? {}
            : { liveChildEntryIds: input.liveChildEntryIds }),
          ...(input.subagentRequests === undefined
            ? {}
            : { subagentRequests: input.subagentRequests }),
        });
  const result =
    backgroundRunFoldState === null
      ? rowsWithTrailingGroups
      : attachBackgroundRunFolds(
          rowsWithTrailingGroups,
          backgroundRunFoldState.folds,
          backgroundRunFoldState.runIdByEntryId,
        );
  return result.map((row, index) => {
    if (row.kind === "event" && row.projectedItem.item.type === "subagent") {
      const members = row.subagents ?? [row.projectedItem];
      row = {
        ...row,
        agentNames: agentNames(members),
        agentDisclosure:
          turnGroups && members.length > INLINE_AGENT_LIMIT
            ? cardDisclosure(row.id, members)
            : undefined,
      };
    }
    if (timelineRowIsWorkLog(row) && timelineRowIsWorkLog(result[index + 1])) {
      return { ...row, continuesWorkLog: true };
    }
    if (!timelineRowIsOwnUserMessage(row)) return row;
    const previous = result[index - 1];
    const groupedWithNext = timelineRowIsOwnUserMessage(result[index + 1]);
    const groupedWithPrevious = timelineRowIsOwnUserMessage(previous);
    const continuesSteer =
      groupedWithPrevious && messageIsSteer(row.message) && messageIsSteer(previous.message);
    if (!groupedWithNext && !groupedWithPrevious) return row;
    return { ...row, groupedWithNext, groupedWithPrevious, continuesSteer };
  });
}

function timelineRowIsOwnUserMessage(
  row: MessagesTimelineRow | undefined,
): row is Extract<MessagesTimelineRow, { kind: "message" }> {
  return (
    row?.kind === "message" &&
    row.message.role === "user" &&
    resolveUserMessagePresentation(row.message).attribution === null
  );
}

function messageIsSteer(message: ChatMessage): boolean {
  return message.inputIntent === "steer" || message.inputIntent === "promoted_queued_to_steer";
}

function timelineRowIsWorkLog(row: MessagesTimelineRow | undefined): boolean {
  return (
    row !== undefined &&
    (row.kind === "work" ||
      row.kind === "work-toggle" ||
      row.kind === "work-live" ||
      row.kind === "thinking" ||
      (row.kind === "opened-media" && row.titled) ||
      (row.kind === "event" &&
        (row.projectedItem.item.type === "run_interrupt_result" ||
          row.projectedItem.item.type === "subagent")))
  );
}

function attachCreatedThreadSummaries(
  rows: MessagesTimelineRow[],
  timelineEntries: ReadonlyArray<TimelineEntry>,
  collapsedFoldMemberIds: ReadonlySet<string>,
): MessagesTimelineRow[] {
  const createdByRun = new Map<RunId, Array<Extract<MessagesTimelineRow, { kind: "event" }>>>();
  for (const entry of timelineEntries) {
    const projectedItem =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event"
          ? entry.projectedItem
          : undefined;
    if (projectedItem?.item.type === "thread_created" && projectedItem.item.runId) {
      const runId = projectedItem.item.runId;
      const entries = createdByRun.get(runId) ?? [];
      entries.push({ kind: "event", id: entry.id, createdAt: entry.createdAt, projectedItem });
      createdByRun.set(runId, entries);
    }
  }
  if (createdByRun.size === 0) return rows;

  const terminalIndexes = new Map<RunId, number>();
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      terminalIndexes.set(row.message.runId, index);
    }
  }
  return rows.flatMap((row, index): MessagesTimelineRow[] => {
    if (row.kind === "event" && row.projectedItem.item.type === "thread_created") {
      const runId = row.projectedItem.item.runId;
      const terminalIndex = runId === null ? undefined : terminalIndexes.get(runId);
      if (
        terminalIndex !== undefined &&
        (collapsedFoldMemberIds.has(row.id) || index > terminalIndex)
      )
        return [];
    }
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      return [
        row,
        ...(createdByRun.get(row.message.runId) ?? []).map((entry) => ({
          ...entry,
          id: `summary:${entry.id}`,
          resourceSummary: true,
        })),
      ];
    }
    return [row];
  });
}

const WORKTREE_SETUP_ROW_ID = "worktree-setup-row";

export type MessagesTimelineRowsInput = Parameters<typeof deriveMessagesTimelineRows>[0];

interface MessagesTimelineRowsProjection {
  readonly input: MessagesTimelineRowsInput;
  readonly rows: MessagesTimelineRow[];
}

/**
 * Runless (imported V1) turns and work after a steer fold under synthetic
 * keys, so the entry's own run id is not enough to open them.
 */
export function timelineTurnFoldRunIdsByEntryId(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "latestRun"
    | "isWorking"
    | "runlessWorkActive"
    | "runningRunId"
    | "toolCallVisibility"
    | "revealedMessageId"
  >,
): ReadonlyMap<string, RunId> {
  const byEntryId = new Map<string, RunId>();
  for (const fold of deriveTimelineTurnFolds(input).values()) {
    for (const entryId of fold.hiddenEntryIds) byEntryId.set(entryId, fold.runId);
  }
  return byEntryId;
}

function sameCheckpointSummaries(
  previous: MessagesTimelineRowsInput["turnDiffSummaries"],
  next: MessagesTimelineRowsInput["turnDiffSummaries"],
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (const [index, summary] of previous.entries()) {
    if (!shallow(summary, next[index])) return false;
  }
  return true;
}

function replaceStreamingMessageRows(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection,
): MessagesTimelineRow[] | null {
  const {
    timelineEntries: previousEntries,
    latestRun: previousRun,
    turnDiffSummaries: previousCheckpoints,
    expandedRunIds: previousExpandedRuns,
    expandedAttemptIds: previousExpandedAttempts,
    expandedWorkGroupIds: previousExpandedGroups,
    pendingApprovalRequestIds: previousPendingApprovalRequestIds,
    availableRevertTurnCounts: previousAvailableRevertTurnCounts,
    ...previousContext
  } = previous.input;
  const {
    timelineEntries,
    latestRun,
    turnDiffSummaries,
    expandedRunIds,
    expandedAttemptIds,
    expandedWorkGroupIds,
    pendingApprovalRequestIds,
    availableRevertTurnCounts,
    ...context
  } = input;
  // Shell/checkpoint selectors rebuild summaries per event; compare contents.
  if (
    timelineEntries.length !== previousEntries.length ||
    !shallow(previousContext, context) ||
    !shallow(previousRun, latestRun) ||
    !shallow(previousExpandedRuns, expandedRunIds) ||
    !shallow(previousExpandedAttempts, expandedAttemptIds) ||
    !shallow(previousExpandedGroups, expandedWorkGroupIds) ||
    !shallow(previousPendingApprovalRequestIds, pendingApprovalRequestIds) ||
    !shallow(previousAvailableRevertTurnCounts, availableRevertTurnCounts) ||
    !sameCheckpointSummaries(previousCheckpoints, turnDiffSummaries)
  ) {
    return null;
  }
  const replacements = new Map<ChatMessage, Extract<TimelineEntry, { kind: "message" }>>();
  const thoughts = new Map<string, WorkLogEntry>();
  const plans = new Map<string, ProposedPlan>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index]!;
    const previousEntry = previousEntries[index]!;
    if (entry === previousEntry) continue;
    if (
      entry.kind !== previousEntry.kind ||
      entry.id !== previousEntry.id ||
      entry.createdAt !== previousEntry.createdAt ||
      entry.attempt !== previousEntry.attempt
    ) {
      return null;
    }
    if (entry.kind === "work" && previousEntry.kind === "work") {
      if (!isStreamingThoughtUpdate(previousEntry.entry, entry.entry)) return null;
      thoughts.set(entry.id, entry.entry);
      continue;
    }
    if (entry.kind === "proposed-plan" && previousEntry.kind === "proposed-plan") {
      const { planMarkdown: _before, updatedAt: _beforeAt, ...before } = previousEntry.proposedPlan;
      const { planMarkdown: _after, updatedAt: _afterAt, ...after } = entry.proposedPlan;
      if (!shallow(before, after)) return null;
      plans.set(entry.id, entry.proposedPlan);
      continue;
    }
    if (entry.kind !== "message" || previousEntry.kind !== "message") return null;
    if (
      entry.projectedItem !== previousEntry.projectedItem &&
      (entry.projectedItem === undefined ||
        previousEntry.projectedItem === undefined ||
        !isStreamingTurnItemTextUpdate(previousEntry.projectedItem, entry.projectedItem))
    ) {
      return null;
    }
    if (
      entry.message === previousEntry.message &&
      entry.projectedItem === previousEntry.projectedItem
    )
      continue;
    if (!isStreamingMessageTextUpdate(previousEntry.message, entry.message)) return null;
    replacements.set(previousEntry.message, entry);
  }
  if (replacements.size === 0 && thoughts.size === 0 && plans.size === 0) return previous.rows;
  // Rows settle superseded thinking after tool visibility filtering, which these entries
  // have not seen; the fast path keeps item status, so the row's settled status still holds.
  const patchedThoughts = new Map<WorkLogEntry, WorkLogEntry>();
  const patchThought = (entry: WorkLogEntry) => {
    const thought = thoughts.get(entry.id);
    if (!thought) return entry;
    let patched = patchedThoughts.get(entry);
    if (!patched) {
      patched =
        entry.toolLifecycleStatus === thought.toolLifecycleStatus ||
        entry.toolLifecycleStatus === undefined
          ? thought
          : { ...thought, toolLifecycleStatus: entry.toolLifecycleStatus };
      patchedThoughts.set(entry, patched);
    }
    return patched;
  };
  const patchedGroups = new Map<WorkLogEntry[], WorkLogEntry[]>();
  const patchGroup = (group: WorkLogEntry[]) => {
    if (!group.some((entry) => thoughts.has(entry.id))) return group;
    const patched = patchedGroups.get(group) ?? group.map(patchThought);
    patchedGroups.set(group, patched);
    return patched;
  };
  const patchedLiveThoughtIds = new Set<string>();
  const rows = previous.rows.map((row): MessagesTimelineRow => {
    if (row.kind === "proposed-plan") {
      const proposedPlan = plans.get(row.id);
      return proposedPlan ? { ...row, proposedPlan } : row;
    }
    if (row.kind === "work-live") {
      const groupedEntries = patchGroup(row.groupedEntries);
      if (groupedEntries === row.groupedEntries) return row;
      for (const entry of groupedEntries) {
        if (thoughts.has(entry.id)) patchedLiveThoughtIds.add(entry.id);
      }
      return {
        ...row,
        entry: patchThought(row.entry),
        groupedEntries,
        ...(row.thought ? { thought: patchThought(row.thought) } : {}),
      };
    }
    if (row.kind === "work") {
      const groupedEntries = patchGroup(row.groupedEntries);
      return groupedEntries === row.groupedEntries ? row : { ...row, groupedEntries };
    }
    if (row.kind !== "message" && row.kind !== "assistant-meta") return row;
    const entry = replacements.get(row.message);
    return entry
      ? {
          ...row,
          message: entry.message,
          ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
        }
      : row;
  });
  // Only a live row holds thinking without deriving a label from its text. Settled
  // groups, folded turns, and work toggles summarize it, so they need the full rebuild.
  for (const id of thoughts.keys()) if (!patchedLiveThoughtIds.has(id)) return null;
  return rows;
}

/**
 * Rows read a thought's text only through its blankness (visibility, the live
 * thought line) and through labels that live rows do not store.
 */
function isStreamingThoughtUpdate(previous: WorkLogEntry, next: WorkLogEntry): boolean {
  if (
    previous.itemType !== "reasoning" ||
    previous.projectedItem === undefined ||
    next.projectedItem === undefined ||
    !isStreamingTurnItemTextUpdate(previous.projectedItem, next.projectedItem) ||
    Boolean(previous.detail?.trim()) !== Boolean(next.detail?.trim())
  ) {
    return false;
  }
  const {
    detail: _before,
    structuredPayload: _beforeItem,
    projectedItem: _beforeRow,
    ...rest
  } = previous;
  const {
    detail: _after,
    structuredPayload: _afterItem,
    projectedItem: _afterRow,
    ...nextRest
  } = next;
  return shallow(rest, nextRest);
}

export function deriveMessagesTimelineRowsWithState(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection | null = null,
  resolve: MessageResolver = m,
): MessagesTimelineRowsProjection {
  return {
    input,
    rows:
      (previous === null ? null : replaceStreamingMessageRows(input, previous)) ??
      deriveMessagesTimelineRows(input, resolve),
  };
}

export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState,
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>();
  let anyChanged = rows.length !== previous.byId.size;

  const result = rows.map((row, index) => {
    const prevRow = previous.byId.get(row.id);
    const nextRow = prevRow && isRowUnchanged(prevRow, row) ? prevRow : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result } : previous;
}

function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  if (a.kind !== b.kind || a.id !== b.id || a.continuesWorkLog !== b.continuesWorkLog) return false;

  switch (a.kind) {
    case "working":
      return (
        b.kind === "working" &&
        a.status === b.status &&
        a.workCompletedAt === b.workCompletedAt &&
        a.unstarted === b.unstarted &&
        a.createdAt === b.createdAt &&
        a.compacting === b.compacting &&
        shallow(a.agents, b.agents)
      );
    case "thinking": {
      const bt = b as typeof a;
      return (
        a.createdAt === bt.createdAt &&
        a.reserved === bt.reserved &&
        a.deliveryStartedAt === bt.deliveryStartedAt &&
        a.deliverySaved === bt.deliverySaved &&
        a.groupId === bt.groupId &&
        a.expanded === bt.expanded &&
        a.waits === bt.waits &&
        a.label === bt.label
      );
    }
    case "worktree-setup": {
      const bw = b as typeof a;
      return a.snapshot === bw.snapshot && a.embedded === bw.embedded;
    }

    case "assistant-meta": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.projectedItem === bm.projectedItem &&
        a.message === bm.message &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming
      );
    }

    case "attempt-fold":
    case "turn-fold": {
      const bf = b as typeof a;
      const anchors = a.deferredWorkItemIds ?? [];
      const nextAnchors = bf.deferredWorkItemIds ?? [];
      return (
        a.createdAt === bf.createdAt &&
        a.label === bf.label &&
        a.expanded === bf.expanded &&
        (a.kind !== "turn-fold" || (bf.kind === "turn-fold" && shallow(a.agents, bf.agents))) &&
        anchors.length === nextAnchors.length &&
        anchors.every((id, index) => id === nextAnchors[index])
      );
    }
    case "background-runs-fold": {
      if (b.kind !== "background-runs-fold") return false;
      const bf = b;
      return (
        a.createdAt === bf.createdAt &&
        a.groupId === bf.groupId &&
        a.count === bf.count &&
        a.expanded === bf.expanded &&
        a.previews.length === bf.previews.length &&
        a.previews.every(
          (preview, index) =>
            preview.runId === bf.previews[index]?.runId &&
            preview.text === bf.previews[index]?.text,
        )
      );
    }

    case "context-compaction": {
      const bc = b as typeof a;
      return (
        a.createdAt === bc.createdAt &&
        a.label === bc.label &&
        a.active === bc.active &&
        a.title === bc.title &&
        a.failed === bc.failed &&
        a.failure === bc.failure
      );
    }

    case "proposed-plan":
      return a.proposedPlan === (b as typeof a).proposedPlan;

    case "opened-media": {
      const bv = b as typeof a;
      return (
        a.createdAt === bv.createdAt &&
        a.runId === bv.runId &&
        a.titled === bv.titled &&
        a.media.length === bv.media.length &&
        a.media.every((file, index) => {
          const other = bv.media[index]!;
          return (
            file.kind === other.kind && file.path === other.path && file.pending === other.pending
          );
        })
      );
    }

    case "html-render": {
      // Tool updates rebuild entries; preserve frames for unchanged pages.
      const bh = b as typeof a;
      return a.createdAt === bh.createdAt && htmlRenderReferencesEqual(a.htmlRender, bh.htmlRender);
    }

    case "sent-message": {
      const bs = b as typeof a;
      return a.createdAt === bs.createdAt && a.text === bs.text;
    }

    case "mcp-app": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.revision === bm.revision &&
        mcpAppReferencesEqual(a.mcpApp, bm.mcpApp)
      );
    }

    case "aperture-embed": {
      const ba = b as typeof a;
      return (
        a.createdAt === ba.createdAt &&
        a.sourceThreadId === ba.sourceThreadId &&
        a.apertureEmbed.refId === ba.apertureEmbed.refId
      );
    }

    case "event":
      return (
        a.projectedItem === (b as typeof a).projectedItem &&
        a.resourceSummary === (b as typeof a).resourceSummary &&
        Equal.equals(a.agentDisclosure, (b as typeof a).agentDisclosure) &&
        Equal.equals(a.subagents, (b as typeof a).subagents) &&
        Equal.equals(a.agentNames, (b as typeof a).agentNames)
      );

    case "work": {
      const bw = b as typeof a;
      return (
        a.isExpandedToolGroup === bw.isExpandedToolGroup &&
        a.liveGroupId === bw.liveGroupId &&
        a.displayLabel === bw.displayLabel &&
        Equal.equals(a.groupedEntries, bw.groupedEntries) &&
        Equal.equals(a.nativeNoticeRepeat, bw.nativeNoticeRepeat)
      );
    }

    case "work-live": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.groupId === bw.groupId &&
        a.expanded === bw.expanded &&
        a.active === bw.active &&
        Equal.equals(a.entry, bw.entry) &&
        Equal.equals(a.groupedEntries, bw.groupedEntries)
      );
    }

    case "work-toggle": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.runId === bw.runId &&
        a.groupId === bw.groupId &&
        a.hiddenCount === bw.hiddenCount &&
        a.expanded === bw.expanded &&
        a.summary === bw.summary &&
        a.intent === bw.intent &&
        a.summaryKind === bw.summaryKind &&
        a.toolSurface === bw.toolSurface &&
        Equal.equals(a.toolIcon, bw.toolIcon) &&
        a.failedCount === bw.failedCount
      );
    }

    case "message": {
      const bm = b as typeof a;
      return (
        a.message === bm.message &&
        a.projectedItem === bm.projectedItem &&
        a.showAssistantMeta === bm.showAssistantMeta &&
        a.assistantMetaBelow === bm.assistantMetaBelow &&
        a.suppressEmptyResponse === bm.suppressEmptyResponse &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        a.revertTurnCount === bm.revertTurnCount &&
        a.groupedWithNext === bm.groupedWithNext &&
        a.groupedWithPrevious === bm.groupedWithPrevious &&
        a.continuesSteer === bm.continuesSteer &&
        a.plan === bm.plan &&
        a.planRunLive === bm.planRunLive &&
        sameTurnRecap(a.turnRecap, bm.turnRecap)
      );
    }
  }
}

function sameTurnRecap(a: TurnRecap | undefined, b: TurnRecap | undefined): boolean {
  if (a === b) return true;
  return (
    a !== undefined &&
    b !== undefined &&
    a.runId === b.runId &&
    a.checkpoint === b.checkpoint &&
    a.todos.length === b.todos.length &&
    a.files.length === b.files.length &&
    a.todos.every((task, index) => shallow(task, b.todos[index])) &&
    a.files.every((file, index) => shallow(file, b.files[index]))
  );
}

export function handoffRunsSignature(runs: ReadonlyArray<HandoffTimelineRun>): string {
  return runs
    .map(
      (run) =>
        `${run.id}\0${run.providerInstanceId}\0${run.ordinal}\0${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
    )
    .join("\n");
}

// Expanded-id sets can be rebuilt during render without changing which rows are visible.
export function sameRowsInput(
  left: MessagesTimelineRowsInput,
  right: MessagesTimelineRowsInput,
): boolean {
  for (const key of Object.keys(right) as Array<keyof MessagesTimelineRowsInput>) {
    const previous = left[key];
    const next = right[key];
    if (Object.is(previous, next)) continue;
    if (previous instanceof Set && next instanceof Set && shallow(previous, next)) continue;
    return false;
  }
  return Object.keys(left).length === Object.keys(right).length;
}
