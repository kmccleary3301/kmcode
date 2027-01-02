import {
  readWorkJobs,
  isWaitTool,
  needsWorkReport,
  workElapsedMs,
  jobStatusLabel,
  type WorkJobs,
} from "@t3tools/client-runtime/work-log/background-work";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useMessageTimeFormatter } from "./useMessageTimeFormatter";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { ProviderIcon } from "../../components/ProviderIcon";
import { Button } from "../../components/ui/Button";
import { CopyTextButton } from "./CopyTextButton";
import { FoldedMessageCard } from "./FoldedMessageCard";
import { TodoDetails } from "./ThreadTodoPanel";
import { ProposedPlanCard } from "./ProposedPlanCard";
import {
  StepRail,
  TranscriptBody,
  TranscriptCaret,
  WorkLogLabel,
  WorkLogBlock,
  WorkLogIconSlot,
  WorkLogPressable,
  WorkLogRail,
} from "./work-log-layout";
import { QuestionAnswerHistory } from "./QuestionAnswerHistory";
import { McpSignInSheet, type McpSignInTarget } from "./McpSignInSheet";
import {
  CommandOutputNotice,
  ThreadCommandOutput,
  useCommandOutputStreaming,
} from "./thread-command-output";
import {
  getQuestionAnswerHistory,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages, plural, part } from "gt-react-native";
import { Image } from "expo-image";
import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import type { LegendListRef } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { useIsFocused } from "@react-navigation/native";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  type ColorValue,
  Pressable,
  StyleSheet,
  Text as RNText,
  useWindowDimensions,
  View,
} from "react-native";
import type { AssetImageDimensions } from "@t3tools/contracts/assets";
import {
  type EnvironmentId,
  type RunId,
  type ThreadId,
  type TurnItemId,
  MessageId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE } from "@t3tools/contracts/orchestrationV2";
import type { ToolActivityIcon } from "@t3tools/contracts/providerRuntime";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as DateTime from "effect/DateTime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { commandNotificationLabel } from "@t3tools/shared/toolActivity";
import { toolActivityFaviconUrl } from "@t3tools/shared/favicon";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import { useMarkdownCodeHighlight } from "./markdownCodeHighlightState";
import { EdgeFade } from "../../components/ui/EdgeFade";
import { highlightCommand, type HighlightedLines, withTokenStarts } from "../../lib/highlights";
import {
  commandHighlightLanguage,
  withVisibleControlCharacters,
} from "@t3tools/client-runtime/work-log/command-label";

import { ThreadWebSearchDetail } from "./ThreadWebSearchDetail";
import { webSearchDetail } from "./webSearchDetail";
import { EdgeFadeScroll } from "../../components/ui/EdgeFadeScroll";
import { AppText as Text, type AppTextProps } from "../../components/ui/AppText";
import { T3Wordmark } from "../../components/T3Wordmark";
import { AgentStepIcon, ThinkingIcon, type AgentStepGlyph } from "./AgentStepIcon";
import { BrowserAppIcon } from "./BrowserAppIcon";
import { useAppActive } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { THREAD_WORK_ROW_MIN_HEIGHT, type deriveThreadWorkLogSizing } from "../../lib/layout";
import {
  foldedMessageSummary,
  formatItemFullDetail,
  formatLiveThoughtPreview,
  type ThreadFeedActivity,
  type ThreadFeedStreamingTextSource,
  type WorkRowCopyRequest,
  readNativeTodoPlan,
  workEntryStep,
  workEntryRowLabel,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  isJsonToolText,
  readIrcNotice,
  stepThreadTarget,
  toolArgumentLanguage,
  toolCallLines,
  turnItemOutputImages,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import { useDeadlinePassed } from "../../lib/clock";
import { useDebouncedValue, useTurnItemDetail } from "../../state/queries";
import {
  resolveThreadWorkGroupInitialScroll,
  type ThreadWorkGroupScrollPosition,
} from "./thread-feed-scroll-position";
import type { TranscriptArrivals } from "./pending-thread-feed";
import {
  resolveWorkEntryToolPresentation,
  toolGroupAction,
  workEntryFileRow,
  type ToolGroupSummaryKind,
  workEntryViewedImageDimensions,
  workEntryViewedImagePath,
} from "@t3tools/client-runtime/work-log/presentation";
import { notificationChildThreadId } from "@t3tools/client-runtime/state/thread-execution";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { FilePreviewGallery } from "../../components/ui/FilePreviewGallery";
import { ThreadMarkdownImage } from "./ThreadMarkdownImage";
import Animated, {
  LayoutAnimationConfig,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useAssetUrl } from "../../state/assets";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { useOpenLinkedThread, useOpenLinkedThreadRead } from "./useOpenLinkedThread";
import { environmentThreadShells } from "../../state/threads";
import { environmentPresentations } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { WorkShimmer } from "./WorkShimmer";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { agentReturnStep, subagentNotificationLabel } from "./threadAgentsPresentation";
import { AgentReturnFooter, AgentReturnMark, useAgentAnswer } from "./SubagentRow";
import { subagentCardElapsed } from "./subagent-card-presentation";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  CLOCK_IN,
  DETAIL_IN,
  DisclosureTurn,
  useMobileMotion,
  FADE_IN,
  FADE_OUT,
  MotionSwap,
  STEP_SLIDE,
} from "../../components/ui/Motion";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { DiffCounts, ThreadFileChangeDiff } from "./thread-file-change-diff";
import { FileChangeNote, ThreadFileTurnDiff } from "./thread-file-turn-diff";
import {
  distinctFileFolderLabels,
  fileBaseName,
  hasThreadFileChangeContent,
  threadFileChangeCounts,
} from "./thread-file-change-diff-model";

const SHIMMER_ICON_AND_GAP_WIDTH = 30;
export const THREAD_DISCLOSURE_TRANSITION_MS = MOBILE_MOTION.enter;
type WorkContentIcon =
  | AppSymbolName
  | AgentStepGlyph
  | "browser"
  | "computer"
  | "device"
  | "t3-code"
  | "pull-request";

function WorkLogIcon(props: {
  readonly icon: WorkContentIcon;
  readonly color: ColorValue;
  readonly colorClassName?: string;
  readonly highlighted?: boolean;
}) {
  const colorClassName = props.highlighted ? "accent-foreground" : props.colorClassName;
  if (props.icon === "t3-code") {
    return (
      <T3Wordmark height={7} {...(colorClassName ? { colorClassName } : { color: props.color })} />
    );
  }
  if (
    props.icon === "thinking" ||
    props.icon === "image" ||
    props.icon === "video" ||
    props.icon === "audio"
  ) {
    return (
      <AgentStepIcon
        glyph={props.icon}
        size={16}
        {...(colorClassName ? { colorClassName } : { color: props.color })}
      />
    );
  }
  if (props.icon === "computer") {
    return (
      <BrowserAppIcon
        size={16}
        {...(colorClassName ? { colorClassName } : { color: props.color })}
      />
    );
  }
  return (
    <SymbolView
      name={
        props.icon === "pull-request"
          ? PullRequestGlyph.pullRequest
          : props.icon === "browser"
            ? { ios: "globe", android: "public" }
            : props.icon === "device"
              ? { ios: "iphone", android: "smartphone" }
              : props.icon
      }
      size={16}
      weight="medium"
      {...(colorClassName ? { tintColorClassName: colorClassName } : { tintColor: props.color })}
      type="monochrome"
    />
  );
}

export function ThreadDisclosureChevron(props: {
  readonly expanded: boolean;
  readonly collapsedDirection: "right" | "down";
  readonly size: number;
  readonly tintColor: ColorValue;
}) {
  return (
    <DisclosureTurn expanded={props.expanded} to={props.collapsedDirection === "right" ? 90 : 180}>
      <SymbolView
        name={props.collapsedDirection === "right" ? "chevron.right" : "chevron.down"}
        size={props.size}
        tintColor={props.tintColor}
        type="monochrome"
      />
    </DisclosureTurn>
  );
}

