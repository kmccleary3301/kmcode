import {
  ThreadId,
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { useSyncLayout } from "@legendapp/list/react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { subagentDisplayName } from "@t3tools/client-runtime/state/subagent-display";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import {
  formatActivityDetailValue,
  parseActivityDetail,
  type ParsedActivityDetail,
} from "@t3tools/client-runtime/activity-details";
import { fileDisplayName } from "@t3tools/shared/path";
import type { ToolMediaKind } from "@t3tools/shared/toolMedia";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  BracesIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  EarIcon,
  FileTextIcon,
  GlobeIcon,
  ListTodoIcon,
  PencilIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { use, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { workEntryDisplayIndicatesToolFailure, type WorkLogEntry } from "../../session-logic";

import { formatStepPath, formatWorkspaceRelativePath } from "../../filePathDisplay";
import { namedClipboardTarget, useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useServerConfigs, useThreadProjection, useThreadShell } from "../../state/entities";
import { useTurnItemDetail } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { cn } from "~/lib/utils";
import { useChangedSinceMount } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ShimmerLayers } from "../ui/shimmer";
import { WatchedVideo } from "./WatchedVideo";
import { OmpToolPane } from "./omp-pane/OmpToolPane";
import { CommandOutputPanel, commandOutputAtom } from "./CommandOutputPanel";
import { GlyphSwap } from "./GlyphSwap";
import { ompPaneModel, type OmpPaneModel } from "./omp-pane/ompPaneModel";
import { StackedPhotosIcon, VideoViewerIcon } from "./activityIcons";
import { ComputerTraceThumbnail } from "../preview/ComputerUsePreview";
import { ToolActivityPresenter } from "./ToolActivityPresenter";
import type { TurnItemSource } from "./timelineRowContext";
import { NativeTodoPane } from "./NativeTodoPane";
import { readNativeTodoPlan } from "./todoPlan";
import { NativeWaitingPane, readNativeWaitState, WaitClockGlyph } from "./NativeWaitingPane";
import { AsciiLoader } from "../ui/ascii-loader";
import { FaviconStack } from "../ui/favicon-stack";
import { SpinningGlobe } from "../ui/spinning-globe";
import { NativeSearchPane, readNativeSearchData } from "./NativeSearchPane";
import {
  useActivityDisclosure,
  ActivityDisclosurePanel,
  useOpensWhole,
} from "./ActivityDisclosure";
import {
  resolveT3McpThreadTargetDefinition,
  resolveToolWorkEntryCompactSummary,
} from "./toolWorkEntryCompactSummary";
import { TranscriptStyleCtx } from "./transcriptStyle";
import { RollingText } from "./RollingText";
import { StepChevron } from "./StepChevron";
import { ToolIntentTag } from "./ToolIntentTag";
import { LiveViewPausedNote, useSubagentLiveContent } from "../../hooks/useSubagentLiveContent";
import { fileReadNotFoundText } from "./V2ItemInspector.logic";

type ActivityDetailCacheKey = "all" | "input" | "result";
const MEDIA_STEP_ICONS: Record<ToolMediaKind, LucideIcon> = {
  image: StackedPhotosIcon,
  video: VideoViewerIcon,
  audio: EarIcon,
};

const TOOL_STEP_ICON_BY_KIND: Record<string, LucideIcon> = {
  ast_edit: PencilIcon,
  bash: TerminalIcon,
  browser: GlobeIcon,
  command: TerminalIcon,
  diff: PencilIcon,
  edit: PencilIcon,
  eval: BracesIcon,
  file_change: PencilIcon,
  file_search: SearchIcon,
  find: SearchIcon,
  glob: SearchIcon,
  grep: SearchIcon,
  hub: ClockIcon,
  read: FileTextIcon,
  rg: SearchIcon,
  search: SearchIcon,
  shell: TerminalIcon,
  subagent: BotIcon,
  task: BotIcon,
  todo: ListTodoIcon,
  todo_list: ListTodoIcon,
  wait: ClockIcon,
  web_search: GlobeIcon,
  websearch: GlobeIcon,
  write: PencilIcon,
};

const TOOL_INPUT_CLIPBOARD_TARGET = namedClipboardTarget("input");
const TOOL_OUTPUT_CLIPBOARD_TARGET = namedClipboardTarget("output");
const parsedActivityDetailCache = new WeakMap<
  object,
  Partial<Record<ActivityDetailCacheKey, ParsedActivityDetail>>
>();

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const COMPACT_READ_COMPLEX_TARGET_KEYS = [
  "url",
  "urls",
  "paths",
  "files",
  "documents",
  "directory",
  "directories",
  "pattern",
  "patterns",
  "query",
  "queries",
  "web",
  "pdf",
  "document",
  "image",
  "images",
] as const;
const COMPACT_READ_PATH_KEYS = ["path", "file_path", "file", "filename"] as const;

function compactDirectFileReadPath(
  isReadFamily: boolean,
  item: OrchestrationV2TurnItem | undefined,
  entry: ToolWorkEntryCardEntry,
  failed: boolean,
): string | null {
  if (
    !isReadFamily ||
    failed ||
    (item !== undefined && item.type !== "dynamic_tool") ||
    (entry.changedFiles?.length ?? 0) > 1
  ) {
    return null;
  }
  const input = asRecord(item?.type === "dynamic_tool" ? item.input : entry.toolData);
  if (input === null) return null;
  for (const key of COMPACT_READ_COMPLEX_TARGET_KEYS) {
    if (input[key] !== undefined && input[key] !== null) return null;
  }
  const toolKind =
    typeof input.kind === "string" ? input.kind : typeof input.type === "string" ? input.type : "";
  const mediaType =
    typeof input.mimeType === "string"
      ? input.mimeType
      : typeof input.kind === "string"
        ? input.kind
        : typeof input.type === "string"
          ? input.type
          : "";
  if (
    input.isDirectory === true ||
    /^(?:web(?:page|site)?|url|docx?|document|pdf|image|directory)(?:$|[_/-])/i.test(toolKind) ||
    /^(?:application\/(?:pdf|msword|rtf|vnd\.openxmlformats-officedocument|vnd\.oasis\.opendocument)|image\/)/i.test(
      mediaType,
    )
  ) {
    return null;
  }
  let pathKey: (typeof COMPACT_READ_PATH_KEYS)[number] | undefined;
  for (const key of COMPACT_READ_PATH_KEYS) {
    const value = input[key];
    if (typeof value !== "string" || value.trim().length === 0) continue;
    if (pathKey !== undefined) return null;
    pathKey = key;
  }
  if (pathKey === undefined) return null;
  const pathValue = input[pathKey];
  if (typeof pathValue !== "string") return null;
  const path = pathValue.trim();
  const windowsDrivePath = /^[a-z]:[\\/]/i.test(path);
  const lastPathSeparator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const lastPathComponent = path.slice(lastPathSeparator + 1);
  if (
    path.length === 0 ||
    path.startsWith("//") ||
    path.startsWith("\\\\") ||
    (!windowsDrivePath &&
      /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:file|ftp|sftp|ssh|mailto|data):)/i.test(path)) ||
    /[\r\n*?[\]{}]/.test(path) ||
    /[\\/]$/.test(path) ||
    lastPathComponent === "." ||
    lastPathComponent === ".." ||
    /\.(?:pdf|docx?|odt|rtf|pages|pptx?|xlsx?|key|png|jpe?g|gif|webp|avif|bmp|tiff?|svg|ico|icns|heic|heif|jp2|j2k|emf|wmf)(?::[^/\\]*)?$/i.test(
      path,
    )
  ) {
    return null;
  }
  const selector = typeof input.sel === "string" ? input.sel.trim() : "";
  return selector.length > 0 ? `${path}:${selector}` : path;
}