function ShimmerWorkContent(props: {
  readonly textClassName?: string;
  readonly compact?: boolean;
  readonly environmentId?: EnvironmentId;
  readonly highlighted: boolean;
  readonly icon: WorkContentIcon;
  readonly iconNode?: ReactNode;
  readonly iconSubtleColor: ColorValue;
  readonly label: string;
  readonly onTextLayout?: ComponentProps<typeof Text>["onTextLayout"];
  readonly showIcon: boolean;
  readonly themeAppearance?: "light" | "dark";
  readonly toolIcon?: ToolActivityIcon;
}) {
  return (
    <View className="flex-row items-center gap-1.5">
      {props.showIcon ? (
        <View className="h-6 w-6 shrink-0 items-center justify-center">
          {props.iconNode !== undefined ? (
            props.iconNode
          ) : props.toolIcon && props.environmentId ? (
            <ToolActivityIconView
              environmentId={props.environmentId}
              icon={props.toolIcon}
              fallback={props.icon}
              fallbackColor={props.iconSubtleColor}
              themeAppearance={props.themeAppearance ?? "light"}
            />
          ) : (
            <WorkLogIcon
              icon={props.icon}
              color={props.iconSubtleColor}
              highlighted={props.highlighted}
            />
          )}
        </View>
      ) : null}
      <Text
        className={cn(
          "min-w-0 shrink",
          props.compact ? "text-xs" : "text-sm",
          props.highlighted ? "text-foreground" : "text-foreground-muted",
          props.textClassName,
        )}
        numberOfLines={1}
        onTextLayout={props.onTextLayout}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function ShimmeringWorkContent(props: {
  readonly className?: string;
  readonly textClassName?: string;
  readonly compact?: boolean;
  readonly environmentId?: EnvironmentId;
  readonly icon: WorkContentIcon;
  readonly iconNode?: ReactNode;
  readonly iconSubtleColor: ColorValue;
  readonly label: string;
  readonly showIcon: boolean;
  readonly themeAppearance?: "light" | "dark";
  readonly toolIcon?: ToolActivityIcon;
}) {
  const [availableWidth, setAvailableWidth] = useState(0);
  const [textWidth, setTextWidth] = useState(0);
  const appIsActive = useAppActive();
  const { reduced: reducedMotion } = useMobileMotion();
  const screenIsFocused = useIsFocused();
  const contentWidth = Math.min(
    availableWidth,
    (props.showIcon ? SHIMMER_ICON_AND_GAP_WIDTH : 0) + Math.ceil(textWidth),
  );

  return (
    <View
      className={cn("min-w-0 flex-1 overflow-hidden", props.className)}
      onLayout={(event) => setAvailableWidth(event.nativeEvent.layout.width)}
    >
      <WorkShimmer
        active={!reducedMotion && appIsActive && screenIsFocused && contentWidth > 0}
        availableWidth={availableWidth}
        contentWidth={contentWidth}
        // A provider or site icon keeps its own colors.
        contentStart={
          props.showIcon && (props.iconNode !== undefined || props.toolIcon !== undefined)
            ? SHIMMER_ICON_AND_GAP_WIDTH
            : 0
        }
      >
        {(highlighted) => (
          <ShimmerWorkContent
            textClassName={props.textClassName}
            compact={props.compact}
            environmentId={props.environmentId}
            highlighted={highlighted}
            icon={props.icon}
            iconNode={props.iconNode}
            iconSubtleColor={props.iconSubtleColor}
            label={props.label}
            showIcon={props.showIcon}
            themeAppearance={props.themeAppearance}
            toolIcon={props.toolIcon}
            onTextLayout={
              highlighted
                ? undefined
                : (event) => setTextWidth(event.nativeEvent.lines[0]?.width ?? 0)
            }
          />
        )}
      </WorkShimmer>
    </View>
  );
}

function workRowSymbolName(icon: ThreadFeedActivity["icon"]): WorkContentIcon {
  switch (icon) {
    case "agent":
      return "robot";
    case "alert":
      return { ios: "exclamationmark.triangle", android: "error" };
    case "browser":
      return { ios: "safari", android: "public" };
    case "check":
      return { ios: "checkmark", android: "check" };
    case "clock":
      return "clock";
    case "plan":
      return "list.number";
    case "document":
      return "doc.text";
    case "eye":
    case "image":
    case "video":
    case "audio":
      return icon;
    case "command":
      return { ios: "terminal", android: "terminal" };
    case "computer":
      return "computer";
    case "code":
      return "chevron.left.forwardslash.chevron.right";
    case "edit":
      return { ios: "square.and.pencil", android: "edit" };
    case "globe":
      return { ios: "globe", android: "public" };
    case "search":
      return "magnifyingglass";
    case "stop":
      return "stop.fill";
    case "hammer":
      return { ios: "hammer", android: "construction" };
    case "lock":
      return { ios: "lock", android: "lock" };
    case "message":
      return { ios: "bubble.left", android: "chat_bubble" };
    case "warning":
      return { ios: "xmark", android: "close" };
    case "wrench":
      return { ios: "wrench", android: "build" };
    case "zap":
      return { ios: "bolt", android: "bolt" };
  }
}

const WORK_ROW_HEIGHT = THREAD_WORK_ROW_MIN_HEIGHT;
const WORK_LOG_BOTTOM_MARGIN = 3.5;
const WORK_GROUP_MAX_HEIGHT = 256;
// An open row holds a diff or output, which needs more room than a list of one-line rows.
const WORK_GROUP_OPEN_MAX_HEIGHT = 480;
const WORK_GROUP_EDGE_FADE_HEIGHT = 12;

export const WORK_GROUP_TOGGLE_HEIGHT = THREAD_WORK_ROW_MIN_HEIGHT;

function workLogRowsHeight(
  activities: ReadonlyArray<ThreadFeedActivity>,
  rowHeight = WORK_ROW_HEIGHT,
): number {
  return activities.length * rowHeight;
}

export function collapsedWorkLogHeight(
  activities: ReadonlyArray<ThreadFeedActivity>,
  continues = false,
): number {
  const bottomMargin = continues ? 0 : WORK_LOG_BOTTOM_MARGIN;
  if (activities.length === 0) {
    return 0;
  }
  if (activities[0]?.projectedItem.item.type === "subagent") {
    return bottomMargin + WORK_ROW_HEIGHT;
  }
  const height = workLogRowsHeight(activities);
  return (
    bottomMargin +
    (activities[0]?.groupedToolDetail ? Math.min(height, WORK_GROUP_MAX_HEIGHT) : height)
  );
}

export type ViewedImageRenderer = (
  path: string,
  storedSize: AssetImageDimensions | undefined,
  /** Defaults to the feed's content width, which an expanded row spans. */
  availableWidth?: number,
  /** Covers exactly this much instead of taking the picture's own shape. */
  frame?: AssetImageDimensions & { readonly onSize: (size: AssetImageDimensions) => void },
) => ReactNode;

export type RenderReasoning = (
  text: string,
  options?: {
    readonly sourceId?: MessageId;
    readonly copyThought?: boolean;
    readonly streaming?: boolean;
  },
) => ReactNode;

interface ThreadWorkLogProps {
  readonly continuesWorkLog?: boolean | undefined;
  readonly activities: ReadonlyArray<ThreadFeedActivity>;
  readonly anchorKey: string;
  readonly detailRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | null | undefined;
  readonly copiedRowId: string | null;
  readonly expandedRows: Readonly<Record<string, boolean>>;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly scrollPositions: Map<string, ThreadWorkGroupScrollPosition>;
  readonly iconSubtleColor: ColorValue;
  readonly edgeFadeColor: string;
  readonly themeAppearance: "light" | "dark";
  readonly onCopyRow: (request: WorkRowCopyRequest) => void;
  /** `groupId` is the group a lone call stands in for; it opens and closes with the row. */
  readonly onToggleRow: (rowId: string, anchorKey: string, groupId?: string) => void;
  readonly renderImage: ViewedImageRenderer;
  readonly renderReasoning: RenderReasoning;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}

export function ThreadWorkLog(props: ThreadWorkLogProps) {
  const terminal = useAppearancePreferences().transcriptStyle === "terminal";
  const messages = useMessages();
  const fileRows = useMemo(() => {
    const rows = props.activities.flatMap((activity) => {
      const file = workEntryFileRow(activity.workEntry, messages);
      return file === undefined ? [] : [{ id: activity.id, ...file }];
    });
    const folders = distinctFileFolderLabels(rows.map((row) => row.path));
    return new Map(rows.map((row, index) => [row.id, { ...row, folder: folders[index] ?? "" }]));
  }, [messages, props.activities]);
  const fetchTurnItem = useAtomQueryRunner(orchestrationEnvironment.turnItem, {
    reportFailure: false,
  });
  const handleCopyRow = (request: Omit<WorkRowCopyRequest, "fetchTurnItem">) => {
    props.onCopyRow({
      ...request,
      fetchTurnItem: async (input, signal) => {
        const result = await fetchTurnItem(
          { environmentId: props.environmentId, input },
          { signal },
        );
        return result._tag === "Success" ? result.value.item : null;
      },
    });
  };
  const renderRow = (row: ThreadFeedActivity) => (
    <ThreadWorkLogRow
      key={row.id}
      row={row}
      file={fileRows.get(row.id)}
      workspaceRoot={props.workspaceRoot}
      railAbove={!terminal && row.id !== props.activities[0]?.id}
      railBelow={!terminal && row.id !== props.activities.at(-1)?.id}
      anchorKey={props.anchorKey}
      copied={props.copiedRowId === row.id}
      detailRef={props.detailRef}
      expanded={props.expandedRows[row.id] ?? false}
      environmentId={props.environmentId}
      iconSubtleColor={props.iconSubtleColor}
      onCopyRow={handleCopyRow}
      onToggleRow={props.onToggleRow}
      renderImage={props.renderImage}
      renderReasoning={props.renderReasoning}
      onPressPreview={props.onPressPreview}
      rowSizing={props.rowSizing}
      themeAppearance={props.themeAppearance}
    />
  );

  if (props.activities.length === 0) {
    return null;
  }

  const plan = props.activities[0]?.projectedItem.item;
  if (plan?.type === "proposed_plan") {
    return (
      <ProposedPlanCard
        environmentId={props.environmentId}
        workspaceRoot={props.workspaceRoot}
        markdown={plan.markdown}
        renderMarkdown={(text) =>
          props.renderReasoning(text, { sourceId: MessageId.make(plan.id) })
        }
      />
    );
  }

  if (props.rowSizing.minimal) {
    return (
      <View style={props.activities[0]?.groupedToolDetail ? { paddingStart: 24 } : undefined}>
        {props.activities.map(renderRow)}
      </View>
    );
  }

  if (
    props.activities[0]?.groupedToolDetail &&
    props.activities.every((row) => row.projectedItem.item.type === "reasoning")
  ) {
    return (
      <WorkLogBlock continues={props.continuesWorkLog}>
        <ThreadReasoningGroup
          activities={props.activities}
          detailRef={props.detailRef}
          environmentId={props.environmentId}
          edgeFadeColor={props.edgeFadeColor}
          renderReasoning={props.renderReasoning}
        />
      </WorkLogBlock>
    );
  }

  return (
    <WorkLogBlock continues={props.continuesWorkLog}>
      {props.activities[0]?.groupedToolDetail ? (
        <ThreadWorkGroupList
          activities={props.activities}
          edgeFadeColor={props.edgeFadeColor}
          expandedRows={props.expandedRows}
          groupId={props.anchorKey}
          rowSizing={props.rowSizing}
          scrollPositions={props.scrollPositions}
          renderRow={renderRow}
        />
      ) : (
        props.activities.map(renderRow)
      )}
    </WorkLogBlock>
  );
}

function ThreadReasoningGroupEntry(props: {
  readonly row: ThreadFeedActivity;
  readonly detailRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly renderReasoning: RenderReasoning;
}) {
  const gt = useGT();
  const reasoning =
    props.row.projectedItem.item.type === "reasoning" ? props.row.projectedItem.item : null;
  const liveReasoningText = useAtomValue(
    props.row.lifecycleStatus === "inProgress" && reasoning?.streaming && props.detailRef != null
      ? environmentThreadDetails.reasoningTextAtom(props.detailRef, reasoning.id)
      : NO_STREAMING_TEXT,
  );
  const fetchedDetail = useTurnItemDetail(
    props.row.fetchesDetail
      ? { environmentId: props.environmentId, row: props.row.projectedItem }
      : null,
  );
  const fetchedItem = fetchedDetail.data?.item;
  const fetchedReasoning = fetchedItem?.type === "reasoning" ? fetchedItem : null;
  const text =
    fetchedReasoning !== null
      ? fetchedReasoning.text
      : (liveReasoningText ?? props.row.workEntry.detail ?? "");
  const status =
    !props.row.fetchesDetail || fetchedReasoning !== null
      ? null
      : fetchedDetail.error
        ? gt`Couldn't load output: ${{ error: fetchedDetail.error }}`
        : fetchedDetail.data
          ? gt`Output is no longer available.`
          : gt`Loading output…`;
  return (
    <View>
      {text
        ? props.renderReasoning(text, {
            copyThought: status === null,
            streaming: liveReasoningText !== null && fetchedReasoning === null,
          })
        : null}
      {status ? (
        <Text className="mt-1 font-mono text-2xs leading-normal text-foreground-muted">
          {status}
        </Text>
      ) : null}
    </View>
  );
}

function ThreadReasoningGroup(props: {
  readonly activities: ReadonlyArray<ThreadFeedActivity>;
  readonly detailRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly edgeFadeColor: string;
  readonly renderReasoning: RenderReasoning;
}) {
  const scrollOffset = useSharedValue(0);
  const contentHeight = useSharedValue(0);
  const viewportHeight = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollOffset.set(event.contentOffset.y);
  });
  const bottomFadeStyle = useAnimatedStyle(() => ({
    opacity: Math.min(
      1,
      Math.max(0, contentHeight.value - viewportHeight.value - scrollOffset.value) /
        WORK_GROUP_EDGE_FADE_HEIGHT,
    ),
  }));

  return (
    <View className="ml-7">
      <Animated.ScrollView
        nestedScrollEnabled
        className="max-h-96"
        contentContainerClassName="py-1"
        scrollEventThrottle={16}
        onScroll={onScroll}
        onLayout={(event) => {
          viewportHeight.set(event.nativeEvent.layout.height);
        }}
        onContentSizeChange={(_width, height) => {
          contentHeight.set(height);
        }}
      >
        {props.activities.map((row) => (
          <ThreadReasoningGroupEntry
            key={row.id}
            row={row}
            detailRef={props.detailRef}
            environmentId={props.environmentId}
            renderReasoning={props.renderReasoning}
          />
        ))}
      </Animated.ScrollView>
      <Animated.View
        pointerEvents="none"
        className="absolute inset-x-0 bottom-0"
        style={[{ height: WORK_GROUP_EDGE_FADE_HEIGHT }, bottomFadeStyle]}
      >
        <EdgeFade className="flex-1" color={props.edgeFadeColor} edge="bottom" />
      </Animated.View>
    </View>
  );
}

const WORK_GROUP_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: { dataAppend: true },
} as const;

function ThreadWorkGroupList(props: {
  readonly activities: ReadonlyArray<ThreadFeedActivity>;
  readonly edgeFadeColor: string;
  readonly expandedRows: Readonly<Record<string, boolean>>;
  readonly groupId: string;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly scrollPositions: Map<string, ThreadWorkGroupScrollPosition>;
  readonly renderRow: (row: ThreadFeedActivity) => ReactNode;
}) {
  const estimatedRowsHeight = workLogRowsHeight(
    props.activities,
    props.rowSizing.estimatedRowHeight,
  );
  const savedPosition = props.scrollPositions.get(props.groupId);
  const initialPosition = props.activities.some((row) => row.id === savedPosition?.rowId)
    ? savedPosition
    : undefined;
  const initialScrollIndex = resolveThreadWorkGroupInitialScroll(props.activities, initialPosition);
  const listRef = useRef<LegendListRef>(null);
  const previousTextSize = useRef(props.rowSizing.textSizeKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the list's cached row sizes when the text size changes
  useLayoutEffect(() => {
    if (previousTextSize.current === props.rowSizing.textSizeKey) return;
    previousTextSize.current = props.rowSizing.textSizeKey;
    listRef.current?.clearCaches({ mode: "sizes" });
  }, [props.rowSizing.textSizeKey]);
  const loadedRef = useRef(false);
  const [contentHeight, setContentHeight] = useState(estimatedRowsHeight);
  const hasOpenRow = props.activities.some((row) => props.expandedRows[row.id]);
  const height = Math.min(
    contentHeight,
    hasOpenRow ? WORK_GROUP_OPEN_MAX_HEIGHT : WORK_GROUP_MAX_HEIGHT,
  );
  const scrollOffset = useSharedValue(initialPosition?.scrollOffset ?? 0);
  const sharedValues = { scrollOffset };

  // Each edge fades only while content continues past it. Scroll offset stays
  // on the UI thread; only content-size changes update React state.
  const topFadeStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, scrollOffset.value) / WORK_GROUP_EDGE_FADE_HEIGHT),
  }));
  const bottomFadeStyle = useAnimatedStyle(() => ({
    opacity: Math.min(
      1,
      Math.max(0, contentHeight - height - scrollOffset.value) / WORK_GROUP_EDGE_FADE_HEIGHT,
    ),
  }));
  const rememberPosition = (scroll: number) => {
    if (!loadedRef.current) return;
    const position = listRef.current?.anchorVisibleContent({ hold: false });
    if (!position) return;
    props.scrollPositions.set(props.groupId, {
      rowId: position.key,
      offsetWithinRow: position.offset,
      scrollOffset: scroll,
    });
  };
  const handleMetricsChange = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    setContentHeight(Math.max(1, metrics.contentLength));
    rememberPosition(metrics.scroll);
  };
  const handleReady = () => {
    loadedRef.current = true;
    handleMetricsChange();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to LegendList's totalSize state to report content height in the same commit
  useLayoutEffect(() => {
    const state = listRef.current?.getState();
    if (!state) return;
    handleMetricsChange();
    const stops = [
      state.listen("totalSize", handleMetricsChange),
      state.listen("footerSize", handleMetricsChange),
      state.listen("headerSize", handleMetricsChange),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [handleMetricsChange]);
  const getFixedItemSize = (row: ThreadFeedActivity) =>
    props.expandedRows[row.id] || props.rowSizing.fixedRowHeight === undefined
      ? undefined
      : props.rowSizing.fixedRowHeight;
  const renderItem = ({ item }: { item: ThreadFeedActivity }) => props.renderRow(item);

  return (
    <View style={{ height, overflow: "hidden" }}>
      {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- Nested in a fixed-height card inside the thread feed, which owns the header's scroll view. */}
      <AnimatedLegendList
        ref={listRef}
        data={props.activities}
        dataKey={props.groupId}
        keyExtractor={workLogRowKey}
        estimatedItemSize={props.rowSizing.estimatedRowHeight}
        estimatedListSize={{ height, width: 0 }}
        showImmediately={
          initialScrollIndex === undefined && props.rowSizing.fixedRowHeight !== undefined
        }
        getFixedItemSize={getFixedItemSize}
        initialScrollIndex={initialScrollIndex}
        recycleItems={false}
        extraData={props.renderRow}
        renderItem={renderItem}
        sharedValues={sharedValues}
        onReady={handleReady}
        onScroll={handleMetricsChange}
        onLayout={handleMetricsChange}
        maintainScrollAtEnd={WORK_GROUP_MAINTAIN_SCROLL_AT_END}
        maintainScrollAtEndThreshold={1 / Math.max(1, height)}
        maintainVisibleContentPosition
        nestedScrollEnabled
        directionalLockEnabled
        showsVerticalScrollIndicator
        scrollsToTop={false}
        bounces={false}
        keyboardShouldPersistTaps="handled"
        style={{ height }}
      />
      <Animated.View
        pointerEvents="none"
        className="absolute inset-x-0 top-0"
        style={[{ height: WORK_GROUP_EDGE_FADE_HEIGHT }, topFadeStyle]}
      >
        <EdgeFade className="flex-1" color={props.edgeFadeColor} edge="top" />
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        className="absolute inset-x-0 bottom-0"
        style={[{ height: WORK_GROUP_EDGE_FADE_HEIGHT }, bottomFadeStyle]}
      >
        <EdgeFade className="flex-1" color={props.edgeFadeColor} edge="bottom" />
      </Animated.View>
    </View>
  );
}

function workLogRowKey(row: ThreadFeedActivity): string {
  return row.id;
}

function WorkspacePreparationRetryButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly inline?: boolean;
}) {
  const retryable = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, props.threadId)),
    (thread) => {
      const projection = thread?.projection;
      const run = projection?.runs.find((candidate) => candidate.id === props.runId);
      return (
        projection !== undefined &&
        run !== undefined &&
        workspacePreparationRetryRunIds([run], projection.turnItems).has(run.id)
      );
    },
  );
  const gt = useGT();
  const retry = useAtomCommand(threadEnvironment.retryWorkspacePreparation, "retry setup");
  const [busy, setBusy] = useState(false);
  if (!retryable) return null;
  return (
    <View className={props.inline ? "shrink-0" : "ml-7 mt-2"}>
      <Button
        label={gt`Retry`}
        tone="secondary"
        accessibilityLabel={gt`Retry workspace preparation`}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void Haptics.selectionAsync();
          void retry({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, runId: props.runId },
          }).finally(() => setBusy(false));
        }}
        icon="arrow.clockwise"
      />
    </View>
  );
}

function ToolCodeText({
  code,
  language,
  theme,
}: {
  readonly code: string;
  readonly language: "typescript" | "html" | "json";
  readonly theme: "light" | "dark";
}) {
  const lines = useMarkdownCodeHighlight({ code, language, theme, enabled: true });
  return <HighlightedCodeText code={code} lines={lines} />;
}

export function CommandCodeText({
  command,
  theme,
  ...textProps
}: Pick<AppTextProps, "className" | "numberOfLines" | "onTextLayout"> & {
  readonly command: string;
  readonly theme: "light" | "dark";
}) {
  const code = withVisibleControlCharacters(command.trim());
  const lines = useMemo(
    () => highlightCommand(code, commandHighlightLanguage(code), theme),
    [code, theme],
  );
  return <HighlightedCodeText code={code} lines={lines} {...textProps} />;
}

function HighlightedCodeText({
  code,
  lines,
  className,
  ...textProps
}: Pick<AppTextProps, "className" | "numberOfLines" | "onTextLayout"> & {
  readonly code: string;
  readonly lines: HighlightedLines | null;
}) {
  const highlighted = (lines ? withTokenStarts(lines) : undefined)?.flatMap((line, lineIndex) => {
    const separator = lineIndex > 0 ? "\n" : "";
    return [
      separator,
      ...line.map(({ token, start }) => {
        // Plain RN Text inherits the mono font; AppText would reset it to sans.
        return (
          <RNText key={start} style={token.color ? { color: token.color } : undefined}>
            {token.content}
          </RNText>
        );
      }),
    ];
  });
  return (
    <Text
      selectable
      className={cn("font-mono text-2xs leading-normal text-foreground", className)}
      {...textProps}
    >
      {highlighted ?? code}
    </Text>
  );
}

// Rows that aren't sign-in notices read this, so every row reads an atom.
const NOT_SIGNED_IN = Atom.make(false);
const NO_SETTINGS = Atom.make<ServerSettings | null>(null);
const NO_STREAMING_TEXT = Atom.make<string | null>(null);
const NO_TARGET = Atom.make(null);
const selectShellTitle = (shell: { readonly title: string } | null) =>
  shell === null ? null : shell.title.trim();

function ThreadReadWorkLogLink(props: {
  readonly target: ScopedThreadRef;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly title: string;
  readonly linked: boolean;
  readonly checkLinked: boolean;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const open = useOpenLinkedThread();
  const openLinked = useOpenLinkedThreadRead();
  const links = useLinkedEnvironments(
    props.checkLinked ? props.sourceEnvironmentId : null,
    props.checkLinked ? [props.target.environmentId] : [],
  );
  const label = links.get(props.target.environmentId);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={gt`Open thread ${{ title: props.title }}`}
      hitSlop={6}
      className="size-7 shrink-0 items-center justify-center rounded-md active:bg-subtle"
      onPress={() => {
        if (props.linked || label !== undefined) {
          openLinked(
            props.target,
            {
              viaEnvironmentId: props.sourceEnvironmentId,
              label: label ?? props.target.environmentId,
            },
            props.title,
          );
        } else {
          open(props.target);
        }
      }}
    >
      <SymbolView name="arrow.up.right" size={12} tintColor={props.iconColor} type="monochrome" />
    </Pressable>
  );
}

/** What the live row said when this thought took its place, and how far it had faded in. */
export const PreviousThinkingLabel = createContext<
  { readonly label: string | undefined; readonly level: number } | undefined
>(undefined);

/** Whether the one-line preview already shows a whole thought. Guesses wide, so a doubt still opens. */
function thoughtFitsRow(text: string, windowWidth: number, fontSize: number) {
  const thought = text.trim();
  const room = Math.min(windowWidth, 412) - 90;
  return /^[\x20-\u024f]+$/u.test(thought) && thought.length * fontSize * 0.48 <= room;
}

const LABEL_FILLS = { flex: 1, minWidth: 0 } as const;
const LABEL_HUGS = { flexShrink: 1, minWidth: 0 } as const;

function IrcMessage(props: {
  readonly message: NonNullable<ReturnType<typeof readIrcNotice>>;
  readonly at: DateTime.Utc;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly renderReasoning: RenderReasoning;
}) {
  const gt = useGT();
  const formatTime = useMessageTimeFormatter();
  const { from, body } = props.message;
  return (
    <View className="items-end">
      <FoldedMessageCard
        label={from}
        summary={foldedMessageSummary(body)}
        expanded={props.expanded}
        onToggle={props.onToggle}
        footer={
          <View className="flex-row items-center justify-end gap-1">
            <Text className="text-xs tabular-nums text-foreground-muted">
              {formatTime(DateTime.formatIso(props.at))}
            </Text>
            <CopyTextButton
              accessibilityLabel={gt`Copy message`}
              text={body}
              buttonSize={44}
              iconSize={16}
            />
          </View>
        }
      >
        {props.renderReasoning(body, { streaming: false })}
      </FoldedMessageCard>
    </View>
  );
}