function parseCachedActivityDetail(
  activity: Parameters<typeof parseActivityDetail>[0],
  side?: "input" | "result",
): ParsedActivityDetail {
  if (typeof activity !== "object" || activity === null) return parseActivityDetail(activity, side);
  let cachedBySide = parsedActivityDetailCache.get(activity);
  if (cachedBySide === undefined) {
    cachedBySide = {};
    parsedActivityDetailCache.set(activity, cachedBySide);
  }
  const cacheKey = side ?? "all";
  const cached = cachedBySide[cacheKey];
  if (cached !== undefined) return cached;
  const parsed = parseActivityDetail(activity, side);
  cachedBySide[cacheKey] = parsed;
  return parsed;
}
function hasParsedActivityInput(detail: ParsedActivityDetail): boolean {
  return detail.sections.some(
    (section) =>
      section.title === "Input" &&
      (Boolean(section.description?.trim()) ||
        section.blocks.some((block) => formatActivityDetailValue(block).trim().length > 0)),
  );
}

export type ToolWorkEntryCardEntry = WorkLogEntry;

export type ToolWorkEntryDetailSource =
  | {
      readonly kind: "projected";
      readonly projectedItem: OrchestrationV2ProjectedTurnItem;
      readonly environmentId: EnvironmentId;
    }
  | {
      readonly kind: "parsed";
      readonly detail: ParsedActivityDetail;
    };

export function streamPreviewText(
  workEntry: Pick<ToolWorkEntryCardEntry, "structuredPayload" | "command" | "detail">,
): string | null {
  const payload = workEntry.structuredPayload;
  if (payload) {
    if (payload.type === "command_execution" && payload.output) {
      return payload.output;
    }
    if (
      payload.type === "dynamic_tool" &&
      payload.output !== undefined &&
      payload.output !== null
    ) {
      if (typeof payload.output === "string") return payload.output || null;
      try {
        return JSON.stringify(payload.output, null, 2) ?? String(payload.output);
      } catch {
        return String(payload.output);
      }
    }
    if (payload.type === "subagent" && (payload.result || payload.progress)) {
      return payload.result ?? payload.progress ?? null;
    }
  }
  return null;
}

function toolResultCopyText(
  entry: ToolWorkEntryCardEntry,
  source: ToolWorkEntryDetailSource | null | undefined,
  item: OrchestrationV2TurnItem | undefined,
): string | null {
  if (item !== undefined) {
    const streamedText = streamPreviewText({
      structuredPayload: item,
    });
    if (streamedText !== null) return streamedText;
  }
  const detail =
    item !== undefined
      ? parseCachedActivityDetail(item, "result")
      : source?.kind === "parsed"
        ? source.detail
        : null;
  const text =
    detail?.sections
      .filter((section) => section.title === "Result")
      .flatMap((section) => section.blocks)
      .map((block) => formatActivityDetailValue(block))
      .join("\n\n") ?? "";
  if (text.length > 0) return text;
  return workEntryDisplayIndicatesToolFailure(entry) && entry.detail?.trim() ? entry.detail : null;
}

export function buildToolCallExpandedBody(
  workEntry: ToolWorkEntryCardEntry,
  workspaceRoot: string | undefined,
): string | null {
  const blocks: string[] = [];
  if (workEntry.toolData !== undefined) {
    let dataToDisplay: unknown = workEntry.toolData;
    const dataObj = asRecord(workEntry.toolData);
    if (dataObj !== null && "input" in dataObj) {
      dataToDisplay = dataObj.input;
    }
    blocks.push(`Tool call\n${JSON.stringify(dataToDisplay, null, 2)}`);
  }
  const rawCommand = workEntry.rawCommand?.trim();
  const command = workEntry.command?.trim();
  if (rawCommand && rawCommand !== command) {
    blocks.push(rawCommand);
  } else if (command) {
    blocks.push(command);
  }
  if (workEntry.detail?.trim()) blocks.push(workEntry.detail.trim());
  const changedFiles = workEntry.changedFiles ?? [];
  if (changedFiles.length > 0) {
    blocks.push(
      changedFiles
        .map((filePath) => formatWorkspaceRelativePath(filePath, workspaceRoot))
        .join("\n"),
    );
  }
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

function hasWorkEntryCallContent(entry: ToolWorkEntryCardEntry): boolean {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  const hasNativeInput =
    item?.type === "command_execution"
      ? item.input.length > 0
      : item?.type === "dynamic_tool"
        ? item.input !== null &&
          item.input !== undefined &&
          (typeof item.input !== "string" || item.input.length > 0)
        : item?.type === "file_change"
          ? Boolean(item.fileName)
          : item?.type === "file_search"
            ? Boolean(item.pattern)
            : item?.type === "web_search"
              ? Boolean(item.patterns?.length)
              : item?.type === "subagent"
                ? Boolean(item.prompt) || item.promptOmitted === true
                : false;
  return (
    hasNativeInput ||
    entry.toolData !== undefined ||
    Boolean(entry.command?.trim()) ||
    Boolean(entry.rawCommand?.trim()) ||
    Boolean(entry.detail?.trim()) ||
    Boolean(entry.changedFiles?.length)
  );
}

function buildToolCallInputText(
  entry: ToolWorkEntryCardEntry,
  workspaceRoot: string | undefined,
  itemOverride?: OrchestrationV2TurnItem | undefined,
): string {
  const item = itemOverride ?? entry.projectedItem?.item ?? entry.structuredPayload;
  if (item?.type === "dynamic_tool") {
    // Copy what the pane shows: the program, command, or file — not the JSON args.
    const input = ompPaneModel(item).input;
    if (input?.kind === "cells") return input.cells.map((cell) => cell.code).join("\n\n");
    if (input?.kind === "command") return input.command;
    if (input?.kind === "file") return input.content;
    if (input?.kind === "prose" || input?.kind === "markdown") return input.text;
  }

  if (item?.type === "command_execution") return item.input;
  if (item?.type === "dynamic_tool" && item.input !== undefined) {
    if (typeof item.input === "string") return item.input;
    try {
      return JSON.stringify(item.input, null, 2) ?? String(item.input);
    } catch {
      return String(item.input);
    }
  }
  if (item?.type === "file_change") return item.fileName;
  if (item?.type === "file_search") return item.pattern ?? "";
  if (item?.type === "web_search") return item.patterns?.join("\n") ?? "";
  if (item?.type === "subagent") return item.prompt;
  if (entry.command?.trim()) return entry.command;
  if (entry.rawCommand?.trim()) return entry.rawCommand;

  const data = asRecord(entry.toolData);
  const nestedItem = asRecord(data?.item) ?? data;
  const input =
    nestedItem?.input ??
    nestedItem?.arguments ??
    data?.input ??
    data?.arguments ??
    (nestedItem?.command !== undefined ? { command: nestedItem.command } : undefined);
  if (input !== undefined) {
    if (typeof input === "string") return input;
    try {
      return JSON.stringify(input, null, 2) ?? String(input);
    } catch {
      return String(input);
    }
  }
  return buildToolCallExpandedBody(entry, workspaceRoot) ?? "";
}

function hasOmittedToolOutput(item: OrchestrationV2TurnItem | undefined): boolean {
  if (item?.type === "subagent") return item.resultOmitted === true;
  return (
    (item?.type === "command_execution" || item?.type === "dynamic_tool") &&
    item.outputOmitted === true
  );
}

function hasSummarizedToolInput(item: OrchestrationV2TurnItem | undefined): boolean {
  if (item?.type === "subagent") return item.promptOmitted === true;
  if (item?.type !== "dynamic_tool") return false;
  const input = asRecord(item.input);
  return input?.truncated === true && typeof input.summary === "string";
}

export function ToolTurnItemActivityDetail(props: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly side: "input" | "result";
  readonly headerIntent?: string | undefined;
  readonly headerSummary?: string | undefined;
  readonly onImageExpand?: ((source: string, alt: string) => void) | undefined;
}) {
  const item = props.projectedItem.item;
  const detail = parseCachedActivityDetail(item, props.side);
  return (
    <ToolActivityPresenter
      detail={detail}
      side={props.side}
      headerIntent={props.headerIntent}
      headerSummary={props.headerSummary}
      onImageExpand={props.onImageExpand}
    />
  );
}
function ToolDetailBody(props: {
  readonly source: ToolWorkEntryDetailSource;
  readonly side: "input" | "result";
  readonly headerIntent?: string | undefined;
  readonly headerSummary?: string | undefined;
  readonly onImageExpand?: ((source: string, alt: string) => void) | undefined;
}) {
  if (props.source.kind === "projected") {
    return (
      <ToolTurnItemActivityDetail
        projectedItem={props.source.projectedItem}
        side={props.side}
        headerIntent={props.headerIntent}
        headerSummary={props.headerSummary}
        onImageExpand={props.onImageExpand}
      />
    );
  }
  return (
    <ToolActivityPresenter
      detail={props.source.detail}
      side={props.side}
      headerIntent={props.headerIntent}
      headerSummary={props.headerSummary}
      onImageExpand={props.onImageExpand}
    />
  );
}