const ThreadWorkLogRow = function ThreadWorkLogRow(
  props: Omit<
    ThreadWorkLogProps,
    | "continuesWorkLog"
    | "activities"
    | "copiedRowId"
    | "edgeFadeColor"
    | "expandedRows"
    | "onCopyRow"
    | "scrollPositions"
  > & {
    readonly row: ThreadFeedActivity;
    readonly railAbove: boolean;
    readonly railBelow: boolean;
    readonly file:
      | { readonly verb: string; readonly path: string; readonly folder: string }
      | undefined;
    readonly copied: boolean;
    readonly expanded: boolean;
    readonly onCopyRow: (request: Omit<WorkRowCopyRequest, "fetchTurnItem">) => void;
  },
) {
  const { row, expanded } = props;
  const { appearance, transcriptStyle, density, messageFontFamily } = useAppearancePreferences();
  const { width, fontScale } = useWindowDimensions();
  const { minimal, large, stack } = props.rowSizing;
  // Minimal rows are lines of text, so what became of a step reads on right after it.
  const hugs = minimal && !stack;
  const labelSlot = hugs ? LABEL_HUGS : LABEL_FILLS;
  const { reduced } = useMobileMotion();
  const terminal = transcriptStyle === "terminal";
  const gt = useGT();
  const messages = useMessages();
  const serverIcon = useMcpServerIcon(row.workEntry.toolSource?.key);
  const openLinkedThread = useOpenLinkedThread();
  const readTarget = stepThreadTarget(row.projectedItem.item, props.environmentId);
  const readRef = readTarget?.ref ?? null;
  const remoteRead = readRef !== null && readRef.environmentId !== props.environmentId;
  const targetConnectionPhase = useAtomValue(
    remoteRead ? environmentPresentations.presentationAtom(readRef.environmentId) : NO_TARGET,
    (environment) => environment?.connection.phase ?? null,
  );
  const targetConnected = targetConnectionPhase === "connected";
  const readShellTitle = useAtomValue(
    readRef === null ? NO_TARGET : environmentThreadShells.quietThreadShellAtom(readRef),
    selectShellTitle,
  );
  const readTitleLookup = useEnvironmentQuery(
    readRef && readShellTitle === null && (!remoteRead || targetConnected)
      ? orchestrationEnvironment.threadTitles({
          environmentId: readRef.environmentId,
          input: { threadIds: [readRef.threadId] },
        })
      : null,
  );
  const lookedUpTitle = readRef ? readTitleLookup.data?.[readRef.threadId] : undefined;
  const readTitle =
    readShellTitle ||
    (typeof lookedUpTitle === "string" ? lookedUpTitle.trim() : "") ||
    readTarget?.title;

  // A follow-up can reuse the same child thread. Match this task first, as on desktop.
  const item = row.projectedItem.item;
  const notifiedSubagentThreadId =
    item.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  const taskIds =
    item.type === "notification" && item.source.kind === "delegated_task"
      ? item.source.taskIds
      : undefined;
  const hasAgentTarget = notifiedSubagentThreadId !== undefined || !!taskIds?.length;
  const notifiedAgent = useAtomValue(
    !hasAgentTarget
      ? NO_TARGET
      : environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, item.threadId)),
    (thread) =>
      thread?.projection.subagents.find((agent) =>
        taskIds?.length
          ? taskIds.includes(agent.id)
          : agent.childThreadId === notifiedSubagentThreadId,
      ) ?? null,
  );
  const agentLabel =
    !hasAgentTarget || item.type !== "notification"
      ? null
      : subagentNotificationLabel(notifiedAgent, item.outcome, messages);
  const locale = useFormattingLocale();
  const agentReturn =
    minimal && hasAgentTarget && item.type === "notification"
      ? agentReturnStep(
          notifiedAgent,
          item.outcome,
          notifiedAgent?.completedAt
            ? subagentCardElapsed([notifiedAgent], 0, messages, locale)
            : null,
          messages,
        )
      : null;
  const agentAnswers = agentReturn !== null && !!notifiedAgent?.result?.trim();
  const { answer: agentAnswer, ready: agentReady } = useAgentAnswer(
    props.environmentId,
    agentAnswers ? notifiedAgent : null,
    expanded,
  );
  const agentThreadId = notifiedSubagentThreadId ?? notifiedAgent?.childThreadId ?? undefined;
  const opensAgent = notifiedSubagentThreadId !== undefined && !agentAnswers;
  const openAgent = () => {
    if (agentThreadId === undefined) return;
    openLinkedThread({
      environmentId: String(props.environmentId),
      threadId: String(agentThreadId),
    });
  };

  const canSignInToMcp = useAtomValue(
    threadEnvironment.mcpSignInStart.permissionAtom(props.environmentId),
  );
  const [mcpSignInOpen, setMcpSignInOpen] = useState(false);
  const signInNotice = row.projectedItem.item;
  const mcpSignedIn = useAtomValue(
    signInNotice.type === "system_notice" && signInNotice.mcpSignIn !== undefined
      ? threadEnvironment.mcpSignedInAtom(props.environmentId, {
          threadId: signInNotice.threadId,
          server: signInNotice.mcpSignIn.server,
          noticeAt: DateTime.toEpochMillis(signInNotice.updatedAt),
        })
      : NOT_SIGNED_IN,
  );
  const noticeSettings = useAtomValue(
    signInNotice.type === "system_notice" && signInNotice.mcpSignIn !== undefined
      ? serverEnvironment.settingsValueAtom(props.environmentId)
      : NO_SETTINGS,
  );
  const mcpTurnedOff =
    noticeSettings !== null &&
    signInNotice.type === "system_notice" &&
    signInNotice.mcpSignIn !== undefined &&
    isAgentMcpServerOff(noticeSettings, signInNotice.mcpSignIn.server);
  const streamsOutput =
    useCommandOutputStreaming(props.environmentId) &&
    row.projectedItem.item.type === "command_execution";
  // The server sends an edit's text only when asked for it.
  const fetchesChange =
    row.projectedItem.item.type === "file_change" &&
    !hasThreadFileChangeContent(row.projectedItem.item);
  const fetchedDetail = useTurnItemDetail(
    (expanded && (row.fetchesDetail || fetchesChange) && !streamsOutput) || needsWorkReport(item)
      ? { environmentId: props.environmentId, row: row.projectedItem }
      : null,
  );
  const fetchedItem = fetchedDetail.data?.item ?? null;
  const shownItem = fetchedItem ?? row.projectedItem.item;
  const pending = useAtomValue(
    row.lifecycleStatus === "inProgress" && (item.type === "command_execution" || isWaitTool(item))
      ? environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(props.environmentId, item.threadId),
        )
      : NO_TARGET,
    (shell) => shell?.pendingBackgroundTasks,
  );
  const snapshot = readWorkJobs(shownItem, undefined, pending);
  const lifecycle = useAtomValue(
    snapshot?.jobs.length && props.detailRef
      ? environmentThreadDetails.threadAtom(props.detailRef)
      : NO_TARGET,
    (thread) => thread?.projection.turnItems,
  );
  const work = lifecycle ? readWorkJobs(shownItem, lifecycle, pending) : snapshot;
  const previous = useContext(PreviousThinkingLabel);
  const previousLabel = previous?.label;
  const reasoning = row.projectedItem.item.type === "reasoning" ? row.projectedItem.item : null;
  const liveReasoningText = useAtomValue(
    row.lifecycleStatus === "inProgress" && reasoning?.streaming && props.detailRef != null
      ? environmentThreadDetails.reasoningTextAtom(props.detailRef, reasoning.id)
      : NO_STREAMING_TEXT,
  );
  const failureItem = row.projectedItem.item;
  if (failureItem.type === "error" && failureItem.status === "failed") {
    const warning = failureItem.failure.class === "usage_limit";
    const resetAt = failureItem.failure.resetAt;
    // The reset time is the viewer's local time; naming the zone keeps it unambiguous.
    const resetTime = resetAt
      ? `${new Date(resetAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })} (${new Intl.DateTimeFormat().resolvedOptions().timeZone})`
      : null;
    const label = warning
      ? resetTime
        ? gt`Usage limit reached. Retry after ${{ resetTime }}.`
        : gt`Usage limit reached.`
      : row.summary;
    const failedAt = <FailureTime at={row.createdAt} minimal={minimal} />;
    const errorRow = (
      <WorkLogPressable
        rowSizing={props.rowSizing}
        accessibilityLabel={
          warning
            ? label
            : gt`${{ summary: row.summary }}: ${{ message: failureItem.failure.message }}`
        }
        accessibilityHint={gt`Long press to copy.`}
        onLongPress={() => props.onCopyRow({ row, fetchedItem: null, isRead: false })}
      >
        <View className="flex-1 py-1">
          <View className={minimal ? "flex-row gap-[8px]" : "flex-row items-center gap-1.5"}>
            <WorkLogIconSlot minimal={minimal}>
              <WorkLogIcon
                icon="exclamationmark.circle"
                color={props.iconSubtleColor}
                colorClassName={warning ? "accent-warning-foreground" : "accent-danger-foreground"}
              />
            </WorkLogIconSlot>
            <Text
              className={
                warning
                  ? "min-w-0 flex-1 font-t3-medium text-sm text-warning-foreground"
                  : "min-w-0 flex-1 font-t3-medium text-sm text-danger-foreground"
              }
            >
              {label}
            </Text>
            {props.copied ? (
              <Text className="pr-1 font-t3-medium text-3xs text-success">
                <T>Copied</T>
              </Text>
            ) : null}
            {minimal ? null : failedAt}
          </View>
          {!warning ? (
            <Text
              selectable
              className={minimal ? "ml-[24px] text-sm text-step" : "ml-7 text-sm text-foreground"}
            >
              {failureItem.failure.message}
            </Text>
          ) : null}
          {minimal ? <View className="ml-[24px] mt-0.5 flex-row">{failedAt}</View> : null}
          {failureItem.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE &&
          failureItem.runId !== null ? (
            <WorkspacePreparationRetryButton
              environmentId={props.environmentId}
              threadId={failureItem.threadId}
              runId={failureItem.runId}
            />
          ) : null}
        </View>
      </WorkLogPressable>
    );
    const verificationUrl = failureItem.failure.verificationUrl;
    return verificationUrl === undefined ? (
      errorRow
    ) : (
      <View>
        {errorRow}
        <View className="ml-7 mt-1.5 pb-1">
          <Button
            label={gt`Verify Google account`}
            size="compact"
            tone="secondary"
            onPress={() => void tryOpenExternalUrl(verificationUrl, "provider-auth")}
          />
        </View>
      </View>
    );
  }
  const notice = row.projectedItem.item;
  const irc = notice.type === "system_notice" ? readIrcNotice(notice) : null;
  if (irc) {
    return (
      <IrcMessage
        message={irc}
        at={notice.updatedAt}
        expanded={expanded}
        onToggle={() => props.onToggleRow(row.id, props.anchorKey, row.groupStandIn?.groupId)}
        renderReasoning={props.renderReasoning}
      />
    );
  }
  const mcpSignInTarget: McpSignInTarget | null =
    canSignInToMcp &&
    notice.type === "system_notice" &&
    notice.mcpSignIn !== undefined &&
    notice.providerThreadId !== null
      ? {
          threadId: notice.threadId,
          providerThreadId: notice.providerThreadId,
          server: notice.mcpSignIn.server,
        }
      : null;
  // Signed in or turned off, the notice is an ordinary row again.
  const opensMcpSignIn = mcpSignInTarget !== null && !mcpSignedIn && !mcpTurnedOff;
  // A sign-in notice opens its sheet instead; a nested button would be out of VoiceOver's reach.
  const todo = minimal ? readNativeTodoPlan(shownItem) : null;
  const canExpand =
    (row.canExpand || todo !== null || agentAnswers) &&
    !opensAgent &&
    !opensMcpSignIn &&
    !(
      minimal &&
      reasoning &&
      !row.live &&
      !reasoning.textOmitted &&
      thoughtFitsRow(reasoning.text, width, appearance.baseFontSize * fontScale)
    );
  const fetchedReasoning = fetchedItem?.type === "reasoning" ? fetchedItem : null;
  const reasoningText = reasoning
    ? fetchedReasoning !== null
      ? fetchedReasoning.text
      : (liveReasoningText ?? reasoning.text)
    : null;
  const workEntry =
    liveReasoningText !== null && liveReasoningText !== row.workEntry.detail
      ? { ...row.workEntry, detail: liveReasoningText }
      : row.workEntry;
  const reasoningStatus =
    !expanded || reasoning === null || !row.fetchesDetail || fetchedReasoning !== null
      ? null
      : fetchedDetail.error
        ? gt`Couldn't load output: ${{ error: fetchedDetail.error }}`
        : fetchedDetail.data
          ? gt`Output is no longer available.`
          : gt`Loading output…`;
  const isRead = toolGroupAction(row.workEntry) === "read";
  const call =
    expanded && !isRead && shownItem.type === "command_execution"
      ? toolCallLines({ command: shownItem.input })
      : expanded && !isRead && shownItem.type === "dynamic_tool"
        ? toolCallLines({ args: shownItem.input })
        : expanded && shownItem.type === "file_search"
          ? toolCallLines({ args: { pattern: shownItem.pattern } })
          : expanded && shownItem.type === "web_search"
            ? toolCallLines({ args: { query: shownItem.patterns?.join(", ") } })
            : null;
  const fileChange = shownItem.type === "file_change" ? shownItem : null;
  const failedExitCode =
    call && shownItem.type === "command_execution" && shownItem.exitCode
      ? shownItem.exitCode
      : null;
  const fullDetail =
    expanded &&
    !reasoning &&
    !work &&
    !call &&
    shownItem.type !== "file_change" &&
    !row.workEntry.questionAnswer &&
    !(shownItem.type === "notification" && row.fetchesDetail)
      ? fetchedItem && !isRead
        ? formatItemFullDetail(row.projectedItem, fetchedItem)
        : row.getFullDetail()
      : null;
  const outputImages = expanded && fetchedItem ? turnItemOutputImages(fetchedItem) : [];
  const viewedImagePath = workEntryViewedImagePath(row.workEntry);
  const fetchedOutput =
    !expanded || streamsOutput || reasoning !== null
      ? null
      : shownItem.type === "file_change"
        ? null
        : shownItem.type === "file_search" || shownItem.type === "web_search"
          ? turnItemOutputText(shownItem)
          : fetchedItem
            ? // The newline a tool ends on would leave an empty line in the block.
              (turnItemOutputText(fetchedItem)?.trimEnd() ??
              (fetchedItem.type === "notification"
                ? fetchedItem.summary
                : fullDetail || outputImages.length > 0 || viewedImagePath
                  ? null
                  : gt`No output.`))
            : !row.fetchesDetail &&
                (shownItem.type === "dynamic_tool" || shownItem.type === "command_execution")
              ? (turnItemOutputText(shownItem)?.trimEnd() ?? null)
              : fetchedDetail.error
                ? gt`Couldn't load output: ${{ error: fetchedDetail.error }}`
                : row.fetchesDetail
                  ? fetchedDetail.data
                    ? gt`Output is no longer available.`
                    : gt`Loading output…`
                  : null;
  const search = expanded ? webSearchDetail(shownItem, fetchedOutput) : null;
  const exitLine =
    failedExitCode === null ? null : (
      <Text className="mt-1.5 font-mono text-2xs leading-normal text-danger-foreground">
        exit {failedExitCode}
      </Text>
    );
  // Text a tool printed sits on the same block an edit's changes do.
  const onOutputSurface =
    !terminal &&
    fileChange === null &&
    reasoning === null &&
    !todo &&
    !(minimal && work) &&
    Boolean(work || call || fullDetail || fetchedOutput || streamsOutput);
  const toolPresentation = resolveWorkEntryToolPresentation(workEntry, undefined, messages);
  const answer = workEntry.questionAnswer;
  const step =
    agentReturn ??
    workEntryStep(
      fetchedItem && workEntry.itemType === "dynamic_tool"
        ? { ...workEntry, structuredPayload: fetchedItem }
        : workEntry,
      messages,
      { workspaceRoot: props.workspaceRoot, threadTitle: readTitle, work },
    );
  const file = props.file;
  const previewText =
    agentReturn?.label ??
    agentLabel ??
    (minimal && shownItem.type === "todo_list" ? gt`Updated plan` : undefined) ??
    step?.label ??
    readTitle ??
    row.groupStandIn?.label ??
    workEntryRowLabel(workEntry, false, messages);
  const history = answer
    ? getQuestionAnswerHistory(answer, userInputRequestQuestions(row.projectedItem.item), messages)
    : null;
  const answerPreview = history?.preview;
  const openText =
    readTitle ?? row.groupStandIn?.label ?? workEntryRowLabel(workEntry, true, messages);
  const displayText =
    terminal && workEntry.command
      ? `$ ${workEntry.command.trim()}`
      : expanded && !step && (!minimal || reasoning)
        ? openText
        : previewText;
  const expandedRetry = expanded && notice.type === "error" && notice.retry !== undefined;
  const accessiblePreview = [
    minimal && shownItem.type === "command_execution"
      ? [step?.verb, shownItem.input, step?.outcome].filter(Boolean).join(" ")
      : previewText,
    expandedRetry ? displayText : answerPreview,
  ]
    .filter(Boolean)
    .join(": ");
  const commandNotice =
    notice.type === "notification" && notice.summary === displayText
      ? commandNotificationLabel(notice)
      : undefined;
  const isSystemNotice = row.projectedItem.item.type === "system_notice";
  const isUsageLimit =
    row.projectedItem.item.type === "error" &&
    row.projectedItem.item.failure.class === "usage_limit" &&
    row.projectedItem.item.status !== "completed";
  const iconIsDestructive =
    !isSystemNotice && !isUsageLimit && (row.icon === "alert" || row.icon === "warning");
  const failed = step?.failed ?? row.status === "failure";
  const toolIcon = row.workEntry.toolIcon ?? row.workEntry.toolSource?.icon ?? serverIcon;
  const icon =
    failed && (minimal || step)
      ? "xmark"
      : minimal && row.lifecycleStatus === "stopped"
        ? "stop.fill"
        : reasoning
          ? "thinking"
          : work
            ? workRowSymbolName(row.icon)
            : (toolPresentation?.icon ?? workRowSymbolName(row.icon));
  const working = minimal && row.live && !reduced;
  const sourced = Boolean(toolIcon) && !step?.failed && !(minimal && (failed || todo || work));
  const glyph = working
    ? "working"
    : agentReturn && !failed
      ? "agent"
      : sourced
        ? "source"
        : typeof icon === "object"
          ? icon.android
          : icon;
  const inline = Boolean(step) && hugs && !terminal && !commandNotice;
  const object = step?.path ? fileBaseName(step.path) : step?.object;
  const folder = minimal ? undefined : file?.folder || step?.folder;
  const outcome = (
    <>
      {step?.outcome ? (
        <Animated.View entering={reduced ? undefined : CLOCK_IN}>
          <Text
            numberOfLines={large ? 2 : 1}
            className={minimal ? "text-xs text-step-detail" : "text-xs text-foreground-muted"}
          >
            · {step.outcome}
          </Text>
        </Animated.View>
      ) : minimal && failed && !step ? (
        <Text className="text-xs text-step-detail">
          · <T>Failed</T>
        </Text>
      ) : null}
      {work ? <WorkElapsed work={work} environmentId={props.environmentId} /> : null}
    </>
  );

  return (
    <LayoutAnimationConfig skipEntering>
      <View className="overflow-hidden">
        <WorkLogRail
          rowHeight={props.rowSizing.estimatedRowHeight}
          above={!minimal && props.railAbove}
          below={!minimal && props.railBelow}
        />
        <WorkLogPressable
          rowSizing={props.rowSizing}
          density={density}
          trailing={
            readRef && readTitle ? (
              <ThreadReadWorkLogLink
                target={readRef}
                sourceEnvironmentId={props.environmentId}
                title={readTitle}
                linked={remoteRead && targetConnectionPhase === null}
                checkLinked={remoteRead && !targetConnected}
                iconColor={props.iconSubtleColor}
              />
            ) : row.projectedItem.visibility === "local" &&
              notice.type === "run_interrupt_result" &&
              notice.runId !== null ? (
              <WorkspacePreparationRetryButton
                inline
                environmentId={props.environmentId}
                threadId={notice.threadId}
                runId={notice.runId}
              />
            ) : null
          }
          accessibilityRole={
            opensAgent ? "link" : canExpand || opensMcpSignIn ? "button" : undefined
          }
          accessibilityLabel={
            failed && !step
              ? gt`${{ preview: accessiblePreview }}, tool call failed`
              : mcpSignInTarget !== null && mcpSignedIn
                ? gt`${{ preview: accessiblePreview }}, signed in`
                : mcpSignInTarget !== null && mcpTurnedOff
                  ? gt`${{ preview: accessiblePreview }}, turned off`
                  : accessiblePreview
          }
          accessibilityHint={
            opensAgent
              ? gt`Opens this agent's thread. Long press to copy.`
              : opensMcpSignIn
                ? gt`Opens the sign-in. Long press to copy.`
                : canExpand
                  ? expanded
                    ? gt`Double tap to hide full details. Long press to copy.`
                    : gt`Double tap to show full details. Long press to copy.`
                  : gt`Long press to copy.`
          }
          accessibilityState={canExpand ? { expanded } : undefined}
          onPress={() => {
            if (opensAgent) {
              openAgent();
              return;
            }
            if (opensMcpSignIn) {
              void Haptics.selectionAsync();
              setMcpSignInOpen(true);
              return;
            }
            if (canExpand) {
              void Haptics.selectionAsync();
              props.onToggleRow(row.id, props.anchorKey, row.groupStandIn?.groupId);
            }
          }}
          onLongPress={() =>
            props.onCopyRow({
              row,
              fetchedItem:
                fetchedItem ??
                (reasoning !== null &&
                liveReasoningText !== null &&
                liveReasoningText !== reasoning.text
                  ? { ...reasoning, text: liveReasoningText }
                  : null),
              isRead,
            })
          }
        >
          {terminal ? null : (
            <WorkLogIconSlot minimal={minimal}>
              <MotionSwap
                icon
                value={glyph}
                from={minimal && previous && !reduced ? "working" : undefined}
                fromLevel={previous?.level}
                className="items-center justify-center"
              >
                {(shown) =>
                  shown === "working" ? (
                    <SymbolView
                      name="agent.working"
                      size={16}
                      tintColorClassName="accent-primary-text"
                    />
                  ) : shown === "agent" && notifiedAgent ? (
                    <AgentReturnMark environmentId={props.environmentId} agent={notifiedAgent} />
                  ) : toolIcon && shown === "source" ? (
                    <ToolActivityIconView
                      environmentId={props.environmentId}
                      icon={toolIcon}
                      fallback={icon}
                      fallbackColor={props.iconSubtleColor}
                      themeAppearance={props.themeAppearance}
                    />
                  ) : (
                    <WorkLogIcon
                      icon={icon}
                      color={props.iconSubtleColor}
                      colorClassName={
                        isUsageLimit
                          ? "accent-warning-foreground"
                          : iconIsDestructive || failed
                            ? "accent-danger-foreground"
                            : undefined
                      }
                    />
                  )
                }
              </MotionSwap>
            </WorkLogIconSlot>
          )}
          {commandNotice ? (
            <View className="min-w-0 flex-1 flex-row items-baseline">
              <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
                {commandNotice.label}
              </Text>
              <Text numberOfLines={1} className="text-sm text-foreground-muted">
                {commandNotice.suffix}
              </Text>
            </View>
          ) : step && !terminal ? (
            // The verb is what a step ends with. What it worked on stays legible and closes up.
            <View
              className={stack ? "min-w-0 gap-1" : "min-w-0 flex-row items-baseline gap-1.5"}
              style={labelSlot}
            >
              <MotionSwap
                value={step.verb}
                style={{
                  minWidth: 0,
                  flexShrink: object ? 0 : 1,
                  maxWidth: object && !stack ? (hugs ? 240 : "65%") : undefined,
                }}
              >
                {(verb) => (
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "text-sm",
                      minimal
                        ? row.live
                          ? "text-foreground"
                          : "text-step"
                        : "font-t3-medium text-foreground-secondary",
                    )}
                  >
                    {verb}
                  </Text>
                )}
              </MotionSwap>
              {object || folder || (inline && (step.outcome || work)) ? (
                <Animated.View
                  layout={reduced || stack ? undefined : STEP_SLIDE}
                  className={
                    stack ? "min-w-0 gap-1" : "min-w-0 shrink flex-row items-baseline gap-1.5"
                  }
                >
                  {object ? (
                    <MotionSwap value={object} style={LABEL_HUGS}>
                      {(name) => (
                        <Text
                          numberOfLines={large ? 2 : 1}
                          ellipsizeMode={step.path ? "middle" : "tail"}
                          className={cn(
                            "text-sm",
                            minimal ? "text-step-detail" : "text-foreground-muted",
                          )}
                        >
                          {name}
                        </Text>
                      )}
                    </MotionSwap>
                  ) : null}
                  {folder ? (
                    <Text numberOfLines={1} className="shrink-[100] text-xs text-foreground-muted">
                      · {folder}
                    </Text>
                  ) : null}
                  {inline ? outcome : null}
                </Animated.View>
              ) : null}
            </View>
          ) : minimal && reasoning ? (
            <MotionSwap
              from={
                previousLabel === undefined || previousLabel === previewText ? undefined : "wait"
              }
              fromLevel={previous?.level}
              value={expanded ? "open" : "closed"}
              style={labelSlot}
            >
              {(state) => (
                <Text
                  numberOfLines={large ? 2 : 1}
                  style={{ fontFamily: messageFontFamily, includeFontPadding: false }}
                  className="text-sm leading-[21px] text-step"
                >
                  {state === "wait" ? previousLabel : state === "open" ? openText : previewText}
                </Text>
              )}
            </MotionSwap>
          ) : answerPreview ? (
            <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
              <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
                {displayText}
              </Text>
              <Text
                numberOfLines={1}
                className={cn(
                  "max-w-[50%] text-sm",
                  expanded ? "text-foreground-muted" : "text-foreground",
                )}
              >
                {answerPreview}
              </Text>
            </View>
          ) : terminal && !isSystemNotice && !isUsageLimit ? (
            <Text
              numberOfLines={1}
              className={cn(
                "min-w-0 flex-1 font-mono text-xs",
                failed
                  ? "text-danger-foreground"
                  : row.live
                    ? "text-primary-text"
                    : "text-foreground-muted",
              )}
            >
              {displayText}
            </Text>
          ) : (
            <MotionSwap
              from={reasoning ? previousLabel : undefined}
              fromLevel={previous?.level}
              value={displayText}
              style={labelSlot}
            >
              {(label) => (
                <View className="min-w-0 flex-row items-baseline gap-1.5">
                  <View className="min-w-0 shrink">
                    <WorkLogLabel
                      fill={false}
                      tone={isUsageLimit ? "warning" : iconIsDestructive ? "danger" : "default"}
                      wrap={expandedRetry}
                    >
                      {label}
                    </WorkLogLabel>
                  </View>
                </View>
              )}
            </MotionSwap>
          )}

          {!minimal ||
          (!inline && (step?.outcome || failed || work)) ||
          fileChange ||
          props.copied ||
          mcpSignInTarget !== null ||
          (canExpand && expanded) ? (
            <View
              className={
                stack ? "max-w-[46%] items-end gap-1" : "shrink-0 flex-row items-center gap-1"
              }
            >
              {inline ? null : outcome}
              {fileChange ? <DiffCounts {...threadFileChangeCounts(fileChange)} /> : null}
              {props.copied ? (
                <Text className="pr-1 font-t3-medium text-3xs text-success">
                  <T>Copied</T>
                </Text>
              ) : mcpSignInTarget !== null ? (
                <Text
                  className={cn(
                    "pr-1 font-t3-medium text-sm",
                    mcpSignedIn
                      ? "text-success"
                      : mcpTurnedOff
                        ? "text-foreground-muted"
                        : "text-primary-text",
                  )}
                >
                  {mcpSignedIn ? (
                    <T>Signed in</T>
                  ) : mcpTurnedOff ? (
                    <T>Turned off</T>
                  ) : (
                    <T>Sign in</T>
                  )}
                </Text>
              ) : null}
              {!minimal && failed && !step && toolIcon !== undefined ? (
                <View
                  className="h-4 w-4 items-center justify-center"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <SymbolView
                    name="xmark"
                    size={11}
                    tintColorClassName="accent-danger-foreground/40"
                    type="monochrome"
                  />
                </View>
              ) : null}
              {minimal ? (
                canExpand && expanded ? (
                  <Animated.View entering={reduced ? undefined : CLOCK_IN}>
                    <TranscriptCaret expanded />
                  </Animated.View>
                ) : null
              ) : (
                <View className="h-4 w-4 items-center justify-center">
                  {canExpand ? (
                    <ThreadDisclosureChevron
                      expanded={expanded}
                      collapsedDirection="down"
                      size={11}
                      tintColor={props.iconSubtleColor}
                    />
                  ) : null}
                </View>
              )}
            </View>
          ) : null}
        </WorkLogPressable>
        {mcpSignInOpen && mcpSignInTarget !== null ? (
          <McpSignInSheet
            environmentId={props.environmentId}
            target={mcpSignInTarget}
            onClose={() => setMcpSignInOpen(false)}
          />
        ) : null}

        <TranscriptBody open={expanded && agentReady} enabled={minimal}>
          {agentAnswers ? (
            expanded && notifiedAgent ? (
              <View className="pt-[4px] pb-[8px]">
                <StepRail>
                  {agentAnswer ? props.renderReasoning(agentAnswer, { streaming: false }) : null}
                  <AgentReturnFooter
                    at={row.createdAt}
                    agent={notifiedAgent}
                    onOpen={agentThreadId === undefined ? undefined : openAgent}
                  />
                </StepRail>
              </View>
            ) : null
          ) : expanded &&
            (todo ||
              reasoning ||
              work ||
              fullDetail ||
              call ||
              fileChange ||
              fetchedOutput ||
              viewedImagePath ||
              outputImages.length > 0 ||
              row.workEntry.questionAnswer) ? (
            <Animated.View
              entering={minimal ? undefined : DETAIL_IN}
              exiting={minimal ? undefined : FADE_OUT}
              className={
                minimal
                  ? "pt-[4px] pb-[8px]"
                  : reasoning
                    ? "ml-7 py-1"
                    : terminal
                      ? "my-1 rounded-xl bg-user-bubble p-3"
                      : "px-2 pb-2 pt-0.5"
              }
            >
              <StepRail enabled={minimal}>
                {todo ? <TodoDetails plan={todo} live={row.live === true} /> : null}
                {history ? (
                  <QuestionAnswerHistory
                    environmentId={props.environmentId}
                    entries={history.entries}
                  />
                ) : null}
                {viewedImagePath ? (
                  <View className={minimal ? undefined : "pb-1.5"}>
                    {props.renderImage(
                      viewedImagePath,
                      workEntryViewedImageDimensions(row.workEntry),
                    )}
                  </View>
                ) : null}
                <FilePreviewGallery
                  value={outputImages.map((resource) => ({
                    kind: "image",
                    environmentId: props.environmentId,
                    resource,
                  }))}
                >
                  {outputImages.map((resource) => (
                    <View key={resource.index} className="pb-1.5">
                      <ThreadMarkdownImage
                        environmentId={props.environmentId}
                        resource={resource}
                        alt={null}
                        onPressPreview={props.onPressPreview}
                      />
                    </View>
                  ))}
                </FilePreviewGallery>
                {fileChange === null ? null : hasThreadFileChangeContent(fileChange) ? (
                  <ThreadFileChangeDiff item={fileChange} />
                ) : fetchedDetail.data === null && fetchedDetail.error === null ? (
                  <FileChangeNote>{gt`Loading changes…`}</FileChangeNote>
                ) : (
                  <ThreadFileTurnDiff
                    item={fileChange}
                    threadRef={
                      props.detailRef?.threadId === row.projectedItem.sourceThreadId
                        ? props.detailRef
                        : null
                    }
                  />
                )}
                <View
                  className={
                    onOutputSurface
                      ? minimal
                        ? "rounded-[8px] bg-subtle px-[12px] py-[10px]"
                        : "rounded-[14px] bg-subtle px-3 py-2.5"
                      : undefined
                  }
                >
                  {fileChange || todo ? null : search ? (
                    <ThreadWebSearchDetail search={search} />
                  ) : (
                    <EdgeFadeScroll
                      directionalLockEnabled
                      showsVerticalScrollIndicator
                      className="max-h-60"
                      contentContainerStyle={{ paddingRight: 8 }}
                    >
                      {work ? (
                        <JobList
                          work={work}
                          minimal={minimal}
                          environmentId={props.environmentId}
                          iconColor={props.iconSubtleColor}
                        />
                      ) : null}
                      {step?.intent ? (
                        <Text className="mb-1 text-xs text-foreground-muted">{step.intent}</Text>
                      ) : null}
                      {work?.kind === "completion" ||
                      (work?.kind === "wait" && work.jobs.length > 0) ? null : reasoningText !==
                        null ? (
                        <>
                          {reasoningText
                            ? props.renderReasoning(reasoningText, {
                                streaming: liveReasoningText !== null && fetchedReasoning === null,
                              })
                            : null}
                          {reasoningStatus ? (
                            <Text className="mt-1 font-mono text-2xs leading-normal text-foreground-muted">
                              {reasoningStatus}
                            </Text>
                          ) : null}
                        </>
                      ) : call ? (
                        [
                          call.command ? (
                            <CommandCodeText
                              key="command"
                              command={call.command}
                              theme={props.themeAppearance}
                            />
                          ) : null,
                          ...(call.args ?? []).map((argument) => {
                            const { key, text, inlineJson } = argument;
                            const language = toolArgumentLanguage(
                              argument,
                              shownItem.type === "dynamic_tool" ? shownItem : undefined,
                            );
                            const value = language ? (
                              <ToolCodeText
                                code={text}
                                language={language}
                                theme={props.themeAppearance}
                              />
                            ) : (
                              text
                            );
                            return language && !inlineJson ? (
                              <View key={key}>
                                <Text className="font-mono text-2xs leading-normal text-foreground-muted">
                                  {key}
                                </Text>
                                {value}
                              </View>
                            ) : (
                              <Text
                                key={key}
                                selectable
                                className="font-mono text-2xs leading-normal text-foreground"
                              >
                                {key} {value}
                              </Text>
                            );
                          }),
                          call.argsText,
                        ]
                          .filter((line) => Boolean(line))
                          .map(
                            (line, index) =>
                              /* oxlint-disable react/no-array-index-key -- Log lines are stateless positions within this output. */ typeof line ===
                              "string" ? (
                                <Text
                                  key={`${index}:${line}`}
                                  selectable
                                  className="font-mono text-2xs leading-normal text-foreground"
                                >
                                  {isJsonToolText(line) ? (
                                    <ToolCodeText
                                      code={line}
                                      language="json"
                                      theme={props.themeAppearance}
                                    />
                                  ) : (
                                    line
                                  )}
                                </Text>
                              ) : (
                                line
                              ) /* oxlint-enable react/no-array-index-key */,
                          )
                      ) : fullDetail ? (
                        <Text
                          selectable
                          className="font-mono text-2xs leading-normal text-foreground-muted"
                        >
                          {isJsonToolText(fullDetail) ? (
                            <ToolCodeText
                              code={fullDetail}
                              language="json"
                              theme={props.themeAppearance}
                            />
                          ) : (
                            fullDetail
                          )}
                        </Text>
                      ) : null}
                      {fetchedOutput &&
                      !(work?.kind === "wait" && work.jobs.length > 0 && !fetchedDetail.error) ? (
                        <Text
                          selectable
                          className={cn(
                            "font-mono text-2xs leading-normal text-foreground-muted",
                            (!call || call.command || call.args || call.argsText) && "mt-1.5",
                          )}
                        >
                          {isJsonToolText(fetchedOutput) ? (
                            <ToolCodeText
                              code={fetchedOutput}
                              language="json"
                              theme={props.themeAppearance}
                            />
                          ) : (
                            fetchedOutput
                          )}
                        </Text>
                      ) : null}
                      {streamsOutput ? null : exitLine}
                    </EdgeFadeScroll>
                  )}
                  {!streamsOutput &&
                  shownItem.type === "command_execution" &&
                  shownItem.savedOutputPath !== undefined ? (
                    <CommandOutputNotice path={shownItem.savedOutputPath} />
                  ) : null}
                  {streamsOutput ? (
                    <>
                      <ThreadCommandOutput
                        environmentId={props.environmentId}
                        threadId={row.projectedItem.sourceThreadId}
                        itemId={row.projectedItem.sourceItemId}
                        running={row.lifecycleStatus === "inProgress"}
                        themeAppearance={props.themeAppearance}
                      />
                      {exitLine}
                    </>
                  ) : null}
                </View>
              </StepRail>
            </Animated.View>
          ) : null}
        </TranscriptBody>
      </View>
    </LayoutAnimationConfig>
  );
};

function FailureTime(props: { readonly at: string; readonly minimal: boolean }) {
  const formatMessageTime = useMessageTimeFormatter();
  return (
    <Text
      className={cn(
        "shrink-0 text-xs tabular-nums",
        props.minimal ? "text-step-detail" : "text-foreground-muted",
      )}
    >
      {formatMessageTime(props.at)}
    </Text>
  );
}

export function ThreadWorkGroupToggle(props: {
  readonly detailRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly expanded: boolean;
  readonly hiddenCount: number;
  readonly iconSubtleColor: import("react-native").ColorValue;
  readonly summary: string;
  readonly summaryKind: ToolGroupSummaryKind;
  readonly summaryToolIcon?: "browser" | "device" | "t3-code" | "pull-request";
  readonly themeAppearance: "light" | "dark";
  readonly toolSurface?: import("@t3tools/contracts/providerRuntime").ToolActivitySurface;
  readonly toolIcon?: ToolActivityIcon;
  /** The group's tool source, for an icon T3 found that the provider didn't send. */
  readonly toolSourceKey?: string | undefined;
  readonly hasFailure: boolean;
  readonly shimmer: boolean;
  readonly thought?: string | undefined;
  readonly streamingThoughtItemId?: TurnItemId | undefined;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const serverIcon = useMcpServerIcon(props.toolSourceKey);
  const liveReasoningText = useAtomValue(
    props.detailRef != null && props.streamingThoughtItemId !== undefined
      ? environmentThreadDetails.reasoningTextAtom(props.detailRef, props.streamingThoughtItemId)
      : NO_STREAMING_TEXT,
  );
  const thought =
    liveReasoningText !== null
      ? formatLiveThoughtPreview(liveReasoningText) || props.thought
      : props.thought;
  const toolIcon = props.toolIcon ?? serverIcon;
  const statusLabel = props.hasFailure
    ? gt`${{ preview: props.summary }}, tool call failed`
    : props.summary;
  const accessibilityLabel = thought ? `${thought} ${statusLabel}` : statusLabel;
  const icon =
    props.summaryToolIcon ??
    (props.toolSurface
      ? workRowSymbolName(props.toolSurface)
      : toolGroupSummarySymbolName(props.summaryKind));

  return (
    <WorkLogBlock layout="group-header">
      {thought ? (
        <Pressable
          accessible={false}
          onPress={props.onToggle}
          className="flex-row items-start gap-1.5 rounded-md px-0.5 active:bg-subtle"
        >
          <WorkLogIconSlot>
            <WorkLogIcon icon="thinking" color={props.iconSubtleColor} />
          </WorkLogIconSlot>
          <Text
            selectable={false}
            numberOfLines={4}
            ellipsizeMode="tail"
            className="min-w-0 flex-1 py-0.5 text-sm text-foreground-muted"
          >
            {thought}
          </Text>
        </Pressable>
      ) : null}
      <View className="flex-row items-center">
        <View className="min-w-0 flex-1">
          <WorkLogPressable
            accessibilityRole="button"
            accessibilityState={{ expanded: props.expanded }}
            accessibilityLabel={accessibilityLabel}
            accessibilityHint={
              props.expanded
                ? gt`${plural(
                    { count: props.hiddenCount },
                    {
                      one: part`Double tap to hide ${{ count: props.hiddenCount }} tool call.`,
                      other: part`Double tap to hide ${{ count: props.hiddenCount }} tool calls.`,
                    },
                  )}`
                : gt`${plural(
                    { count: props.hiddenCount },
                    {
                      one: part`Double tap to show ${{ count: props.hiddenCount }} tool call.`,
                      other: part`Double tap to show ${{ count: props.hiddenCount }} tool calls.`,
                    },
                  )}`
            }
            onPress={() => {
              void Haptics.selectionAsync();
              props.onToggle();
            }}
            rowSizing={props.rowSizing}
          >
            {props.shimmer ? (
              <ShimmeringWorkContent
                environmentId={props.environmentId}
                icon={icon}
                iconSubtleColor={props.iconSubtleColor}
                label={props.summary}
                showIcon
                themeAppearance={props.themeAppearance}
                toolIcon={toolIcon}
              />
            ) : (
              <>
                <WorkLogIconSlot minimal={props.rowSizing.minimal}>
                  <ToolActivityIconView
                    environmentId={props.environmentId}
                    icon={toolIcon}
                    fallback={icon}
                    fallbackColor={props.iconSubtleColor}
                    themeAppearance={props.themeAppearance}
                  />
                </WorkLogIconSlot>
                <WorkLogLabel fill={!props.rowSizing.minimal}>{props.summary}</WorkLogLabel>
              </>
            )}
            {props.rowSizing.minimal ? (
              <TranscriptCaret expanded={props.expanded} right />
            ) : (
              <ThreadDisclosureChevron
                expanded={props.expanded}
                collapsedDirection="down"
                size={11}
                tintColor={props.iconSubtleColor}
              />
            )}
          </WorkLogPressable>
        </View>
      </View>
    </WorkLogBlock>
  );
}

const STARTING_MS = 180;

export function ThreadThinkingRow(props: {
  readonly detailRef?: ScopedThreadRef | null | undefined;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly iconSubtleColor: ColorValue;
  readonly label?: string;
  readonly waitingOnSubagents?: boolean | undefined;
  /** Replaces "Thinking" while the provider has not started a turn. */
  readonly providerStartingLabel?: string | undefined;
  /** The starting provider, whose logo replaces the thinking icon. */
  readonly providerStartingDriver?: string | undefined;
  readonly streamingSource?: ThreadFeedStreamingTextSource | undefined;
  readonly arrivals?: TranscriptArrivals | undefined;
}) {
  const gt = useGT();
  const liveText = useAtomValue(
    props.detailRef != null && props.streamingSource !== undefined
      ? props.streamingSource.type === "reasoning"
        ? environmentThreadDetails.reasoningTextAtom(props.detailRef, props.streamingSource.itemId)
        : environmentThreadDetails.assistantMessageTextAtom(
            props.detailRef,
            props.streamingSource.itemId,
          )
      : NO_STREAMING_TEXT,
  );
  const liveLabel = liveText !== null ? formatLiveThoughtPreview(liveText) || undefined : undefined;
  // A row that comes with it stays hidden this long by itself, in AfterSend.
  const [came] = useState(props.providerStartingLabel);
  const [held, setHeld] = useState(came);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a provider that is up again at once would only flash its name over the wait
  useEffect(() => {
    const timer = setTimeout(() => setHeld(props.providerStartingLabel), STARTING_MS);
    return () => clearTimeout(timer);
  }, [props.providerStartingLabel]);
  const starting = held === undefined ? undefined : props.providerStartingLabel;
  const label = starting ?? liveLabel ?? props.label ?? gt`Thinking`;
  const driver = starting === undefined ? undefined : props.providerStartingDriver;
  const { arrivals } = props;
  const grows = liveLabel !== undefined && starting === undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a live thought changes without a feed commit, and its last words are what the next step fades from
  useLayoutEffect(() => arrivals?.say(label, grows), [arrivals, grows, label]);
  const { reduced } = useMobileMotion();
  const { messageFontFamily } = useAppearancePreferences();
  if (props.rowSizing.minimal)
    return (
      <View
        accessible
        accessibilityLabel={label}
        className="flex-row items-center gap-[8px]"
        style={{ minHeight: props.rowSizing.estimatedRowHeight }}
      >
        <MotionSwap icon value={driver ?? ""}>
          {(provider) => (
            <WorkLogIconSlot minimal>
              {provider ? (
                <ProviderIcon provider={provider} size={16} />
              ) : reduced ? (
                <ThinkingIcon size={16} colorClassName="accent-primary-text" />
              ) : (
                <SymbolView
                  name="agent.working"
                  size={16}
                  tintColorClassName="accent-primary-text"
                />
              )}
            </WorkLogIconSlot>
          )}
        </MotionSwap>
        <MotionSwap
          className="min-w-0 flex-1"
          // A live thought grows in place. Every other label is one of its own.
          value={grows ? "" : label}
        >
          {(fixed) => (
            <Text
              numberOfLines={props.rowSizing.large ? 2 : 1}
              className="text-sm leading-[21px] text-step"
              style={{ fontFamily: messageFontFamily, includeFontPadding: false }}
            >
              {fixed || label}
            </Text>
          )}
        </MotionSwap>
      </View>
    );
  return (
    <View
      accessible
      accessibilityLabel={label}
      className="-mx-1 min-h-8 flex-row items-center px-1.5 py-0"
      style={{ minHeight: props.rowSizing.estimatedRowHeight }}
    >
      <ShimmeringWorkContent
        icon={props.waitingOnSubagents ? "robot" : "thinking"}
        iconNode={
          driver === undefined ? undefined : (
            <View style={{ opacity: 0.7 }}>
              <ProviderIcon provider={driver} size={16} />
            </View>
          )
        }
        iconSubtleColor={props.iconSubtleColor}
        label={label}
        showIcon
      />
    </View>
  );
}

/** From here on a wait is counted, which shows that it goes on. */
const COUNTED_WAIT_MS = 3_000;
/** A step on the way that is over in a moment would only flicker. */
const PASSING_STEP_MS = 400;
/** A started agent takes the message in a moment, and its first work replaces the line. */
const STARTED_STEP_MS = 1_500;

/** Where a sent message is until its agent has it: on its way, or with an agent that starts. */
export function ThreadDeliveryRow(props: {
  readonly arrivals?: TranscriptArrivals;
  readonly messageId: string;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly label: string;
  readonly driver: string | undefined;
  /** The agent says what it is doing, rather than the app that it waits. */
  readonly starting: boolean;
  /** On this device's clock. */
  readonly since: number;
}) {
  const messages = useMessages();
  const { messageFontFamily } = useAppearancePreferences();
  const { minimal } = props.rowSizing;
  const [driver = "", label = ""] = useDebouncedValue(
    `${props.driver ?? ""}\n${props.label}`,
    props.driver !== undefined && !props.starting ? STARTED_STEP_MS : PASSING_STEP_MS,
  ).split("\n");
  const { arrivals, messageId, since } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the next keyed row fades out the words this one painted
  useLayoutEffect(
    () => arrivals?.showDelivery(messageId, label, driver, since),
    [arrivals, messageId, label, driver, since],
  );
  const counted = useDeadlinePassed(props.since + COUNTED_WAIT_MS);
  const nowMs = useVisibleSecondClock(counted);
  // The last tick can be from before the count began, and would show the second before it.
  const seconds = Math.floor(Math.max(COUNTED_WAIT_MS, nowMs - props.since) / 1_000);
  const textStyle = { fontFamily: messageFontFamily, includeFontPadding: false };
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
      className={
        minimal ? "flex-row items-center gap-[8px]" : "-mx-1 flex-row items-center gap-1 px-1.5"
      }
      style={{ minHeight: props.rowSizing.estimatedRowHeight }}
    >
      <MotionSwap icon value={driver}>
        {(provider) => (
          <WorkLogIconSlot minimal={minimal}>
            {provider ? (
              <View className="h-[16px] w-[16px] items-center justify-center">
                <SymbolView
                  name="agent.starting"
                  size={16}
                  tintColorClassName="accent-primary-text"
                  style={StyleSheet.absoluteFill}
                />
                <ProviderIcon provider={provider} size={10} />
              </View>
            ) : (
              <SymbolView name="message.waiting" size={16} tintColorClassName="accent-step" />
            )}
          </WorkLogIconSlot>
        )}
      </MotionSwap>
      <MotionSwap className="min-w-0 shrink" value={label}>
        {(fixed) => (
          <View className="min-w-0 flex-row items-center gap-[5px]">
            <Text
              numberOfLines={1}
              className="shrink text-sm leading-[21px] text-step"
              style={textStyle}
            >
              {fixed}
            </Text>
            {counted ? (
              <Animated.View entering={arrivals ? FADE_IN : undefined}>
                <Text className="text-sm leading-[21px] tabular-nums text-step" style={textStyle}>
                  {formatDuration(seconds * 1_000, messages)}
                </Text>
              </Animated.View>
            ) : null}
          </View>
        )}
      </MotionSwap>
    </View>
  );
}