export function ToolWorkEntryCard(props: {
  readonly entry: ToolWorkEntryCardEntry;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly cwd?: string | undefined;
  /** An identity mark (integration logo, KM monogram); null for generic tools. */
  readonly icon: ReactNode;
  readonly detailSource?: ToolWorkEntryDetailSource | null | undefined;
  readonly turnItemSource?: TurnItemSource | undefined;
  readonly onImageExpand?: ((source: string, alt: string) => void) | undefined;
  readonly disclosureCache?: Set<string> | undefined;
  readonly lifecycleItems?: ReadonlyArray<OrchestrationV2TurnItem> | undefined;
  readonly autoExpanded?: boolean | undefined;
  readonly onToggleEntry?: ((collapsed: boolean) => void) | undefined;
  readonly threadReadTitle?: ReactNode;
}) {
  const { entry } = props;
  const gt = useGT();
  const syncLayout = useSyncLayout();
  const transcriptStyle = use(TranscriptStyleCtx);
  const isTerminal = transcriptStyle === "terminal";
  const projected = entry.projectedItem?.item;
  const nativeItem = projected ?? entry.structuredPayload;
  const t3ThreadToolDefinition =
    nativeItem?.type === "dynamic_tool" && nativeItem.toolName !== null
      ? resolveT3McpThreadTargetDefinition(nativeItem.toolName)
      : null;
  const threadInput =
    t3ThreadToolDefinition !== null && nativeItem?.type === "dynamic_tool"
      ? asRecord(nativeItem.input)
      : null;
  const targetThreadIdValue =
    typeof threadInput?.threadId === "string" ? threadInput.threadId.trim() : "";
  const targetThreadId = targetThreadIdValue.length > 0 ? ThreadId.make(targetThreadIdValue) : null;
  const projectedSource = props.detailSource?.kind === "projected" ? props.detailSource : null;
  const targetEnvironmentId = projectedSource?.environmentId ?? props.environmentId;
  const serverConfigs = useServerConfigs();
  const environmentStreamsCommandOutput =
    targetEnvironmentId != null &&
    serverConfigs.get(targetEnvironmentId)?.environment.capabilities.commandOutputStreaming ===
      true;
  const streamsCommandOutput =
    projectedSource !== null &&
    projectedSource.projectedItem.item.type === "command_execution" &&
    (props.turnItemSource === undefined
      ? environmentStreamsCommandOutput
      : props.turnItemSource.commandOutput !== undefined);
  const parentThreadId =
    projectedSource?.projectedItem.sourceThreadId ?? nativeItem?.threadId ?? null;
  const parentThreadRef =
    targetEnvironmentId != null && parentThreadId !== null && targetThreadId !== null
      ? scopeThreadRef(targetEnvironmentId, parentThreadId)
      : null;
  const targetThreadRef =
    targetEnvironmentId != null && targetThreadId !== null
      ? scopeThreadRef(targetEnvironmentId, targetThreadId)
      : null;
  const parentProjection = useThreadProjection(parentThreadRef);
  const targetThreadShell = useThreadShell(targetThreadRef);
  const projectedSubagent = parentProjection?.projection.subagents.find(
    (subagent) => subagent.childThreadId === targetThreadId,
  );
  const formattedSubagentTitle =
    projectedSubagent === undefined
      ? null
      : subagentDisplayName({
          driver: projectedSubagent.driver,
          nativeAgentId: projectedSubagent.nativeTaskRef?.nativeId ?? undefined,
          title: projectedSubagent.title,
        });
  const threadTargetTitle =
    targetThreadId === null
      ? undefined
      : formattedSubagentTitle || targetThreadShell?.title?.trim() || gt`a thread`;
  const canonicalId = nativeItem?.id ?? entry.id;
  const cardDisclosureKey = `tool:${canonicalId}`;
  const isWorkActive =
    nativeItem?.status === "running" ||
    nativeItem?.status === "pending" ||
    entry.toolLifecycleStatus === "inProgress";
  const defaultCardOpen = props.autoExpanded !== undefined ? props.autoExpanded : isWorkActive;

  const cardDisclosure = useActivityDisclosure({
    cache: props.disclosureCache,
    disclosureKey: cardDisclosureKey,
    defaultOpen: defaultCardOpen,
  });
  const cardBodyOpen = isTerminal || cardDisclosure.open;

  const [inputCopyRequestedId, setInputCopyRequestedId] = useState<string | null>(null);
  const [outputCopyRequestedId, setOutputCopyRequestedId] = useState<string | null>(null);
  const [inputCopyErrorId, setInputCopyErrorId] = useState<string | null>(null);
  const [outputCopyErrorId, setOutputCopyErrorId] = useState<string | null>(null);
  const searchHeaderObjectRef = useRef<HTMLSpanElement>(null);
  const [truncatedSearchQuery, setTruncatedSearchQuery] = useState<{
    readonly query: string;
    readonly truncated: boolean;
  } | null>(null);
  const inputCopyRetryPendingRef = useRef(false);
  const inputCopyRefreshingRef = useRef(false);
  const outputCopyRetryPendingRef = useRef(false);
  const outputCopyRefreshingRef = useRef(false);

  const [prevCanonicalId, setPrevCanonicalId] = useState(canonicalId);
  if (prevCanonicalId !== canonicalId) {
    setPrevCanonicalId(canonicalId);
    setInputCopyRequestedId(null);
    setOutputCopyRequestedId(null);
    setInputCopyErrorId(null);
    setOutputCopyErrorId(null);
  }

  const inputCopyRequested = inputCopyRequestedId === canonicalId;
  const outputCopyRequested = outputCopyRequestedId === canonicalId;
  const detailWireItem = projectedSource?.projectedItem.item;
  const subagentItem = detailWireItem?.type === "subagent" ? detailWireItem : null;
  const { liveContent: overlaySubagentLiveContent, rateLimited } = useSubagentLiveContent(
    projectedSource == null
      ? null
      : scopeThreadRef(projectedSource.environmentId, projectedSource.projectedItem.sourceThreadId),
    {
      active: subagentItem !== null && isOrchestrationV2WorkActive(subagentItem.status),
      subagentId: subagentItem?.subagentId,
      turnItemId: subagentItem?.id,
      persisted: subagentItem?.liveContent,
    },
  );
  const summaryData = resolveToolWorkEntryCompactSummary({
    entry,
    workspaceRoot: props.workspaceRoot,
    threadTargetTitle,
    subagentLiveContent: overlaySubagentLiveContent,
  });
  // Frame blocks can be large even before the tool finishes. Keep failures
  // readable, but never hydrate or stringify frames for the preview.
  const hideVideoFrames = summaryData.media === "video" && !summaryData.failed;
  const watchedVideo = hideVideoFrames && nativeItem?.status === "completed";
  const compactReadPath =
    !isTerminal && !watchedVideo
      ? compactDirectFileReadPath(
          summaryData.family === "read",
          nativeItem,
          entry,
          summaryData.failed,
        )
      : null;
  const compactDirectRead = compactReadPath !== null;
  const stepState = summaryData.isQueued
    ? "queued"
    : summaryData.isRunning
      ? "running"
      : summaryData.failed
        ? "failed"
        : "settled";
  // A live read that fails turns from the one-line form into a full pane,
  // which remounts the header: the pane skips its entrance (the row is
  // already on screen) and the glyph crossfades from what the line showed.
  const [readForm, setReadForm] = useState<{
    readonly compact: boolean;
    readonly glyph: string;
    readonly reformedFrom: string | null;
  }>({ compact: compactDirectRead, glyph: stepState, reformedFrom: null });
  if (readForm.compact !== compactDirectRead || readForm.glyph !== stepState) {
    setReadForm({
      compact: compactDirectRead,
      glyph: stepState,
      reformedFrom: readForm.compact !== compactDirectRead ? readForm.glyph : readForm.reformedFrom,
    });
  }
  const needsInputDetail = hasSummarizedToolInput(detailWireItem);
  const needsOutputDetail = !hideVideoFrames && hasOmittedToolOutput(detailWireItem);
  // The wire drops edit and write bodies; an open pane reads them (live, as
  // each streamed revision lands).
  const needsFileBody =
    detailWireItem?.type === "file_change" && detailWireItem.status !== "failed";
  const fetchesInputDetails =
    !compactDirectRead && needsInputDetail && (cardBodyOpen || inputCopyRequested);
  const fetchesOutputDetails =
    (needsOutputDetail && ((!streamsCommandOutput && cardBodyOpen) || outputCopyRequested)) ||
    (needsFileBody && cardBodyOpen);
  const queryTarget =
    projectedSource !== null &&
    detailWireItem !== undefined &&
    (fetchesInputDetails || fetchesOutputDetails)
      ? {
          environmentId: projectedSource.environmentId,
          threadId: projectedSource.projectedItem.sourceThreadId,
          itemId: projectedSource.projectedItem.sourceItemId,
          revision: turnItemDetailRevision(detailWireItem),
        }
      : null;
  const fetchesDetails = queryTarget !== null;
  const detailQuery = useTurnItemDetail(queryTarget);
  const fetchedItem = detailQuery.data?.item;
  const [lastHydration, setLastHydration] = useState(() => ({
    environmentId: projectedSource?.environmentId,
    threadId: projectedSource?.projectedItem.sourceThreadId,
    item: fetchedItem,
  }));
  if (
    fetchedItem != null &&
    (lastHydration.item !== fetchedItem ||
      lastHydration.environmentId !== projectedSource?.environmentId ||
      lastHydration.threadId !== projectedSource?.projectedItem.sourceThreadId)
  ) {
    setLastHydration({
      environmentId: projectedSource?.environmentId,
      threadId: projectedSource?.projectedItem.sourceThreadId,
      item: fetchedItem,
    });
  }
  const currentFetchedItem =
    detailWireItem !== undefined &&
    fetchedItem !== undefined &&
    fetchedItem !== null &&
    fetchedItem.type === detailWireItem.type &&
    fetchedItem.id === detailWireItem.id &&
    DateTime.formatIso(fetchedItem.updatedAt) === DateTime.formatIso(detailWireItem.updatedAt)
      ? fetchedItem
      : undefined;
  const hasCurrentFetchedItem = currentFetchedItem !== undefined;
  const hasInputCopyError = inputCopyErrorId === canonicalId && !hasCurrentFetchedItem;
  const hasOutputCopyError = outputCopyErrorId === canonicalId && !hasCurrentFetchedItem;
  const parsedNativeInputDetail =
    hideVideoFrames || compactDirectRead || props.detailSource != null || nativeItem === undefined
      ? null
      : parseCachedActivityDetail(nativeItem);
  const nativeInputDetail =
    parsedNativeInputDetail !== null && hasParsedActivityInput(parsedNativeInputDetail)
      ? { kind: "parsed" as const, detail: parsedNativeInputDetail }
      : null;
  const resolvedItem = currentFetchedItem ?? detailWireItem;
  const resolvedDetailSource =
    projectedSource !== null && resolvedItem !== undefined
      ? {
          ...projectedSource,
          projectedItem: { ...projectedSource.projectedItem, item: resolvedItem },
        }
      : (props.detailSource ?? nativeInputDetail);
  const lastDetailRefreshKey = useRef<string | null>(null);
  const { copyToClipboard: copyInputToClipboard, isCopied: isInputCopied } = useCopyToClipboard({
    target: TOOL_INPUT_CLIPBOARD_TARGET,
  });
  const { copyToClipboard: copyOutputToClipboard, isCopied: isOutputCopied } = useCopyToClipboard({
    target: TOOL_OUTPUT_CLIPBOARD_TARGET,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refreshes the external detail-query cache when a newer streamed revision has no matching hydration.
  useEffect(() => {
    if (
      !fetchesDetails ||
      detailWireItem === undefined ||
      fetchedItem === undefined ||
      hasCurrentFetchedItem
    ) {
      return;
    }
    const refreshKey = `${detailWireItem.id}:${DateTime.formatIso(detailWireItem.updatedAt)}`;
    if (lastDetailRefreshKey.current === refreshKey) return;
    lastDetailRefreshKey.current = refreshKey;
    detailQuery.refresh();
  }, [detailQuery, detailWireItem, fetchedItem, fetchesDetails, hasCurrentFetchedItem]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Completes a user-requested clipboard copy as the external detail query resolves.
  useEffect(() => {
    if (!inputCopyRequested) {
      inputCopyRetryPendingRef.current = false;
      inputCopyRefreshingRef.current = false;
      return;
    }

    if (inputCopyRetryPendingRef.current) {
      inputCopyRetryPendingRef.current = false;
      inputCopyRefreshingRef.current = true;
      detailQuery.refresh();
      return;
    }

    if (inputCopyRefreshingRef.current) {
      if (detailQuery.isPending) {
        inputCopyRefreshingRef.current = false;
        return;
      }
      if (hasCurrentFetchedItem && resolvedItem !== undefined) {
        inputCopyRefreshingRef.current = false;
        copyInputToClipboard(buildToolCallInputText(entry, props.workspaceRoot, resolvedItem));
        // oxlint-disable-next-line react/set-state-in-effect -- Clears the pending state after the requested detail query provides the clipboard payload.
        setInputCopyRequestedId(null);
        setInputCopyErrorId(null);
        return;
      }
      if (detailQuery.error !== null || (!detailQuery.isPending && detailQuery.data === null)) {
        inputCopyRefreshingRef.current = false;
        setInputCopyRequestedId(null);
        setInputCopyErrorId(canonicalId);
        return;
      }
      return;
    }

    if (hasCurrentFetchedItem && resolvedItem !== undefined) {
      copyInputToClipboard(buildToolCallInputText(entry, props.workspaceRoot, resolvedItem));
      setInputCopyRequestedId(null);
      setInputCopyErrorId(null);
    } else if (
      detailQuery.error !== null ||
      (!detailQuery.isPending && detailQuery.data === null)
    ) {
      setInputCopyRequestedId(null);
      setInputCopyErrorId(canonicalId);
    }
  }, [
    canonicalId,
    copyInputToClipboard,
    detailQuery,
    entry,
    hasCurrentFetchedItem,
    inputCopyRequested,
    props.workspaceRoot,
    resolvedItem,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Completes a user-requested clipboard copy as the external detail query resolves.
  useEffect(() => {
    if (!outputCopyRequested) {
      outputCopyRetryPendingRef.current = false;
      outputCopyRefreshingRef.current = false;
      return;
    }

    if (outputCopyRetryPendingRef.current) {
      outputCopyRetryPendingRef.current = false;
      outputCopyRefreshingRef.current = true;
      detailQuery.refresh();
      return;
    }

    if (outputCopyRefreshingRef.current) {
      if (detailQuery.isPending) {
        outputCopyRefreshingRef.current = false;
        return;
      }
      if (hasCurrentFetchedItem && resolvedItem !== undefined) {
        outputCopyRefreshingRef.current = false;
        const text = toolResultCopyText(entry, props.detailSource, resolvedItem);
        if (text !== null) {
          copyOutputToClipboard(text);
          // oxlint-disable-next-line react/set-state-in-effect -- Updates copy status after the requested detail query provides the clipboard payload.
          setOutputCopyErrorId(null);
        } else {
          setOutputCopyErrorId(canonicalId);
        }
        setOutputCopyRequestedId(null);
        return;
      }
      if (detailQuery.error !== null || (!detailQuery.isPending && detailQuery.data === null)) {
        outputCopyRefreshingRef.current = false;
        setOutputCopyRequestedId(null);
        setOutputCopyErrorId(canonicalId);
        return;
      }
      return;
    }

    if (hasCurrentFetchedItem && resolvedItem !== undefined) {
      const text = toolResultCopyText(entry, props.detailSource, resolvedItem);
      if (text !== null) {
        copyOutputToClipboard(text);
        setOutputCopyErrorId(null);
      } else {
        setOutputCopyErrorId(canonicalId);
      }
      setOutputCopyRequestedId(null);
    } else if (
      detailQuery.error !== null ||
      (!detailQuery.isPending && detailQuery.data === null)
    ) {
      setOutputCopyRequestedId(null);
      setOutputCopyErrorId(canonicalId);
    }
  }, [
    canonicalId,
    copyOutputToClipboard,
    detailQuery,
    entry,
    hasCurrentFetchedItem,
    outputCopyRequested,
    props.detailSource,
    resolvedItem,
  ]);

  const { failed, target: headerSummary, subagentLiveContent } = summaryData;
  const presentation = summaryData;
  const cardId = useId();
  const cardBodyId = `tool-${cardId}-body`;
  const detailItem = resolvedItem ?? nativeItem;
  // While a newer revision loads, keep drawing the last fetched body so a
  // streaming pane never drops back to the bodiless wire item.
  const retainedItem =
    lastHydration.environmentId === projectedSource?.environmentId &&
    lastHydration.threadId === projectedSource?.projectedItem.sourceThreadId
      ? lastHydration.item
      : undefined;
  const availableFetchedItem = fetchedItem ?? retainedItem;
  const lastFetchedItem =
    detailWireItem !== undefined &&
    availableFetchedItem != null &&
    availableFetchedItem.type === detailWireItem.type &&
    availableFetchedItem.id === detailWireItem.id
      ? availableFetchedItem
      : undefined;
  const paneItem = currentFetchedItem ?? lastFetchedItem ?? detailItem;
  // Terminal titles show the intent in place of the path when there is one;
  // every other title keeps the path.
  const pathInTitle = !isTerminal || !summaryData.intent;
  const basePaneModel: OmpPaneModel =
    paneItem !== undefined
      ? ompPaneModel(paneItem, { pathInTitle, hideOutput: hideVideoFrames })
      : {
          input: hasWorkEntryCallContent(entry)
            ? { kind: "prose", text: buildToolCallInputText(entry, props.workspaceRoot) }
            : null,
          output: null,
          outputListing: null,
          outputLanguage: null,
          outputIsError: false,
          outputHasImages: false,
        };
  const basePaneWithFailure =
    basePaneModel.output === null && failed && entry.detail?.trim()
      ? { ...basePaneModel, output: entry.detail, outputIsError: true }
      : basePaneModel;
  const missingFileOutput =
    paneItem === undefined
      ? null
      : fileReadNotFoundText(paneItem, basePaneWithFailure.output, props.cwd);
  const paneModel =
    missingFileOutput === null
      ? basePaneWithFailure
      : { ...basePaneWithFailure, output: missingFileOutput, outputIsError: true };
  const canCopyInput = hasWorkEntryCallContent(entry);
  const canCopyOutput = paneModel.output !== null || needsOutputDetail;
  const outputDetailLoading =
    !streamsCommandOutput &&
    fetchesOutputDetails &&
    !hasCurrentFetchedItem &&
    lastFetchedItem === undefined &&
    detailQuery.error === null;
  const { data: commandOutput, error: commandOutputError } = useEnvironmentQuery(
    streamsCommandOutput && cardBodyOpen && !summaryData.isRunning && projectedSource !== null
      ? commandOutputAtom(
          projectedSource.environmentId,
          {
            threadId: projectedSource.projectedItem.sourceThreadId,
            itemId: projectedSource.projectedItem.sourceItemId,
          },
          props.turnItemSource?.commandOutput,
        )
      : null,
  );
  const outputOnItsWay =
    outputDetailLoading ||
    (streamsCommandOutput &&
      !summaryData.isRunning &&
      projectedSource !== null &&
      commandOutput === null &&
      commandOutputError === null);
  const awaitsOutput =
    cardBodyOpen && paneModel.output === null && (isWorkActive || outputOnItsWay);
  const bodyOpen = useOpensWhole(cardBodyOpen, outputOnItsWay);
  const nativeTodoPlan =
    detailItem === undefined ||
    (detailItem.type !== "todo_list" && detailItem.type !== "dynamic_tool")
      ? null
      : readNativeTodoPlan(detailItem);
  const nativeWaitState =
    detailItem === undefined ? null : readNativeWaitState(detailItem, props.lifecycleItems);
  const nativeSearchData = detailItem === undefined ? null : readNativeSearchData(detailItem);
  const searchHeaderQuery = summaryData.isWebSearch
    ? (nativeSearchData?.query ?? summaryData.object)
    : undefined;
  const searchHeaderQueryIsTruncated =
    searchHeaderQuery !== undefined &&
    truncatedSearchQuery?.query === searchHeaderQuery &&
    truncatedSearchQuery.truncated;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps truncation state synchronized with the mounted search header's measured DOM width.
  useEffect(() => {
    const queryObject = searchHeaderObjectRef.current;
    if (searchHeaderQuery === undefined || queryObject === null) return;
    return observeResize(queryObject, () => {
      const truncated = queryObject.scrollWidth > queryObject.clientWidth;
      setTruncatedSearchQuery((current) =>
        current?.query === searchHeaderQuery && current.truncated === truncated
          ? current
          : { query: searchHeaderQuery, truncated },
      );
    });
  }, [searchHeaderQuery]);
  const inputCopyAction = (
    <>
      {hasInputCopyError ? (
        <span
          role="alert"
          className="inline-flex items-center gap-1.5 font-sans text-xs text-muted-foreground"
        >
          <XIcon className="size-3 shrink-0 status-failed-mark" aria-hidden="true" />
          <T>Could not load tool input.</T>
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="copy-button"
              data-copy-target
              aria-label={gt`Copy input`}
              disabled={!canCopyInput || inputCopyRequested}
              onClick={() => {
                if (needsInputDetail && !hasCurrentFetchedItem) {
                  const isRetry = hasInputCopyError || detailQuery.error !== null;
                  setInputCopyErrorId(null);
                  setInputCopyRequestedId(canonicalId);
                  if (isRetry) inputCopyRetryPendingRef.current = true;
                  return;
                }
                copyInputToClipboard(
                  buildToolCallInputText(entry, props.workspaceRoot, detailItem),
                );
              }}
            >
              {isInputCopied ? (
                <CheckIcon className="icon size-3.5 text-foreground" aria-hidden />
              ) : (
                <CopyIcon className="icon size-3.5" aria-hidden />
              )}
              <span className="sr-only">
                {inputCopyRequested ? <T>Loading…</T> : isInputCopied ? <T>Copied</T> : <T>Copy</T>}
              </span>
            </button>
          }
        />
        <TooltipPopup>
          <T>Copy input</T>
        </TooltipPopup>
      </Tooltip>
    </>
  );
  const outputCopyAction = (
    <>
      {hasOutputCopyError ? (
        <span
          role="alert"
          className="inline-flex items-center gap-1.5 font-sans text-xs text-muted-foreground"
        >
          <XIcon className="size-3 shrink-0 status-failed-mark" aria-hidden="true" />
          <T>Could not load tool output.</T>
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="copy-button"
              data-copy-target
              aria-label={gt`Copy output`}
              disabled={!canCopyOutput || outputCopyRequested}
              onClick={() => {
                if (needsOutputDetail && !hasCurrentFetchedItem) {
                  const isRetry = hasOutputCopyError || detailQuery.error !== null;
                  setOutputCopyErrorId(null);
                  setOutputCopyRequestedId(canonicalId);
                  if (isRetry) outputCopyRetryPendingRef.current = true;
                  return;
                }
                const outputText = toolResultCopyText(entry, props.detailSource, detailItem);
                if (outputText !== null) copyOutputToClipboard(outputText);
              }}
            >
              {isOutputCopied ? (
                <CheckIcon className="icon size-3.5 text-foreground" aria-hidden />
              ) : (
                <CopyIcon className="icon size-3.5" aria-hidden />
              )}
              <span className="sr-only">
                {outputCopyRequested ? (
                  <T>Loading…</T>
                ) : isOutputCopied ? (
                  <T>Copied</T>
                ) : (
                  <T>Copy</T>
                )}
              </span>
            </button>
          }
        />
        <TooltipPopup>
          <T>Copy output</T>
        </TooltipPopup>
      </Tooltip>
    </>
  );
  const outputOverride =
    watchedVideo && targetEnvironmentId && parentThreadId ? (
      <WatchedVideo
        environmentId={targetEnvironmentId}
        threadId={parentThreadId}
        ordinal={nativeItem.ordinal}
        workspaceRoot={props.cwd ?? props.workspaceRoot}
        path={summaryData.objectIsPath ? summaryData.object : undefined}
      />
    ) : streamsCommandOutput && cardBodyOpen && projectedSource !== null ? (
      <div className="omp-pane-output-text empty:hidden">
        <CommandOutputPanel
          environmentId={projectedSource.environmentId}
          threadId={projectedSource.projectedItem.sourceThreadId}
          itemId={projectedSource.projectedItem.sourceItemId}
          running={summaryData.isRunning}
          source={props.turnItemSource?.commandOutput}
        />
      </div>
    ) : paneModel.outputHasImages && resolvedDetailSource ? (
      <ToolDetailBody
        source={resolvedDetailSource}
        side="result"
        headerIntent={presentation.intent ?? undefined}
        headerSummary={headerSummary ?? undefined}
        onImageExpand={props.onImageExpand}
      />
    ) : paneModel.output !== null ? null : outputDetailLoading ? (
      <p role="status" className="omp-pane-note" data-waits>
        <T>Loading output…</T>
      </p>
    ) : detailQuery.error !== null && fetchesOutputDetails ? (
      <p role="alert" className="omp-pane-note" data-error>
        <T>Could not load the output.</T>
      </p>
    ) : subagentLiveContent ? (
      <pre className="omp-pane-output-text">{subagentLiveContent.text}</pre>
    ) : subagentItem !== null && summaryData.isRunning && rateLimited ? (
      <p className="omp-pane-note">
        <LiveViewPausedNote />
      </p>
    ) : null;

  const isBash =
    summaryData.toolName.toLowerCase() === "bash" ||
    entry.structuredPayload?.type === "command_execution";
  const terminalPreviewLines = !isTerminal
    ? undefined
    : paneModel.input?.kind === "diff"
      ? 40
      : isBash
        ? 20
        : summaryData.family === "read"
          ? undefined
          : paneModel.outputListing !== null
            ? 8
            : 3;
  const terminalInputPreviewLines =
    !isTerminal || paneModel.input === null
      ? undefined
      : paneModel.input.kind === "diff"
        ? 40
        : paneModel.input.kind === "command"
          ? 20
          : paneModel.input.kind === "file" || paneModel.input.kind === "cells"
            ? 12
            : undefined;
  const liveOutputText =
    summaryData.isRunning && !hideVideoFrames ? streamPreviewText(entry) : null;
  const liveOutputLines = liveOutputText ? liveOutputText.trimEnd().split(/\r?\n/) : [];
  const maxLiveLines = isBash ? 10 : 3;
  const liveOmittedCount =
    liveOutputLines.length > maxLiveLines ? liveOutputLines.length - maxLiveLines : 0;
  const visibleLiveLines =
    liveOmittedCount > 0 ? liveOutputLines.slice(-maxLiveLines) : liveOutputLines;

  const objectIsPath = compactReadPath !== null || summaryData.objectIsPath;
  const objectPath = !objectIsPath
    ? summaryData.object
    : summaryData.media
      ? fileDisplayName(summaryData.object)
      : formatStepPath(compactReadPath ?? summaryData.object, props.workspaceRoot);
  const objectSlash = objectIsPath
    ? Math.max(objectPath.lastIndexOf("/"), objectPath.lastIndexOf("\\"))
    : -1;
  // The directory has no flex basis, so it yields space first; the basename
  // ellipsizes only once it alone does not fit. Line counts never truncate.
  const objectText = summaryData.isWebSearch
    ? (nativeSearchData?.query ?? summaryData.object)
    : objectPath;
  const objectView = (
    <>
      {objectText.length > 0 ? (
        <span
          data-tool-object
          className={cn(
            "flex min-w-0 overflow-hidden",
            summaryData.isWebSearch ? "font-sans" : "font-mono",
          )}
        >
          {objectIsPath ? (
            <SharedTooltipTrigger
              render={<span className="flex min-w-0 overflow-hidden" />}
              label={compactReadPath ?? summaryData.object}
              variant="path"
            >
              <>
                {objectSlash >= 0 ? (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {objectPath.slice(0, objectSlash + 1)}
                  </span>
                ) : null}
                <span className="min-w-0 truncate font-semibold text-foreground/90">
                  {objectPath.slice(objectSlash + 1)}
                </span>
              </>
            </SharedTooltipTrigger>
          ) : (
            <span
              ref={summaryData.isWebSearch ? searchHeaderObjectRef : undefined}
              className="min-w-0 truncate text-muted-foreground"
            >
              {objectText}
            </span>
          )}
        </span>
      ) : null}
      {summaryData.diffStats ? (
        <span className="shrink-0 font-sans tabular-nums">
          {summaryData.diffStats.added > 0 ? (
            <span className="status-diff-added">+{summaryData.diffStats.added}</span>
          ) : null}
          {summaryData.diffStats.removed > 0 ? (
            <span className="ms-1 status-diff-removed">−{summaryData.diffStats.removed}</span>
          ) : null}
        </span>
      ) : null}
    </>
  );
  const headerObjectView = props.threadReadTitle === undefined ? objectView : null;
  const toolIconKey = summaryData.toolName
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, "_");
  const StepIcon = summaryData.media
    ? MEDIA_STEP_ICONS[summaryData.media]
    : (TOOL_STEP_ICON_BY_KIND[
        summaryData.isWebSearch || (toolIconKey === "read" && /^https?:/iu.test(summaryData.object))
          ? "web_search"
          : toolIconKey
      ] ?? TOOL_STEP_ICON_BY_KIND[summaryData.family]);
  // A tool with its own mark shows it as the step's glyph; only a step that has both keeps two.
  const identityIsGlyph =
    (!isTerminal || entry.toolSurface === "computer") &&
    StepIcon === undefined &&
    Boolean(props.icon);
  // KM and Minimal shine the whole live line (verb and object); Terminal's
  // legend shines the verb alone.
  const lineShine = !isTerminal && summaryData.isRunning;
  const verbShine = summaryData.isRunning && !lineShine;
  const verbView = (
    <>
      {props.icon && !identityIsGlyph ? (
        <span className="flex shrink-0 self-center" aria-hidden="true">
          {props.icon}
        </span>
      ) : null}
      <span
        className={cn(
          "shrink-0 font-sans font-medium text-foreground/90",
          verbShine && "live-tool-shine",
        )}
      >
        <ShimmerLayers active={verbShine} underlay>
          <RollingText text={summaryData.verb} data-tool-verb />
        </ShimmerLayers>
      </span>
    </>
  );
  // The last non-empty output line usually names the failure ("command not found").
  const failureLine = summaryData.failed
    ? (summaryData.failureSnippet
        ?.split(/\r?\n/)
        .map((line) => line.trim())
        .findLast((line) => line.length > 0) ?? null)
    : null;
  const isWaitingStep = StepIcon === ClockIcon;
  const statusGlyph = (
    <GlyphSwap
      state={stepState}
      enterFrom={readForm.reformedFrom}
      render={(state) =>
        state === "failed" ? (
          <XIcon className="size-3.5 status-failed-mark" />
        ) : state === "running" && identityIsGlyph && entry.toolSurface === "computer" ? (
          props.icon
        ) : state === "settled" || (state === "queued" && !summaryData.isRunning) ? (
          StepIcon ? (
            <StepIcon className="size-3.5" />
          ) : (
            (props.icon ?? <WrenchIcon className="size-3.5" />)
          )
        ) : isWaitingStep ? (
          <WaitClockGlyph className="size-3.5" />
        ) : summaryData.isWebSearch ? (
          <SpinningGlobe className="size-3.5" />
        ) : (
          <AsciiLoader />
        )
      }
      data-step-state={stepState}
      className="tool-status-gutter step-glyph mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
      aria-hidden="true"
    />
  );
  // An outcome reads as part of the line it describes: same size and baseline
  // as the object, after a quiet separator, never a separate column.
  const outcome =
    summaryData.failed && summaryData.exitCode !== undefined
      ? gt`Failed (exit ${{ code: summaryData.exitCode }})`
      : summaryData.failed
        ? gt`Failed`
        : summaryData.stopped
          ? gt`Stopped`
          : summaryData.isNoMatch
            ? gt`No matches`
            : null;
  const newOutcome = useChangedSinceMount(outcome);
  const rowMeta = (
    <>
      {summaryData.folder ? (
        <span data-tool-object className="tool-row-meta">
          <span aria-hidden="true">·</span>
          {summaryData.folder}
        </span>
      ) : null}
      {outcome ? (
        <span className={cn("tool-row-meta", newOutcome && "minimal-word-in")}>
          <span aria-hidden="true">·</span>
          {outcome}
        </span>
      ) : null}
    </>
  );
  // Minimal and Minimal+ keep every step on one line, so the intent trails it as a tag;
  // KM heads the step with it.
  const minimalLook = transcriptStyle === "minimal" || transcriptStyle === "minimal-plus";
  const stackedIntent = minimalLook ? undefined : summaryData.intent;
  const headerContent = (
    <>
      <div className="tool-header-left flex min-w-0 items-start gap-2">
        {statusGlyph}
        {/* The glyph is decorative; an outcome says so in the line. */}
        {outcome !== null ? null : (
          <span className="tool-state sr-only">
            {summaryData.isQueued ? (
              <T>Queued</T>
            ) : summaryData.isRunning ? (
              <T>Running</T>
            ) : (
              <T>Completed</T>
            )}
          </span>
        )}
        <div className="tool-heading min-w-0 flex-1">
          {stackedIntent ? (
            <div className="tool-intent truncate font-sans text-sm text-foreground">
              {stackedIntent}
            </div>
          ) : null}
          <div
            ref={summaryData.isRunning ? observeVisibleAnimation : undefined}
            className={cn(
              "flex min-w-0 items-baseline gap-1.5",
              stackedIntent ? "tool-heading-details text-xs text-muted-foreground" : "text-sm",
              lineShine && "live-tool-shine",
            )}
          >
            <ShimmerLayers active={lineShine} underlay>
              <span data-roll-line className="flex min-w-0 items-baseline gap-1.5">
                {verbView}
                {headerObjectView}
                {rowMeta}
                {summaryData.isWebSearch &&
                nativeSearchData !== null &&
                nativeSearchData.sources.length > 0 ? (
                  <FaviconStack
                    sources={nativeSearchData.sources}
                    active={summaryData.isRunning}
                    className="self-center"
                  />
                ) : null}
                <StepChevron open={cardDisclosure.open} />
                {/* Last, so Minimal can hold it against the line's right edge. */}
                {minimalLook ? <ToolIntentTag intent={summaryData.intent} /> : null}
              </span>
            </ShimmerLayers>
          </div>
          {failureLine ? (
            <div
              data-tool-failure-line
              className="truncate font-sans text-2xs text-muted-foreground"
            >
              {failureLine}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
  let bodyContent: ReactNode;
  if (nativeTodoPlan !== null) {
    bodyContent = (
      <div data-t3-part="native-todo-tool">
        <NativeTodoPane
          plan={nativeTodoPlan}
          runId={detailItem?.runId ?? null}
          bare={!isTerminal}
          {...(props.disclosureCache === undefined
            ? {}
            : { disclosureCache: props.disclosureCache })}
        />
        {failed ? (
          <p className="flex items-center gap-1.5 px-2.5 text-xs text-muted-foreground">
            <XIcon className="size-3 shrink-0 status-failed-mark" aria-hidden="true" />
            <T>Todo update failed. Showing the native-reported plan.</T>
          </p>
        ) : null}
      </div>
    );
  } else if (nativeWaitState !== null) {
    bodyContent = (
      <div data-t3-part="native-wait-tool">
        <NativeWaitingPane state={nativeWaitState} />
        {failed ? (
          <p className="flex items-center gap-1.5 px-2.5 text-xs text-muted-foreground">
            <XIcon className="size-3 shrink-0 status-failed-mark" aria-hidden="true" />
            <T>Wait failed.</T>
          </p>
        ) : null}
      </div>
    );
  } else if (nativeSearchData !== null) {
    bodyContent = (
      <div data-t3-part="native-search-tool">
        <NativeSearchPane
          data={nativeSearchData}
          {...(props.disclosureCache === undefined
            ? {}
            : { disclosureCache: props.disclosureCache })}
          cwd={props.cwd ?? props.workspaceRoot}
          failed={failed}
          queryIsTruncated={searchHeaderQueryIsTruncated}
        />
      </div>
    );
  } else {
    bodyContent = (
      <OmpToolPane
        model={paneModel}
        streamingArgs={(paneItem ?? detailWireItem)?.status === "pending"}
        running={summaryData.isRunning}
        inputActions={inputCopyAction}
        outputActions={canCopyOutput ? outputCopyAction : null}
        outputOverride={outputOverride}
        previewLines={terminalPreviewLines}
        inputPreviewLines={terminalInputPreviewLines}
        legend={
          isTerminal ? (
            <>
              {statusGlyph}
              <span className="omp-pane-legend-text">
                {summaryData.intent ? (
                  <span className="min-w-0 truncate">{summaryData.intent}</span>
                ) : (
                  <>
                    {verbView}
                    {objectView}
                  </>
                )}
              </span>
            </>
          ) : undefined
        }
      />
    );
  }

  return (
    <div
      className={cn(
        "tool-io-pane assistant-trace borderless-step-row",
        failed && "tool-output-error",
      )}
      id={`tool-${cardId}`}
      data-t3-part="tool-output"
      data-v2-item-type={entry.projectedItem?.item.type}
      data-v2-item-visibility={entry.projectedItem?.visibility}
      data-instant={cardDisclosure.instant || undefined}
      data-cell
      data-terminal-status={
        isTerminal ? (stepState === "settled" ? "success" : stepState) : undefined
      }
      data-terminal-bash={isTerminal && isBash ? "true" : undefined}
    >
      {/* OMP's transcript is just the panes: the pane frame carries the state. */}
      {isTerminal ? null : (
        <div className="tool-header">
          <button
            type="button"
            className="tool-header-disclosure"
            aria-expanded={cardDisclosure.open}
            aria-controls={cardBodyId}
            data-instant={cardDisclosure.instant || undefined}
            data-awaits-output={awaitsOutput || undefined}
            aria-label={[
              [summaryData.verb, objectText].filter(Boolean).join(" "),
              summaryData.folder,
              outcome ?? (summaryData.isQueued ? gt`Queued` : null),
              summaryData.intent,
            ]
              .filter(Boolean)
              .join(", ")}
            onClick={() => {
              props.onToggleEntry?.(cardDisclosure.open);
              cardDisclosure.toggle();
              syncLayout();
            }}
          >
            {headerContent}
          </button>
          {entry.toolSurface === "computer" &&
          props.detailSource?.kind === "projected" &&
          props.onImageExpand ? (
            <ComputerTraceThumbnail
              row={props.detailSource.projectedItem}
              environmentId={props.detailSource.environmentId}
              open={props.onImageExpand}
            />
          ) : null}
          {props.threadReadTitle === undefined ? null : (
            <span className="flex min-w-0 max-w-[45%] items-center text-sm">
              {props.threadReadTitle}
            </span>
          )}
        </div>
      )}
      {summaryData.isRunning && visibleLiveLines.length > 0 && !cardBodyOpen ? (
        <div
          data-tool-live-tail
          className="px-3 py-1.5 font-mono text-xs text-muted-foreground bg-muted/30 border-t border-border/40"
        >
          {liveOmittedCount > 0 ? (
            <div className="text-3xs text-muted-foreground/60 mb-0.5">
              … +{liveOmittedCount} lines
            </div>
          ) : null}
          <pre className="whitespace-pre-wrap leading-tight">{visibleLiveLines.join("\n")}</pre>
        </div>
      ) : null}
      <ActivityDisclosurePanel
        open={bodyOpen}
        instant={cardDisclosure.instant}
        id={cardBodyId}
        role="region"
        aria-label={
          summaryData.intent
            ? `${summaryData.toolName}: ${summaryData.intent}`
            : `${summaryData.toolName} details`
        }
        className="tool-body tool-io-body"
      >
        {bodyContent}
        {isTerminal && failureLine ? <p data-tool-failure-line>{failureLine}</p> : null}
      </ActivityDisclosurePanel>
    </div>
  );
}