function ToolActivityIconView(props: {
  readonly environmentId: EnvironmentId;
  readonly icon?: ToolActivityIcon;
  readonly fallback: WorkContentIcon;
  readonly fallbackColor: ColorValue;
  readonly themeAppearance: "light" | "dark";
}) {
  if (!props.icon) {
    return <WorkLogIcon icon={props.fallback} color={props.fallbackColor} />;
  }
  if (props.icon._tag === "website") {
    const source = toolActivityFaviconUrl(props.icon, props.themeAppearance, 32);
    return source ? (
      <ToolActivityImage
        key={source}
        source={source}
        fallback={props.fallback}
        color={props.fallbackColor}
        themeAppearance={props.themeAppearance}
      />
    ) : (
      <WorkLogIcon icon={props.fallback} color={props.fallbackColor} />
    );
  }
  if (props.icon._tag === "themed-logo") {
    const source =
      props.themeAppearance === "dark"
        ? (props.icon.logoUrlDark ?? props.icon.logoUrl)
        : props.icon.logoUrl;
    return (
      <ToolActivityImage
        key={source}
        source={source}
        fallback={props.fallback}
        color={props.fallbackColor}
        themeAppearance={props.themeAppearance}
      />
    );
  }
  return (
    <NativeAppToolActivityIcon
      environmentId={props.environmentId}
      app={props.icon.app}
      fallback={props.fallback}
      color={props.fallbackColor}
      themeAppearance={props.themeAppearance}
    />
  );
}

function NativeAppToolActivityIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly app: Extract<ToolActivityIcon, { readonly _tag: "native-app" }>["app"];
  readonly fallback: WorkContentIcon;
  readonly color: ColorValue;
  readonly themeAppearance: "light" | "dark";
}) {
  const source = useAssetUrl(props.environmentId, {
    _tag: "native-app-icon",
    app: props.app,
  });
  return source ? (
    <ToolActivityImage
      key={source}
      source={source}
      fallback={props.fallback}
      color={props.color}
      themeAppearance={props.themeAppearance}
    />
  ) : (
    <WorkLogIcon icon={props.fallback} color={props.color} />
  );
}

function ToolActivityImage(props: {
  readonly source: string;
  readonly fallback: WorkContentIcon;
  readonly color: ColorValue;
  readonly themeAppearance: "light" | "dark";
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <View className="h-4 w-4 items-center justify-center overflow-hidden rounded-[3px] bg-screen">
      {!loaded || failed ? <WorkLogIcon icon={props.fallback} color={props.color} /> : null}
      {!failed ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            props.themeAppearance === "light" ? { filter: [{ brightness: 0.7 }] } : undefined,
          ]}
        >
          <Image
            source={props.source}
            cachePolicy="memory-disk"
            contentFit="contain"
            style={[
              StyleSheet.absoluteFill,
              { opacity: loaded ? (props.themeAppearance === "dark" ? 0.7 : 1) : 0 },
            ]}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        </View>
      ) : null}
    </View>
  );
}

function toolGroupSummarySymbolName(kind: ToolGroupSummaryKind): WorkContentIcon {
  switch (kind) {
    case "pull-request":
    case "link-pr":
    case "unlink-pr":
    case "list-prs":
    case "watch-pr":
    case "unwatch-pr":
      return PullRequestGlyph.pullRequest;
    case "read":
      return "eye";
    case "image":
    case "video":
    case "audio":
      return kind;
    case "edit":
      return { ios: "square.and.pencil", android: "edit" };
    case "thread-create":
      return { ios: "bubble.left", android: "chat" };
    case "command":
      return { ios: "terminal", android: "terminal" };
    case "device":
      return { ios: "iphone", android: "smartphone" };
    case "browser":
    case "search":
      return { ios: "globe", android: "public" };
    case "file-search":
    case "code-search":
      return "magnifyingglass";
    case "other":
      return { ios: "wrench", android: "build" };
    case "reasoning":
      return "thinking";
    case "agent-tool":
      return "robot";
    case "tone-tool":
      return { ios: "bolt", android: "bolt" };
    case "dynamic-tool":
    case "update":
    case "mixed":
      return { ios: "hammer", android: "construction" };
  }
}

function WorkElapsed({
  work,
  environmentId,
  job,
}: {
  readonly work: WorkJobs;
  readonly environmentId: EnvironmentId;
  readonly job?: WorkJobs["jobs"][number];
}) {
  const m = useMessages();
  const live = work.live && (!job || job.status === "running");
  const now = toServerClock(environmentId, useVisibleSecondClock(live));
  const elapsed = workElapsedMs(work, now, job);
  return elapsed >= 1000 ? (
    <Animated.View entering={CLOCK_IN} className="shrink-0">
      <Text className="tabular-nums text-xs text-step-detail">· {formatDuration(elapsed, m)}</Text>
    </Animated.View>
  ) : null;
}

function JobList({
  minimal,
  work,
  environmentId,
  iconColor,
}: {
  readonly work: WorkJobs;
  readonly environmentId: EnvironmentId;
  readonly iconColor: ColorValue;
  readonly minimal: boolean;
}) {
  const m = useMessages();
  if (!work.jobs.length) return null;
  return (
    <View className="gap-2 py-1">
      {work.jobs.map((job) => (
        <View
          key={job.id}
          className={minimal ? "min-h-[44px] justify-center gap-0.5 ps-[12px]" : "gap-0.5"}
        >
          <View className="flex-row items-center gap-1.5">
            <WorkLogIcon
              icon={
                job.status === "running"
                  ? "clock"
                  : job.status === "completed"
                    ? "checkmark"
                    : job.status === "failed"
                      ? "xmark"
                      : job.status === "stopped"
                        ? "stop.fill"
                        : "circle.dashed"
              }
              color={iconColor}
              colorClassName={job.status === "failed" ? "accent-danger-foreground" : undefined}
            />
            <Text
              selectable
              numberOfLines={2}
              className={
                minimal
                  ? "min-w-0 flex-1 text-sm text-foreground"
                  : "min-w-0 flex-1 text-xs text-foreground"
              }
            >
              {job.label ?? job.id}
            </Text>
            <Text
              className={cn(
                "text-xs",
                job.status === "failed" ? "text-danger-foreground" : "text-foreground-muted",
              )}
            >
              {jobStatusLabel(job.status, m)}
              {job.progress !== null && job.status === "running" ? ` · ${job.progress}%` : ""}
            </Text>
            <WorkElapsed environmentId={environmentId} work={work} job={job} />
          </View>
          {job.type || (job.label && job.label !== job.id) ? (
            <Text selectable className="ml-5 font-mono text-2xs text-foreground-muted">
              {[
                job.type,
                job.label && job.label !== job.id && job.type !== "thread" ? job.id : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          ) : null}
          {job.output ? (
            <Text
              selectable
              className="ml-5 font-mono text-2xs leading-normal text-foreground-muted"
            >
              {job.output}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
