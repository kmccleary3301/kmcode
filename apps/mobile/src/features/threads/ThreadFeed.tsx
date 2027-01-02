import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import {
  threadMessageJumpProgress,
  type ThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { useAtomValue } from "@effect/atom-react";
import {
  linkPastedSecretReferences,
  secretRequestPrivacyNote,
} from "@t3tools/client-runtime/secret-request";
import * as Atom from "effect/reactivity/Atom";
import { FOLD_OPEN_MS, FOLD_CLOSE_MS, TranscriptCaret } from "./work-log-layout";
import { InkPressable } from "../../components/ui/RowPressable";
import { FoldedMessageCard } from "./FoldedMessageCard";
import { ThreadTurnRecap } from "./ThreadTurnRecap";
import { SentTodos } from "./ThreadTodoPanel";
import { CollapsibleUserMessageBody } from "./CollapsibleUserMessageBody";
import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react-native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { readAloudController } from "../read-aloud/playback";
import { ReadAloudButton } from "../read-aloud/ReadAloudButton";
import { ReadAloudMarkdownText } from "../read-aloud/ReadAloudMarkdownText";
import {
  markReadAloudUserScroll,
  readAloudFeedScrolled,
  registerReadAloudFeed,
} from "../read-aloud/readAloudFollow";
import { resolveWorktreeSetupAnchorIndex } from "./worktree-setup-state";
import { blankCodexQuestionFences } from "@t3tools/shared/codexQuestionBlocks";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { Sheet } from "../../components/ui/Sheet";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { collectMobileAssistantTextSelectors } from "../../lib/assistantCitationSelection";
import { Button } from "../../components/ui/Button";
import { EdgeFade } from "../../components/ui/EdgeFade";
import * as Dialog from "../../components/ui/Dialog";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import {
  type ThreadId,
  type EnvironmentId,
  type RunId,
  type ScheduledTaskId,
  MessageId,
} from "@t3tools/contracts/baseSchemas";
import type {
  ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import type {
  OrchestrationMessageContext,
  ReviewCommentContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  idleCompactionOf,
  isOrchestrationV2WorkActive,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import {
  ThreadMarkdownVideo,
  ThreadMediaRetainContext,
  ThreadMediaVisibleContext,
} from "./ThreadMarkdownVideo";
import { useMarkdownImageSource } from "../../native/useMarkdownImageSource";
import {
  enrichedContextLinkCustomization,
  enrichedThreadLinkCustomization,
  withChipIcon,
} from "../../native/useEnrichedLinkVariants";
import {
  enrichedSkillInstructionsPath,
  enrichedSkillReference,
} from "../../lib/enrichedLinkPresentation";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import {
  ThreadContextDivider,
  ThreadStatusLine,
  type ThreadStatusLineModel,
} from "./thread-context-divider";
import {
  ThreadHandoffDivider,
  ThreadMovedDivider,
  ThreadHandoffRow,
  ThreadModelSwitchNote,
} from "./thread-handoff-row";
import { GuestBubbleTint, GuestMessageName } from "./guestMessageStyle";
import { ThreadGuestPendingMessage, useThreadGuestShare } from "./ThreadGuestShareBar";
import { LinkRequestCard } from "./LinkRequestCard";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import {
  WorktreePreparingHeader,
  WorktreeSetupCard,
  WorktreeSetupDetails,
  WorktreeSetupFoldChip,
  worktreeSetupHandedOff,
  type WorktreeSetupCardProps,
} from "./worktree-setup-card";
import { requireOptionalNativeModule } from "expo";
import * as Haptics from "expo-haptics";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";
import {
  useViewabilityAmount,
  type LegendListRef,
  type LegendListRenderItemProps,
} from "@legendapp/list/react-native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { HandoffEndpoints } from "@t3tools/client-runtime/handoff";
import {
  IDLE_COMPACTING_LABELS,
  fileQuotePreview,
  resolveUserMessageDelivery,
  resolveUserMessageFileCards,
  resolveUserMessagePresentation,
  splitUserMessageFileQuotes,
  withoutVoiceReferences,
} from "@t3tools/client-runtime/user-message";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { encodeComposerContextFragment } from "@t3tools/shared/composerContextClipboard";
import {
  hasThreadLinks,
  hostedThreadLink,
  parseThreadLinkHref,
  threadLinkRefs,
} from "@t3tools/shared/threadLinks";
import { PROMPT_LINK_MAX_PROMPT_LENGTH, sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { parseWorkflowRunHref } from "@t3tools/shared/workflowRunLinks";
import {
  parseComposerContextHref,
  collectComposerContextReferences,
  replaceComposerContextReferences,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { ComposerContextSheet } from "../../components/ComposerContextSheet";
import { writeComposerContextClipboard } from "../../lib/composerContextClipboard";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { codexArtifactTemplatePresentationLabel } from "@t3tools/shared/codexArtifactTemplatesCopy";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  executeAtomQuery,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";
import { markdownImageSizeKey } from "@t3tools/shared/markdownLinks";
import { contextCompactionTokenCounts } from "@t3tools/client-runtime/work-log/presentation";
import {
  renderCodexInlineDirectivesAsMarkdown,
  splitCodexArtifactTemplateMarkdown,
} from "@t3tools/shared/codexMarkdownDirectives";
import { CHAT_LIST_ANCHOR_OFFSET, resolveChatListAnchoredEndSpace } from "@t3tools/shared/chatList";
import { imageMimeType } from "@t3tools/shared/image";
import { videoMimeType } from "@t3tools/shared/video";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { textDirection } from "@t3tools/shared/textDirection";
import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType } from "../../native/native-layout-metrics";
import { useStableCallback } from "../../lib/useStableCallback";
import { isDuoDevice } from "../../lib/device-type";
import {
  memo,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useId,
  type ComponentPropsWithRef,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  Dimensions,
  findNodeHandle,
  Image,
  ScrollView,
  Platform,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Share,
  StyleSheet,
  Text as RNText,
  type ColorValue,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { Image as ExpoImage } from "expo-image";
import { useResolveClassNames } from "uniwind";
import {
  Arrive,
  DETAIL_IN,
  FADE_IN,
  FADE_OUT,
  MotionSwap,
  SWAP_LEAD,
  useMobileMotion,
} from "../../components/ui/Motion";
import { useAppActive } from "../../lib/appState";
import { MOBILE_MOTION, SCROLL_EDGE_FADE } from "../../lib/designTokens";
import { MOBILE_EASING, MOBILE_TRANSITION } from "../../lib/easing";
import { useFilePreviewGallery, FilePreviewGallery } from "../../components/ui/FilePreviewGallery";
import { assetImageSource } from "../../lib/assetImageSource";
import {
  filePreviewSourceIdentifier,
  remoteAttachmentImageSource,
} from "../../lib/filePreviewGallery";
import { composerImageGallery } from "../../lib/composerImageGallery";
import {
  isFileBackedComposerAttachment,
  type FileBackedComposerAttachment,
} from "../../lib/composerImages";
import { useLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import {
  rememberSentImage,
  sentImageHandoff,
  type SentImageHandoff,
} from "../../lib/sentImageHandoff";
import { messageImageGallery } from "./messageImageGallery";
import {
  MARKDOWN_IMAGE_MAX_WIDTH,
  rememberImageSize,
  resolveMarkdownImageDisplaySize,
  seenImageSize,
} from "./markdownImageSize";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { inlineFilePreviewKind, isPdfFile } from "../../lib/filePreview";
import { ThreadInlineFilePreview } from "./ThreadInlineFilePreview";
import { openedImage, openedMediaPreview } from "./openedMediaPreview";
import { ThreadOpenedMedia, type ThreadOpenedMediaProps } from "./ThreadOpenedMedia";
import { flattenThemeColor, themeColorWithContrast } from "../../lib/mobileTheme";
import { PresentationSource } from "../../components/ui/NativePresentation";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import Animated, {
  FadeIn,
  FadeOut,
  ReduceMotion,
  LayoutAnimationConfig,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  notifyClipboardWriteStart,
  subscribeClipboardWriteStart,
} from "../../lib/clipboardWriteObserver";
import { useDeadlinePassed } from "../../lib/clock";
import { copyTextWithHaptic, tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { createStreamingMarkdownProjector } from "../../lib/streamingMarkdown";
import { downloadAndShareAttachment } from "../../lib/attachmentDownload";
import type { AttachPreviewFile } from "../../lib/mediaActionsSource";
import { splitMarkdownDetails } from "../../lib/markdownDetails";
import { markdownReferenceDefinitions, withReferenceDefinitions } from "../../lib/markdownDocument";
import { hasWideMarkdownBlock } from "../../lib/wideMarkdownBlocks";
import {
  SelectableMarkdownText,
  type MarkdownFileContextMenu,
  type MarkdownImageRenderer,
  type MarkdownImageSourceResolver,
  type MarkdownLinkCustomization,
  type NativeMarkdownTextStyle,
  type SelectableMarkdownSkill,
} from "../../native/SelectableMarkdownText";
import { needsStreamMdx, StreamMdxMarkdownView } from "../../native/StreamMdxMarkdownView";

import { AppText as Text } from "../../components/ui/AppText";
import { Toast } from "../../components/ui/Toast";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import {
  markdownFileEmbedLabel,
  resolveMarkdownMediaPreview,
  retargetMarkdownMediaPreview,
} from "../../lib/markdownMedia";
import {
  attachmentVideoPreviewSource,
  mediaVideoThumbnailKey,
  type MediaVideoPreviewSource,
} from "../../lib/videoPreviewSource";
import { CopyTextButton } from "./CopyTextButton";
import { Menu } from "../../components/ui/Menu";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useBarInset, useContentTopInset } from "../../components/ui/useBarInset";
import { copyPromptLink } from "../prompt-links/prompt-link-actions";
import {
  parseReviewCommentMessageSegments,
  reviewCommentChipLabel,
} from "../review/reviewCommentSelection";
import {
  ReviewCommentCard,
  useReviewCommentColors,
  type ReviewCommentColors,
} from "../review/ReviewCommentCard";
import { cn } from "../../lib/cn";
import {
  deriveCenteredContentHorizontalPadding,
  deriveThreadWorkLogSizing,
  type LayoutVariant,
} from "../../lib/layout";
import {
  resolveNativeMarkdownTypography,
  resolveScaledTextRole,
} from "../../lib/appearancePreferences";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { resolveHighlightLanguage } from "../../lib/highlightLanguage";
import { highlightCode, withTokenStarts } from "../../lib/highlights";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import {
  normalizeNativeMarkdownUrl,
  resolveMarkdownLinkPresentation,
} from "../../lib/markdownLinks";
import {
  createThreadFeedCache,
  createWorkRowCopyCoordinator,
  feedEntryHistoryEndOrdinal,
  threadFeedCompactionLabels,
  failedFeedRunIds,
  deriveThreadFeedPresentation,
  withoutAgentLaunchTools,
  threadFeedPlans,
  foldedMessageSummary,
  feedReplyIsInProgress,
  threadFeedRunIsUnsettled,
  isContextCompactionActivityGroup,
  isContextHandoffActivityGroup,
  isLinkRequestActivityGroup,
  isFeedbackRequestActivityGroup,
  isHandoffRequestActivityGroup,
  isSecretRequestActivityGroup,
  type ThreadFeedDisplay,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
  type WorkRowCopyCoordinator,
  type WorkRowCopyRequest,
  messageFoldRunId,
  threadFeedEntryMatchesSource,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  expandRunFold,
  INITIAL_RUN_FOLDS,
  runFoldsAfterLatestRunChange,
  toggleRunFold,
  type RunFolds,
} from "@t3tools/client-runtime/work-log/run-folds";
import {
  historyGapSeamsByRow,
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadGap,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
  type ThreadHistoryGapSeam,
} from "@t3tools/client-runtime/state/threads";
import type { ThreadContentPresentation } from "./threadContentPresentation";
import {
  resolveThreadFeedReflowAnchor,
  type ThreadFeedReflowAnchor,
  type ThreadWorkGroupScrollPosition,
} from "./thread-feed-scroll-position";
import {
  collapsedWorkLogHeight,
  ThreadDisclosureChevron,
  THREAD_DISCLOSURE_TRANSITION_MS,
  ThreadWorkGroupToggle,
  PreviousThinkingLabel,
  ThreadDeliveryRow,
  ThreadThinkingRow,
  ThreadWorkLog,
  type RenderReasoning,
  type ViewedImageRenderer,
} from "./thread-work-log";
import { LaunchedFrom, ThreadSubagentGroup } from "./thread-subagent-group";
import { MarkdownReveal, MarkdownReveals } from "../../native/markdownReveal";
import { SentBubble } from "./SendFeedback";
import { type LaunchSend, type LeaveForEnd, type SendPresentation } from "./send-presentation";
import { AfterSend, SentReceipt, useWaitDue } from "./AfterSend";
import { ListEase } from "./ListEase";
import { MessageBubble } from "./MessageBubble";
import { useTranscriptDisclosures } from "./transcript-disclosures";
import {
  appendGuestPendingMessages,
  appendPendingThreadMessages,
  createPendingTurnAppender,
  createThreadFeedGrouping,
  isCompactionCommandFeedEntry,
  TranscriptArrivals,
  adjacentAssistantReply,
  joinProviderStart,
  waitingRows,
  isReply,
  isBriefReply,
  type GroupedThreadFeedRow,
  type ThreadFeedRow,
} from "./pending-thread-feed";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { foldFillsViewport, resolveThreadFeedFixedItemSize } from "./thread-feed-item-size";
import { ThreadHtmlRender } from "./HtmlRenderWebView";
import { ThreadApertureEmbed } from "./ThreadApertureEmbed";
import { ThreadMcpApp } from "./McpAppWebView";
import { assetEnvironment, useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  environmentSession,
  readEnvironmentScope,
  usePreparedConnection,
} from "../../state/session";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import {
  agentDelegateWorktrees,
  agentGitDirectories,
  agentWorkingDirectories,
  findAgentReplyFile,
  needsWorkspaceBasenameLookup,
  pickCaseInsensitiveLinkMatch,
  pickProjectLinkMatch,
  pickWorkspaceLinkMatch,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
  workspaceLinkLookupQuery,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import {
  resolveThreadLink,
  useEnvironmentPreviewTunnelOff,
  useLiveThreadLinkLabels,
  useQuietThreadShellSelector,
} from "../../state/entities";
import { useThreadChipIcons } from "./useThreadChipIcons";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useEnvironmentQuery } from "../../state/query";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { serverEnvironment } from "../../state/server";
import { useModelMentions } from "../../state/model-mentions";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { composerDocumentAttachmentRecord } from "../../lib/composerContext";
import * as Option from "effect/Option";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  threadFamilies,
} from "../../state/threads";
import { ThreadWorkflowOpening, useWorkflowOpening } from "./thread-workflow-opening";
import { useAtomCommand } from "../../state/use-atom-command";
import { useV2ItemSupport } from "../../state/v2-item-support";
import {
  fileRoutePathSegments,
  isAbsolutePath,
  resolveFileLinkPath,
  resolveWorkspaceFilePath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";
import { useForkFromRun } from "./useForkFromRun";
import { resolveUserMessageIntentBadge } from "./userMessageIntentBadge";
import {
  fileChipClipboardPath,
  fileChipMenu,
  resolveFileChipTarget,
  type FileChipTarget,
} from "./fileChipMenu";
import {
  findLatestTurnChangingFile,
  type ThreadCheckpointSummary,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import { getReviewSectionIdForCheckpoint } from "../review/reviewModel";
import { setReviewSelectedSectionIdForThread } from "../review/reviewState";
import { mediaLibraryKind } from "../../lib/saveToMediaLibrary";
import { useFileChipShare } from "./useFileChipShare";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useOpenThreadLink } from "./useOpenThreadLink";
import {
  MarkdownImageAvailableWidthContext,
  ThreadMarkdownImage,
  ThreadMarkdownImageUnavailable,
  ThreadMarkdownImageView,
} from "./ThreadMarkdownImage";
import { INLINE_SVG_DATA_URL } from "../../lib/svgDataUrl";
import { ZoomableImagePressable } from "./ZoomableImagePressable";
import { openSettings } from "../settings/settings-navigation";
import { loopbackUrlForDevice } from "../browser/browserTabs";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";
import {
  THREAD_FEED_MAINTAIN_SCROLL_AT_END,
  landAtThreadFeedEnd,
  shouldCatchUpThreadFeed,
  threadFeedEndThreshold,
} from "./threadFeedEndFollow";
import { useMessageTimeFormatter } from "./useMessageTimeFormatter";
import { perfProbe, type PerfProbe } from "../development/perf-probe-hooks";

// iOS interactive dismissal starts only once the finger reaches the keyboard, below the floating
// composer, so a drag toward older messages dismisses it explicitly.
const KEYBOARD_DISMISS_DRAG_DISTANCE = 16;

const linkedThreadEnvironmentIds = (markdown: string, environmentId: EnvironmentId) =>
  hasThreadLinks(markdown)
    ? threadLinkRefs(markdown, environmentId).map((ref) => ref.environmentId)
    : [];

const WIDE_MARKDOWN_BLOCK_OPTIONS = {
  // iOS blockquotes and selectable text measure separately; definite bubble width matches UIKit's drawing width.
  includeBlockquotes: Platform.OS === "ios",
  includeOrderedLists: Platform.OS === "android",
} as const;

const TURN_FOLD_HEIGHT = 42;
const STREAM_END_FOLLOW = { ...THREAD_FEED_MAINTAIN_SCROLL_AT_END, animated: true } as const;
// Rows re-measure within a few frames of a width change.
const REFLOW_ANCHOR_TTL_MS = 1_000;
const FEED_PADDING_TOP = 12;
const VIEWED_IMAGE_GAP = 8;
const USER_BUBBLE_HORIZONTAL_PADDING = 3.5 * 3.5;
const ASSISTANT_ROW_HORIZONTAL_PADDING = 3.5;

/** How long a jump to a message may keep looking for it. */
const JUMP_LIMIT_MS = 12_000;
/** The rows above a hit can still change size while it is being placed. */
const JUMP_AIMS = 4;
const JUMP_GONE_MS = 2_500;

function nowTimestampMs(): number {
  return performance.now();
}

export interface ThreadFeedHistoryControls {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadEarlier: () => void;
  /** Loads the entry: the history down to it, or the page around it when it is far back. */
  readonly onLoadThrough: (entryId: string) => Promise<"loaded" | "noop" | "busy" | "error">;
  readonly gaps: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly onLoadGap: (seamItemId: string) => Promise<unknown>;
  /** A visible turn item holds a deferred turn fold, which can hide a jump target. */
  readonly hasDeferredTurnWork: boolean;
}

export interface ThreadFeedProps {
  readonly draft?: boolean;
  readonly childThreadInputs?: ThreadFeedDisplay["childThreadInputs"];
  readonly onOpenAgents?: (() => void) | undefined;
  /** The cached messages can be out of date while the thread checks in; they dim until it is current. */
  readonly syncing?: boolean;
  /** Includes quick reconnects that finish before the syncing label appears. */
  readonly catchingUp?: boolean;
  readonly toolCallVisibility?: ToolCallVisibility;
  readonly windowsHost?: boolean;
  readonly worktreeSetup?: WorktreeSetupCardProps | null;
  readonly preparingWorktree?: boolean;
  readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
  readonly dispatchingMessageId: MessageId | null;
  readonly onEditPendingMessage: ((message: QueuedThreadMessage) => void) | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null while the thread's creation is queued: reading detail then caches a not-found as deleted. */
  readonly detailRef: ScopedThreadRef | null;
  readonly threadTitle: string;
  readonly workspaceRoot?: string | null;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly pendingHandoff?: HandoffEndpoints | null;
  readonly mergeBackPending?: boolean;
  /** Thread states that close the feed: background work, then snooze or settle. */
  readonly statusLines?: ReadonlyArray<ThreadStatusLineModel>;
  readonly footer?: ReactNode;
  readonly contentPresentation: ThreadContentPresentation;
  readonly latestRun: ThreadFeedLatestRun | null;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive?: boolean;
  /** The agent a message sent here goes to. */
  readonly agentName?: string | undefined;
  readonly agentDriver?: string | undefined;
  readonly feedEdge: number;
  readonly launchSend: RefObject<LaunchSend | null>;
  readonly leaveForEnd: RefObject<LeaveForEnd | null>;
  readonly sends: SendPresentation;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly freeze: SharedValue<boolean>;
  readonly anchorMessageId: MessageId | null;
  /** A message to scroll to once it is in the feed; see `onJumpedToMessage`. */
  readonly jumpTo?: ThreadMessageJump | null;
  readonly waitingForPanel?: boolean;
  readonly onJumpedToMessage?: () => void;
  /** Open at the last user message instead of the end. */
  readonly openAtLastUserMessage?: boolean;
  readonly contentInsetEndAdjustment: SharedValue<number>;
  readonly keyboardOffset: number;
  /** From a send until the keyboard that was open for it has closed. */
  readonly sendingWithKeyboard?: boolean;
  readonly fitShortFeedToViewport?: boolean;
  readonly contentBottomInset?: number;
  readonly historyControls?: ThreadFeedHistoryControls;
  readonly contentMaxWidth?: number;
  readonly contentSideInsets?: { readonly left: number; readonly right: number };
  readonly layoutVariant?: LayoutVariant;
  readonly usesAutomaticContentInsets?: boolean;
  readonly onHeaderMaterialVisibilityChange?: (visible: boolean) => void;
  readonly followingEnd: boolean;
  /** A card over the composer already shows the step that waits, so its row stays closed. */
  readonly awaitingAnswer?: boolean;
  /** Names the card over the composer, so the feed can glide as it comes and goes. */
  readonly overlayCard?: string;
  readonly onIsAtEndChange?: (isAtEnd: boolean) => void;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  readonly canCiteInThread?: boolean;
  readonly onCiteAssistantText?: (citation: AssistantCitation) => boolean;
  readonly onAttachPreviewFile?: AttachPreviewFile | undefined;
}

const USER_MESSAGE_COPY_MENU_ACTIONS = [
  { id: "copy-prompt-link", title: msg("Copy prompt link"), image: "link" },
];

function UserMessageCopyButton(props: {
  readonly large?: boolean;
  readonly text: string;
  readonly onBeforeCopy: () => void;
  readonly onCopy: (() => Promise<void>) | undefined;
  readonly tintColor: ColorValue;
}) {
  const gt = useGT();
  const m = useMessages();
  const button = (
    <CopyTextButton
      accessibilityLabel={gt`Copy message`}
      text={props.text}
      onBeforeCopy={props.onBeforeCopy}
      onCopy={props.onCopy}
      tintColor={props.tintColor}
      buttonSize={props.large ? 44 : 28}
      iconSize={props.large ? 16 : 13}
    />
  );
  const linkText = replaceComposerContextReferences(props.text, (reference) => reference.label);
  if (
    linkText.length > PROMPT_LINK_MAX_PROMPT_LENGTH ||
    sanitizeLinkedPrompt(linkText).text.length === 0
  ) {
    return button;
  }
  return (
    <Menu
      actions={USER_MESSAGE_COPY_MENU_ACTIONS.map((action) => ({
        ...action,
        title: m(action.title),
      }))}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "copy-prompt-link") {
          props.onBeforeCopy();
          void copyPromptLink(linkText);
        }
      }}
      shouldOpenOnLongPress
    >
      {button}
    </Menu>
  );
}

function AssistantForkButton(props: {
  readonly environmentId: EnvironmentId;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly sourceTitle: string;
}) {
  const support = useV2ItemSupport({
    environmentId: props.environmentId,
    sourceThreadId: props.projectedItem.sourceThreadId,
    sourceItemId: props.projectedItem.sourceItemId,
  });
  const gt = useGT();
  const { fork, busy } = useForkFromRun(props.environmentId, props.sourceTitle);
  const canFork = canForkProjectedAssistantItem({
    projectedItem: props.projectedItem,
    capabilities: support.providerSession?.capabilities,
  });
  const runId = props.projectedItem.item.runId;

  if (!canFork || runId === null) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Fork from this response`}
      disabled={busy}
      onPress={() => {
        fork({ sourceThreadId: props.projectedItem.sourceThreadId, runId });
      }}
      className="h-7 w-7 items-center justify-center disabled:opacity-40"
      style={
        Platform.OS === "android"
          ? { width: props.buttonSize, height: props.buttonSize }
          : undefined
      }
    >
      {busy ? (
        <AppActivityIndicator size="small" />
      ) : (
        <SymbolView
          name="arrow.triangle.branch"
          size={props.iconSize}
          tintColor={props.iconColor}
          type="monochrome"
        />
      )}
    </Pressable>
  );
}

function AssistantShareButton(props: {
  readonly text: string;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
}) {
  const gt = useGT();
  if (props.text.trim().length === 0) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Share response`}
      onPress={() => {
        void Haptics.selectionAsync();
        Share.share({ message: props.text }).catch((cause: unknown) =>
          console.error("Failed to share response.", cause),
        );
      }}
      className="h-7 w-7 items-center justify-center"
      style={
        Platform.OS === "android"
          ? { width: props.buttonSize, height: props.buttonSize }
          : undefined
      }
    >
      <SymbolView
        name="square.and.arrow.up"
        size={props.iconSize}
        tintColor={props.iconColor}
        type="monochrome"
      />
    </Pressable>
  );
}

function MessageImage(props: {
  readonly source: ComponentPropsWithRef<typeof ExpoImage>["source"];
  readonly className: string;
  readonly maxWidth?: number;
  readonly height?: number;
  readonly accessibilityLabel: string;
  readonly picture?: { messageId: string; index: number };
  readonly handoff?: SentImageHandoff;
  /** The shape it is known to have before it loads. */
  readonly knownSize?: { readonly width: number; readonly height: number } | null;
  readonly onPress: () => void;
  readonly onLoad?: (size: { readonly width: number; readonly height: number }) => void;
  readonly onError?: () => void;
}) {
  const imageStyle = useResolveClassNames(props.className);
  const [loadedSize, setSize] = useState<{ width: number; height: number } | null>(null);
  // Until it loads, assume a handed-off image is a photo larger than the bubble's caps.
  const size =
    props.handoff?.size ??
    loadedSize ??
    props.knownSize ??
    (props.handoff ? { width: props.handoff.aspectRatio * 4096, height: 4096 } : null);
  const contentFit = props.maxWidth === undefined ? "cover" : "contain";
  const displaySize =
    props.maxWidth !== undefined && size !== null
      ? resolveMarkdownImageDisplaySize({
          sourceWidth: size.width,
          sourceHeight: size.height,
          availableWidth: props.maxWidth,
        })
      : null;
  const image = (
    <ExpoImage
      source={props.source}
      cachePolicy="memory-disk"
      style={{ width: "100%", height: "100%" }}
      contentFit={contentFit}
      placeholder={props.handoff ? { uri: props.handoff.uri } : undefined}
      placeholderContentFit={contentFit}
      transition={props.handoff || props.picture ? 0 : MOBILE_MOTION.swap}
      onLoad={(event) => {
        if (props.maxWidth !== undefined) setSize(event.source);
        props.onLoad?.(event.source);
      }}
      onError={props.onError}
    />
  );
  return (
    <ZoomableImagePressable
      accessibilityRole="imagebutton"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={[
        imageStyle,
        { overflow: "hidden" },
        props.maxWidth !== undefined
          ? (displaySize ?? {
              width: Math.min(props.maxWidth, MARKDOWN_IMAGE_MAX_WIDTH),
              aspectRatio: 1.3,
            })
          : props.height !== undefined
            ? { height: props.height }
            : undefined,
      ]}
    >
      {props.picture ? (
        <MessageBubble
          messageId={props.picture.messageId}
          kind="photo"
          ordinal={props.picture.index}
          color={undefined}
          cornerRadius={20}
          style={{ width: "100%", height: "100%" }}
        >
          {image}
        </MessageBubble>
      ) : (
        image
      )}
    </ZoomableImagePressable>
  );
}

function MessageAttachmentImage(props: {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly className: string;
  readonly maxWidth?: number;
  readonly height?: number;
  readonly picture?: { messageId: string; index: number };
  readonly handoff?: SentImageHandoff;
  readonly onImageLoad?: (image: SentImageHandoff) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const withGallery = useFilePreviewGallery();
  const previewSource = remoteAttachmentImageSource(props.environmentId, props.attachmentId, props);
  const { resource } = previewSource;
  const sourceIdentifier = filePreviewSourceIdentifier(previewSource);
  const asset = useAssetUrlState(props.environmentId, resource);
  const uri = asset._tag === "Success" ? asset.url : null;
  const refreshAssetUrl = useRefreshAssetUrl(props.environmentId, resource);
  const retriedImage = useRef(false);
  const shapeKey = `attachment:${props.attachmentId}`;
  const knownSize =
    (asset._tag === "Success" ? asset.imageDimensions : undefined) ?? seenImageSize(shapeKey);
  const { handoff } = props;
  const source =
    uri !== null
      ? assetImageSource(props.environmentId, resource, uri)
      : handoff !== undefined
        ? { uri: handoff.uri }
        : null;

  if (source === null) {
    return (
      <View
        className={`${props.className} items-center justify-center`}
        style={
          props.maxWidth !== undefined
            ? knownSize
              ? resolveMarkdownImageDisplaySize({
                  sourceWidth: knownSize.width,
                  sourceHeight: knownSize.height,
                  availableWidth: props.maxWidth,
                })
              : { width: Math.min(props.maxWidth, MARKDOWN_IMAGE_MAX_WIDTH), aspectRatio: 1.3 }
            : props.height !== undefined
              ? { height: props.height }
              : undefined
        }
      >
        <AppActivityIndicator />
      </View>
    );
  }

  return (
    <PresentationSource identifier={sourceIdentifier}>
      <MessageImage
        picture={props.picture}
        source={source}
        className={props.className}
        maxWidth={props.maxWidth}
        height={props.height}
        accessibilityLabel={gt`Open ${{ name: props.name }}`}
        {...handoffProps(handoff)}
        knownSize={knownSize}
        onPress={() => props.onPressPreview(withGallery({ ...previewSource, sourceIdentifier }))}
        onLoad={(size) => {
          retriedImage.current = false;
          rememberImageSize(shapeKey, size);
          if (handoff)
            props.onImageLoad?.({ uri: handoff.uri, size, aspectRatio: size.width / size.height });
        }}
        onError={() => {
          if (retriedImage.current) return;
          retriedImage.current = true;
          void refreshAssetUrl();
        }}
      />
    </PresentationSource>
  );
}

function isImageAttachment(attachment: ChatAttachment): attachment is ChatImageAttachment {
  return attachment.type === "image" || imageMimeType(attachment) !== null;
}

function isFileAttachment(attachment: ChatAttachment): attachment is ChatFileAttachment {
  return attachment.type === "file";
}

function isMediaAttachment(attachment: ChatAttachment): boolean {
  return (
    isImageAttachment(attachment) ||
    (isFileAttachment(attachment) && videoMimeType(attachment) !== null)
  );
}

function MessageAttachmentFile(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatFileAttachment;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
  readonly standaloneFile?: boolean;
  readonly available?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const sourceIdentifier = useId();
  const navigation = useNavigation();
  const { selectedThread } = useThreadSelection();
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    refresh: true,
    reportFailure: false,
  });
  const preparedConnection = usePreparedConnection(props.environmentId);
  const { attachment } = props;
  const videoType = videoMimeType(attachment);
  const isPdf = isPdfFile(attachment);
  const fileTypeLabel = isPdf
    ? "PDF"
    : (attachment.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toUpperCase() ??
      gt({ context: "generic file type label" })`File`);
  const sizeLabel = formatAttachmentSize(attachment.sizeBytes, messages, locale);
  const httpBaseUrl = Option.isSome(preparedConnection)
    ? preparedConnection.value.httpBaseUrl
    : null;
  const openingRef = useRef<AbortController | null>(null);
  const [opening, setOpening] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setOpening(false);
      return () => {
        openingRef.current?.abort();
        openingRef.current = null;
      };
      // oxlint-disable-next-line react/memo-dependencies -- Changing the attachment or connection cancels the previous file open even while this screen stays focused.
    }, [props.environmentId, attachment.id, httpBaseUrl]),
  );

  const shareFile = (sourceIdentifier?: string) => {
    if (props.available === false || httpBaseUrl === null || openingRef.current) return;
    const controller = new AbortController();
    openingRef.current = controller;
    setOpening(true);
    const finish = (message: string | null) => {
      if (message !== null && !controller.signal.aborted) {
        Dialog.alert(gt`Could not open attachment`, message);
      }
      if (openingRef.current === controller) {
        openingRef.current = null;
        setOpening(false);
      }
    };
    void (async () => {
      const result = await createAssetUrl({
        environmentId: props.environmentId,
        input: {
          resource: {
            _tag: "attachment",
            attachmentId: attachment.id,
            fileName: attachment.name,
            mimeType: attachment.mimeType,
          },
        },
      });
      if (controller.signal.aborted) return finish(null);
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        return finish(errorDisplayMessage(error, messages) ?? gt`The attachment is unavailable.`);
      }
      const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
      if (url === null) return finish(gt`The attachment could not be opened.`);
      const shared = await settlePromise(() =>
        downloadAndShareAttachment({
          url,
          attachment,
          signal: controller.signal,
          sourceIdentifier,
        }),
      );
      if (shared._tag === "Failure") {
        const error = squashAtomCommandFailure(shared);
        return finish(errorDisplayMessage(error, messages) ?? gt`The attachment is unavailable.`);
      }
      finish(null);
    })();
  };

  const openAttachment = () =>
    isPdf
      ? props.onPressPreview({
          kind: "pdf",
          name: attachment.name,
          environmentId: props.environmentId,
          resource: {
            _tag: "attachment",
            attachmentId: attachment.id,
            fileName: attachment.name,
            mimeType: "application/pdf",
          },
          sourceIdentifier,
        })
      : navigation.navigate("ThreadAttachment", {
          environmentId: String(props.environmentId),
          ...(selectedThread ? { threadId: String(selectedThread.id) } : {}),
          attachmentId: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: String(attachment.sizeBytes),
        });
  const inlineKind = inlineFilePreviewKind(attachment);
  if (inlineKind) {
    return (
      <PresentationSource identifier={sourceIdentifier}>
        <ThreadInlineFilePreview
          key={attachment.id}
          source={{
            kind: "document",
            name: attachment.name,
            mimeType: attachment.mimeType,
            environmentId: props.environmentId,
            resource: {
              _tag: "attachment",
              attachmentId: attachment.id,
              fileName: attachment.name,
              mimeType: attachment.mimeType,
              disposition: "inline",
            },
          }}
          voiceDuration={voiceMessageDuration(attachment)}
          onOpen={openAttachment}
          onPlaybackStart={props.onPlaybackStart}
          onLongPress={() => shareFile(sourceIdentifier)}
        />
      </PresentationSource>
    );
  }

  if (videoType !== null) {
    return (
      <View className="my-1" style={{ width: 224, maxWidth: "100%" }}>
        <ThreadMarkdownVideo
          source={attachmentVideoPreviewSource(props.environmentId, attachment, sourceIdentifier)}
          onPlaybackStart={props.onPlaybackStart}
        />
      </View>
    );
  }

  const disabled = props.available === false || opening || httpBaseUrl === null;
  return (
    <PresentationSource
      identifier={sourceIdentifier}
      className="my-1"
      style={{ width: 280, maxWidth: "100%" }}
    >
      <RaisedSurface className="min-w-0 flex-row items-center overflow-hidden rounded-2xl">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
          accessibilityValue={{ text: `${fileTypeLabel}, ${sizeLabel}` }}
          accessibilityState={{ disabled, busy: opening }}
          disabled={disabled}
          className="min-w-0 flex-1 flex-row items-center gap-3 p-3 active:bg-subtle"
          onLongPress={() => shareFile(sourceIdentifier)}
          onPress={openAttachment}
        >
          <View className="h-12 w-10 shrink-0 items-center justify-center rounded-lg bg-subtle">
            {opening ? (
              <AppActivityIndicator size="small" />
            ) : (
              <PierreEntryIcon path={attachment.name} kind="file" size={26} />
            )}
          </View>
          <View className="min-w-0 flex-1 gap-1">
            <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
              {attachment.name}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {fileTypeLabel} · {sizeLabel}
            </Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </Pressable>
        {props.standaloneFile ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Download ${{ name: attachment.name }}`}
            accessibilityState={{ disabled, busy: opening }}
            disabled={disabled}
            className="mr-1 min-h-11 w-11 items-center justify-center rounded-lg active:bg-subtle disabled:opacity-40"
            onPress={() => shareFile(sourceIdentifier)}
          >
            <SymbolView name="arrow.down" size={16} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        ) : null}
      </RaisedSurface>
    </PresentationSource>
  );
}

const handoffProps = (handoff: SentImageHandoff | undefined) => (handoff ? { handoff } : {});

function UserMessageMedia(props: {
  readonly messageId: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly pendingAttachments: QueuedThreadMessage["attachments"];
  readonly environmentId: EnvironmentId;
  readonly maxWidth: number;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
}) {
  const attachments = [...props.pendingAttachments, ...props.attachments];
  const collage = attachments.length > 1 && attachments.every(isImageAttachment);
  const imageProps = (index: number) => ({
    picture: { messageId: props.messageId, index },
    className: "w-full bg-user-bubble-foreground/15",
    maxWidth: collage ? undefined : props.maxWidth,
    height: !collage
      ? undefined
      : attachments.length === 2 || (attachments.length === 3 && index === 0)
        ? 192
        : attachments.length === 3
          ? (192 - StyleSheet.hairlineWidth) / 2
          : 96,
  });
  const media = [
    ...props.pendingAttachments.map((attachment, index) => {
      const image = isImageAttachment(attachment);
      return {
        image,
        content:
          image && attachment.uploadedAttachmentId ? (
            <MessageAttachmentImage
              environmentId={props.environmentId}
              attachmentId={attachment.uploadedAttachmentId}
              name={attachment.name}
              mimeType={attachment.mimeType}
              {...imageProps(index)}
              {...handoffProps(sentImageHandoff(props.messageId, index, attachment.id))}
              onImageLoad={(loaded) => rememberSentImage(props.messageId, index, loaded)}
              onPressPreview={props.onPressPreview}
            />
          ) : !image ? (
            <UserMessageVideo
              environmentId={props.environmentId}
              messageId={props.messageId}
              index={index}
              local={isFileBackedComposerAttachment(attachment) ? attachment : null}
              uploaded={
                attachment.uploadedAttachmentId === undefined
                  ? null
                  : { ...attachment, type: "file", id: attachment.uploadedAttachmentId }
              }
              onPlaybackStart={props.onPlaybackStart}
            />
          ) : (
            <PendingMessageImage
              attachment={attachment}
              {...imageProps(index)}
              {...handoffProps(sentImageHandoff(props.messageId, index, attachment.id))}
              onImageLoad={(image) => rememberSentImage(props.messageId, index, image)}
              onPressPreview={props.onPressPreview}
            />
          ),
      };
    }),
    ...props.attachments.map((attachment, index) => ({
      image: isImageAttachment(attachment),
      content: isImageAttachment(attachment) ? (
        <MessageAttachmentImage
          environmentId={props.environmentId}
          attachmentId={attachment.id}
          name={attachment.name}
          mimeType={attachment.mimeType}
          {...imageProps(props.pendingAttachments.length + index)}
          {...handoffProps(sentImageHandoff(props.messageId, index))}
          onPressPreview={props.onPressPreview}
        />
      ) : isFileAttachment(attachment) ? (
        <UserMessageVideo
          environmentId={props.environmentId}
          messageId={props.messageId}
          index={index}
          local={null}
          uploaded={attachment}
          onPlaybackStart={props.onPlaybackStart}
        />
      ) : null,
    })),
  ];
  return collage ? (
    <View style={{ width: 320, maxWidth: "100%", alignSelf: "flex-end" }}>
      <View
        className="overflow-hidden rounded-[20px] bg-border"
        style={{ gap: StyleSheet.hairlineWidth }}
      >
        {media.length === 3 ? (
          <View className="flex-row" style={{ gap: StyleSheet.hairlineWidth }}>
            <View className="min-w-0" style={{ flex: 3 }}>
              {media[0]!.content}
            </View>
            <View className="min-w-0" style={{ flex: 2, gap: StyleSheet.hairlineWidth }}>
              {media[1]!.content}
              {media[2]!.content}
            </View>
          </View>
        ) : (
          media
            .filter((_, index) => index % 2 === 0)
            .map((item, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- delivery re-ids attachments; position is the stable identity
              <View key={index} className="flex-row" style={{ gap: StyleSheet.hairlineWidth }}>
                <View className="min-w-0 flex-1">{item.content}</View>
                {media[index * 2 + 1] ? (
                  <View className="min-w-0 flex-1">{media[index * 2 + 1]!.content}</View>
                ) : null}
              </View>
            ))
        )}
        <View
          pointerEvents="none"
          className="absolute inset-0 rounded-[20px] border border-border-subtle"
        />
      </View>
    </View>
  ) : (
    <View className="items-end gap-2">
      {media.map((item, index) => (
        <View
          // oxlint-disable-next-line react/no-array-index-key -- delivery re-ids attachments; a new key would remount the media
          key={index}
          style={{ width: item.image ? undefined : 320, maxWidth: "100%" }}
        >
          <View className="overflow-hidden rounded-[20px]">
            {item.content}
            <View
              pointerEvents="none"
              className="absolute inset-0 rounded-[20px] border border-border-subtle"
            />
          </View>
        </View>
      ))}
    </View>
  );
}

function PendingMessageImage(props: {
  readonly attachment: QueuedThreadMessage["attachments"][number];
  readonly className: string;
  readonly maxWidth?: number;
  readonly height?: number;
  readonly picture?: { messageId: string; index: number };
  readonly handoff?: SentImageHandoff;
  readonly onImageLoad?: (image: SentImageHandoff) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const withGallery = useFilePreviewGallery();
  const { attachment, handoff } = props;
  const fileBacked = isFileBackedComposerAttachment(attachment);
  const preview = useLocalAttachmentPreview(fileBacked ? attachment : null);
  // The composer already showed this image; reuse its pixels and shape instead of a blank box.
  const uri =
    handoff?.uri ?? (fileBacked ? preview.uri : (attachment.dataUrl ?? attachment.previewUri));
  return (
    <MessageImage
      key={attachment.id}
      picture={props.picture}
      source={uri == null ? undefined : { uri }}
      className={props.className}
      maxWidth={props.maxWidth}
      height={props.height}
      accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
      {...handoffProps(handoff)}
      onLoad={(size) => {
        if (uri) props.onImageLoad?.({ uri, size, aspectRatio: size.width / size.height });
      }}
      onPress={() => {
        const source = composerImageGallery([attachment])[0];
        if (source) props.onPressPreview(withGallery(source));
      }}
    />
  );
}

/**
 * A sent video from queueing through delivery. Every stage renders this one player under a
 * thumbnail key of message and position, so swapping the local file for the server copy keeps
 * the poster on screen instead of remounting to black and extracting a frame again.
 */
function UserMessageVideo(props: {
  readonly environmentId: EnvironmentId;
  readonly messageId: string;
  readonly index: number;
  readonly local: FileBackedComposerAttachment | null;
  readonly uploaded: ChatFileAttachment | null;
  readonly onPlaybackStart: () => void;
}) {
  const sourceIdentifier = useId();
  const preview = useLocalAttachmentPreview(props.local);
  const localMimeType =
    props.local !== null ? (videoMimeType(props.local) ?? props.local.mimeType) : null;
  const current: MediaVideoPreviewSource | null =
    props.local !== null && localMimeType !== null && preview.uri !== null
      ? {
          type: "media",
          name: props.local.name,
          mimeType: localMimeType,
          uri: preview.uri,
          actionsSource: {
            name: props.local.name,
            mimeType: localMimeType,
            attachment: props.local,
          },
        }
      : props.uploaded !== null
        ? attachmentVideoPreviewSource(props.environmentId, props.uploaded, sourceIdentifier)
        : null;
  // Each copy of a message reopens its local file; keep the last source while the next one loads.
  const [shown, setShown] = useState(current);
  if (
    current !== null &&
    (shown === null || mediaVideoThumbnailKey(current) !== mediaVideoThumbnailKey(shown))
  ) {
    setShown(current);
  }
  const source = current ?? shown;
  if (source === null) {
    return (
      <View className="aspect-video items-center justify-center bg-black">
        {preview.error ? (
          <Text className="p-3 text-center text-xs text-white/70">{preview.error.message}</Text>
        ) : (
          <AppActivityIndicator />
        )}
      </View>
    );
  }
  return (
    <ThreadMarkdownVideo
      source={source}
      thumbnailKey={JSON.stringify(["user-message-video", props.messageId, props.index])}
      onPlaybackStart={props.onPlaybackStart}
      borderRadius={20}
    />
  );
}

/** A message's files as its bubble shows them; a guest's waiting message uses it too. */
function MessageAttachmentList(props: {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly environmentId: EnvironmentId;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
}) {
  return props.attachments.map((attachment) =>
    isImageAttachment(attachment) ? (
      <MessageAttachmentImage
        key={attachment.id}
        environmentId={props.environmentId}
        attachmentId={attachment.id}
        name={attachment.name}
        mimeType={attachment.mimeType}
        className="mt-1.5 aspect-[1.3] w-full rounded-[18px] bg-subtle-strong"
        onPressPreview={props.onPressPreview}
      />
    ) : isFileAttachment(attachment) ? (
      <MessageAttachmentFile
        key={attachment.id}
        environmentId={props.environmentId}
        attachment={attachment}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
      />
    ) : (
      <MessageAttachmentUnknown key={attachment.id} name={attachment.name} />
    ),
  );
}

function MessageAttachmentUnknown(props: { readonly name: string }) {
  return (
    <View className="flex-row items-center gap-2 py-1">
      <PierreEntryIcon path={props.name} kind="file" size={16} />
      <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
        {props.name}
      </Text>
    </View>
  );
}

// LegendList only computes hook visibility when the list has a viewability config.
const THREAD_MEDIA_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 0 };

// The composer and overlays beside the feed keep UIKit from finding it on its own, so
// register it with the screen controller. Header minimization observes this scroll view.
function ThreadFeedScrollView(props: ComponentPropsWithRef<typeof Animated.ScrollView>) {
  return (
    <NativeScrollViewMarker style={{ flex: 1 }}>
      <Animated.ScrollView {...props} className={cn(props.className, "bg-screen")} />
    </NativeScrollViewMarker>
  );
}

function ThreadMediaVisibility(props: {
  readonly rowId: string;
  readonly setRetainedRowId: Dispatch<SetStateAction<string | null>>;
  readonly children: ReactNode;
}) {
  const { rowId, setRetainedRowId } = props;
  const [visible, setVisible] = useState(false);
  useViewabilityAmount<ThreadFeedEntry>(
    useCallback((token) => setVisible(token.sizeVisible > 0), []),
  );
  const retain = useCallback(
    (retained: boolean) =>
      setRetainedRowId((current) => (retained ? rowId : current === rowId ? null : current)),
    [rowId, setRetainedRowId],
  );
  return (
    <ThreadMediaRetainContext value={retain}>
      <ThreadMediaVisibleContext value={visible}>{props.children}</ThreadMediaVisibleContext>
    </ThreadMediaRetainContext>
  );
}

/** The reply a link sits in; a file it cites may be where the agent worked before writing it. */
type MarkdownLinkReply = Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">;

interface MarkdownLinkHandlers {
  readonly onLinkPress: (href: string, reply?: MarkdownLinkReply) => void;
  /**
   * `checkpoints` are the latest of the thread that owns `reply` (the feed's own without one), for
   * a menu that has to follow them (Open diff).
   */
  readonly fileContextMenu: (
    href: string,
    checkpoints?: ReadonlyArray<ThreadCheckpointSummary>,
    reply?: MarkdownLinkReply,
  ) => MarkdownFileContextMenu | undefined;
  /** The checkpoint summaries of the thread that owns `reply`, which file links subscribe to. */
  readonly checkpointSummariesAtom?: (
    reply?: MarkdownLinkReply,
  ) => Atom.Atom<ReadonlyArray<ThreadCheckpointSummary>>;
  readonly onFileContextMenuAction: (
    href: string,
    actionId: string,
    reply?: MarkdownLinkReply,
  ) => void;
  /** `withGallery` pages the image through its message's images; the feed's viewer sits outside that scope. */
  readonly onImagePress?: (
    href: string,
    withGallery?: (source: FilePreviewSource) => FilePreviewSource,
  ) => void;
  readonly resolveImageSource?: MarkdownImageSourceResolver;
  readonly fileEmbedLabel?: (href: string, standalone: boolean) => string | null;
  readonly linkCustomization?: (href: string) => MarkdownLinkCustomization | undefined;
  readonly windowsDrivePaths?: boolean;
}

interface MarkdownStyleSets {
  readonly user: MarkdownStyleSet;
  readonly assistant: MarkdownStyleSet;
}

interface MarkdownStyleSet {
  readonly nativeTextStyle: NativeMarkdownTextStyle;
}

const ARTIFACT_TEMPLATE_SYMBOL_BY_KIND: Record<
  CodexArtifactTemplate["artifactKind"],
  AppSymbolName
> = {
  document: "doc.text",
  presentation: "chart.bar.xaxis",
  spreadsheet: "chart.bar.xaxis",
  site: "safari",
  "google-docs": "doc.text",
  "google-slides": "chart.bar.xaxis",
  "google-sheets": "chart.bar.xaxis",
  image: "camera",
  email: "text.bubble",
  slack: "text.bubble",
};

function ArtifactTemplateCard(props: {
  readonly template: CodexArtifactTemplate;
  readonly onUse?: ((template: CodexArtifactTemplate) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const direction = textDirection(props.template.displayName);
  return (
    <RaisedSurface
      className="my-2 min-w-0 flex-row items-center gap-3 p-3"
      style={direction ? { direction } : undefined}
    >
      <View className="h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-subtle">
        <SymbolView
          name={ARTIFACT_TEMPLATE_SYMBOL_BY_KIND[props.template.artifactKind]}
          size={20}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
          {props.template.displayName}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {codexArtifactTemplatePresentationLabel(props.template.artifactKind, messages)}
        </Text>
      </View>
      {props.onUse ? (
        <Button
          label={gt`Use template`}
          tone="secondary"
          accessibilityLabel={gt`Use ${{ name: props.template.displayName }} template`}
          onPress={() => props.onUse?.(props.template)}
        />
      ) : null}
    </RaisedSurface>
  );
}

const NO_CHECKPOINT_SUMMARIES_ATOM = Atom.make<ReadonlyArray<ThreadCheckpointSummary>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:thread-feed:checkpoint-summaries:null"),
);

/**
 * A turn's checkpoint lands after the message that names its file; iOS builds link menus on
 * render, so Open diff follows it here. Only text that can hold a file link (inline, reference
 * or code) subscribes; other text gets undefined and the menu reads the checkpoints itself.
 */
function useFileLinkCheckpoints(
  markdown: string,
  linkHandlers: MarkdownLinkHandlers,
  reply: MarkdownLinkReply | undefined,
) {
  const atom =
    /\]\(|\]:|`/.test(markdown) && linkHandlers.checkpointSummariesAtom
      ? linkHandlers.checkpointSummariesAtom(reply)
      : null;
  const checkpoints = useAtomValue(atom ?? NO_CHECKPOINT_SUMMARIES_ATOM);
  return atom === null ? undefined : checkpoints;
}

const AssistantMarkdownContent = memo(function AssistantMarkdownContent(props: {
  readonly markdown: string;
  readonly streaming?: boolean | undefined;
  readonly environmentId: EnvironmentId;
  readonly citationSource?: Pick<AssistantCitation, "threadId" | "messageId">;
  readonly onCopyThought?: () => void;
  readonly onCiteAssistantText?: (citation: AssistantCitation) => void;
  readonly markdownStyles: MarkdownStyleSet;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly reply?: MarkdownLinkReply | undefined;
  readonly onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  readonly renderImage: MarkdownImageRenderer;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill> | undefined;
  /** The read-aloud button's id for this reply; its text is `markdown`. */
  readonly readAloudId?: string | undefined;
  /** The reply is finished, so a selection in it can be read from. */
  readonly readAloudReadable?: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const locale = useFormattingLocale();
  const { mathRenderingEnabled } = useAppearancePreferences();
  const streamingMarkdownProjector = useMemo(
    () => (props.streaming ? createStreamingMarkdownProjector() : null),
    [props.streaming],
  );
  const liveMarkdown = useLiveThreadLinkLabels(
    props.markdown,
    props.environmentId,
    useLinkedEnvironments(
      hasThreadLinks(props.markdown) ? props.environmentId : null,
      linkedThreadEnvironmentIds(props.markdown, props.environmentId),
    ),
  );
  const [quoteSelection, setQuoteSelection] = useState<{
    markdown: string;
    selectors: ReturnType<typeof collectMobileAssistantTextSelectors>;
  } | null>(null);
  if (quoteSelection !== null && quoteSelection.markdown !== liveMarkdown) setQuoteSelection(null);
  const quoteChoices = quoteSelection?.selectors ?? [];
  const cite = ({ selector }: (typeof quoteChoices)[number]) => {
    if (!props.citationSource || !props.onCiteAssistantText) return;
    setQuoteSelection(null);
    props.onCiteAssistantText({
      version: 1,
      environmentId: props.environmentId,
      ...props.citationSource,
      ...selector,
    });
  };
  const models = useModelMentions(props.environmentId, props.markdown);
  const threadIcons = useThreadChipIcons(props.environmentId, liveMarkdown);
  const displayMarkdown = useMemo(
    () => streamingMarkdownProjector?.(liveMarkdown, true, mathRenderingEnabled) ?? liveMarkdown,
    [liveMarkdown, mathRenderingEnabled, streamingMarkdownProjector],
  );
  const withGallery = useFilePreviewGallery();
  const checkpoints = useFileLinkCheckpoints(props.markdown, props.linkHandlers, props.reply);
  const onImagePress = props.linkHandlers.onImagePress;
  const linkHandlers: MarkdownLinkHandlers = {
    ...props.linkHandlers,
    fileContextMenu: (href) => props.linkHandlers.fileContextMenu(href, checkpoints, props.reply),
    ...(onImagePress ? { onImagePress: (href: string) => onImagePress(href, withGallery) } : {}),
    onLinkPress: (href) => props.linkHandlers.onLinkPress(href, props.reply),
    onFileContextMenuAction: (href, actionId) =>
      props.linkHandlers.onFileContextMenuAction(href, actionId, props.reply),
    linkCustomization: (href) =>
      withChipIcon(props.linkHandlers.linkCustomization?.(href), threadIcons.get(href)),
  };

  return (
    <>
      <AssistantMarkdownBlocks
        markdown={displayMarkdown}
        streaming={props.streaming}
        onCopyThought={props.onCopyThought}
        onCiteText={
          props.onCiteAssistantText && props.citationSource
            ? (text, path) => {
                if (!text.trim()) return;
                if (text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
                  Dialog.alert(
                    gt`Quote is too long`,
                    gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
                  );
                  return;
                }
                const selectors = collectMobileAssistantTextSelectors(
                  props.streaming ? displayMarkdown : liveMarkdown,
                  path,
                  text,
                  m,
                );
                if (selectors.length === 0) {
                  Dialog.alert(
                    gt`Unable to locate quote`,
                    gt`Select more surrounding text to cite its source accurately.`,
                  );
                  return;
                }
                if (selectors.length === 1) cite(selectors[0]!);
                else setQuoteSelection({ markdown: liveMarkdown, selectors });
              }
            : undefined
        }
        markdownStyles={props.markdownStyles}
        linkHandlers={linkHandlers}
        onUseArtifactTemplate={props.onUseArtifactTemplate}
        renderImage={props.renderImage}
        skills={props.skills}
        models={models}
        readAloud={
          props.readAloudId
            ? {
                id: props.readAloudId,
                markdown: props.markdown,
                readable: props.readAloudReadable ?? false,
              }
            : undefined
        }
      />
      {quoteChoices.length > 0 && props.onCiteAssistantText ? (
        <Sheet title={gt`Choose quote source`} onClose={() => setQuoteSelection(null)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ padding: 20 }}
          >
            <ListSection
              separated
              title={gt`This text appears more than once. Choose the passage you selected.`}
            >
              {quoteChoices.map((choice) => (
                <ListActionRow
                  key={choice.selector.start}
                  label={gt`Occurrence ${{ index: choice.index + 1 }} of ${{ count: choice.count }}`}
                  description={`${choice.selector.prefix}${choice.selector.text}${choice.selector.suffix}`}
                  onPress={() => cite(choice)}
                />
              ))}
            </ListSection>
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
});

// Folds split first, so an artifact card inside a fold stays inside it.
function AssistantMarkdownBlocks(props: {
  readonly markdown: string;
  readonly streaming?: boolean | undefined;
  readonly citationPath?: string;
  readonly onCiteText?: (text: string, path: string) => void;
  readonly onCopyThought?: () => void;
  /** The reply's reference definitions, passed down by the enclosing fold. */
  readonly definitions?: ReadonlyArray<string> | undefined;
  readonly markdownStyles: MarkdownStyleSet;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  readonly renderImage: MarkdownImageRenderer;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill> | undefined;
  readonly models: ReturnType<typeof useModelMentions>;
  readonly readAloud?:
    | { readonly id: string; readonly markdown: string; readonly readable: boolean }
    | undefined;
}) {
  const m = useMessages();
  const { blocks, definitions } = useMemo(() => {
    const blocks = splitMarkdownDetails(props.markdown, m).map((block) =>
      block.kind === "details"
        ? block
        : { ...block, segments: splitCodexArtifactTemplateMarkdown(block.markdown) },
    );
    const [first] = blocks;
    // A reply rendered as one document resolves its own references; skip the extra parse.
    const whole = blocks.length === 1 && first?.kind === "markdown" && first.segments.length === 1;
    return {
      blocks,
      definitions: props.definitions ?? (whole ? [] : markdownReferenceDefinitions(props.markdown)),
    };
  }, [m, props.markdown, props.definitions]);
  return blocks.map((block, blockIndex) => {
    if (block.kind === "details") {
      return (
        <MarkdownDetailsFold
          key={`details:${block.sourceOffset}`}
          summary={block.summary}
          initiallyOpen={block.open}
        >
          <AssistantMarkdownBlocks
            {...props}
            markdown={block.body}
            streaming={props.streaming && blockIndex === blocks.length - 1}
            definitions={definitions}
            citationPath={`${props.citationPath ?? ""}${blockIndex}/`}
          />
        </MarkdownDetailsFold>
      );
    }
    return block.segments.map((segment, segmentIndex) => {
      const offset = block.sourceOffset + segment.sourceOffset;
      if (segment.kind === "artifact-template") {
        return (
          <ArtifactTemplateCard
            key={`artifact-template:${offset}`}
            template={segment.template}
            onUse={props.onUseArtifactTemplate}
          />
        );
      }
      if (segment.markdown.trim().length === 0) return null;
      const markdownProps = {
        streaming:
          props.streaming &&
          blockIndex === blocks.length - 1 &&
          segmentIndex === block.segments.length - 1,
        markdown: renderCodexInlineDirectivesAsMarkdown(
          withReferenceDefinitions(segment.markdown, definitions),
        ),
        skills: props.skills,
        models: props.models,
        textStyle: props.markdownStyles.nativeTextStyle,
        onCopyThought: props.onCopyThought,
        onCiteText: props.onCiteText
          ? (text: string) =>
              props.onCiteText?.(text, `${props.citationPath ?? ""}${blockIndex}:${segmentIndex}`)
          : undefined,
        ...props.linkHandlers,
        renderImage: props.renderImage,
      };
      if (needsStreamMdx(markdownProps.markdown)) {
        return <StreamMdxMarkdownView key={`stream-mdx:${offset}`} {...markdownProps} />;
      }
      return props.readAloud ? (
        <ReadAloudMarkdownText
          key={`markdown:${offset}`}
          {...markdownProps}
          readAloud={props.readAloud}
        />
      ) : (
        <SelectableMarkdownText key={`markdown:${offset}`} {...markdownProps} />
      );
    });
  });
}

function MarkdownDetailsFold(props: {
  readonly summary: string;
  readonly initiallyOpen: boolean;
  readonly children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(props.initiallyOpen);
  const iconSubtleColor = useUniwindTheme()["--color-icon-subtle"];
  return (
    <View className="my-2 border-y border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.summary}
        accessibilityState={{ expanded }}
        hitSlop={4}
        className="min-h-10 flex-row items-center gap-2 py-2"
        onPress={() => {
          void Haptics.selectionAsync();
          setExpanded((value) => !value);
        }}
      >
        <ThreadDisclosureChevron
          expanded={expanded}
          collapsedDirection="right"
          size={12}
          tintColor={iconSubtleColor}
        />
        <Text className="min-w-0 shrink font-t3-medium text-sm text-foreground">
          {props.summary}
        </Text>
      </Pressable>
      {expanded ? <View className="pb-3 pl-5">{props.children}</View> : null}
    </View>
  );
}

function useMarkdownStyles(): MarkdownStyleSets {
  const {
    appearance,
    fontFamilies,
    messageFontFamily,
    messageBoldFontFamily,
    monoFontFamily,
    density,
    transcriptStyle,
  } = useAppearancePreferences();
  const nativeMarkdownTypography = resolveNativeMarkdownTypography(appearance.baseFontSize);
  const theme = useUniwindTheme();
  const markdownBodyColor = theme["--color-md-body"];
  const markdownStrongColor = theme["--color-md-strong"];
  const markdownLinkColor = theme["--color-md-link"];
  const markdownBlockquoteBorder = theme["--color-md-blockquote-border"];
  const markdownCodeBg = theme["--color-md-code-bg"];
  const markdownCodeText = theme["--color-md-code-text"];
  const markdownInlineCodeText = theme["--color-foreground-secondary"];
  const markdownHrColor = theme["--color-md-hr"];
  // Native chip drawing parses opaque hex only, and this role is translucent.
  const contextChipBorderColor = flattenThemeColor(
    theme["--color-border"],
    theme["--color-user-bubble"],
  );
  const markdownUserBodyColor = theme["--color-user-bubble-foreground"];
  const markdownUserCodeBg = theme["--color-md-user-code-bg"];
  const markdownUserCodeText = theme["--color-md-user-code-text"];
  const markdownUserInlineCodeText = theme["--color-user-bubble-foreground-muted"];
  const markdownUserFenceBg = theme["--color-md-user-fence-bg"];
  const regularFontFamily = messageFontFamily;
  const boldFontFamily = messageBoldFontFamily;
  const lineHeight =
    nativeMarkdownTypography.lineHeight +
    (density === "generous" ? 2 : density === "compact" ? -2 : 0);
  // Your own words keep the composer's font and leading, so they do not change shape on send. The
  // reading font belongs to replies.
  const userFonts =
    transcriptStyle === "terminal"
      ? { regular: regularFontFamily, bold: boldFontFamily }
      : fontFamilies;
  // The size of the draft, so that a sent message keeps the size it was typed in.
  const userText = resolveScaledTextRole("body", appearance.baseFontSize);
  const paragraphSpacing = density === "generous" ? 16 : density === "compact" ? 8 : 12;

  return {
    user: {
      nativeTextStyle: {
        color: markdownUserBodyColor,
        strongColor: markdownUserBodyColor,
        mutedColor: markdownUserBodyColor,
        linkColor: themeColorWithContrast(markdownLinkColor, theme["--color-user-bubble"]),
        inlineCodeColor: markdownUserInlineCodeText,
        codeColor: markdownUserCodeText,
        codeBackgroundColor: markdownUserCodeBg,
        codeBlockBackgroundColor: markdownUserFenceBg,
        fileTextColor: markdownUserBodyColor,
        quoteMarkerColor: markdownUserBodyColor,
        dividerColor: markdownUserBodyColor,
        contextChipBorderColor,
        fontSize:
          transcriptStyle === "minimal" ? userText.fontSize : nativeMarkdownTypography.fontSize,
        lineHeight: userText.lineHeight,
        paragraphSpacing,
        headingFontSizes: nativeMarkdownTypography.headingFontSizes,
        fontFamily: userFonts.regular,
        headingFontFamily: userFonts.bold,
        boldFontFamily: userFonts.bold,
        monoFontFamily,
      },
    },
    assistant: {
      nativeTextStyle: {
        color: markdownBodyColor,
        strongColor: markdownStrongColor,
        mutedColor: markdownBodyColor,
        linkColor: markdownLinkColor,
        inlineCodeColor: markdownInlineCodeText,
        codeColor: markdownCodeText,
        codeBackgroundColor: markdownCodeBg,
        codeBlockBackgroundColor: markdownCodeBg,
        fileTextColor: markdownCodeText,
        quoteMarkerColor: markdownBlockquoteBorder,
        dividerColor: markdownHrColor,
        contextChipBorderColor,
        fontSize: nativeMarkdownTypography.fontSize,
        lineHeight,
        paragraphSpacing,
        headingFontSizes: nativeMarkdownTypography.headingFontSizes,
        fontFamily: regularFontFamily,
        headingFontFamily: boldFontFamily,
        boldFontFamily,
        monoFontFamily,
      },
    },
  };
}

const selectShellTitle = (shell: { readonly title: string } | null) =>
  shell === null ? null : shell.title.trim();

/** Messages from other agents fold to one line so the user's own messages stay easy to find. */
function AgentMessageFoldHeader(props: {
  readonly card?: { width: number; body: ReactNode; footer: ReactNode } | undefined;
  readonly environmentId: EnvironmentId;
  readonly senderThreadId?: ThreadId;
  /** A linked environment's sender title, for when this client cannot reach it. */
  readonly senderTitle?: string;
  readonly summary: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly iconSubtleColor: ColorValue;
}) {
  const senderShellTitle = useQuietThreadShellSelector(
    props.senderThreadId ? scopeThreadRef(props.environmentId, props.senderThreadId) : null,
    selectShellTitle,
  );
  const gt = useGT();
  const label = senderShellTitle || props.senderTitle?.trim() || gt`Agent`;
  if (props.card)
    return (
      <FoldedMessageCard
        width={props.card.width}
        label={label}
        summary={props.summary}
        expanded={props.expanded}
        onToggle={props.onToggle}
        footer={props.card.footer}
      >
        {props.card.body}
      </FoldedMessageCard>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label }}: ${{ summary: props.summary }}`}
      accessibilityHint={
        props.expanded ? gt`Double tap to hide the message.` : gt`Double tap to show the message.`
      }
      accessibilityState={{ expanded: props.expanded }}
      hitSlop={4}
      className="min-h-10 flex-row items-center gap-1.5 px-3.5 py-2"
      onPress={() => {
        void Haptics.selectionAsync();
        props.onToggle();
      }}
    >
      <SymbolView
        name="bubble.left.and.bubble.right"
        size={14}
        weight="medium"
        tintColorClassName="accent-user-bubble-foreground-muted"
        type="monochrome"
      />
      <Text
        numberOfLines={1}
        className="max-w-[50%] shrink-0 font-t3-medium text-sm text-user-bubble-foreground-muted"
      >
        {label}
      </Text>
      <Text numberOfLines={1} className="min-w-0 shrink text-sm text-user-bubble-foreground">
        {props.summary}
      </Text>
      <ThreadDisclosureChevron
        expanded={props.expanded}
        collapsedDirection="down"
        size={11}
        tintColor={props.iconSubtleColor}
      />
    </Pressable>
  );
}

function OpenSenderThreadButton(props: {
  readonly environmentId: EnvironmentId;
  readonly senderThreadId: ThreadId;
  /** In a linked environment, shown only when this client is connected to it. */
  readonly linked?: boolean;
  readonly large?: boolean;
}) {
  const openLinkedThread = useOpenLinkedThread();
  const linkedEnvironment = useEnvironmentPresentation(props.linked ? props.environmentId : null);
  if (props.linked && linkedEnvironment.presentation === null) return null;
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={props.large ? 0 : 6}
      style={props.large ? { minHeight: 44, justifyContent: "center" } : undefined}
      onPress={() =>
        openLinkedThread({
          environmentId: String(props.environmentId),
          threadId: String(props.senderThreadId),
        })
      }
    >
      <Text className="font-t3-medium text-xs text-foreground-secondary">
        <T>Open thread</T>
      </Text>
    </Pressable>
  );
}

function ThreadHomeWidgetUnsupported() {
  return (
    <RaisedSurface className="mb-3 gap-1 p-4">
      <Text className="font-t3-medium text-sm text-foreground">
        <T>Home Screen widget</T>
      </Text>
      <Text className="text-xs text-foreground-secondary">
        <T>Home Screen widgets aren't supported in this app.</T>
      </Text>
    </RaisedSurface>
  );
}

/** Automation prompts are long, repeated runbooks; a folded bubble keeps them out of the way. */
function ThreadAutomationMessageRow(props: {
  readonly cardWidth?: number | undefined;
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext;
  readonly scheduledTaskId: ScheduledTaskId | undefined;
  readonly timestampLabel: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly bubbleColor: string;
  readonly bubbleMaxWidth: number | "85%";
  readonly contentMaxWidth: number;
  readonly iconSubtleColor: ColorValue;
  readonly markdownStyles: MarkdownStyleSet;
  readonly reviewCommentColors: ReviewCommentColors;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly renderImage: MarkdownImageRenderer;
  readonly onCancelPendingWorkRowCopy: () => void;
  readonly note: ReactNode;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const tasks = useEnvironmentQuery(
    props.scheduledTaskId
      ? serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} })
      : null,
  );
  const taskTitle = tasks.data?.tasks.find((task) => task.id === props.scheduledTaskId)?.title;
  const summary = taskTitle ?? props.text.trim().split(/\r?\n/, 1)[0] ?? "";

  const body = (
    <MarkdownImageAvailableWidthContext value={props.contentMaxWidth}>
      <UserMessageContent
        text={props.text}
        environmentId={props.environmentId}
        context={props.context}
        markdownStyles={props.markdownStyles}
        reviewCommentColors={props.reviewCommentColors}
        skills={props.skills}
        linkHandlers={props.linkHandlers}
        renderImage={props.renderImage}
        onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
      />
    </MarkdownImageAvailableWidthContext>
  );
  const footer = (
    <View className="mt-1 flex-row flex-wrap items-center justify-end gap-2 pr-0.5">
      {props.scheduledTaskId ? (
        <Pressable
          accessibilityRole="link"
          hitSlop={props.cardWidth ? 0 : 6}
          style={props.cardWidth ? { minHeight: 44, justifyContent: "center" } : undefined}
          onPress={() => openSettings(navigation, "SettingsScheduledTasks")}
        >
          <Text className="font-t3-medium text-xs text-foreground-secondary">
            <T>Open automation</T>
          </Text>
        </Pressable>
      ) : null}
      <Text className="text-2xs tabular-nums text-step-detail">{props.timestampLabel}</Text>
      <UserMessageCopyButton
        large={!!props.cardWidth}
        text={props.text}
        onBeforeCopy={props.onCancelPendingWorkRowCopy}
        onCopy={undefined}
        tintColor={props.iconSubtleColor}
      />
    </View>
  );
  if (props.cardWidth !== undefined)
    return (
      <View className="mb-[12px] items-end">
        <FoldedMessageCard
          label={gt`Automation`}
          width={props.cardWidth}
          expanded={props.expanded}
          onToggle={props.onToggle}
          automation
          titled={!!taskTitle}
          summary={taskTitle ?? foldedMessageSummary(props.text)}
          footer={footer}
        >
          {body}
        </FoldedMessageCard>
        {props.note}
      </View>
    );
  return (
    <View className="mb-2 items-end pr-1">
      <View
        className="min-w-0 rounded-[20px]"
        style={{
          backgroundColor: props.bubbleColor,
          maxWidth: props.bubbleMaxWidth,
          ...(props.expanded ? { width: props.bubbleMaxWidth } : null),
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Automation: ${{ summary }}`}
          accessibilityHint={
            props.expanded ? gt`Double tap to hide the prompt.` : gt`Double tap to show the prompt.`
          }
          accessibilityState={{ expanded: props.expanded }}
          hitSlop={4}
          className="min-h-10 flex-row items-center gap-1.5 px-3.5 py-2"
          onPress={() => {
            void Haptics.selectionAsync();
            props.onToggle();
          }}
        >
          <SymbolView
            name="calendar.badge.clock"
            size={14}
            weight="medium"
            tintColorClassName="accent-user-bubble-foreground-muted"
            type="monochrome"
          />
          <Text className="font-t3-medium text-sm text-user-bubble-foreground-muted">
            <T>Automation</T>
          </Text>
          <Text numberOfLines={1} className="min-w-0 shrink text-sm text-user-bubble-foreground">
            {summary}
          </Text>
          <ThreadDisclosureChevron
            expanded={props.expanded}
            collapsedDirection="down"
            size={11}
            tintColor={props.iconSubtleColor}
          />
        </Pressable>
        {props.expanded ? <View className="px-3.5 pb-2.5">{body}</View> : null}
      </View>
      {props.note}
      {props.expanded ? footer : null}
    </View>
  );
}

/** Leads with why T3 Code compacted, when it did so without being asked. */
function compactionLabel(
  label: string,
  title: string | undefined,
  item: OrchestrationV2ProjectedTurnItem["item"],
  m: ReturnType<typeof useMessages>,
  locale: string,
) {
  const compacted =
    item.type === "compaction" &&
    item.status !== "failed" &&
    item.status !== "cancelled" &&
    item.status !== "interrupted" &&
    !isOrchestrationV2WorkActive(item.status);
  const tokens = compacted ? contextCompactionTokenCounts(item, locale) : null;
  const text =
    title === undefined || !compacted
      ? label
      : tokens
        ? m(msg`${{ title }} ${{ before: tokens.before }} → ${{ after: tokens.after }} tokens`)
        : title;
  // Non-breaking spaces keep "549K → 16.8K tokens" on one line when the label wraps.
  return text.replace(/ (→|tokens)/g, "\u00A0$1").replace(/→ /g, "→\u00A0");
}

// Only the few inline parts of the live timer ease their widths. Row geometry belongs to ListEase.
const CLOCK_LAYOUT = LinearTransition.duration(MOBILE_MOTION.swap).easing(MOBILE_EASING.arrive);

function useRunLabel(
  environmentId: EnvironmentId,
  startedAt: string | undefined,
  waiting: boolean,
) {
  const nowMs = toServerClock(environmentId, useVisibleSecondClock(Boolean(startedAt)));
  const gt = useGT();
  const messages = useMessages();
  if (!startedAt) return waiting ? gt`Waiting for input` : gt`Working…`;
  const seconds = Math.floor((nowMs - Date.parse(startedAt)) / 1_000);
  const duration = seconds > 0 ? formatDuration(seconds * 1_000, messages) : gt`${{ seconds: 0 }}s`;
  return waiting
    ? gt`Waiting for input · Elapsed ${{ duration }}`
    : gt`Working for ${{ duration }}`;
}

function RunFoldWorking(props: {
  waiting: boolean;
  environmentId: EnvironmentId;
  startedAt: string | undefined;
  rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
}) {
  const { reduced } = useMobileMotion();
  const label = useRunLabel(props.environmentId, props.startedAt, props.waiting);
  return (
    <View
      key={props.rowSizing.textSizeKey}
      accessible
      accessibilityLabel={label}
      className="shrink flex-row overflow-hidden"
    >
      {label.split(/(\d+)/u).map((part, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- The place in the clock is stable while the number changes.
        <Animated.View key={index} layout={reduced ? undefined : CLOCK_LAYOUT}>
          <MotionSwap value={part} roll={index % 2 === 1}>
            {(value) => (
              <Text
                numberOfLines={1}
                className={
                  props.rowSizing.minimal
                    ? "text-sm tabular-nums text-foreground-muted"
                    : "font-t3-medium text-sm tabular-nums text-foreground-muted"
                }
              >
                {value}
              </Text>
            )}
          </MotionSwap>
        </Animated.View>
      ))}
    </View>
  );
}

function RunFoldButton({
  entry,
  draining,
  waiting,
  environmentId,
  threadId,
  onToggle,
  rowSizing,
  iconColor,
}: {
  entry: Extract<ThreadFeedEntry, { type: "run-fold" }>;
  draining: boolean;
  waiting: boolean;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onToggle: (runId: RunId) => void;
  rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  iconColor: ColorValue;
}) {
  const gt = useGT();
  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const anchorsKey = entry.deferredWorkItemIds?.join("\n") ?? "";
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  // The server's start replaces the local one while the clock runs, which is no new label.
  const [lastStart, setLastStart] = useState(entry.workingSince);
  if (entry.workingSince && entry.workingSince !== lastStart) setLastStart(entry.workingSince);
  const workingSince = entry.workingSince ?? (draining ? lastStart : undefined);
  const passive = !!workingSince && !entry.agents;
  const load = () => {
    if (!anchorsKey) return;
    void Promise.all(
      anchorsKey
        .split("\n")
        .map((workAnchorId) => loadWork({ environmentId, input: { threadId, workAnchorId } })),
    ).then((results) => {
      const error = results.some(
        (result) => result._tag === "Failure" || result.value._tag === "error",
      );
      if (error) setOpening(false);
      setFailed(error);
    });
  };
  const loadOnExpand = useEffectEvent(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restored expanded folds load their deferred server history on mount.
  useEffect(() => {
    if (entry.expanded && anchorsKey && environmentId && threadId) loadOnExpand();
  }, [entry.expanded, anchorsKey, environmentId, threadId]);
  const error = anchorsKey && failed ? gt`Couldn't load work. Tap to retry.` : null;
  const loading = (opening || entry.expanded) && anchorsKey !== "" && !failed;
  // Keep the reply in place until all the work is available. Otherwise the partial
  // list replaces it, then moves a second time when the missing rows arrive.
  if (opening && entry.expanded) setOpening(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Complete the requested fold against the loaded projection.
  useLayoutEffect(() => {
    if (opening && !anchorsKey && !entry.expanded) onToggle(entry.runId);
  }, [opening, anchorsKey, entry.expanded, entry.runId, onToggle]);
  const toggle = () => {
    setFailed(false);
    if (opening) setOpening(false);
    else if (rowSizing.minimal && !entry.expanded && anchorsKey) {
      setOpening(true);
      load();
    } else if (error && entry.expanded) load();
    else onToggle(entry.runId);
  };

  const settled = error ? [entry.label, error].join(" · ") : entry.label;
  const content = (startedAt: string | undefined) => (
    <View
      className={
        rowSizing.minimal
          ? "min-w-0 flex-row items-center gap-[4px]"
          : "min-w-0 flex-row items-center gap-2"
      }
    >
      {startedAt || waiting ? (
        <RunFoldWorking
          waiting={waiting}
          environmentId={environmentId}
          startedAt={startedAt}
          rowSizing={rowSizing}
        />
      ) : (
        <Text
          key={rowSizing.textSizeKey}
          numberOfLines={rowSizing.minimal && (rowSizing.large || error) ? 0 : 1}
          className={
            rowSizing.minimal
              ? "shrink text-sm tabular-nums text-foreground-muted"
              : "shrink font-t3-medium text-sm tabular-nums text-foreground-muted"
          }
        >
          {settled}
        </Text>
      )}
      {!startedAt || entry.agents ? (
        rowSizing.minimal ? (
          <TranscriptCaret expanded={opening || entry.expanded} right />
        ) : (
          <ThreadDisclosureChevron
            expanded={entry.expanded}
            collapsedDirection="right"
            size={15}
            tintColor={iconColor}
          />
        )
      ) : null}
    </View>
  );

  return (
    <View className="min-w-0 flex-1">
      <InkPressable
        accessible={!passive}
        accessibilityLabel={workingSince || waiting ? undefined : settled}
        accessibilityRole={passive ? "text" : "button"}
        accessibilityState={passive ? undefined : { expanded: entry.expanded, busy: loading }}
        disabled={passive}
        onPress={passive ? undefined : toggle}
        hitSlop={rowSizing.minimal ? 0 : 4}
        className="min-w-0 flex-1 justify-center"
        style={{
          minHeight: Math.max(
            rowSizing.minimal || entry.agents || passive ? 44 : TURN_FOLD_HEIGHT - 3.5,
            rowSizing.estimatedRowHeight,
          ),
        }}
      >
        {/* A shorter past tense must not ellipsize the outgoing clock. */}
        {lastStart ? (
          <MotionSwap value={workingSince ? "working" : "done"} style={{ minWidth: 0 }}>
            {(state) => content(state === "working" ? (workingSince ?? lastStart) : undefined)}
          </MotionSwap>
        ) : (
          content(entry.workingSince)
        )}
      </InkPressable>
      {loading && !rowSizing.minimal ? (
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          className="gap-2 px-1 pb-2"
        >
          {(["40%", "60%", "33%"] as const).map((width) => (
            <View key={width} className="flex-row items-center gap-2">
              <View className="size-3 rounded bg-subtle-strong" />
              <View className="h-2.5 rounded-full bg-subtle-strong" style={{ width }} />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("mobile-assistant-message-text:empty"),
);

type AssistantMessageRowProps = {
  readonly recap: ReactNode;
  readonly message: Extract<ThreadFeedRow, { type: "message" }>["message"];
  readonly detailRef: ScopedThreadRef | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null | undefined;
  readonly threadTitle: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly minimal: boolean;
  readonly showAssistantMeta: boolean;
  readonly reveals: MarkdownReveals | null;
  readonly failedRun: boolean;
  readonly markdownContentWidth: number;
  readonly markdownStyles: MarkdownStyleSet;
  readonly markdownLinkHandlers: MarkdownLinkHandlers;
  readonly renderMarkdownImage: MarkdownImageRenderer;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly onCiteAssistantText?: (citation: AssistantCitation) => void;
  readonly onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
  readonly onCancelPendingWorkRowCopy: () => void;
  readonly formatMessageTime: (input: string) => string;
  readonly iconSubtleColor: string | ColorValue;
  readonly replyActionSize: { readonly button: number; readonly icon: number };
};

/**
 * Isolated leaf that subscribes to `assistantMessageTextAtom` while streaming, so
 * assistant text deltas only re-render this row instead of `ThreadFeed` or its parent screen.
 */
const AssistantMessageRow = memo(function AssistantMessageRow(props: AssistantMessageRowProps) {
  const m = useMessages();
  const parentGallery = useContext(FilePreviewGallery);
  const { message, detailRef, attachments, showAssistantMeta, failedRun, iconSubtleColor } = props;
  // The actions fade in under a reply the reader watched, not under one scrolled into view.
  const [mountedWithMeta] = useState(showAssistantMeta);
  const itemId = message.projectedItem?.item.id;
  const liveText = useAtomValue(
    message.streaming && detailRef !== null && itemId !== undefined
      ? environmentThreadDetails.assistantMessageTextAtom(detailRef, itemId)
      : EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM,
  );
  const renderedText = liveText ?? message.text;
  const bornLive = useContext(LiveReply);
  const { reveals } = props;
  const begin = useCallback(
    () => reveals?.begin(message.runId) ?? unsubscribeNothing,
    [reveals, message.runId],
  );
  // A packet can contain a whole message. Give the native pacer a stream to drain even
  // in that case, unless its turn is over: pacing would take the actions away again.
  // An existing stream opened mid-answer starts at its current text.
  const [initialText] = useState(() =>
    EASES_ROWS && !bornLive && message.streaming ? renderedText : null,
  );
  const [firstPacket, setFirstPacket] = useState(
    bornLive && !message.streaming && !mountedWithMeta,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native view must commit the live packet before the end-of-stream flag.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Only once for a row born complete, never on word updates.
    if (firstPacket) setFirstPacket(false);
  }, [firstPacket]);
  // Table rows and code lines can replace the entire page in one packet.
  // Render those segments together, without the Markdown pacer's second fade.
  const pace =
    firstPacket ||
    (message.streaming && initialText !== renderedText && (bornLive || liveText !== null));
  // Only an agent's reply holds a Codex question block; plans and reasoning stay as written.
  const shownMarkdown = useMemo(() => blankCodexQuestionFences(renderedText), [renderedText]);
  const hasText = renderedText.trim().length > 0;
  if (!hasText && attachments.length === 0) {
    return null;
  }

  // Android does not reposition children after maxWidth clamps bubbles; definite width prevents wide-block overlap.
  const hasWideBlock = hasWideMarkdownBlock(renderedText, WIDE_MARKDOWN_BLOCK_OPTIONS);
  const streaming =
    pace &&
    !(
      EASES_ROWS &&
      hasWideBlock &&
      hasWideMarkdownBlock(renderedText, { includeOrderedLists: false })
    );
  const readAloudId = `${props.environmentId}:${props.threadId}:${message.id}`;
  const content = (
    <Animated.View
      entering={mountedWithMeta && bornLive ? FADE_IN : undefined}
      // Android can draw newly revealed lines before the list commits the taller
      // cell. Keep them inside the reply's measured bounds until that layout lands.
      className={cn(
        Platform.OS === "android" && "overflow-hidden bg-screen",
        props.minimal
          ? showAssistantMeta && !failedRun
            ? "mt-[12px] mb-[20px]"
            : "my-[12px]"
          : showAssistantMeta && !failedRun
            ? "mb-5 px-1"
            : "mb-1 px-1",
        hasWideBlock && "w-full",
      )}
    >
      {hasText ? (
        <MarkdownReveal value={reveals ? begin : undefined}>
          <MarkdownImageAvailableWidthContext value={props.markdownContentWidth}>
            <AssistantMarkdownContent
              markdown={shownMarkdown}
              streaming={streaming}
              environmentId={props.environmentId}
              citationSource={{ threadId: props.threadId, messageId: message.id }}
              onCiteAssistantText={props.onCiteAssistantText}
              markdownStyles={props.markdownStyles}
              linkHandlers={props.markdownLinkHandlers}
              reply={message.projectedItem}
              onUseArtifactTemplate={props.onUseArtifactTemplate}
              renderImage={props.renderMarkdownImage}
              skills={props.skills}
              readAloudId={readAloudId}
              readAloudReadable={showAssistantMeta}
            />
          </MarkdownImageAvailableWidthContext>
        </MarkdownReveal>
      ) : null}
      <MessageAttachmentList
        attachments={attachments}
        environmentId={props.environmentId}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
      />
      {showAssistantMeta && !streaming ? props.recap : null}
      {showAssistantMeta && !streaming ? (
        <Animated.View
          entering={mountedWithMeta ? undefined : FADE_IN}
          className={
            props.minimal ? "mt-1 flex-row flex-wrap items-center" : "mt-1 flex-row items-center"
          }
          // The first glyph lines up with the text above it, not its touch target.
          style={{
            marginLeft: (props.replyActionSize.icon - props.replyActionSize.button) / 2,
          }}
        >
          <CopyTextButton
            accessibilityLabel={m(msg("Copy message"))}
            text={renderedText}
            onBeforeCopy={props.onCancelPendingWorkRowCopy}
            tintColor={iconSubtleColor}
            buttonSize={props.replyActionSize.button}
            iconSize={props.replyActionSize.icon}
          />
          <AssistantShareButton
            text={renderedText}
            iconColor={iconSubtleColor}
            buttonSize={props.replyActionSize.button}
            iconSize={props.replyActionSize.icon}
          />
          {message.projectedItem ? (
            <AssistantForkButton
              environmentId={props.environmentId}
              iconColor={iconSubtleColor}
              buttonSize={props.replyActionSize.button}
              iconSize={props.replyActionSize.icon}
              projectedItem={message.projectedItem}
              sourceTitle={props.threadTitle}
            />
          ) : null}
          <ReadAloudButton
            id={readAloudId}
            text={renderedText}
            buttonSize={props.replyActionSize.button}
            iconSize={props.replyActionSize.icon}
            windowsDrivePaths={props.markdownLinkHandlers.windowsDrivePaths}
          />
          <Text className="text-2xs tabular-nums text-step-detail">
            {props.formatMessageTime(message.updatedAt)}
          </Text>
        </Animated.View>
      ) : null}
    </Animated.View>
  );

  const gallery =
    message.streaming && liveText !== null && liveText !== message.text
      ? messageImageGallery(
          { ...message, text: renderedText },
          {
            environmentId: props.environmentId,
            threadId: props.threadId,
            workspaceRoot: props.workspaceRoot,
          },
        )
      : parentGallery;

  return <FilePreviewGallery value={gallery}>{content}</FilePreviewGallery>;
});

function renderFeedEntry(
  info: { item: GroupedThreadFeedRow; index: number },
  props: Pick<
    ThreadFeedProps,
    | "sends"
    | "detailRef"
    | "environmentId"
    | "onOpenAgents"
    | "onUseArtifactTemplate"
    | "canCiteInThread"
    | "onCiteAssistantText"
    | "skills"
    | "dispatchingMessageId"
    | "onEditPendingMessage"
    | "threadId"
    | "workspaceRoot"
    | "worktreeSetup"
  > & {
    readonly waitingRunId: RunId | null;
    readonly afterLanding: boolean;
    readonly afterReply: boolean;
    readonly plans: ReturnType<typeof threadFeedPlans> | null;
    readonly arrivals: TranscriptArrivals;
    readonly reveals: MarkdownReveals | null;
    /** The fold row of the turn the worktree setup handed off to. */
    readonly setupFoldRowId: string | null;
    readonly setupDetailsOpen: boolean;
    readonly onOpenSetupDetails: () => void;
    readonly pendingFoldMessageId: string | null;
    readonly formatMessageTime: (input: string) => string;
    readonly copiedRowId: string | null;
    readonly expandedWorkRows: Record<string, boolean>;
    readonly workRowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
    readonly workGroupScrollPositions: Map<string, ThreadWorkGroupScrollPosition>;
    readonly unsettledTurnId: RunId | null;
    readonly runlessWorkActive: boolean;
    readonly compactionLabelsByEntryId: ReadonlyMap<string, { title: string; compacting: string }>;
    readonly locale: string;
    readonly onCancelPendingWorkRowCopy: () => void;
    readonly onCopyWorkRow: (request: WorkRowCopyRequest) => void;
    readonly onToggleWorkGroup: (groupId: string, anchorKey: string) => void;
    readonly onToggleWorkRow: (
      rowId: string,
      anchorKey: string,
      defaultOpen?: boolean,
      opener?: ViewInstance | null,
    ) => void;
    readonly onToggleToolRow: (rowId: string, anchorKey: string, groupId?: string) => void;
    readonly onToggleUserMessage: (rowId: string, anchorKey: string) => void;
    readonly onToggleTurnFold: (runId: RunId) => void;
    readonly onPressPreview: (source: FilePreviewSource) => void;
    readonly onPlaybackStart: () => void;
    readonly markdownLinkHandlers: MarkdownLinkHandlers;
    readonly renderMarkdownImage: MarkdownImageRenderer;
    readonly renderViewedImage: ViewedImageRenderer;
    readonly resolveOpenedMedia: ThreadOpenedMediaProps["resolvePreview"];
    readonly renderReasoning: RenderReasoning;
    readonly iconSubtleColor: string | import("react-native").ColorValue;
    readonly replyActionSize: { readonly button: number; readonly icon: number };
    readonly screenColor: string;
    readonly userBubbleColor: string;
    readonly markdownStyles: MarkdownStyleSets;
    readonly reviewCommentColors: ReviewCommentColors;
    readonly reviewCommentBubbleWidth: number;
    readonly themeAppearance: "light" | "dark";
    readonly duoColumns: boolean;
    readonly userBubbleMaxWidth: number;
    readonly markdownContentWidth: number;
    readonly contentWidth: number;
    readonly threadTitle: string;
    readonly workflowOpening: WorkflowOpening | null;
    readonly m: ReturnType<typeof useMessages>;
  },
) {
  const entry = info.item;
  const { markdownStyles, iconSubtleColor, userBubbleColor, m } = props;
  const { minimal } = props.workRowSizing;

  if (entry.type === "guest-pending") {
    return (
      <ThreadGuestPendingMessage
        threadRef={scopeThreadRef(props.environmentId, props.threadId)}
        guestName={entry.guestName}
        message={entry.message}
        bubbleMaxWidth={props.duoColumns ? "85%" : props.userBubbleMaxWidth}
        renderAttachments={(attachments) => (
          <MessageAttachmentList
            attachments={attachments}
            environmentId={props.environmentId}
            onPressPreview={props.onPressPreview}
            onPlaybackStart={props.onPlaybackStart}
          />
        )}
      />
    );
  }

  if (entry.type === "pending-fold") {
    const { estimatedRowHeight, foldRowHeight } = props.workRowSizing;
    // Both hold the room of the two rows that follow them.
    const height = foldRowHeight + estimatedRowHeight;
    if (entry.reserve) return <View aria-hidden style={{ height }} />;
    if (entry.label)
      return (
        <View style={{ height }}>
          <Animated.View entering={FADE_IN}>
            <ThreadDeliveryRow
              rowSizing={props.workRowSizing}
              arrivals={props.arrivals}
              messageId={entry.messageId}
              label={entry.label}
              driver={entry.driver}
              starting={entry.starting === true}
              since={
                entry.since ?? Date.parse(entry.createdAt) - toServerClock(props.environmentId, 0)
              }
            />
          </Animated.View>
        </View>
      );
    return (
      <AfterSend
        className={
          minimal
            ? "flex-row items-center"
            : "mx-1 mb-1 flex-row items-center border-b-hairline border-border-subtle"
        }
      >
        <View
          className="min-h-11 min-w-0 flex-1 flex-row items-center"
          style={{ minHeight: foldRowHeight - (minimal ? 0 : 3.5) }}
        >
          <Text
            key={props.workRowSizing.textSizeKey}
            numberOfLines={1}
            className="shrink font-t3-medium text-sm text-foreground-muted"
          >
            {m(msg({ context: "message not yet sent" })`Pending`)}
          </Text>
        </View>
      </AfterSend>
    );
  }

  if (entry.type === "run-fold") {
    const active = !entry.expanded && entry.agents?.active;
    const count = !entry.expanded && (active || entry.agents?.total);
    const agentsLabel = entry.agentsOnly
      ? entry.label
      : !count
        ? null
        : active
          ? m(
              msg`${plural({ count }, { one: part`${{ count }} active agent`, other: part`${{ count }} active agents` })}`,
            )
          : m(
              msg`${plural({ count }, { one: part`${{ count }} agent`, other: part`${{ count }} agents` })}`,
            );
    return (
      <View
        nativeID={EASES_ROWS && entry.agentsOnly ? "thread-agents-footer" : undefined}
        className={
          minimal
            ? "flex-row items-center"
            : "mx-1 mb-1 flex-row items-center border-b-hairline border-border-subtle"
        }
      >
        {entry.agentsOnly ? null : (
          <RunFoldButton
            key={entry.id}
            entry={entry}
            waiting={entry.runId === props.waitingRunId}
            draining={entry.runId === props.unsettledTurnId}
            environmentId={props.environmentId}
            threadId={props.threadId}
            onToggle={props.onToggleTurnFold}
            rowSizing={props.workRowSizing}
            iconColor={iconSubtleColor}
          />
        )}
        {agentsLabel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m(msg`Open agents, ${{ agents: agentsLabel }}`)}
            accessibilityHint={m(msg("Opens this turn's subagents"))}
            onPress={props.onOpenAgents}
            className="min-h-[44px] max-w-[52%] flex-row items-center gap-1 pl-2 active:opacity-70"
          >
            <MotionSwap value={agentsLabel} style={{ flexShrink: 1 }}>
              {(label) => (
                <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground-muted">
                  {label}
                </Text>
              )}
            </MotionSwap>
            <SymbolView name="chevron.right" size={12} tintColor={iconSubtleColor} />
          </Pressable>
        ) : null}
        {props.worktreeSetup && entry.id === props.setupFoldRowId ? (
          <WorktreeSetupFoldChip
            {...props.worktreeSetup}
            detailsOpen={props.setupDetailsOpen}
            onOpenDetails={props.onOpenSetupDetails}
          />
        ) : null}
      </View>
    );
  }

  if (entry.type === "thinking") {
    return (
      <AfterSend
        // A provider that starts at once would flash its name.
        immediate={props.afterLanding && !entry.providerStartingLabel}
        wait
        starting={entry.providerStartingLabel !== undefined}
        due={props.afterReply}
        reveals={props.reveals}
        runId={entry.runId}
        {...(EASES_ROWS ? { onShown: () => props.arrivals.showWait(info.index, entry) } : {})}
      >
        <ThreadThinkingRow
          detailRef={props.detailRef}
          rowSizing={props.workRowSizing}
          iconSubtleColor={iconSubtleColor}
          label={entry.label}
          waitingOnSubagents={entry.waitingOnSubagents}
          providerStartingLabel={entry.providerStartingLabel}
          providerStartingDriver={entry.providerStartingDriver}
          streamingSource={entry.streamingSource}
          arrivals={props.arrivals}
        />
      </AfterSend>
    );
  }

  if (entry.type === "html-render") {
    return (
      <ThreadHtmlRender
        citeItemId={props.canCiteInThread ? entry.itemId : undefined}
        onCite={
          props.onCiteAssistantText &&
          ((text) =>
            props.onCiteAssistantText?.(htmlRenderCitation(props, entry.itemId, text)) ?? false)
        }
        environmentId={props.environmentId}
        threadId={props.threadId}
        render={entry.render}
        frameWidth={props.contentWidth}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "aperture-embed") {
    return (
      <ThreadApertureEmbed
        key={`${entry.id}:${entry.apertureEmbed.refId}`}
        environmentId={props.environmentId}
        threadId={entry.sourceThreadId}
        reference={entry.apertureEmbed}
        frameWidth={props.contentWidth}
      />
    );
  }

  if (entry.type === "home-widget") return <ThreadHomeWidgetUnsupported />;

  if (entry.type === "sent-message") {
    return (
      <View className="mb-1 px-1">
        <MarkdownImageAvailableWidthContext value={props.markdownContentWidth}>
          <AssistantMarkdownContent
            markdown={entry.text}
            environmentId={props.environmentId}
            citationSource={{ threadId: props.threadId, messageId: MessageId.make(entry.itemId) }}
            onCiteAssistantText={props.onCiteAssistantText}
            markdownStyles={markdownStyles.assistant}
            linkHandlers={props.markdownLinkHandlers}
            onUseArtifactTemplate={props.onUseArtifactTemplate}
            renderImage={props.renderMarkdownImage}
            skills={props.skills}
          />
        </MarkdownImageAvailableWidthContext>
        {entry.text.trim().length > 0 ? (
          <View
            className="mt-1 flex-row items-center gap-1"
            style={{
              marginLeft: (props.replyActionSize.icon - props.replyActionSize.button) / 2,
            }}
          >
            <CopyTextButton
              accessibilityLabel={m(msg("Copy message"))}
              text={entry.text}
              onBeforeCopy={props.onCancelPendingWorkRowCopy}
              tintColor={iconSubtleColor}
              buttonSize={props.replyActionSize.button}
              iconSize={props.replyActionSize.icon}
            />
          </View>
        ) : null}
      </View>
    );
  }

  if (entry.type === "opened-media") {
    return (
      <ThreadOpenedMedia
        entry={entry}
        environmentId={props.environmentId}
        threadId={props.threadId}
        workspaceRoot={props.workspaceRoot}
        contentWidth={props.contentWidth}
        rowSizing={props.workRowSizing}
        iconSubtleColor={iconSubtleColor}
        renderImage={props.renderViewedImage}
        resolvePreview={props.resolveOpenedMedia}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
      />
    );
  }

  if (entry.type === "viewed-images") {
    const thumbnailWidth = Math.floor((props.contentWidth - VIEWED_IMAGE_GAP) / 2);
    return (
      <View className="flex-row flex-wrap pb-2" style={{ gap: VIEWED_IMAGE_GAP }}>
        {entry.images.map(({ path, pending, dimensions }) => (
          <View key={path} style={{ width: thumbnailWidth }}>
            {pending ? (
              // The running Read may not have written the file yet, so hold its frame unrequested.
              <ThreadMarkdownImageView
                uri={null}
                sourceKey={path}
                unavailable={false}
                alt={null}
                onPressPreview={props.onPressPreview}
              />
            ) : (
              props.renderViewedImage(path, dimensions, thumbnailWidth)
            )}
          </View>
        ))}
      </View>
    );
  }

  if (entry.type === "mcp-app") {
    return (
      <ThreadMcpApp
        key={entry.app.attachmentId}
        environmentId={props.environmentId}
        threadId={entry.sourceThreadId}
        conversationThreadId={props.threadId}
        itemId={entry.itemId}
        revision={entry.revision}
        app={entry.app}
        width={props.contentWidth}
      />
    );
  }

  if (entry.type === "work-toggle") {
    return (
      <ThreadWorkGroupToggle
        detailRef={props.detailRef}
        environmentId={props.environmentId}
        rowSizing={props.workRowSizing}
        expanded={entry.expanded}
        hiddenCount={entry.hiddenCount}
        iconSubtleColor={iconSubtleColor}
        summary={entry.summary}
        summaryKind={entry.summaryKind}
        themeAppearance={props.themeAppearance}
        toolSurface={entry.toolSurface}
        toolIcon={entry.toolIcon}
        toolSourceKey={entry.toolSourceKey}
        summaryToolIcon={entry.summaryToolIcon}
        hasFailure={entry.hasFailure}
        shimmer={entry.shimmer}
        thought={entry.thought}
        streamingThoughtItemId={entry.streamingThoughtItemId}
        onToggle={() => props.onToggleWorkGroup(entry.groupId, entry.id)}
      />
    );
  }

  if (entry.type === "activity-group" && isContextHandoffActivityGroup(entry)) {
    return (
      <ThreadHandoffRow
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
        surfaceColor={props.screenColor}
      />
    );
  }

  if (entry.type === "activity-group" && isSecretRequestActivityGroup(entry)) {
    return (
      <SecretRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isFeedbackRequestActivityGroup(entry)) {
    return (
      <FeedbackRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isHandoffRequestActivityGroup(entry)) {
    return (
      <HandoffRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isLinkRequestActivityGroup(entry)) {
    return (
      <LinkRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isContextCompactionActivityGroup(entry)) {
    const label = entry.activities[0]!.summary;
    const item = entry.activities[0]!.projectedItem.item;
    const active =
      props.unsettledTurnId !== null &&
      entry.runId === props.unsettledTurnId &&
      item.status === "running";
    const labels = props.compactionLabelsByEntryId.get(entry.id);
    const failure =
      item.type === "compaction" && item.status === "failed" ? item.summary?.trim() : undefined;
    return (
      <ThreadContextDivider
        label={
          failure
            ? `${label} · ${failure}`
            : active && labels
              ? labels.compacting
              : compactionLabel(label, labels?.title, item, m, props.locale)
        }
        icon={
          item.status === "failed" ? "exclamationmark.circle" : "arrow.down.right.and.arrow.up.left"
        }
        iconColor={iconSubtleColor}
        active={active}
        failed={item.status === "failed"}
      />
    );
  }

  if (entry.type === "message") {
    const { message } = entry;
    const isUser = message.role === "user";
    const presentation = resolveUserMessagePresentation(message);
    const styles = isUser ? markdownStyles.user : markdownStyles.assistant;
    const attachments = message.attachments ?? [];
    const pendingAttachments = entry.pendingMessage?.attachments ?? [];
    const renderedText = isUser
      ? withoutVoiceReferences(
          presentation.text,
          message.context,
          attachments.length > 0 ? attachments : pendingAttachments,
        )
      : presentation.text;
    const hasReviewCommentContext = presentation.text.includes("<review_comment");
    // Android does not reposition children after maxWidth clamps bubbles; definite width prevents wide-block overlap.
    const hasWideBlock = isUser && hasWideMarkdownBlock(renderedText, WIDE_MARKDOWN_BLOCK_OPTIONS);
    const showAssistantMeta =
      entry.terminalAssistant &&
      !feedReplyIsInProgress(message, {
        unsettledRunId: props.unsettledTurnId,
        runlessWorkActive: props.runlessWorkActive,
      });
    const modelSwitch =
      message.projectedItem?.item.type === "user_message"
        ? message.projectedItem.item.modelSwitch
        : undefined;
    const modelSwitchNote = modelSwitch ? (
      <ThreadModelSwitchNote environmentId={props.environmentId} modelSwitch={modelSwitch} />
    ) : null;

    if (isUser && props.workflowOpening?.messageId === message.id) {
      return (
        <>
          <ThreadWorkflowOpening
            environmentId={props.environmentId}
            threadId={props.threadId}
            opening={props.workflowOpening}
          />
          {modelSwitchNote ? <View className="items-end pr-1">{modelSwitchNote}</View> : null}
        </>
      );
    }
    if (isUser && isThreadMoveMessage(message)) {
      return (
        <>
          <ThreadMovedDivider
            fromEnvironmentId={message.linkedSender?.environmentId}
            toEnvironmentId={props.environmentId}
            iconColor={iconSubtleColor}
          />
          {modelSwitchNote ? <View className="items-end pr-1">{modelSwitchNote}</View> : null}
        </>
      );
    }
    if (isCompactionCommandFeedEntry(entry)) {
      // Stands in for the compaction item until the provider reports it.
      const active = props.unsettledTurnId !== null && message.runId === props.unsettledTurnId;
      const reason = idleCompactionOf(message);
      return (
        <ThreadContextDivider
          label={
            !active
              ? m(msg("Context compaction"))
              : reason === undefined
                ? m(msg("Compacting context"))
                : props.m(IDLE_COMPACTING_LABELS[reason])
          }
          icon="arrow.down.right.and.arrow.up.left"
          iconColor={iconSubtleColor}
          active={active}
        />
      );
    }
    const intentBadge = resolveUserMessageIntentBadge(
      message.inputIntent,
      resolveUserMessageDelivery({
        intent: message.inputIntent,
        status: message.projectedItem?.item.status,
        continuesSteer: entry.userMessageGrouping.continuesSteer,
      }),
      props.m,
    );
    const deliveryBadge = intentBadge ? (
      <View
        accessible
        accessibilityLabel={intentBadge.accessibilityLabel}
        className="min-w-0 shrink flex-row items-center gap-1"
      >
        {intentBadge.label ? (
          <SymbolView name="arrow.uturn.forward" size={12} tintColor={iconSubtleColor} />
        ) : null}
        <Text className="shrink font-t3-medium text-xs text-foreground-secondary" numberOfLines={1}>
          {intentBadge.label}
          {intentBadge.problemLabel ? (
            <>
              {intentBadge.label ? " · " : null}
              <Text className="font-t3-medium text-xs text-danger-foreground">
                {intentBadge.problemLabel}
              </Text>
            </>
          ) : null}
        </Text>
      </View>
    ) : null;
    const collapsedProblem = intentBadge?.problemLabel ? (
      <View className="mt-1 flex-row justify-end pr-0.5">{deliveryBadge}</View>
    ) : null;
    if (isUser && presentation.attribution === "automation") {
      const rowId = `automation:${message.id}`;
      return (
        <ThreadAutomationMessageRow
          cardWidth={minimal ? props.contentWidth : undefined}
          environmentId={props.environmentId}
          text={presentation.text}
          context={message.context}
          scheduledTaskId={presentation.scheduledTaskId}
          timestampLabel={props.formatMessageTime(message.createdAt)}
          expanded={props.expandedWorkRows[rowId] ?? false}
          onToggle={() => props.onToggleWorkRow(rowId, entry.id)}
          bubbleColor={userBubbleColor}
          bubbleMaxWidth={props.duoColumns ? "85%" : props.userBubbleMaxWidth}
          contentMaxWidth={
            minimal
              ? Math.min(560, props.contentWidth) - (props.contentWidth < 480 ? 24 : 56)
              : props.userBubbleMaxWidth - USER_BUBBLE_HORIZONTAL_PADDING * 2
          }
          iconSubtleColor={iconSubtleColor}
          markdownStyles={markdownStyles.user}
          reviewCommentColors={props.reviewCommentColors}
          skills={props.skills}
          linkHandlers={props.markdownLinkHandlers}
          renderImage={props.renderMarkdownImage}
          onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
          note={
            <>
              {collapsedProblem}
              {modelSwitchNote}
            </>
          }
        />
      );
    }
    if (isUser) {
      const plan = props.plans?.prompts.get(entry.id);
      const planId = `todos:${message.id}`;
      const incoming = minimal && presentation.attribution === "agent";
      const bubbleContentMaxWidth = incoming
        ? Math.min(560, props.contentWidth) - (props.contentWidth < 480 ? 24 : 56)
        : props.userBubbleMaxWidth - (minimal ? 12 : USER_BUBBLE_HORIZONTAL_PADDING) * 2;
      const foldRowId = presentation.attribution === "agent" ? `agent:${message.id}` : null;
      // A linked environment's agent sent it from a thread there.
      const senderRef =
        message.linkedSender ??
        (message.senderThreadId
          ? scopeThreadRef(props.environmentId, message.senderThreadId)
          : null);
      const foldExpanded = foldRowId !== null && (props.expandedWorkRows[foldRowId] ?? false);
      const bubbleBodyVisible = foldRowId === null || foldExpanded;
      const referenceIds = new Set(
        collectComposerContextReferences(renderedText).map((reference) => reference.contextId),
      );
      const inlineAttachmentIds = new Set(
        message.context?.records.flatMap((record) =>
          "attachmentId" in record && referenceIds.has(record.contextId)
            ? [record.attachmentId]
            : [],
        ),
      );
      const standaloneMedia = foldRowId === null && presentation.attribution !== "guest";
      const sent = {
        sends: props.sends,
        message,
        own: standaloneMedia,
        undelivered: entry.pendingMessage !== undefined && !entry.acknowledged,
      };
      const mediaAttachments = standaloneMedia ? attachments.filter(isMediaAttachment) : [];
      const visibleAttachments = attachments.filter(
        (attachment) =>
          !(standaloneMedia && isMediaAttachment(attachment)) &&
          (isImageAttachment(attachment) ||
            !inlineAttachmentIds.has(attachment.id) ||
            inlineFilePreviewKind(attachment) === "audio"),
      );
      const pendingMedia = standaloneMedia ? pendingAttachments.filter(isMediaAttachment) : [];
      const pendingBubbleAttachments = standaloneMedia
        ? pendingAttachments.filter(
            (attachment) =>
              !isMediaAttachment(attachment) &&
              (!inlineAttachmentIds.has(attachment.id) ||
                inlineFilePreviewKind(attachment) === "audio"),
          )
        : pendingAttachments;
      const fileCards = standaloneMedia
        ? resolveUserMessageFileCards({
            text: presentation.text,
            attachments: attachments.length > 0 ? attachments : pendingAttachments,
            context: message.context,
          })
        : null;
      const voiceOnly =
        standaloneMedia &&
        !renderedText.trim() &&
        visibleAttachments.every((attachment) => voiceMessageDuration(attachment) !== null) &&
        pendingBubbleAttachments.every((attachment) => voiceMessageDuration(attachment) !== null);
      const hasBubble =
        fileCards === null &&
        (foldRowId !== null ||
          renderedText.trim().length > 0 ||
          visibleAttachments.length + pendingBubbleAttachments.length > 0);
      const body = (
        <View
          className={
            voiceOnly || incoming
              ? "gap-2"
              : minimal
                ? "gap-2 p-[12px]"
                : cn("gap-2 px-3.5 pb-2.5", foldRowId === null && "pt-2.5")
          }
        >
          {pendingBubbleAttachments.map((attachment) =>
            attachment.type === "image" && attachment.uploadedAttachmentId ? (
              <MessageAttachmentImage
                key={attachment.id}
                environmentId={props.environmentId}
                attachmentId={attachment.uploadedAttachmentId}
                name={attachment.name}
                mimeType={attachment.mimeType}
                className="h-[140px] w-[180px] rounded-[14px]"
                onPressPreview={props.onPressPreview}
              />
            ) : attachment.type === "image" ? (
              <Pressable
                key={attachment.id}
                accessibilityRole="imagebutton"
                accessibilityLabel={m(msg`Open ${{ name: attachment.name }}`)}
                onPress={() => {
                  const source = composerImageGallery([attachment])[0];
                  if (source)
                    props.onPressPreview({
                      ...source,
                      gallery: composerImageGallery(
                        entry.pendingMessage?.attachments ?? [],
                        props.environmentId,
                      ),
                    });
                }}
              >
                <Image
                  source={{ uri: attachment.previewUri }}
                  style={{ width: 180, height: 140, borderRadius: 14 }}
                />
              </Pressable>
            ) : inlineFilePreviewKind(attachment) === "audio" ? (
              <ThreadInlineFilePreview
                key={attachment.id}
                source={{ kind: "document", attachment, name: attachment.name }}
                voiceDuration={voiceMessageDuration(attachment)}
                onOpen={() =>
                  props.onPressPreview({ kind: "document", attachment, name: attachment.name })
                }
                onPlaybackStart={props.onPlaybackStart}
              />
            ) : (
              <MessageAttachmentUnknown key={attachment.id} name={attachment.name} />
            ),
          )}
          {/* An empty container still takes a gap, which pads every attachment-free bubble. */}
          {visibleAttachments.length > 0 ? (
            <View className={inlineAttachmentIds.size ? "flex-row flex-wrap gap-2" : "gap-2"}>
              {visibleAttachments.map((attachment) => {
                return isImageAttachment(attachment) ? (
                  <MessageAttachmentImage
                    key={attachment.id}
                    environmentId={props.environmentId}
                    attachmentId={attachment.id}
                    name={attachment.name}
                    mimeType={attachment.mimeType}
                    className={
                      inlineAttachmentIds.size
                        ? "h-24 w-24 rounded-[14px] bg-user-bubble-foreground/15"
                        : "aspect-[1.3] w-full rounded-[14px] bg-user-bubble-foreground/15"
                    }
                    onPressPreview={props.onPressPreview}
                  />
                ) : isFileAttachment(attachment) ? (
                  <MessageAttachmentFile
                    key={attachment.id}
                    environmentId={props.environmentId}
                    attachment={attachment}
                    onPressPreview={props.onPressPreview}
                    onPlaybackStart={props.onPlaybackStart}
                  />
                ) : (
                  <MessageAttachmentUnknown key={attachment.id} name={attachment.name} />
                );
              })}
            </View>
          ) : null}
          {renderedText.trim().length > 0 ? (
            <MarkdownImageAvailableWidthContext value={bubbleContentMaxWidth}>
              <CollapsibleUserMessageBody
                foldKey={
                  // Linked titles can change the line count without updating the message.
                  hasThreadLinks(renderedText)
                    ? null
                    : `${props.environmentId}\0${message.id}\0${message.updatedAt}\0${renderedText.length}\0${message.context?.records.length ?? 0}`
                }
                availableWidth={bubbleContentMaxWidth}
                typographyKey={`${props.workRowSizing.textSizeKey}:${styles.nativeTextStyle.fontFamily ?? ""}:${styles.nativeTextStyle.monoFontFamily}`}
                collapsedHeight={minimal ? styles.nativeTextStyle.lineHeight * 6 : undefined}
                collapsible={foldRowId === null}
                expanded={props.expandedWorkRows[`message:${message.id}`] ?? false}
                onToggle={() => props.onToggleUserMessage(`message:${message.id}`, entry.id)}
                bubbleColor={userBubbleColor}
              >
                <UserMessageContent
                  text={renderedText}
                  environmentId={props.environmentId}
                  context={message.context}
                  markdownStyles={styles}
                  reviewCommentColors={props.reviewCommentColors}
                  skills={props.skills}
                  linkHandlers={props.markdownLinkHandlers}
                  renderImage={props.renderMarkdownImage}
                  onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
                  reply={message.projectedItem}
                />
              </CollapsibleUserMessageBody>
            </MarkdownImageAvailableWidthContext>
          ) : null}
        </View>
      );
      const receipt = (
        <SentReceipt
          sends={props.sends}
          id={message.id}
          className={
            minimal
              ? // A second line would move the bubble whenever the receipt changes.
                "mb-[4px] max-w-full flex-row items-center justify-end gap-1"
              : "mt-1 flex-row items-center justify-end gap-1 pr-0.5"
          }
        >
          {foldRowId !== null && senderRef ? (
            <OpenSenderThreadButton
              large={incoming}
              environmentId={senderRef.environmentId}
              senderThreadId={senderRef.threadId}
              linked={message.linkedSender !== undefined}
            />
          ) : null}
          {deliveryBadge}
          {intentBadge ? (
            <Text
              accessible={false}
              accessibilityElementsHidden
              importantForAccessibility="no"
              className="text-2xs text-step-detail"
            >
              ·
            </Text>
          ) : null}
          <Text className="text-2xs tabular-nums text-step-detail">
            {entry.pendingMessage && !entry.acknowledged && entry.id !== props.pendingFoldMessageId
              ? m(msg({ context: "message not yet sent" })`Pending`)
              : props.formatMessageTime(message.createdAt)}
          </Text>
          {props.onEditPendingMessage !== null &&
          entry.pendingMessage &&
          !entry.acknowledged &&
          !entry.pendingMessage.creation &&
          entry.pendingMessage.messageId !== props.dispatchingMessageId ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m(msg("Edit pending message"))}
              hitSlop={minimal ? 0 : 8}
              className={
                minimal
                  ? "size-[44px] items-center justify-center"
                  : "size-7 items-center justify-center"
              }
              onPress={() => {
                if (entry.pendingMessage && props.onEditPendingMessage) {
                  props.onEditPendingMessage(entry.pendingMessage);
                }
              }}
            >
              <SymbolView name="pencil" size={14} tintColor={iconSubtleColor} />
            </Pressable>
          ) : null}
          {renderedText.trim().length > 0 ? (
            <UserMessageCopyButton
              large={incoming}
              text={renderedText}
              onBeforeCopy={props.onCancelPendingWorkRowCopy}
              onCopy={
                message.context && presentation.attribution !== "guest"
                  ? () =>
                      writeComposerContextClipboard(message.text, {
                        version: 1,
                        source: { environmentId: props.environmentId, messageId: message.id },
                        records: message.context!.records,
                      })
                  : undefined
              }
              tintColor={iconSubtleColor}
            />
          ) : null}
        </SentReceipt>
      );
      const header =
        foldRowId !== null ? (
          <AgentMessageFoldHeader
            card={incoming ? { width: props.contentWidth, body, footer: receipt } : undefined}
            environmentId={senderRef?.environmentId ?? props.environmentId}
            senderThreadId={senderRef?.threadId}
            {...(message.linkedSender ? { senderTitle: message.linkedSender.title } : {})}
            summary={
              incoming
                ? foldedMessageSummary(
                    composerFileLinksToPlainText(
                      replaceComposerContextReferences(renderedText, (ref) => ref.label),
                    ),
                  )
                : composerFileLinksToPlainText(
                    replaceComposerContextReferences(renderedText, (ref) => ref.label)
                      .split(/\r?\n/)
                      .find((line) => line.trim().length > 0)
                      ?.trim() ?? "",
                  ).trim()
            }
            expanded={foldExpanded}
            onToggle={() => props.onToggleWorkRow(foldRowId, entry.id)}
            iconSubtleColor={iconSubtleColor}
          />
        ) : null;
      return (
        <View
          // A prompt sits close to its own response; the answer's margin separates turns.
          // It ends on the same line as the answer's cards, tables and rules.
          className={cn(
            minimal ? "items-end" : "items-end pr-1",
            minimal
              ? entry.userMessageGrouping.groupedWithNext
                ? "mb-[6px]"
                : "mb-[12px]"
              : entry.userMessageGrouping.groupedWithNext
                ? "mb-1"
                : "mb-3.5",
            entry.interruptsReply && "mt-5",
          )}
        >
          {minimal && !incoming ? receipt : null}
          {presentation.attribution === "t3code" ? (
            <Text className="mb-1 pr-1 font-t3-medium text-2xs text-foreground-muted opacity-60">
              {m(msg("Sent by KM Code"))}
            </Text>
          ) : null}
          {presentation.guestName !== undefined ? (
            <GuestMessageName name={presentation.guestName} />
          ) : null}
          {mediaAttachments.length + pendingMedia.length > 0 ? (
            <SentBubble
              {...sent}
              kind="media"
              color={undefined}
              cornerRadius={0}
              style={{
                width: props.duoColumns && !minimal ? "85%" : props.userBubbleMaxWidth,
                marginBottom: hasBubble ? 8 : 0,
              }}
            >
              <UserMessageMedia
                messageId={message.id}
                attachments={mediaAttachments}
                pendingAttachments={pendingMedia}
                environmentId={props.environmentId}
                maxWidth={props.userBubbleMaxWidth}
                onPressPreview={props.onPressPreview}
                onPlaybackStart={props.onPlaybackStart}
              />
            </SentBubble>
          ) : null}
          {fileCards ? (
            <SentBubble
              {...sent}
              kind="files"
              color={undefined}
              cornerRadius={0}
              style={{ maxWidth: props.duoColumns && !minimal ? "85%" : props.userBubbleMaxWidth }}
            >
              <View className="items-end">
                {fileCards.map((file) => {
                  const pendingFile = pendingAttachments.find(
                    (attachment) => attachment.id === file.id,
                  );
                  return (
                    <MessageAttachmentFile
                      key={file.id}
                      environmentId={props.environmentId}
                      attachment={
                        pendingFile?.uploadedAttachmentId
                          ? { ...file, id: pendingFile.uploadedAttachmentId }
                          : file
                      }
                      available={
                        pendingFile === undefined || pendingFile.uploadedAttachmentId !== undefined
                      }
                      onPressPreview={props.onPressPreview}
                      onPlaybackStart={props.onPlaybackStart}
                      standaloneFile
                    />
                  );
                })}
              </View>
            </SentBubble>
          ) : null}
          {incoming ? (
            header
          ) : hasBubble ? (
            <View
              style={{
                minWidth: 0,
                maxWidth: props.duoColumns && !minimal ? "85%" : props.userBubbleMaxWidth,
                ...(!bubbleBodyVisible
                  ? null
                  : hasReviewCommentContext
                    ? { width: props.reviewCommentBubbleWidth }
                    : hasWideBlock || foldExpanded
                      ? { width: props.duoColumns && !minimal ? "85%" : props.userBubbleMaxWidth }
                      : null),
              }}
            >
              <SentBubble
                {...sent}
                color={voiceOnly ? undefined : userBubbleColor}
                cornerRadius={minimal ? 16 : 20}
              >
                {presentation.attribution === "guest" ? <GuestBubbleTint /> : null}
                {header}
                {bubbleBodyVisible ? body : null}
              </SentBubble>
            </View>
          ) : null}
          {bubbleBodyVisible ? null : collapsedProblem}
          {modelSwitchNote}
          {!minimal && bubbleBodyVisible ? receipt : null}
          {plan ? (
            <SentTodos
              key={planId}
              sends={props.sends}
              id={message.id}
              ink={props.iconSubtleColor}
              {...plan}
              width={props.contentWidth}
              open={props.expandedWorkRows[planId] ?? plan.live}
              onToggle={() => props.onToggleWorkRow(planId, entry.id, plan.live)}
            />
          ) : null}
        </View>
      );
    }

    const owner =
      props.detailRef &&
      (message.projectedItem
        ? scopeThreadRef(props.environmentId, message.projectedItem.sourceThreadId)
        : props.detailRef);
    const recapId = `recap:${message.id}`;
    return (
      <AssistantMessageRow
        recap={
          minimal && message.runId && owner ? (
            <ThreadTurnRecap
              owner={owner}
              messageId={message.id}
              runId={message.runId}
              plan={props.plans?.recaps.get(message.runId)}
              open={props.expandedWorkRows[recapId] ?? false}
              onToggle={(opener) => props.onToggleWorkRow(recapId, entry.id, false, opener)}
              onReview={(summary) =>
                setReviewSelectedSectionIdForThread(owner, getReviewSectionIdForCheckpoint(summary))
              }
            />
          ) : null
        }
        message={message}
        detailRef={props.detailRef}
        environmentId={props.environmentId}
        threadId={props.threadId}
        workspaceRoot={props.workspaceRoot}
        threadTitle={props.threadTitle}
        attachments={attachments}
        minimal={props.workRowSizing.minimal}
        showAssistantMeta={showAssistantMeta}
        reveals={props.reveals}
        failedRun={entry.failedRun}
        markdownContentWidth={props.markdownContentWidth}
        markdownStyles={styles}
        markdownLinkHandlers={props.markdownLinkHandlers}
        renderMarkdownImage={props.renderMarkdownImage}
        skills={props.skills}
        onCiteAssistantText={props.onCiteAssistantText}
        onUseArtifactTemplate={props.onUseArtifactTemplate}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
        onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
        formatMessageTime={props.formatMessageTime}
        iconSubtleColor={iconSubtleColor}
        replyActionSize={props.replyActionSize}
      />
    );
  }

  if (entry.activities[0]?.projectedItem.item.type === "subagent") {
    return (
      <ThreadSubagentGroup
        entry={entry}
        environmentId={props.environmentId}
        onToggle={props.onToggleWorkGroup}
        expandedRows={props.expandedWorkRows}
        onToggleRow={props.onToggleToolRow}
        contentWidth={props.markdownContentWidth}
      />
    );
  }
  return (
    <ThreadWorkLog
      activities={entry.activities}
      continuesWorkLog={entry.continuesWorkLog}
      detailRef={props.detailRef}
      environmentId={props.environmentId}
      workspaceRoot={props.workspaceRoot}
      anchorKey={entry.id}
      copiedRowId={props.copiedRowId}
      expandedRows={props.expandedWorkRows}
      rowSizing={props.workRowSizing}
      scrollPositions={props.workGroupScrollPositions}
      iconSubtleColor={iconSubtleColor}
      edgeFadeColor={props.screenColor}
      themeAppearance={props.themeAppearance}
      onCopyRow={props.onCopyWorkRow}
      onToggleRow={props.onToggleToolRow}
      renderImage={props.renderViewedImage}
      renderReasoning={props.renderReasoning}
      onPressPreview={props.onPressPreview}
    />
  );
}

type UserMessageContentProps = {
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly context?: OrchestrationMessageContext;
  readonly markdownStyles: MarkdownStyleSet;
  readonly reviewCommentColors: ReviewCommentColors;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly renderImage: MarkdownImageRenderer;
  readonly onCancelPendingWorkRowCopy: () => void;
  /** The message's own item: inherited history belongs to the thread it came from. */
  readonly reply?: MarkdownLinkReply | undefined;
};

function FileQuotePreview({ record }: { readonly record: ReviewCommentContextRecord }) {
  const { themeAppearance } = useAppearancePreferences();
  const { lines, code } = fileQuotePreview(record);
  const language = resolveHighlightLanguage({ path: record.filePath });
  const tokens =
    code && language !== "text"
      ? withTokenStarts(highlightCode(code, language, themeAppearance))
      : null;
  return (
    <View className="flex-row gap-3">
      <Text className="text-right font-mono text-xs text-user-bubble-foreground/55">
        {lines.map((line) => line.number).join("\n")}
      </Text>
      <View className="min-w-0 shrink">
        {lines.map((line, index) => (
          <Text
            key={line.number}
            className="font-mono text-xs text-user-bubble-foreground-muted"
            numberOfLines={1}
          >
            {tokens?.[index]?.map(({ token, start }) => (
              <RNText key={start} style={token.color ? { color: token.color } : undefined}>
                {token.content}
              </RNText>
            )) ?? line.text}
          </Text>
        ))}
      </View>
    </View>
  );
}

function UserMessageContent(props: UserMessageContentProps) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState<{ contextId: string; label: string } | null>(null);
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const { selectedThread } = useThreadSelection();
  const liveText = useLiveThreadLinkLabels(
    props.text,
    props.environmentId,
    useLinkedEnvironments(
      hasThreadLinks(props.text) ? props.environmentId : null,
      linkedThreadEnvironmentIds(props.text, props.environmentId),
    ),
  );
  const threadIcons = useThreadChipIcons(props.environmentId, liveText, props.context?.records);
  const checkpoints = useFileLinkCheckpoints(props.text, props.linkHandlers, props.reply);
  const displayLabel = (label: string, contextId: string) => {
    const record = props.context?.records.find((item) => item.contextId === contextId);
    return record?.kind === "review-comment" && "rangeLabel" in record
      ? reviewCommentChipLabel(label, record.rangeLabel, messages)
      : label;
  };
  const body = splitUserMessageFileQuotes(liveText, props.context?.records);
  const { text, secrets } = linkPastedSecretReferences(
    replaceComposerContextReferences(body.text, (ref) => {
      const available = props.context?.records.some((record) => record.contextId === ref.contextId);
      const label = available
        ? displayLabel(ref.label, ref.contextId)
        : gt`${{ label: ref.label }} (unavailable)`;
      return `[${label}](t3-context://v1/${ref.kind}/${ref.contextId})`;
    }),
  );
  const onLinkPress = (href: string) => {
    const reference = parseComposerContextHref(href);
    if (!reference) return props.linkHandlers.onLinkPress?.(href);
    if (reference.kind === "secret") {
      const secret = secrets[Number(reference.contextId)];
      if (secret)
        Dialog.alert(secret.name, secretRequestPrivacyNote({ delivery: "file" }, messages));
      return;
    }
    const record = props.context?.records.find(
      (record) => record.contextId === reference.contextId,
    );
    if (record?.kind === "mention" && "path" in record) {
      props.linkHandlers.onLinkPress?.(record.path);
      return;
    }
    if (record?.kind === "thread" && "threadId" in record) {
      openThreadLink(scopeThreadRef(record.environmentId, record.threadId));
      return;
    }
    const document = composerDocumentAttachmentRecord(record);
    if (document) {
      navigation.navigate("ThreadAttachment", {
        environmentId: String(props.environmentId),
        ...(selectedThread ? { threadId: String(selectedThread.id) } : {}),
        attachmentId: document.attachmentId,
        name: document.name,
        mimeType: document.mimeType,
        sizeBytes: String(document.sizeBytes),
      });
      return;
    }
    setSelected({
      contextId: reference.contextId,
      label: record ? displayLabel(record.label, record.contextId) : gt`Context unavailable`,
    });
  };
  return (
    <>
      <UserMessageMarkdownContent
        {...props}
        text={text}
        linkHandlers={{
          ...props.linkHandlers,
          onLinkPress,
          fileContextMenu: (href) => {
            const reference = parseComposerContextHref(href);
            if (!reference)
              return props.linkHandlers.fileContextMenu(href, checkpoints, props.reply);
            // A saved key has nothing to open or copy beyond its name.
            if (reference.kind === "secret") return undefined;
            const record = props.context?.records.find(
              (item) => item.contextId === reference.contextId,
            );
            return {
              title: record?.label ?? gt`Context unavailable`,
              actions: [
                { id: "open-context", title: gt`Open context` },
                { id: "copy-context", title: gt`Copy context`, disabled: !record },
              ],
            };
          },
          onFileContextMenuAction: (href, actionId) => {
            const reference = parseComposerContextHref(href);
            if (!reference)
              return props.linkHandlers.onFileContextMenuAction(href, actionId, props.reply);
            if (actionId === "open-context") return onLinkPress(href);
            const record = props.context?.records.find(
              (item) => item.contextId === reference.contextId,
            );
            if (actionId === "copy-context" && record) {
              props.onCancelPendingWorkRowCopy();
              void writeComposerContextClipboard(
                formatComposerContextReference({
                  ...reference,
                  label: record.label,
                }),
                {
                  version: 1,
                  source: { environmentId: props.environmentId },
                  records: [record],
                },
              )
                .then(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))
                .catch(() => {
                  Dialog.alert(gt`Could not copy context`, gt`Try copying this context again.`);
                });
            }
          },
          linkCustomization: (href) =>
            withChipIcon(
              enrichedContextLinkCustomization(
                href,
                props.context?.records ?? [],
                messages,
                locale,
              ) ?? props.linkHandlers.linkCustomization?.(href),
              threadIcons.get(href),
            ),
        }}
      />
      {body.quotes.map(({ record, start }, index) => {
        const label = displayLabel(record.label, record.contextId);
        return (
          <Pressable
            key={start}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={() => setSelected({ contextId: record.contextId, label })}
            className={cn(
              "min-w-0 rounded-lg bg-user-bubble-foreground/10 px-2.5 py-1.5",
              (text || index > 0) && "mt-2.5",
            )}
          >
            <Text className="text-xs font-t3-medium text-user-bubble-foreground" numberOfLines={1}>
              {label}
            </Text>
            <FileQuotePreview record={record} />
          </Pressable>
        );
      })}
      {selected ? (
        <ComposerContextSheet
          label={selected.label}
          environmentId={props.environmentId}
          records={props.context?.records}
          record={props.context?.records.find((record) => record.contextId === selected.contextId)}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

function UserMessageMarkdownContent(props: UserMessageContentProps) {
  const text = props.text;
  const models = useModelMentions(props.environmentId, text);
  const messages = useMessages();
  const segments = parseReviewCommentMessageSegments(text, messages);
  const hasReviewComment = segments.some((segment) => segment.kind === "review-comment");
  const contextClipboardFragment = props.context
    ? (encodeComposerContextFragment({
        version: 1,
        source: { environmentId: props.environmentId },
        records: props.context.records,
      }) ?? undefined)
    : undefined;
  if (!text) return null;
  if (!hasReviewComment) {
    return (
      <SelectableMarkdownText
        markdown={text}
        userMessage
        contextClipboardFragment={contextClipboardFragment}
        skills={props.skills}
        models={models}
        textStyle={props.markdownStyles.nativeTextStyle}
        preserveSoftBreaks
        {...props.linkHandlers}
        renderImage={props.renderImage}
      />
    );
  }

  return (
    <View className="w-full gap-2">
      {segments.map((segment) => {
        if (segment.kind === "review-comment") {
          return (
            <ReviewCommentCard
              key={segment.comment.id}
              comment={segment.comment}
              colors={props.reviewCommentColors}
            />
          );
        }

        const text = segment.text.trim();
        if (text.length === 0) {
          return null;
        }

        return (
          <SelectableMarkdownText
            key={segment.id}
            markdown={text}
            userMessage
            contextClipboardFragment={contextClipboardFragment}
            skills={props.skills}
            models={models}
            textStyle={props.markdownStyles.nativeTextStyle}
            preserveSoftBreaks
            {...props.linkHandlers}
            renderImage={props.renderImage}
          />
        );
      })}
    </View>
  );
}

function EmptyRunLabel(props: { environmentId: EnvironmentId; startedAt: string | null }) {
  const label = useRunLabel(props.environmentId, props.startedAt ?? undefined, true);
  return <Text className="text-center font-t3-medium text-lg text-foreground">{label}</Text>;
}

function ThreadFeedPlaceholder(props: {
  readonly bottomInset: number;
  readonly detail?: string;
  readonly horizontalPadding: number;
  readonly title: ReactNode;
  readonly topInset: number;
}) {
  return (
    <View
      style={{
        flex: 1,
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingTop: props.topInset,
        paddingBottom: props.bottomInset,
        paddingHorizontal: props.horizontalPadding + 24,
      }}
    >
      <View className="max-w-[320px] items-center gap-2">
        {typeof props.title === "string" ? (
          <Text className="text-center font-t3-medium text-lg text-foreground">{props.title}</Text>
        ) : (
          props.title
        )}
        {props.detail ? (
          <Text className="text-center text-sm leading-normal text-foreground-secondary">
            {props.detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

// A hook's return value is frozen to the compiler, so ThreadFeed's later
// hooks can't drag this derivation into an uncached scope.
/** Kept across visits, or a turn would take a second longer once the next one follows it. */
const settledRunMs = new Map<RunId, number>();

function useThreadFeedPresentation(
  props: ThreadFeedProps,
  expandedTurnIds: ReadonlySet<RunId>,
  expandedWorkGroups: Record<string, boolean>,
  revealedMessageId: MessageId | null,
  minimal: boolean,
) {
  const [feedCache] = useState(createThreadFeedCache);
  const messages = useMessages();
  const locale = useLocale();
  const rows = deriveThreadFeedPresentation(
    props.feed,
    props.latestRun,
    expandedTurnIds,
    new Set(
      Object.entries(expandedWorkGroups)
        .filter(([, expanded]) => expanded)
        .map(([groupId]) => groupId),
    ),
    props.activeWorkStartedAt,
    props.runlessWorkActive ?? false,
    feedCache,
    {
      hasSubagents: props.onOpenAgents !== undefined,
      environmentId: props.environmentId,
      childThreadInputs: props.childThreadInputs,
      toolCallVisibility: props.toolCallVisibility ?? "showAll",
      individualToolRows: true,
      minimal,
      revealedMessageId,
      windowsHost: props.windowsHost ?? false,
      settledRunMs,
    },
    messages,
    locale,
  );
  const presentation = appendPendingThreadMessages(
    minimal ? withoutAgentLaunchTools(rows) : rows,
    props.feed,
    props.queuedMessages,
  );
  const failedRunIds = failedFeedRunIds(props.feed, props.latestRun, feedCache);
  return { presentation, failedRunIds };
}

type DisclosureLayout = {
  /** Each row's top relative to the anchor row's top, before the toggle. */
  positions: ReadonlyMap<string, number>;
  availableHeight: number;
  anchorIndex: number;
  /** Distance from the anchor's top to the end of the content, before the toggle. */
  anchorToEnd: number;
  /** How far the reader was above the end. A collapse can clamp the scroll from there. */
  aboveEnd: number;
  list: LegendListRef;
  playing: boolean;
  duration: number;
  minimal: boolean;
};
const unsubscribeNothing = () => {};

function feedContentEnd(state: ReturnType<LegendListRef["getState"]>): number | undefined {
  const last = state.data.length - 1;
  if (last < 0) return undefined;
  const position = state.positionAtIndex(last);
  return position === undefined ? undefined : position + state.sizeAtIndex(last);
}

const EASES_ROWS = Platform.OS === "android";
const SECOND_TAP_MS = 500;
const nativeDisclosures = EASES_ROWS
  ? requireOptionalNativeModule<{
      disclose(tag: number, key: string, opening: boolean, top: number): Promise<void>;
      place(
        tag: number,
        text: string | null,
      ): Promise<{
        readonly scroll: number;
        readonly end: number;
        readonly top: number;
        readonly height: number;
        readonly hit: number | null;
      } | null>;
    }>("T3ListEase")
  : null;

const SYNC_DIMMED_STYLE = { opacity: 0.76 } as const;

const DETAIL_DELAY_MS = 48;

// Even the smallest card over the composer covers more than this.
const CARD_LEAST = 24;

// iOS keeps the delayed entrance during the native push.
const placeholderIn = (duration: number) =>
  FadeIn.delay(160)
    .duration(duration)
    .easing(MOBILE_EASING.arrive)
    .reduceMotion(ReduceMotion.Never);
const FOLD_OUT = FadeOut.duration(MOBILE_MOTION.swap).easing(MOBILE_EASING.arrive);
const FEED_PLACEHOLDER_IN = placeholderIn(120);
const FEED_PLACEHOLDER_REDUCED = placeholderIn(0);
const FEED_HIDDEN = { opacity: 0, transitionDuration: 0 } as const;

const LiveReply = createContext(false);

// The first sentence may be followed by tools before a heading finishes
// fading. Restore that same cell's opacity when its exit is interrupted.
function StatusInk(props: { opacity: SharedValue<number> | undefined; children: ReactNode }) {
  const { opacity } = props;
  const style = useAnimatedStyle(() => ({ opacity: opacity?.get() ?? 1 }));
  return <Animated.View style={style}>{props.children}</Animated.View>;
}

function DisclosureRow(props: {
  sends: SendPresentation;
  arrivals: TranscriptArrivals;
  workRowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  iconSubtleColor: ColorValue;
  rows: readonly GroupedThreadFeedRow[];
  kind: "reply" | "step" | "thinking" | "other";
  foldMotion: "open" | "close" | undefined;
  reduced: boolean;
  row: GroupedThreadFeedRow;
  index: number;
  layout: DisclosureLayout | null;
  replacesViewport: boolean;
  openingTarget: boolean;
  dimmed: boolean;
  exitOpacity: SharedValue<number> | undefined;
  children: ReactNode;
}) {
  const { row, layout, arrivals } = props;
  const itemKey = row.id;
  const [burst] = useState(() => props.sends.entrance(props.rows, props.index));
  const [insertion] = useState(() =>
    burst !== null || props.kind === "other" || props.kind === "thinking" || isBriefReply(row)
      ? null
      : arrivals.index(props.rows, props.index),
  );
  const [said] = useState(() => ({ label: arrivals.said, level: arrivals.waited }));
  const [behind] = useState(() => arrivals.followsWait(props.index));
  const [launch] = useState(() => arrivals.launching(props.rows, props.index));
  const [delivery] = useState(() =>
    EASES_ROWS && !props.reduced && row.type === "run-fold" && row.workingSince && burst === null
      ? arrivals.replacesDelivery(props.rows, props.index)
      : null,
  );
  // A reply mounted as history must not fade its first line in from a wait either.
  const [wait] = useState(() =>
    burst !== null || (EASES_ROWS && props.kind === "reply" && insertion === null)
      ? null
      : arrivals.replacesWait(row, props.index),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retire the insertion even if this cell immediately leaves the render window.
  useLayoutEffect(() => {
    arrivals.mounted(itemKey);
    props.sends.mount(itemKey);
  }, [arrivals, itemKey, props.sends]);
  const previous = layout?.positions.get(itemKey);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!layout || layout.playing || previous === undefined) return unsubscribeNothing;
      const state = layout.list.getState();
      const stops = [
        state.listenToPosition(itemKey, notify),
        state.listen("totalSize", notify),
        state.listen("isAtEnd", notify),
        state.listen("isFollowingEnd", notify),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [itemKey, layout, previous],
  );
  // Rows hold their old screen spot relative to whatever stays still: the content end
  // while the feed sits at the bottom (end follow, or a collapse that clamps the scroll),
  // otherwise the anchored disclosure row.
  const getOffset = () => {
    if (!layout || layout.playing || previous === undefined) return 0;
    const state = layout.list.getState();
    const position = state.positionAtIndex(props.index);
    if (position === undefined) return 0;
    if (state.isFollowingEnd || state.isAtEnd) {
      const end = feedContentEnd(state);
      return end === undefined
        ? 0
        : previous - layout.anchorToEnd + layout.aboveEnd - (position - end);
    }
    if (previous <= 0) return 0;
    const anchor = state.positionAtIndex(layout.anchorIndex);
    return anchor === undefined ? 0 : previous - (position - anchor);
  };
  const offset = useSyncExternalStore(subscribe, getOffset, getOffset);
  const entering = !!layout && previous === undefined;
  const block =
    EASES_ROWS &&
    (row.type === "html-render" ||
      (row.type === "message" &&
        props.kind === "reply" &&
        (wait || (burst !== null && burst >= 0)) &&
        hasWideMarkdownBlock(row.message.text, { includeOrderedLists: false })));
  const body =
    props.kind === "reply" && !props.reduced && (insertion !== null || wait) ? (
      <LiveReply value={true}>{props.children}</LiveReply>
    ) : EASES_ROWS &&
      (row.type === "run-fold" || row.type === "pending-fold" || row.type === "thinking") ? (
      <StatusInk opacity={props.exitOpacity}>{props.children}</StatusInk>
    ) : (
      props.children
    );
  const keepsBrain =
    row.type === "activity-group" &&
    row.activities[0]?.projectedItem.item.type === "reasoning" &&
    !wait?.providerStartingDriver &&
    !wait?.waitingOnSubagents;

  return (
    // Only a fold gesture arms row exits. A cell recycled by scrolling never leaves a ghost.
    <LayoutAnimationConfig skipExiting={props.kind !== "thinking" && props.foldMotion !== "close"}>
      <Animated.View
        collapsable={false}
        nativeID={
          props.openingTarget
            ? "thread-open-target"
            : EASES_ROWS && row.type === "html-render"
              ? "thread-html"
              : EASES_ROWS && (row.type === "thinking" || row.type === "pending-fold")
                ? "thread-wait"
                : EASES_ROWS && row.type === "run-fold"
                  ? "thread-status"
                  : EASES_ROWS && burst === -1 && adjacentAssistantReply(props.rows, props.index)
                    ? "thread-reply-pair"
                    : undefined
        }
        entering={props.foldMotion === "open" ? DETAIL_IN : undefined}
        exiting={
          props.foldMotion === "close"
            ? props.workRowSizing.minimal
              ? FOLD_OUT
              : FADE_OUT
            : undefined
        }
        style={
          layout
            ? {
                opacity:
                  entering && !layout.playing
                    ? props.replacesViewport
                      ? 0.5
                      : 0
                    : props.dimmed
                      ? 0.76
                      : 1,
                transform: [{ translateY: props.replacesViewport ? 0 : offset }],
                transitionProperty: layout?.playing ? (entering ? "opacity" : "transform") : "none",
                // Details fade in once the rows below have cleared most of their space.
                transitionDelay: entering ? (layout.minimal ? 40 : DETAIL_DELAY_MS) : 0,
                transitionDuration: entering
                  ? layout.minimal
                    ? 140
                    : MOBILE_MOTION.adjust
                  : layout.duration,
                transitionTimingFunction: entering
                  ? MOBILE_TRANSITION.enter
                  : MOBILE_TRANSITION.settle,
              }
            : props.dimmed
              ? SYNC_DIMMED_STYLE
              : undefined
        }
      >
        {delivery && !props.reduced ? (
          <MotionSwap from="delivery" value="working" pressable>
            {(phase) =>
              phase === "working" ? (
                body
              ) : (
                <ThreadDeliveryRow {...delivery} rowSizing={props.workRowSizing} starting={false} />
              )
            }
          </MotionSwap>
        ) : block ? (
          body
        ) : burst !== null && burst >= 0 && !props.reduced ? (
          <Arrive index={burst}>{body}</Arrive>
        ) : wait && keepsBrain ? (
          <PreviousThinkingLabel value={said}>{body}</PreviousThinkingLabel>
        ) : wait ? (
          <MotionSwap
            from="wait"
            fromLevel={said.level}
            value="next"
            waitForLayout
            style={{ minHeight: props.workRowSizing.estimatedRowHeight }}
          >
            {(value) =>
              value === "next" ? (
                body
              ) : (
                <ThreadThinkingRow
                  rowSizing={props.workRowSizing}
                  iconSubtleColor={props.iconSubtleColor}
                  label={wait.label}
                  waitingOnSubagents={wait.waitingOnSubagents}
                  providerStartingLabel={wait.providerStartingLabel}
                  providerStartingDriver={wait.providerStartingDriver}
                />
              )
            }
          </MotionSwap>
        ) : launch && !props.reduced ? (
          <LaunchedFrom value={launch}>{body}</LaunchedFrom>
        ) : insertion === null || props.reduced || props.kind === "reply" ? (
          body
        ) : EASES_ROWS && row.type === "run-fold" && row.workingSince ? (
          <Animated.View entering={FADE_IN}>{body}</Animated.View>
        ) : (
          <Arrive index={insertion} wait={behind ? SWAP_LEAD : 0}>
            {body}
          </Arrive>
        )}
      </Animated.View>
    </LayoutAnimationConfig>
  );
}

const STATUS_EXIT_MS = MOBILE_MOTION.exit / 2;

// A recycled cell cannot run an exit after its key changes. Keep only the
// opening status under this prompt until the next row can take its place.
function useStatusHandoff(rows: readonly ThreadFeedRow[], enabled: boolean, reduced: boolean) {
  const tail = rows.at(-1);
  const thinking = tail?.type === "thinking" ? tail : undefined;
  const index = rows.length - (thinking ? 2 : 1);
  const last = rows[index];
  const prior = rows[index - 1];
  const user = rows[index - 2];
  // A single reply needs no work heading. Don't mount it below a clock
  // and then move it up when the end of the turn arrives.
  const direct =
    enabled &&
    isReply(last) &&
    prior?.type === "run-fold" &&
    prior.workingSince !== undefined &&
    !prior.agents &&
    user?.type === "message" &&
    user.message.role === "user";
  const [held, setHeld] = useState<{
    prompt: string;
    thinking: typeof thinking;
    row: Extract<ThreadFeedRow, { type: "pending-fold" | "run-fold" }>;
  } | null>(null);
  const status =
    enabled &&
    !reduced &&
    prior?.type === "message" &&
    prior.message.role === "user" &&
    ((last?.type === "pending-fold" && last.label) ||
      (last?.type === "run-fold" && last.workingSince !== undefined && !last.agents))
      ? last
      : null;
  const previous = held && enabled && !reduced && held.row.id !== status?.id ? held : null;
  const at = previous ? rows.findLastIndex((entry) => entry.id === previous.prompt) : -1;
  const next = rows[at + 1];
  const leaving =
    previous &&
    at >= 0 &&
    !isBriefReply(direct ? last : next) &&
    ((direct && at === index - 2) || !next || isReply(next) || next.type === "thinking")
      ? previous
      : null;
  const changed = held?.row.id !== status?.id;
  const relabeled = status?.type === "pending-fold" && held?.row.label !== status.label;
  const waitChanged = status !== null && thinking && held?.thinking?.id !== thinking.id;
  if (!leaving && (changed || relabeled || waitChanged)) {
    setHeld(status && prior ? { prompt: prior.id, row: status, thinking } : null);
  }
  const opacity = useSharedValue(1);
  const finish = useCallback(() => {
    setHeld((current) => (current === leaving ? null : current));
  }, [leaving]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A busy list may mount the next cell later than a JS timer fires.
  useLayoutEffect(() => {
    if (!leaving) {
      opacity.set(1);
      return;
    }
    opacity.set(
      withTiming(0, { duration: STATUS_EXIT_MS, easing: MOBILE_EASING.appear }, (done) => {
        if (done) scheduleOnRN(finish);
      }),
    );
  }, [finish, leaving, opacity]);
  let shown = rows;
  if (leaving) {
    const heldRows = rows.slice(0, at + 1);
    heldRows.push(leaving.row);
    if (leaving.thinking) heldRows.push(leaving.thinking);
    shown = heldRows;
  } else if (status?.type === "run-fold" && held?.thinking && !thinking) {
    // The wait can leave one commit before the answer. Keep its slot until
    // the handoff so the footer and the list never both reserve its height.
    shown = [...rows, held.thinking];
  } else if (direct) {
    const answer = rows.slice(0, index - 1);
    answer.push(last);
    if (thinking) answer.push(thinking);
    shown = answer;
  }
  return { rows: shown, exiting: leaving ? { id: leaving.row.id, opacity } : undefined };
}

function OpeningBars() {
  return (
    <>
      <View className="mb-3 h-10 w-3/5 self-end rounded-2xl bg-foreground/10" />
      <View className="h-3 w-4/5 rounded-full bg-foreground/10" />
      <View className="h-3 w-full rounded-full bg-foreground/10" />
      <View className="h-3 w-2/3 rounded-full bg-foreground/10" />
    </>
  );
}

/** Tells mobile:metrics' probe the commit that first showed this thread's rows. */
function PerfContentMark(props: { readonly probe: PerfProbe; readonly thread: string }) {
  const { probe, thread } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the visible commit to the dev-only perf probe
  useLayoutEffect(() => probe.contentShown(thread), [probe, thread]);
  return null;
}

// The last scroll events of a keyboard animation arrive after it reports its end.
const KEYBOARD_SCROLL_TAIL_MS = 120;

function useKeyboardMovingRef() {
  const movingRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks native keyboard movement outside React for scroll anchoring without rerenders.
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(settle);
      movingRef.current = true;
    };
    const end = () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        movingRef.current = false;
      }, KEYBOARD_SCROLL_TAIL_MS);
    };
    const subscriptions = [
      KeyboardEvents.addListener("keyboardWillShow", start),
      KeyboardEvents.addListener("keyboardWillHide", start),
      KeyboardEvents.addListener("keyboardDidShow", end),
      KeyboardEvents.addListener("keyboardDidHide", end),
    ];
    return () => {
      clearTimeout(settle);
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
  return movingRef;
}

export const ThreadFeed = memo(function ThreadFeed(props: ThreadFeedProps) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const formatMessageTime = useMessageTimeFormatter();
  // Reading stops on leaving the thread: when another thread shows, or this one closes. Screens
  // opened over it, such as a file preview, keep it reading.
  const readsHere = useCallback(
    () =>
      readAloudController
        .getSnapshot()
        .id?.startsWith(`${props.environmentId}:${props.threadId}:`) === true,
    [props.environmentId, props.threadId],
  );
  useFocusEffect(
    useCallback(() => {
      if (readAloudController.getSnapshot().id && !readsHere()) readAloudController.stop();
    }, [readsHere]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing the thread stops its reading, which outlives the screen otherwise.
  useEffect(
    () => () => {
      if (readsHere()) readAloudController.stop();
    },
    [readsHere],
  );
  const { listRef, onIsAtEndChange, onHeaderMaterialVisibilityChange } = props;
  const workflowOpening = useWorkflowOpening(props.detailRef);
  const guestShare = useThreadGuestShare(props.detailRef);
  const deviceType = useDeviceType();
  const duoColumns = useNativeWorkspaceColumnsSupported() && isDuoDevice(deviceType);
  const openPullRequest = useOpenPullRequest();
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const openLocalPreview = useOpenLocalPreview();
  const previewTunnelOff = useEnvironmentPreviewTunnelOff(props.environmentId);
  // Without the tunnel, loopback links fall through to the system browser like any other link.
  const deviceLoopbackUrl = (href: string) =>
    previewTunnelOff ? null : loopbackUrlForDevice(href);
  // Recycling a row disposes its native audio player, so a started clip's row stays rendered.
  const [retainedMediaRowId, setRetainedMediaRowId] = useState<string | null>(null);
  const focused = useIsFocused();
  const appActive = useAppActive();
  if (!focused && retainedMediaRowId !== null) setRetainedMediaRowId(null);
  const { themeAppearance, appearance, mathRenderingEnabled, transcriptStyle } =
    useAppearancePreferences();
  const copyFeedbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const workRowCopyRef = useRef<WorkRowCopyCoordinator | null>(null);
  const headerMaterialVisibleRef = useRef(false);
  const { width: windowWidth, height: windowHeight, fontScale, scale } = useWindowDimensions();
  const minimal = transcriptStyle === "minimal";
  const workRowSizing = deriveThreadWorkLogSizing({
    baseFontSize: appearance.baseFontSize,
    fontScale,
    minimal,
  });
  const settledPaneWidth = useWorkspaceSettledContentWidth();
  const splitLayout = (props.layoutVariant ?? "compact") !== "compact";
  const [measuredViewportWidth, setViewportWidth] = useState(splitLayout ? 0 : windowWidth);
  const viewportWidth =
    settledPaneWidth !== null ? Math.round(settledPaneWidth) : measuredViewportWidth;
  const [viewportHeight, setViewportHeight] = useState(0);
  const [viewportScale, setViewportScale] = useState(scale);
  const [foldMotion, setFoldMotion] = useState<{ runId: RunId; action: "open" | "close" } | null>(
    null,
  );
  const [disclosureLayout, setDisclosureLayout] = useState<DisclosureLayout | null>(null);
  const disclosureMotionRef = useRef<DisclosureLayout | null>(null);
  const disclosureMotionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disclosureSettleFrameRef = useRef<number | null>(null);
  const disclosureSettleSecondFrameRef = useRef<number | null>(null);
  const reflowAnchorRef = useRef<
    (ThreadFeedReflowAnchor & { readonly rowTopOffset: number }) | null
  >(null);
  const reflowFrameRef = useRef<number | null>(null);
  const { reduced: reduceMotion } = useMobileMotion();
  const [toggles, setToggles] = useState(0);
  const [interactionState, setInteractionState] = useState<{
    readonly copiedRowId: string | null;
    readonly expandedWorkGroups: Record<string, boolean>;
    readonly expandedWorkRows: Record<string, boolean>;
    readonly runFolds: RunFolds;
    readonly revealedMessageId: MessageId | null;
  }>({
    copiedRowId: null,
    expandedWorkGroups: {},
    expandedWorkRows: {},
    runFolds: INITIAL_RUN_FOLDS,
    revealedMessageId: null,
  });
  const {
    copiedRowId,
    expandedWorkGroups,
    expandedWorkRows: manualWorkRows,
    runFolds,
    revealedMessageId,
  } = interactionState;
  const expandedTurnIds = runFolds.expandedRunIds;
  const markdownLinkRequest = useRef<AbortController | null>(null);
  const onInlinePlaybackStart = () => {
    markdownLinkRequest.current?.abort();
  };
  const cancelPendingWorkRowCopy = () => {
    notifyClipboardWriteStart();
  };
  useFocusEffect(
    useCallback(
      () => () => {
        markdownLinkRequest.current?.abort();
        workRowCopyRef.current?.cancel();
      },
      [],
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to app clipboard writes so a slow work-row detail fetch never overwrites a newer copy
  useEffect(() => subscribeClipboardWriteStart(() => workRowCopyRef.current?.cancel()), []);
  // A preview belongs to the thread and presentation it was opened from: a change closes it and
  // aborts a pending lookup.
  const markdownLinkScope = JSON.stringify([
    props.environmentId,
    props.threadId,
    props.contentPresentation.kind,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A scope change (thread or presentation) aborts pending link lookups and copy detail fetches opened from the old scope.
  useLayoutEffect(
    () => () => {
      markdownLinkRequest.current?.abort();
      workRowCopyRef.current?.cancel();
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- re-run cleanup whenever scope changes
    [markdownLinkScope],
  );
  const [preview, setPreview] = useState<{
    readonly scope: string;
    readonly file: FilePreviewSource | null;
    readonly video: VideoPreviewSource | null;
  } | null>(null);
  if (preview !== null && preview.scope !== markdownLinkScope) setPreview(null);
  const expandedFile = preview?.scope === markdownLinkScope ? preview.file : null;
  const expandedVideo = preview?.scope === markdownLinkScope ? preview.video : null;
  const openPreview = (
    scope: string,
    media: { file: FilePreviewSource } | { video: VideoPreviewSource },
  ) =>
    setPreview((current) => {
      const live = current?.scope === scope ? current : null;
      return {
        scope,
        file: "file" in media ? media.file : (live?.file ?? null),
        video: "video" in media ? media.video : (live?.video ?? null),
      };
    });
  const closeFilePreview = () =>
    setPreview((current) => (current === null ? null : { ...current, file: null }));
  const closeVideoPreview = () =>
    setPreview((current) => (current === null ? null : { ...current, video: null }));
  const [toast, setToast] = useState<{ message: string; until: number } | null>(null);
  const toastExpired = useDeadlinePassed(toast?.until ?? null);
  const showToast = useStableCallback((message: string) =>
    setToast({ message, until: Date.now() + 2_000 }),
  );
  const copyThought = async (text: string) => {
    if (await tryCopyTextWithHaptic(text)) showToast(gt`Copied`);
    else Dialog.alert(gt`Could not copy`, gt`Try again.`);
  };
  const fileShareSourceIdentifier = useId();
  const shareFileChip = useFileChipShare(
    props.environmentId,
    props.threadId,
    fileShareSourceIdentifier,
    () => showToast(gt`Saved to Photos`),
  );
  const horizontalPadding = minimal ? (viewportWidth >= 390 ? 20 : 16) : splitLayout ? 20 : 16;
  const contentLeftInset = props.contentSideInsets?.left ?? 0;
  const contentRightInset = props.contentSideInsets?.right ?? 0;
  const usableViewportWidth = Math.max(0, viewportWidth - contentLeftInset - contentRightInset);
  const contentHorizontalPadding = deriveCenteredContentHorizontalPadding({
    viewportWidth: usableViewportWidth,
    maxContentWidth: props.contentMaxWidth ?? null,
    minimumPadding: horizontalPadding,
  });
  const contentWidth = Math.max(0, usableViewportWidth - contentHorizontalPadding * 2);
  const userBubbleMaxWidth = contentWidth * (minimal ? 0.8 : 0.85);
  const markdownContentWidth = minimal
    ? contentWidth
    : Math.max(0, contentWidth - ASSISTANT_ROW_HORIZONTAL_PADDING * 2);
  const reviewCommentBubbleWidth = Math.min(Math.max(280, userBubbleMaxWidth), contentWidth);
  const barInset = useBarInset();
  const columnTopInset = useContentTopInset();
  const bottomContentInset = props.contentBottomInset ?? 18;
  const usesNativeAutomaticInsets =
    props.usesAutomaticContentInsets === true && Platform.OS === "ios";
  // Without the native contentInset, a list-header spacer clears the bar the column lays content under.
  const topContentInset = usesNativeAutomaticInsets ? 0 : columnTopInset;
  const anchorTopInset = usesNativeAutomaticInsets ? barInset : topContentInset;

  const theme = useUniwindTheme();
  const iconSubtleColor = theme["--color-icon-subtle"];
  const { buttonSize: androidButtonSize, smallIconSize: androidIconSize } =
    useAndroidControlSizing();
  const replyActionSize = useMemo(
    () =>
      minimal
        ? { button: 44, icon: 16 }
        : Platform.OS === "android"
          ? { button: Math.round(androidButtonSize * 0.86), icon: androidIconSize }
          : { button: 28, icon: 13 },
    [androidButtonSize, androidIconSize, minimal],
  );
  const screenColor = theme["--color-screen"];
  const userBubbleColor = theme["--color-user-bubble"];
  const openSkillInstructions = (path: string) => {
    void Haptics.selectionAsync();
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(path),
    });
  };
  // The message's own server serves T3 Code, so its thread routes open here too.
  const parseMessageThreadLink = (href: string) => {
    const connection = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(props.environmentId),
    );
    return parseThreadLinkHref(
      href,
      Option.isSome(connection) ? [connection.value.httpBaseUrl] : [],
    );
  };
  const resolveLinkedThread = (href: string) => {
    const link = parseMessageThreadLink(href);
    if (!link) return null;
    const resolved = resolveThreadLink(
      (atom) => appAtomRegistry.get(atom),
      link,
      props.environmentId,
    );
    if (resolved !== null || link.environmentId !== null) return resolved;
    // A v1 link names no environment, so it falls back to this message's.
    return scopeThreadRef(props.environmentId, link.threadId);
  };
  const readHomeDirectory = () =>
    appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))?.homeDirectory;
  // A message's diff is its own thread's: inherited history (a side chat's parent) has its source.
  const ownerThreadRef = (detailRef: ScopedThreadRef, reply: MarkdownLinkReply | undefined) =>
    reply ? scopeThreadRef(props.environmentId, reply.sourceThreadId) : detailRef;
  const diffThreadRef = (reply: MarkdownLinkReply | undefined) =>
    props.detailRef && ownerThreadRef(props.detailRef, reply);
  // The review screen reads the thread's own folder, so a link outside it offers no diff.
  const latestTurnChangingFile = (
    target: FileChipTarget,
    ref: ScopedThreadRef | null,
    checkpoints?: ReadonlyArray<ThreadCheckpointSummary>,
  ) =>
    ref && target.relativePath
      ? findLatestTurnChangingFile(
          checkpoints ?? appAtomRegistry.get(environmentThreadDetails.checkpointSummariesAtom(ref)),
          target.relativePath,
        )
      : null;
  // Prefer the thread workspace before looking across projects or in agent directories.
  const findFileLinkTarget = async (
    linkPath: string,
    path: string,
    signal: AbortSignal,
    reply: MarkdownLinkReply | undefined,
  ): Promise<string> => {
    const relativePath = resolveWorkspaceRelativeFilePath(props.workspaceRoot, path);
    // A `./` path names its file exactly: never searched for, but an agent's folder can have it.
    const exactPath = linkPath.replace(/^(?:\.[\\/]+)+/, "");
    if (
      !props.workspaceRoot ||
      !relativePath ||
      /[\\/]$/.test(linkPath) ||
      workspaceLinkLookupQuery(exactPath, props.workspaceRoot) === null ||
      !readEnvironmentScope(props.environmentId, AuthFilesystemReadScope)
    ) {
      return relativePath ?? path;
    }
    const workspaceRoot = props.workspaceRoot;
    const basenameLookup = needsWorkspaceBasenameLookup(relativePath);
    const originalPath = resolveWorkspaceFilePath(workspaceRoot, relativePath);
    const queryOptions = { signal, reportFailure: false, reportDefect: false };
    const searchFiles = (root: string) =>
      executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.searchEntries({
          environmentId: props.environmentId,
          input: {
            cwd: root,
            query: workspaceLinkLookupQuery(relativePath, root) ?? relativePath,
            kind: "file",
            limit: WORKSPACE_BASENAME_LOOKUP_LIMIT,
          },
        }),
        queryOptions,
      ).then((result) => ({
        root,
        entries: result._tag === "Success" ? result.value.entries : [],
      }));
    const searchRoot =
      exactPath === linkPath ? searchFiles : async (root: string) => ({ root, entries: [] });
    const metadataOf = (target: string) =>
      executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.fileMetadata({
          environmentId: props.environmentId,
          input: { path: target },
        }),
        queryOptions,
      );
    const lookup = async () => {
      const own = await searchRoot(workspaceRoot);
      let match = pickWorkspaceLinkMatch(relativePath, workspaceRoot, own.entries);
      const otherProject = match === null;
      let projectSearches: ReadonlyArray<typeof own> = [];
      if (otherProject) {
        const threadProjectId = appAtomRegistry.get(
          environmentThreadShells.threadShellAtom(
            scopeThreadRef(props.environmentId, props.threadId),
          ),
        )?.projectId;
        const otherRoots = appAtomRegistry
          .get(environmentProjects.projectsAtom)
          .flatMap((project) =>
            project.environmentId === props.environmentId &&
            project.id !== threadProjectId &&
            project.workspaceRoot !== workspaceRoot
              ? [project.workspaceRoot]
              : [],
          );
        if (otherRoots.length > 0) {
          projectSearches = await Promise.all(otherRoots.map(searchRoot));
          match = pickProjectLinkMatch(relativePath, [own, ...projectSearches]);
        }
      }
      const caseInsensitiveMatch = () =>
        pickCaseInsensitiveLinkMatch(relativePath, own, projectSearches);
      if (match === null && reply !== undefined && !signal.aborted) {
        // An unresolved project lookup falls back to the agent's working directories.
        const original = await metadataOf(originalPath);
        if (original._tag !== "Success" || original.value !== null) return relativePath;
        const items =
          appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom(
              scopeThreadRef(props.environmentId, props.threadId),
            ),
          )?.projection.visibleTurnItems ?? [];
        const visited = agentWorkingDirectories(items, reply, workspaceRoot).filter(
          (root) => root !== workspaceRoot,
        );
        const delegates = async () =>
          agentDelegateWorktrees(
            items,
            reply,
            [workspaceRoot, ...visited],
            await threadFamilies.readWithFamily(
              appAtomRegistry,
              props.environmentId,
              reply.sourceThreadId,
              () =>
                appAtomRegistry.get(
                  environmentThreadShells.environmentThreadsAtom(props.environmentId),
                ),
              5_000,
              signal,
            ),
          );
        const literalFile = async (roots: ReadonlyArray<string>) => {
          const paths = roots.map((root) => resolveWorkspaceFilePath(root, relativePath));
          const found = await Promise.all(paths.map(metadataOf));
          if (signal.aborted) return null;
          const index = found.findIndex(
            (result) => result._tag === "Success" && result.value?.kind === "file",
          );
          return paths[index] ?? null;
        };
        return (
          (await findAgentReplyFile(
            relativePath,
            [() => visited, delegates],
            literalFile,
            searchRoot,
          )) ??
          caseInsensitiveMatch() ??
          // A folder Git only ran in never replaces a file the workspace has under another case.
          (await findAgentReplyFile(
            relativePath,
            [() => agentGitDirectories(items, reply, workspaceRoot, [workspaceRoot, ...visited])],
            literalFile,
            searchRoot,
          )) ??
          relativePath
        );
      }
      if (match === null) match = caseInsensitiveMatch();
      if (!match || match === relativePath || signal.aborted) return relativePath;
      const metadata = await metadataOf(originalPath);
      // Another project's file never replaces a thread-local file the search missed.
      return metadata._tag === "Success" &&
        (basenameLookup && !otherProject
          ? metadata.value?.kind !== "directory"
          : metadata.value === null)
        ? match
        : relativePath;
    };
    return lookup().catch(() => relativePath);
  };
  const openMarkdownLink = (
    href: string,
    imageEmbed = false,
    reply?: MarkdownLinkReply,
    withGallery?: (source: FilePreviewSource) => FilePreviewSource,
  ) => {
    markdownLinkRequest.current?.abort();
    const request = new AbortController();
    markdownLinkRequest.current = request;
    const skill = enrichedSkillReference(href, props.skills);
    if (skill) {
      const instructionsPath = enrichedSkillInstructionsPath(skill);
      if (instructionsPath) openSkillInstructions(instructionsPath);
      return;
    }
    // Safari would open the phone's own localhost, so these open on the device by default.
    const deviceUrl = deviceLoopbackUrl(href);
    if (deviceUrl) {
      openLocalPreview(
        { environmentId: String(props.environmentId), threadId: String(props.threadId) },
        deviceUrl,
      );
      return;
    }
    if (parseMessageThreadLink(href)) {
      const target = resolveLinkedThread(href);
      if (target) openThreadLink(target);
      return;
    }
    const workflowRun = parseWorkflowRunHref(href);
    if (workflowRun) {
      navigation.navigate("WorkflowRun", workflowRun);
      return;
    }
    const media = resolveMarkdownMediaPreview(href, {
      environmentId: props.environmentId,
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
      imageEmbed,
    });
    if (media && media.kind !== "file") {
      void Haptics.selectionAsync();
      const scope = markdownLinkScope;
      const openMediaPreview = (preview = media) => {
        if (request.signal.aborted) return;
        openPreview(
          scope,
          preview.kind === "video"
            ? { video: preview.source }
            : { file: withGallery ? withGallery(preview.source) : preview.source },
        );
      };
      const resource = "resource" in media.source ? media.source.resource : null;
      const mediaPath = resource && "path" in resource ? resource.path : null;
      if (
        typeof mediaPath === "string" &&
        readEnvironmentScope(props.environmentId, AuthFilesystemReadScope)
      ) {
        void executeAtomQuery(
          appAtomRegistry,
          projectEnvironment.fileMetadata({
            environmentId: props.environmentId,
            input: { path: mediaPath },
          }),
          { signal: request.signal, reportFailure: false, reportDefect: false },
        )
          .then(async (result) => {
            if (request.signal.aborted) return;
            if (result._tag === "Success" && result.value?.kind === "directory") {
              navigation.navigate("ThreadFile", {
                environmentId: String(props.environmentId),
                threadId: String(props.threadId),
                path: fileRoutePathSegments(mediaPath),
              });
              return;
            }
            if (result._tag === "Success" && result.value === null) {
              const presentation = resolveMarkdownLinkPresentation(href);
              if (presentation.kind === "file") {
                const target = await findFileLinkTarget(
                  presentation.path,
                  mediaPath,
                  request.signal,
                  reply,
                );
                if (request.signal.aborted) return;
                const fullPath =
                  props.workspaceRoot && !isAbsolutePath(target)
                    ? resolveWorkspaceFilePath(props.workspaceRoot, target)
                    : target;
                if (fullPath !== mediaPath) {
                  openMediaPreview(
                    retargetMarkdownMediaPreview(media, fullPath, props.workspaceRoot),
                  );
                  return;
                }
              }
            }
            openMediaPreview();
          })
          .catch(() => openMediaPreview());
      } else openMediaPreview();
      return;
    }

    const presentation = resolveMarkdownLinkPresentation(href);
    if (presentation.kind === "file") {
      const path = resolveFileLinkPath(props.workspaceRoot, presentation.path, readHomeDirectory());
      if (path === null) return;
      void findFileLinkTarget(presentation.path, path, request.signal, reply).then((target) => {
        if (request.signal.aborted) return;
        void Haptics.selectionAsync();
        navigation.navigate("ThreadFile", {
          environmentId: String(props.environmentId),
          threadId: String(props.threadId),
          path: fileRoutePathSegments(projectPanelPath(target)),
          ...(presentation.line ? { line: String(presentation.line) } : {}),
        });
      });
      return;
    }

    if (presentation.href) {
      if (/^https?:\/\//i.test(presentation.href) && isPdfFile({ name: presentation.href })) {
        openPreview(markdownLinkScope, {
          file: { kind: "pdf", uri: presentation.href, name: "Document.pdf", webLink: true },
        });
        return;
      }
      void openPullRequest(presentation.href);
    }
  };
  const onMarkdownLinkPress = useStableCallback(openMarkdownLink);
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const resolveImageSource = useMarkdownImageSource({
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: props.workspaceRoot ?? null,
  });
  const { detailRef } = props;
  const markdownLinkHandlers: MarkdownLinkHandlers = {
    fileEmbedLabel: (href, standalone) =>
      markdownFileEmbedLabel(
        href,
        {
          environmentId: props.environmentId,
          threadId: props.threadId,
          workspaceRoot: props.workspaceRoot,
        },
        standalone,
      ),
    onLinkPress: (href, reply) => onMarkdownLinkPress(href, false, reply),
    linkCustomization: enrichedThreadLinkCustomization,
    onImagePress: (href, withGallery) => onMarkdownLinkPress(href, true, undefined, withGallery),
    resolveImageSource,
    windowsDrivePaths,
    ...(detailRef
      ? {
          checkpointSummariesAtom: (reply) =>
            environmentThreadDetails.checkpointSummariesAtom(ownerThreadRef(detailRef, reply)),
        }
      : {}),
    fileContextMenu: (href, checkpoints, reply) => {
      const skill = enrichedSkillReference(href, props.skills);
      if (skill) {
        return {
          title: formatProviderSkillDisplayName(skill),
          actions: [
            {
              id: "open-skill",
              title: gt`View instructions`,
              disabled: !enrichedSkillInstructionsPath(skill),
            },
            { id: "copy-skill", title: gt`Copy skill` },
          ],
        };
      }
      const thread = resolveLinkedThread(href);
      if (thread) {
        return {
          title:
            appAtomRegistry.get(environmentThreadShells.threadShellAtom(thread))?.title ??
            gt`Thread`,
          actions: [
            { id: "open-thread", title: gt`Open thread` },
            { id: "copy-thread-link", title: gt`Copy link` },
          ],
        };
      }
      // The environment's localhost, which this device can only reach through the tunnel.
      if (deviceLoopbackUrl(href)) {
        return {
          title: href,
          actions: [
            { id: "open-on-device", title: gt`Open on this device` },
            { id: "copy-link", title: gt`Copy link` },
          ],
        };
      }
      const target = resolveFileChipTarget(href, props.workspaceRoot, readHomeDirectory());
      return target
        ? fileChipMenu(
            target,
            m,
            mediaLibraryKind,
            latestTurnChangingFile(target, diffThreadRef(reply), checkpoints) !== null,
          )
        : undefined;
    },
    onFileContextMenuAction: (href, actionId, reply) => {
      const skill = enrichedSkillReference(href, props.skills);
      if (skill) {
        const instructionsPath = enrichedSkillInstructionsPath(skill);
        if (actionId === "open-skill" && instructionsPath) openSkillInstructions(instructionsPath);
        else if (actionId === "copy-skill") {
          cancelPendingWorkRowCopy();
          copyTextWithHaptic(`$${skill.name}`);
        }
        return;
      }
      const thread = resolveLinkedThread(href);
      if (thread) {
        if (actionId === "open-thread") onMarkdownLinkPress(href);
        else if (actionId === "copy-thread-link") {
          cancelPendingWorkRowCopy();
          copyTextWithHaptic(hostedThreadLink(thread));
        }
        return;
      }
      const deviceUrl = deviceLoopbackUrl(href);
      if (deviceUrl) {
        if (actionId === "open-on-device") {
          markdownLinkRequest.current?.abort();
          openLocalPreview(
            { environmentId: String(props.environmentId), threadId: String(props.threadId) },
            deviceUrl,
          );
        } else if (actionId === "copy-link") {
          cancelPendingWorkRowCopy();
          copyTextWithHaptic(href);
        }
        return;
      }
      const target = resolveFileChipTarget(href, props.workspaceRoot, readHomeDirectory());
      if (!target) return;
      switch (actionId) {
        case "copy-full-path":
        case "copy-relative-path": {
          const presentation = resolveMarkdownLinkPresentation(href);
          const path =
            presentation.kind === "file"
              ? resolveFileLinkPath(props.workspaceRoot, presentation.path, readHomeDirectory())
              : null;
          if (presentation.kind !== "file" || path === null) return;
          cancelPendingWorkRowCopy();
          markdownLinkRequest.current?.abort();
          const request = new AbortController();
          markdownLinkRequest.current = request;
          void findFileLinkTarget(presentation.path, path, request.signal, reply).then((found) => {
            if (request.signal.aborted) return;
            const fullPath =
              props.workspaceRoot && !isAbsolutePath(found)
                ? resolveWorkspaceFilePath(props.workspaceRoot, found)
                : found;
            const clipboardPath = fileChipClipboardPath(
              {
                ...target,
                ...(target.fullPath ? { fullPath } : {}),
                ...(target.relativePath
                  ? {
                      relativePath:
                        resolveWorkspaceRelativeFilePath(props.workspaceRoot, fullPath) ?? fullPath,
                    }
                  : {}),
              },
              actionId,
            );
            if (clipboardPath !== undefined) copyTextWithHaptic(clipboardPath);
          });
          return;
        }
        case "open-in-diff": {
          const ref = diffThreadRef(reply);
          const found = latestTurnChangingFile(target, ref);
          if (!found || !ref) return;
          markdownLinkRequest.current?.abort();
          void Haptics.selectionAsync();
          setReviewSelectedSectionIdForThread(ref, getReviewSectionIdForCheckpoint(found.summary));
          navigation.navigate("ThreadReview", {
            ...ref,
            turnCount: found.summary.checkpointTurnCount,
            path: found.path,
          });
          return;
        }
        case "open-file":
          onMarkdownLinkPress(href, false, reply);
          return;
        case "save-to-library":
          shareFileChip(target, "save-to-library");
          return;
        case "save":
          shareFileChip(target);
          return;
      }
    },
  };
  // The image renderer is shared by every row; a size key names one host file, so merge them.
  const storedMediaSizes = useMemo(() => {
    const sizes: Record<string, { readonly width: number; readonly height: number }> = {};
    for (const entry of props.feed) {
      if (entry.type === "message" && entry.message.mediaSizes) {
        Object.assign(sizes, entry.message.mediaSizes);
      }
    }
    return sizes;
  }, [props.feed]);
  const renderMarkdownImage: MarkdownImageRenderer = (image) => {
    const media = resolveMarkdownMediaPreview(image.href, {
      environmentId: props.environmentId,
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
      imageEmbed: true,
    });
    if (media?.kind === "video") {
      return (
        <ThreadMarkdownVideo
          key={image.href}
          source={{ ...media.source, name: image.alt ?? media.source.name }}
          onPlaybackStart={onInlinePlaybackStart}
        />
      );
    }
    if (media?.kind === "audio") {
      return (
        <ThreadInlineFilePreview
          key={image.href}
          source={media.source}
          onOpen={() => onMarkdownLinkPress(image.href, true)}
          onPlaybackStart={onInlinePlaybackStart}
        />
      );
    }
    const fileLink = resolveMarkdownLinkPresentation(image.href);
    if (
      (media && (media.kind === "pdf" || media.kind === "document" || media.kind === "file")) ||
      (fileLink.kind === "file" && fileLink.line !== undefined)
    ) {
      const name =
        media?.source.name ?? (fileLink.kind === "file" ? fileLink.label : gt`Open file`);
      return (
        <Text
          accessibilityRole="link"
          accessibilityLabel={gt`Open ${{ name }}`}
          onPress={() => onMarkdownLinkPress(image.href, true)}
          style={{
            color: markdownStyles.assistant.nativeTextStyle.linkColor,
            fontSize: markdownStyles.assistant.nativeTextStyle.fontSize,
            lineHeight: markdownStyles.assistant.nativeTextStyle.lineHeight,
          }}
        >
          {name}
        </Text>
      );
    }
    const imageSource = classifyMarkdownImageSource(image.href, props.workspaceRoot ?? null);
    if (imageSource._tag === "Direct") {
      return (
        <ThreadMarkdownImageView
          uri={normalizeNativeMarkdownUrl(imageSource.uri)}
          sourceKey={imageSource.uri}
          format={
            /\.svg(?:[?#]|$)/i.test(imageSource.uri) || INLINE_SVG_DATA_URL.test(imageSource.uri)
              ? "svg"
              : undefined
          }
          unavailable={false}
          alt={image.alt}
          actionsSource={media?.source.actionsSource}
          onPressPreview={onPressPreview}
        />
      );
    }
    if (
      media?.kind !== "image" ||
      !("resource" in media.source) ||
      media.source.resource._tag !== "media-file"
    ) {
      return <ThreadMarkdownImageUnavailable alt={image.alt} />;
    }
    return (
      <ThreadMarkdownImage
        environmentId={media.source.environmentId}
        resource={media.source.resource}
        alt={image.alt}
        storedSize={storedMediaSizes[markdownImageSizeKey(image.href)]}
        srcFragment={media.source.srcFragment}
        actionsSource={media.source.actionsSource}
        onPressPreview={onPressPreview}
      />
    );
  };
  const renderViewedImage: ViewedImageRenderer = (
    path,
    storedSize,
    availableWidth = contentWidth,
    frame,
  ) => {
    const viewedImage = openedImage(path, {
      environmentId: props.environmentId,
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
    });
    if (!viewedImage) return null;
    return (
      <MarkdownImageAvailableWidthContext value={availableWidth}>
        <ThreadMarkdownImage
          environmentId={props.environmentId}
          resource={viewedImage.resource}
          alt={viewedImage.alt}
          caption={!minimal}
          frame={frame}
          onSize={frame?.onSize}
          storedSize={storedSize}
          srcFragment={viewedImage.srcFragment}
          actionsSource={viewedImage.actionsSource}
          onPressPreview={onPressPreview}
        />
      </MarkdownImageAvailableWidthContext>
    );
  };
  const resolveOpenedMedia: ThreadOpenedMediaProps["resolvePreview"] = (file) =>
    openedMediaPreview(file, {
      environmentId: props.environmentId,
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
      feed: props.feed,
    });
  const markdownStyles = useMarkdownStyles();
  const reasoningColor = theme["--color-foreground-muted"];
  const reasoningStyles: MarkdownStyleSet = {
    nativeTextStyle: {
      ...markdownStyles.assistant.nativeTextStyle,
      ...(minimal
        ? {
            fontSize: markdownStyles.assistant.nativeTextStyle.fontSize - 2,
            lineHeight: markdownStyles.assistant.nativeTextStyle.lineHeight - 3,
            paragraphSpacing: 8,
          }
        : {}),
      color: reasoningColor,
      strongColor: reasoningColor,
      mutedColor: reasoningColor,
    },
  };
  const renderReasoning: RenderReasoning = (text, options) => (
    <AssistantMarkdownContent
      markdown={text}
      environmentId={props.environmentId}
      onCopyThought={options?.copyThought ? () => void copyThought(text) : undefined}
      {...(options?.sourceId
        ? {
            citationSource: { threadId: props.threadId, messageId: options.sourceId },
            onCiteAssistantText: props.onCiteAssistantText,
          }
        : {})}
      markdownStyles={options?.sourceId ? markdownStyles.assistant : reasoningStyles}
      streaming={options?.streaming}
      linkHandlers={markdownLinkHandlers}
      renderImage={renderMarkdownImage}
      skills={props.skills}
    />
  );
  const reviewCommentColors = useReviewCommentColors();
  const [reveals] = useState(() => new MarkdownReveals());
  const latestId = props.latestRun?.runId ?? null;
  // The server can finish a run with a full paragraph still in the native pacer.
  // Trade reading space for the actions and stop the clock together, once.
  const draining = useSyncExternalStore(
    reveals.subscribe,
    () => !threadFeedRunIsUnsettled(props.latestRun) && reveals.active(latestId),
  );
  const activeRunId = threadFeedRunIsUnsettled(props.latestRun) ? latestId : null;
  const unsettledTurnId = draining ? latestId : activeRunId;
  const runlessWorkActive = (props.runlessWorkActive ?? false) || (draining && latestId === null);
  const { presentation: basePresentedFeed, failedRunIds } = useThreadFeedPresentation(
    props,
    expandedTurnIds,
    expandedWorkGroups,
    revealedMessageId,
    minimal,
  );
  const plans = useMemo(
    () => (minimal ? threadFeedPlans(props.feed, unsettledTurnId, runlessWorkActive) : null),
    [minimal, props.feed, unsettledTurnId, runlessWorkActive],
  );
  const compactionLabelsByEntryId = useMemo(
    () => threadFeedCompactionLabels(props.feed, m),
    [props.feed, m],
  );
  // One sheet for the setup's card, chip, and summary row, so it stays open as setup moves between them.
  const [setupDetailsThreadId, setSetupDetailsThreadId] = useState<string | null>(null);
  const setupDetailsOpen = setupDetailsThreadId === props.threadId && !!props.worktreeSetup;
  const openSetupDetails = () => setSetupDetailsThreadId(props.threadId);
  // LegendList caches rows across renderItem changes. Keep their shared inputs current,
  // including turn completion when the last message arrives before the turn settles.
  const presentSends = useSyncExternalStore(props.sends.subscribe, props.sends.snapshot);
  // A routine cache check can start and finish within the push. Keep the
  // header status, but don't dim and brighten the very first page.
  const [startedEmpty] = useState(EASES_ROWS && !props.draft && props.feed.length === 0);
  const dimCachedRows = !EASES_ROWS && props.syncing === true;
  const listAppearanceData = {
    presentSends,
    plans,
    // Rows hold translated text, so a language switch has to invalidate them.
    locale,
    dimCachedRows,
    setupDetailsOpen,
    disclosureLayout,
    foldMotion,
    canCiteInThread: props.canCiteInThread,
    onCiteAssistantText: props.onCiteAssistantText,
    formatMessageTime,
    worktreeSetup: props.worktreeSetup,
    preparingWorktree: props.preparingWorktree,
    dispatchingMessageId: props.dispatchingMessageId,
    canEditPending: props.onEditPendingMessage !== null,
    unsettledTurnId,
    awaitingAnswer: props.awaitingAnswer,
    runlessWorkActive,
    copiedRowId,
    expandedWorkGroups,
    workRowSizing,
    screenColor,
    previewTunnelOff,
    windowsDrivePaths,
    resolveImageSource,
    workspaceRoot: props.workspaceRoot,
    threadTitle: props.threadTitle,
    iconSubtleColor,
    markdownStyles,
    reviewCommentColors,
    themeAppearance,
    userBubbleColor,
    viewportWidth,
    contentWidth,
    skills: props.skills,
    workflowOpening,
  };
  const reportHeaderMaterialVisibility = (visible: boolean) => {
    if (headerMaterialVisibleRef.current === visible) {
      return;
    }
    headerMaterialVisibleRef.current = visible;
    onHeaderMaterialVisibilityChange?.(visible);
  };
  const feedThreadKey = scopedThreadKey(props.environmentId, props.threadId);
  const [loadedListKey, setLoadedListKey] = useState<string | null>(null);
  // A thread this screen just created opens on the message being sent, with nothing above it to
  // measure. Its bubble has to be there for the words leaving the composer.
  const [opensOnSentMessage] = useState(props.draft === true || props.anchorMessageId !== null);
  const [landedListKey, setLandedListKey] = useState(opensOnSentMessage ? feedThreadKey : null);
  // Android can draw the mounted cells before the virtual scroll range is final.
  // iOS waits for the initial inset and scroll to agree.
  const settling =
    props.feed.length > 0 &&
    (EASES_ROWS
      ? !opensOnSentMessage && loadedListKey !== feedThreadKey
      : landedListKey !== feedThreadKey);
  const covered = !EASES_ROWS && settling;
  // Until a search hit is where it belongs, any row under it is the wrong page.
  const finding = EASES_ROWS && !!props.jumpTo && landedListKey !== feedThreadKey;
  const landingFallback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopLanding = useRef<(() => void) | undefined>(undefined);
  const reportMetrics = (ready: boolean) => {
    const state = listRef.current?.getState();
    if (!state) return;
    // Opening at the last user message lands when that scroll does, not at the end it starts from.
    if (covered && ready && !jumpsToOpenAnchor && (jumpToMessageId || !state.isFollowingEnd)) {
      setLandedListKey(feedThreadKey);
    }
    // Offset 0 before the first positioning, and the gaps while rows measure in, are not the
    // user leaving the end; only a scroll away stops end following.
    onIsAtEndChange?.(settling || state.isAtEnd || state.isFollowingEnd);
  };
  const handleMetricsChange = () => {
    reportMetrics(loadedListKey === feedThreadKey);
    checkJump.current?.();
  };
  const historyAutoLoadRef = useRef<ThreadHistoryAutoLoadState>(
    INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  );
  const autoLoadThreadKeyRef = useRef(feedThreadKey);
  const autoLoadSettleFrameRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const keyboardDismissDragOriginRef = useRef<number | null>(null);
  const keyboardMovingRef = useKeyboardMovingRef();
  const reflowScrollPendingRef = useRef(false);
  const reflowSettleFrameRef = useRef<number | null>(null);
  const headerSizeRef = useRef(usesNativeAutomaticInsets ? 0 : topContentInset);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the landing fallback timer when the feed unmounts
  useEffect(
    () => () => {
      clearTimeout(landingFallback.current);
      stopLanding.current?.();
      if (autoLoadSettleFrameRef.current !== null) {
        cancelAnimationFrame(autoLoadSettleFrameRef.current);
        autoLoadSettleFrameRef.current = null;
      }
      if (reflowSettleFrameRef.current !== null) {
        cancelAnimationFrame(reflowSettleFrameRef.current);
        reflowSettleFrameRef.current = null;
      }
      reflowScrollPendingRef.current = false;
    },
    [],
  );
  const [workGroupScrollPositions] = useState(
    () => new Map<string, ThreadWorkGroupScrollPosition>(),
  );

  // Android needs the unfolded target in its first window. Later jumps wait for a loaded list.
  // Opening at the last user message rides the same path once, from the first rows the feed shows.
  const [openAnchorMessageId, setOpenAnchorMessageId] = useState<MessageId | null | undefined>();
  if (openAnchorMessageId === undefined && props.feed.length > 0) {
    const lastUserMessage =
      props.openAtLastUserMessage && !props.jumpTo
        ? props.feed.findLast((entry) => entry.type === "message" && entry.message.role === "user")
        : undefined;
    setOpenAnchorMessageId(lastUserMessage?.type === "message" ? lastUserMessage.message.id : null);
  }
  // An explicit jump owns the opening; the feed must not return to the anchor after it lands.
  if (props.jumpTo && openAnchorMessageId) setOpenAnchorMessageId(null);
  const jumpToMessageId = props.jumpTo?.messageId ?? openAnchorMessageId ?? null;
  const jumpsToOpenAnchor = !props.jumpTo && jumpToMessageId !== null;
  const jumpReady =
    !!jumpToMessageId && (loadedListKey === feedThreadKey || (EASES_ROWS && settling));
  // Keep the first live snapshot and its measurements out of the streaming animation.
  const paused = !focused || !appActive || props.catchingUp === true;
  // The native list keeps the reader's position. A JS scroll here can overtake a drag.
  const [resuming, setResuming] = useState(paused && !EASES_ROWS);
  if (paused && !resuming && !EASES_ROWS) setResuming(true);
  const live = !settling && !paused && !resuming;
  // Android places the list synchronously and animates only the displayed rows.
  const animateFollow = !EASES_ROWS && live && !reduceMotion && !props.sendingWithKeyboard;
  const holdsSentRow = Platform.OS === "ios" && props.sendingWithKeyboard === true;
  // What a jump looks for can be in the part of a long message that is folded away.
  const jumpRowId = props.jumpTo ? `message:${props.jumpTo.messageId}` : null;
  const unfoldsJump = jumpRowId !== null && !manualWorkRows[jumpRowId];
  if (jumpReady && (revealedMessageId !== jumpToMessageId || unfoldsJump)) {
    setInteractionState((current) => ({
      ...current,
      revealedMessageId: jumpToMessageId,
      expandedWorkRows: unfoldsJump
        ? { ...current.expandedWorkRows, [jumpRowId]: true }
        : current.expandedWorkRows,
    }));
  }
  const [appendPendingTurn] = useState(createPendingTurnAppender);
  const startedRunId =
    props.latestRun && props.latestRun.status !== "queued" ? props.latestRun.runId : null;
  // While a card asks for an answer, the agent is waiting, not thinking.
  const shownFeed = useMemo(
    () =>
      props.awaitingAnswer && basePresentedFeed.at(-1)?.type === "thinking"
        ? basePresentedFeed.slice(0, -1)
        : basePresentedFeed,
    [basePresentedFeed, props.awaitingAnswer],
  );
  // Keep these derivations separate so React Compiler can reuse extraData. A fresh
  // extraData makes LegendList recheck fixed sizes for every row, including offscreen ones.
  const ungatedFeed = useMemo(
    () =>
      appendGuestPendingMessages(
        appendPendingTurn(shownFeed, { zen: props.toolCallVisibility === "zen", startedRunId }, m),
        guestShare,
        m,
      ),
    [appendPendingTurn, shownFeed, props.toolCallVisibility, startedRunId, m, guestShare],
  );
  const { agentName, agentDriver } = props;
  const agentWait =
    agentName === undefined
      ? null
      : { label: m(msg`Waiting for ${{ agent: agentName }}`), driver: agentDriver };
  const incoming = presentSends.present(
    // A checkout that is still being set up rides on the row with the clock.
    props.worktreeSetup
      ? ungatedFeed
      : joinProviderStart(ungatedFeed, props.latestRun?.startedAt === null ? agentWait : null),
    m(msg("Working…")),
    m(msg("Sending")),
    m(msg("Still sending")),
    props.latestRun?.status === "running" ? latestId : null,
    activeRunId === null ? latestId : null,
    agentWait,
  );
  const { rows: presentedFeed, exiting } = useStatusHandoff(
    incoming,
    EASES_ROWS && live && !presentSends.flying && !props.awaitingAnswer,
    reduceMotion,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Capture the visible boundary before a later submission can change the feed.
  useLayoutEffect(() => props.sends.committed(presentedFeed), [props.sends, presentedFeed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Returning to a thread must never replay its flight, arrivals or receipts.
  useLayoutEffect(() => {
    if (!focused || !appActive) props.sends.leave();
    return () => props.sends.leave();
  }, [props.sends, focused, appActive]);
  const waiting = waitingRows(presentedFeed);
  // From the send on, so the list's end does not move again when the run starts. The list also
  // hides its rows for a moment to take in a footer that appears later.
  const runShown =
    exiting !== undefined ||
    unsettledTurnId !== null ||
    draining ||
    presentedFeed.at(-1)?.type === "thinking" ||
    waiting !== null;
  // Rows come and go under a prompt. With this they always fill the height of a one-line
  // answer, so the page moves only once the answer needs more.
  const { estimatedRowHeight: waitHeight, foldRowHeight } = workRowSizing;
  // The actions add mt-1 and replace the reply's bottom margin (12 → 20 in Minimal).
  const actionSpace = replyActionSize.button + (minimal ? 11.5 : 17.5);
  const answerSpace =
    waiting === null
      ? actionSpace
      : Math.max(
          0,
          markdownStyles.assistant.nativeTextStyle.lineHeight * fontScale +
            replyActionSize.button +
            (minimal ? 35.5 : 21) -
            waiting.reduce(
              (sum, row) =>
                sum +
                (row.type === "thinking"
                  ? waitHeight
                  : row.type === "pending-fold" && (row.reserve || row.label)
                    ? foldRowHeight + waitHeight
                    : foldRowHeight),
              0,
            ),
        );
  const pendingFoldMessageId =
    presentedFeed.findLast((entry) => entry.type === "pending-fold")?.messageId ?? null;
  const jumpRunId =
    jumpReady &&
    !presentedFeed.some((entry) => threadFeedEntryMatchesSource(entry, jumpToMessageId))
      ? messageFoldRunId(props.feed, jumpToMessageId, presentedFeed, props.latestRun)
      : null;
  if (jumpRunId && !expandedTurnIds.has(jumpRunId)) {
    setInteractionState((current) => ({
      ...current,
      runFolds: expandRunFold(current.runFolds, jumpRunId),
    }));
  }
  const handedOffSetup =
    props.worktreeSetup && worktreeSetupHandedOff(props.worktreeSetup)
      ? props.worktreeSetup.snapshot
      : null;
  const setupAnchorIndex =
    props.worktreeSetup || props.preparingWorktree
      ? resolveWorktreeSetupAnchorIndex(presentedFeed, handedOffSetup)
      : -1;
  // As on web, setup still running after the agent took the turn rides on the live Working row.
  const setupFoldRowId =
    handedOffSetup?.phase === "running"
      ? (presentedFeed.find(
          (entry, index) =>
            index > setupAnchorIndex &&
            entry.type === "run-fold" &&
            entry.workingSince !== undefined,
        )?.id ?? null)
      : null;
  const beforeLast = presentedFeed.at(-2);
  const waitDue = useWaitDue(
    presentedFeed.at(-1)?.type === "thinking" && isReply(beforeLast) ? beforeLast.id : null,
    latestId,
    reveals,
  );
  const [groupFeed] = useState(createThreadFeedGrouping);
  const groupedFeed = useMemo(
    () =>
      groupFeed(waitDue ? presentedFeed : presentedFeed.slice(0, -1), {
        separateWaitSlots: EASES_ROWS,
        workflowOpeningMessageId: workflowOpening?.messageId,
        setupAnchorIndex,
        unfoldedFeed: props.feed,
        failedRunIds,
      }),
    [
      groupFeed,
      waitDue,
      presentedFeed,
      workflowOpening?.messageId,
      setupAnchorIndex,
      props.feed,
      failedRunIds,
    ],
  );
  // A prepend keeps the same end. Once the end changes, consume the saved
  // key until this catch-up ends; the next tool is a live insertion.
  const cached = EASES_ROWS && !reduceMotion && (settling || paused || props.syncing === true);
  const tail = props.feed.at(-1)?.id;
  const [page, setPage] = useState<{ saved: string | null | undefined; count: number }>({
    saved: cached ? tail : undefined,
    count: 0,
  });
  const replaces = page.saved != null && tail !== undefined && page.saved !== tail;
  const saved = !cached ? undefined : replaces || page.saved === null ? null : tail;
  if (saved !== page.saved) setPage({ saved, count: page.count + (replaces ? 1 : 0) });
  const [arrivals] = useState(() => new TranscriptArrivals(EASES_ROWS));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Note only live changes to the data, independent of the virtualized render window.
  useLayoutEffect(() => {
    arrivals.commit(groupedFeed, EASES_ROWS && runShown && live && !props.syncing);
  }, [arrivals, groupedFeed, runShown, live, props.syncing]);
  const gapSeamsByRow = useMemo(
    () =>
      historyGapSeamsByRow(
        props.historyControls?.gaps,
        groupedFeed,
        (row) =>
          row.type === "guest-pending" || row.type === "pending-fold"
            ? undefined
            : feedEntryHistoryEndOrdinal(row),
        (row) => (row.type === "run-fold" && !row.expanded ? row.runId : undefined),
      ),
    [props.historyControls?.gaps, groupedFeed],
  );
  const gapRowsKey = gapSeamsByRow.size === 0 ? "" : JSON.stringify([...gapSeamsByRow]);
  const historyLoading = props.historyControls?.loading ?? false;
  const onLoadGap = props.historyControls?.onLoadGap;
  const gapControls = (rowId: string | null) =>
    onLoadGap
      ? gapSeamsByRow
          .get(rowId)
          ?.map((seam) => (
            <ThreadFeedGapControl
              key={seam}
              loading={historyLoading}
              onLoad={() => onLoadGap(seam)}
            />
          ))
      : null;
  const { contentInsetEndAdjustment } = props;
  // A thread can open before the app knows of its card, so this reads the current one.
  const clearsCard = useStableCallback(
    () =>
      props.overlayCard === undefined ||
      props.overlayCard === "none" ||
      // A question sits in the flow, below the list, and reports no inset.
      props.contentBottomInset === 0 ||
      contentInsetEndAdjustment.get() > (props.contentBottomInset ?? 0) + CARD_LEAST,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resume animation after the native list has measured the catch-up snapshot.
  useEffect(() => {
    if (!resuming || paused || settling || jumpToMessageId || loadedListKey !== feedThreadKey)
      return;
    stopLanding.current?.();
    return landAtThreadFeedEnd({
      list: () => listRef.current,
      isDragging: () => isDraggingRef.current,
      clearsCard,
      onLanded: () => setResuming(false),
    });
  }, [
    resuming,
    paused,
    settling,
    jumpToMessageId,
    loadedListKey,
    feedThreadKey,
    listRef,
    clearsCard,
  ]);
  const attachList = (list: LegendListRef | null) => {
    listRef.current = list;
    const bottom = contentInsetEndAdjustment.get();
    if (list && bottom > 0) list.reportContentInset({ bottom });
  };
  const jumpIndex = jumpReady
    ? groupedFeed.findIndex((entry) => threadFeedEntryMatchesSource(entry, jumpToMessageId))
    : null;
  const openingIndex =
    EASES_ROWS && landedListKey !== feedThreadKey && jumpIndex !== null && jumpIndex >= 0
      ? jumpIndex
      : null;
  // The live page can beat onReady. Its first step already belongs to native follow.
  const placingInitialPage = settling && page.count === 0;
  // Native follows before LegendList sees the scroll. Short steps can fill
  // the whole window while it still has the old page's height estimates.
  const pinTail =
    EASES_ROWS && !jumpToMessageId && (settling || (props.followingEnd && (cached || runShown)));
  const tailRows = pinTail ? Math.ceil((viewportHeight || windowHeight) / waitHeight) : 0;
  // A short answer clamps the target to the end. Keep the preceding rows
  // on that page too, even as the list corrects its initial index estimate.
  const openingWindow =
    openingIndex === null
      ? []
      : Array.from(
          { length: Math.min(10, groupedFeed.length) },
          (_, index) => Math.max(0, Math.min(openingIndex - 2, groupedFeed.length - 10)) + index,
        );
  const jumpPlacement = jumpsToOpenAnchor
    ? {
        viewPosition: 0,
        viewOffset: (usesNativeAutomaticInsets ? 0 : anchorTopInset) + CHAT_LIST_ANCHOR_OFFSET,
      }
    : { viewPosition: 0.2 };
  const viewportRef = useRef<ViewInstance>(null);
  const checkJump = useRef<(() => void) | null>(null);
  const sourceId = props.jumpTo?.messageId;
  const sourceLoaded =
    !!sourceId && props.feed.some((entry) => threadFeedEntryMatchesSource(entry, sourceId));
  const history = props.historyControls;
  const canPage =
    !!history && (history.hasMoreHistory || history.gaps.length > 0 || history.hasDeferredTurnWork);
  const loadJump = useEffectEvent(async () => {
    // Only a live snapshot can tell that there is nothing left to load.
    if (
      props.contentPresentation.kind !== "ready" ||
      props.catchingUp ||
      props.syncing ||
      history?.loading
    )
      return "waiting";
    return canPage && sourceId ? history.onLoadThrough(sourceId) : "noop";
  });
  const giveUpJump = useEffectEvent((gone: boolean) => {
    void listRef.current?.scrollToEnd({ animated: false });
    showToast(
      gone
        ? gt`This message is no longer available.`
        : (history?.error ?? gt`Could not load earlier activity.`),
    );
    props.onJumpedToMessage?.();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pages toward a message the thread does not hold yet, and never leaves its bars up for good.
  useEffect(() => {
    if (!sourceId || sourceLoaded) return;
    let stopped = false;
    const stop = (gone: boolean) => {
      if (stopped) return;
      stopped = true;
      giveUpJump(gone);
    };
    const limit = setTimeout(stop, JUMP_LIMIT_MS, false);
    // A thread opened again shows its rows before its history can answer, and says there is
    // nothing to load. Only the same answer for a while means the message is gone.
    const seek = async () => {
      let progress = Date.now();
      while (!stopped) {
        const result = await loadJump();
        if (result === "error") return stop(false);
        if (result !== "noop") progress = Date.now();
        else if (Date.now() - progress > JUMP_GONE_MS) return stop(true);
        await new Promise((next) => setTimeout(next, result === "loaded" ? 0 : 100));
      }
    };
    void seek();
    return () => {
      stopped = true;
      clearTimeout(limit);
    };
  }, [sourceId, sourceLoaded]);
  const landJump = useEffectEvent((index: number) => {
    const list = listRef.current;
    const entry = groupedFeed[index];
    if (
      !list ||
      !entry ||
      !jumpToMessageId ||
      !threadFeedEntryMatchesSource(entry, jumpToMessageId)
    )
      return;
    let cancelled = false;
    let aiming = false;
    let aims = jumpsToOpenAnchor ? JUMP_AIMS : 0;
    const progress =
      entry.type === "message"
        ? threadMessageJumpProgress(
            entry.message.text,
            props.jumpTo?.text,
            Math.max(12, Math.round((viewportWidth - 60) / (8 * fontScale))),
          )
        : 0;
    const measure = () => {
      // The list can hand out a new handle on any commit. A new thread cancels this jump.
      if (cancelled || !listRef.current) return null;
      const state = list.getState();
      if (state.indexByKey(entry.id) !== index) return null;
      const row = state.elementAtIndex(index)?.firstElementChild;
      const target = row?.getBoundingClientRect();
      const clip = viewportRef.current?.getBoundingClientRect();
      if (!row || !target || !clip || target.height <= 0) return null;
      return {
        row,
        target,
        scroll: state.scroll,
        clipTop: clip.top,
        top: clip.top + anchorTopInset,
        bottom: clip.bottom - contentInsetEndAdjustment.get(),
      };
    };
    // In a message taller than the page, put the hit a third of the way down. The list
    // still measures the rows above, so look again until the row stands where it should.
    const aim = async () => {
      let still = 0;
      for (let tries = 0; tries < 12 && still < 2 && !isDraggingRef.current; tries++) {
        const at = measure();
        if (!at) break;
        const tag = nativeDisclosures ? findNodeHandle(at.row) : null;
        const native =
          tag == null ? null : await nativeDisclosures?.place(tag, props.jumpTo?.text ?? null);
        const { scroll, end, top, height, hit } = native ?? {
          scroll: at.scroll,
          end: Infinity,
          top: at.scroll + at.target.top - at.clipTop,
          height: at.target.height,
          hit: null,
        };
        const room = at.bottom - at.top;
        const place = (hit ?? top + height * progress) - room * 0.3;
        const inside =
          height > room
            ? Math.min(Math.max(place, top - 8), top + height + 8 - room)
            : top - (room - height) * jumpPlacement.viewPosition;
        const offset = Math.max(0, Math.min(end, inside - anchorTopInset));
        if (Math.abs(offset - scroll) <= 2) still += 1;
        else {
          still = 0;
          await list.scrollToOffset({ offset, animated: false });
        }
        await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)));
      }
    };
    const arrived = (): void => {
      const at = aiming ? null : measure();
      if (!at) return;
      const { target, top, bottom } = at;
      const gone = target.bottom <= top || target.top >= bottom;
      if (aims < JUMP_AIMS && (aims > 0 ? gone : target.top < top || target.bottom > bottom)) {
        aims += 1;
        aiming = true;
        const done = () => {
          aiming = false;
          arrived();
        };
        void aim().then(done, done);
        return;
      }
      if (gone) return;
      cancelled = true;
      checkJump.current = null;
      setLandedListKey(feedThreadKey);
      if (jumpsToOpenAnchor) setOpenAnchorMessageId(null);
      else props.onJumpedToMessage?.();
    };
    const state = list.getState();
    const end = feedContentEnd(state);
    if (end !== undefined && end <= state.scrollLength - contentInsetEndAdjustment.get()) {
      checkJump.current = arrived;
      arrived();
    } else {
      void list.scrollToIndex({ index, ...jumpPlacement, animated: false }).then(() => {
        if (cancelled) return;
        checkJump.current = arrived;
        arrived();
      });
    }
    return () => {
      cancelled = true;
      if (checkJump.current === arrived) checkJump.current = null;
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Position only the actual grouped cell after its fold and any missing history have been committed.
  useEffect(() => {
    if (jumpIndex !== null && jumpIndex >= 0 && loadedListKey === feedThreadKey)
      return landJump(jumpIndex);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A different source can occupy the same index.
  }, [jumpToMessageId, jumpIndex, loadedListKey, feedThreadKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this feed so read aloud can scroll the word it reads into view
  useEffect(
    () =>
      registerReadAloudFeed({
        measure: (callback) =>
          viewportRef.current?.measureInWindow((_x, top, _width, height) =>
            callback({ top, height }),
          ),
        offset: () => listRef.current?.getState().scroll ?? 0,
        scrollBy: (delta) => {
          const list = listRef.current;
          if (list)
            void list.scrollToOffset({
              offset: Math.max(0, list.getState().scroll + delta),
              animated: true,
            });
        },
      }),
    [listRef],
  );

  const handleViewportLayout = (event: LayoutChangeEvent) => {
    const nextWidth = Math.round(event.nativeEvent.layout.width);
    const nextHeight = Math.round(event.nativeEvent.layout.height);
    if (EASES_ROWS) setViewportScale(Dimensions.get("window").scale);
    setViewportWidth((current) => (Math.abs(current - nextWidth) > 1 ? nextWidth : current));
    setViewportHeight((current) => (Math.abs(current - nextHeight) > 1 ? nextHeight : current));
  };

  const anchoredEndSpace = resolveChatListAnchoredEndSpace(
    presentedFeed,
    props.anchorMessageId,
    (entry) => (entry.type === "message" ? entry.id : null),
    { anchorOffset: anchorTopInset + CHAT_LIST_ANCHOR_OFFSET },
  );
  const contentTopInsetOffset = usesNativeAutomaticInsets ? anchorTopInset : 0;
  const historyAutoLoadSuppressed =
    settling ||
    loadedListKey !== feedThreadKey ||
    jumpToMessageId !== null ||
    anchoredEndSpace !== undefined;
  const dispatchHistoryAutoLoad = (
    type: "scroll" | "intent-up" | "sync" | "layout-settled",
    nativeEvent?: NativeScrollEvent,
  ) => {
    if (props.historyControls === undefined && historyAutoLoadRef.current.phase === "idle") {
      return;
    }
    const listState = listRef.current?.getState();
    if (!listState || listState.dataKey !== feedThreadKey) return;
    const scrollOffset = (nativeEvent?.contentOffset.y ?? listState.scroll) + contentTopInsetOffset;
    const viewportSize = Math.max(
      0,
      (nativeEvent?.layoutMeasurement.height ?? listState.scrollLength) - contentTopInsetOffset,
    );
    const contentSize = listState.contentLength;
    const viewport: ThreadHistoryAutoLoadViewport = {
      scrollOffset,
      viewportSize,
      contentSize,
      timestampMs: nowTimestampMs(),
      suppressed:
        historyAutoLoadSuppressed ||
        // The closing keyboard scrolls the feed too. Read as a scroll up, it loaded older messages
        // after a send, and the feed lost its place while both moved it.
        keyboardMovingRef.current ||
        reflowAnchorRef.current !== null ||
        reflowScrollPendingRef.current,
    };
    const gaps: ThreadHistoryAutoLoadGap[] = [];
    if (gapSeamsByRow.size > 0 && props.historyControls?.onLoadGap) {
      const headerSize = headerSizeRef.current;
      for (const [rowId, seams] of gapSeamsByRow) {
        const rowPosition = rowId === null ? undefined : listState.positionByKey(rowId);
        const offset =
          rowId === null
            ? contentSize
            : rowPosition !== undefined && Number.isFinite(rowPosition)
              ? headerSize + rowPosition
              : Number.NaN;
        for (const seamItemId of seams) {
          gaps.push({ seamItemId, offset });
        }
      }
    }
    const boundary: ThreadHistoryAutoLoadBoundary = {
      hasMoreHistory: props.historyControls?.hasMoreHistory ?? false,
      loading: props.historyControls?.loading ?? false,
      error: props.historyControls?.error ?? null,
      leadingItemId: props.feed[0]?.id ?? null,
      gaps,
    };
    const next = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
      type,
      viewport,
      boundary,
    });
    historyAutoLoadRef.current = next.state;
    if (next.effect?.type === "load" && props.historyControls) {
      if (next.effect.target.kind === "top") {
        props.historyControls.onLoadEarlier();
      } else {
        void props.historyControls.onLoadGap(next.effect.target.seamItemId);
      }
    }
  };
  const settleHistory = useStableCallback(() => {
    autoLoadSettleFrameRef.current = null;
    if (historyAutoLoadRef.current.phase === "settling") dispatchHistoryAutoLoad("layout-settled");
  });
  // LegendList can publish totalSize during render. Only schedule the frame
  // here; it reads the committed layout and history boundary.
  const scheduleHistoryAutoLoadSettle = () => {
    if (historyAutoLoadRef.current.phase !== "settling") return;
    if (autoLoadSettleFrameRef.current !== null) {
      cancelAnimationFrame(autoLoadSettleFrameRef.current);
    }
    autoLoadSettleFrameRef.current = requestAnimationFrame(settleHistory);
  };
  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { nativeEvent } = event;
    reportHeaderMaterialVisibility(
      nativeEvent.contentOffset.y + (usesNativeAutomaticInsets ? barInset : 0) > 6,
    );
    handleMetricsChange();
    readAloudFeedScrolled();
    const dragOrigin = keyboardDismissDragOriginRef.current;
    if (
      dragOrigin !== null &&
      dragOrigin - nativeEvent.contentOffset.y > KEYBOARD_DISMISS_DRAG_DISTANCE
    ) {
      keyboardDismissDragOriginRef.current = null;
      void KeyboardController.dismiss();
    }
    if (props.historyControls !== undefined || historyAutoLoadRef.current.phase !== "idle") {
      const normalizedOffset = nativeEvent.contentOffset.y + contentTopInsetOffset;
      dispatchHistoryAutoLoad(
        isDraggingRef.current && normalizedOffset < -1 ? "intent-up" : "scroll",
        nativeEvent,
      );
    }
  };
  const handleTotalSizeChange = () => {
    handleMetricsChange();
    scheduleHistoryAutoLoadSettle();
  };
  const handleHeaderSizeChange = (size: number) => {
    if (Number.isFinite(size)) {
      headerSizeRef.current = size;
    }
    handleMetricsChange();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the list's end state and size updates to report metrics and settle history auto-loads
  useLayoutEffect(() => {
    const state = listRef.current?.getState();
    if (!state) return;
    handleMetricsChange();
    const stops = [
      state.listen("isAtEnd", handleMetricsChange),
      state.listen("isFollowingEnd", handleMetricsChange),
      state.listen("totalSize", handleTotalSizeChange),
      state.listen("footerSize", handleMetricsChange),
      state.listen("headerSize", handleHeaderSizeChange),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [listRef, handleHeaderSizeChange, handleMetricsChange, handleTotalSizeChange]);
  const historyHasMore = props.historyControls?.hasMoreHistory ?? false;
  const historyError = props.historyControls?.error ?? null;
  const historyLeadingItemId = props.feed[0]?.id ?? null;
  const syncHistoryAutoLoad = useEffectEvent(
    (snapshot: {
      readonly threadKey: string;
      readonly hasMoreHistory: boolean;
      readonly loading: boolean;
      readonly error: string | null;
      readonly leadingItemId: string | null;
      readonly gapRowsKey: string;
      readonly suppressed: boolean;
    }) => {
      if (autoLoadThreadKeyRef.current !== snapshot.threadKey) {
        autoLoadThreadKeyRef.current = snapshot.threadKey;
        isDraggingRef.current = false;
        reflowScrollPendingRef.current = false;
        if (autoLoadSettleFrameRef.current !== null) {
          cancelAnimationFrame(autoLoadSettleFrameRef.current);
          autoLoadSettleFrameRef.current = null;
        }
        if (reflowSettleFrameRef.current !== null) {
          cancelAnimationFrame(reflowSettleFrameRef.current);
          reflowSettleFrameRef.current = null;
        }
        historyAutoLoadRef.current = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
          type: "reset",
        }).state;
      }
      dispatchHistoryAutoLoad("sync");
      if (historyAutoLoadRef.current.phase === "settling") {
        scheduleHistoryAutoLoadSettle();
      } else if (autoLoadSettleFrameRef.current !== null) {
        cancelAnimationFrame(autoLoadSettleFrameRef.current);
        autoLoadSettleFrameRef.current = null;
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the imperative scroll history auto-loader with thread switches, load completion, and layout settle
  useEffect(() => {
    syncHistoryAutoLoad({
      threadKey: feedThreadKey,
      hasMoreHistory: historyHasMore,
      loading: historyLoading,
      error: historyError,
      leadingItemId: historyLeadingItemId,
      gapRowsKey,
      suppressed: historyAutoLoadSuppressed,
    });
  }, [
    feedThreadKey,
    gapRowsKey,
    historyAutoLoadSuppressed,
    historyError,
    historyHasMore,
    historyLeadingItemId,
    historyLoading,
  ]);
  const [previousLatestRun, setPreviousLatestRun] = useState(props.latestRun);
  if (previousLatestRun !== props.latestRun) {
    setPreviousLatestRun(props.latestRun);
    const latest = props.latestRun;
    const previous = previousLatestRun;
    if (latest && previous) {
      setInteractionState((current) => {
        const next = runFoldsAfterLatestRunChange(current.runFolds, previous, latest);
        return next === current.runFolds ? current : { ...current, runFolds: next };
      });
    }
  }

  // Watch the live work before an agent makes its header collapsible. Otherwise
  // the first agent hides earlier steps and completion inserts them all again.
  // Preserve the reader's explicit collapse and leave history folded.
  const agentFold =
    EASES_ROWS &&
    activeRunId !== null &&
    basePresentedFeed.some(
      (entry) => entry.type === "run-fold" && entry.runId === activeRunId && !!entry.agents,
    );
  const [watched, setWatched] = useState({ id: activeRunId, agentFold });
  if (watched.id !== activeRunId || watched.agentFold !== agentFold) {
    setWatched({ id: activeRunId, agentFold });
    // The server folds a completed run before its last words have drained.
    // Keep the fold open on that commit, independently of visual completion.
    const keepOpen = agentFold ? activeRunId : watched.agentFold ? null : watched.id;
    if (keepOpen !== null && !expandedTurnIds.has(keepOpen)) {
      setInteractionState((current) => ({
        ...current,
        runFolds: expandRunFold(current.runFolds, keepOpen),
      }));
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears copy feedback, pending copy fetches, disclosure animation timers, and disclosure and reflow frames on unmount
  useEffect(
    () => () => {
      workRowCopyRef.current?.cancel();
      if (copyFeedbackTimeoutRef.current) clearTimeout(copyFeedbackTimeoutRef.current);
      if (disclosureMotionTimer.current !== null) clearTimeout(disclosureMotionTimer.current);
      if (disclosureSettleFrameRef.current !== null) {
        cancelAnimationFrame(disclosureSettleFrameRef.current);
      }
      if (disclosureSettleSecondFrameRef.current !== null) {
        cancelAnimationFrame(disclosureSettleSecondFrameRef.current);
      }
      if (reflowFrameRef.current !== null) cancelAnimationFrame(reflowFrameRef.current);
    },
    [],
  );

  const settleDisclosureAfterLayout = () => {
    if (disclosureSettleFrameRef.current !== null) {
      cancelAnimationFrame(disclosureSettleFrameRef.current);
    }
    if (disclosureSettleSecondFrameRef.current !== null) {
      cancelAnimationFrame(disclosureSettleSecondFrameRef.current);
    }
    disclosureSettleFrameRef.current = requestAnimationFrame(() => {
      disclosureSettleSecondFrameRef.current = requestAnimationFrame(() => {
        const motion = disclosureMotionRef.current;
        if (motion && !motion.playing) {
          const playing = { ...motion, playing: true };
          disclosureMotionRef.current = playing;
          setDisclosureLayout(playing);
          disclosureMotionTimer.current = setTimeout(
            () => {
              disclosureMotionRef.current = null;
              setDisclosureLayout(null);
              disclosureMotionTimer.current = null;
            },
            Math.max(
              motion.duration,
              motion.minimal ? 180 : DETAIL_DELAY_MS + MOBILE_MOTION.adjust,
            ) + 16,
          );
        }
        disclosureSettleFrameRef.current = null;
        disclosureSettleSecondFrameRef.current = null;
      });
    });
  };

  const working = props.activeWorkStartedAt !== null || props.runlessWorkActive === true;
  const captureDisclosurePosition = (
    anchorKey: string,
    mode: "hold" | "toggle" | "automatic" = "toggle",
    opening?: boolean,
    inline?: {
      key: string;
      opening: boolean;
      opener?: ViewInstance | null | undefined;
    },
  ) => {
    const list = listRef.current;
    if (nativeDisclosures && list && mode !== "automatic") {
      const state = list.getState();
      const index = state.indexByKey(anchorKey);
      // Fabric can flatten LegendList's positioning view. Its first child
      // is DisclosureRow's non-collapsible native view, keyed by item ID.
      const row = index === undefined ? undefined : state.elementAtIndex(index)?.firstElementChild;
      const tag = row && findNodeHandle(inline?.opener ?? row);
      if (tag != null) {
        // The same change can resize one cell or replace the following cells.
        // Let native follow the measured row through both commits. An explicit
        // list anchor would scroll back to its old offset after the reveal.
        void nativeDisclosures.disclose(
          tag,
          inline?.key ?? anchorKey,
          inline?.opening ?? opening ?? false,
          anchorTopInset,
        );
        list.cancelScroll();
        return;
      }
    }
    if (
      list &&
      mode !== "automatic" &&
      (mode === "hold" || !(working && list.getState().isFollowingEnd))
    ) {
      list.cancelScroll();
      list.anchorVisibleContent({ key: anchorKey });
    }
    // Inline Minimal bodies already change their measured height. Only insertions
    // or removals of entire cells need the position pass below.
    if (minimal && opening === undefined) return;
    if (EASES_ROWS && !minimal) {
      if (mode !== "automatic") setToggles((count) => count + 1);
      return;
    }
    if (list && (minimal || !working) && !reduceMotion) {
      const state = list.getState();
      const anchorIndex = state.indexByKey(anchorKey);
      if (anchorIndex !== undefined) {
        const anchor = state.positionAtIndex(anchorIndex);
        const anchorTop = state.elementAtIndex(anchorIndex)?.getBoundingClientRect().top;
        const positions = new Map<string, number>();
        for (let i = state.startBuffered; i <= state.endBuffered; i++) {
          const item = groupedFeed[i];
          if (!item) continue;
          const displayed =
            disclosureMotionRef.current &&
            state.elementAtIndex(i)?.firstElementChild?.getBoundingClientRect().top;
          positions.set(
            item.id,
            displayed != null && anchorTop !== undefined
              ? displayed - anchorTop
              : state.positionAtIndex(i) - anchor,
          );
        }
        const motion = {
          positions,
          anchorIndex,
          availableHeight: viewportHeight + state.scroll - anchor - state.sizeAtIndex(anchorIndex),
          anchorToEnd: (feedContentEnd(state) ?? anchor) - anchor,
          aboveEnd: state.isFollowingEnd ? 0 : Math.max(0, state.distanceFromEnd),
          list,
          playing: false,
          duration: minimal
            ? opening
              ? FOLD_OPEN_MS
              : FOLD_CLOSE_MS
            : THREAD_DISCLOSURE_TRANSITION_MS,
          minimal,
        };
        if (disclosureMotionTimer.current !== null) clearTimeout(disclosureMotionTimer.current);
        disclosureMotionRef.current = motion;
        setDisclosureLayout(motion);
        settleDisclosureAfterLayout();
      }
    }
  };

  // A cached row needs the current feed and motion preference when toggled.
  const preserveDisclosurePosition = useStableCallback(captureDisclosurePosition);

  const { expanded: expandedWorkRows, moves: disclosureMoves } = useTranscriptDisclosures(
    basePresentedFeed,
    props.awaitingAnswer ? null : unsettledTurnId,
    transcriptStyle,
    manualWorkRows,
    props.followingEnd && !jumpReady,
    EASES_ROWS ? !settling : landedListKey === feedThreadKey,
    (key) => {
      const state = listRef.current?.getState();
      // An active turn can insert rows during the two-frame disclosure measurement.
      // Those rows don't have starting positions and would overlap the moving ones.
      if (
        !EASES_ROWS &&
        unsettledTurnId === null &&
        state?.isFollowingEnd &&
        state.isAtEnd &&
        !disclosureMotionRef.current
      ) {
        captureDisclosurePosition(key, "automatic");
        return true;
      }
      return false;
    },
  );
  const listExtraData = {
    appearance: listAppearanceData,
    exiting,
    openingIndex,
    expandedWorkRows,
    pendingFoldMessageId,
    setupAnchorId: presentedFeed[setupAnchorIndex]?.id,
    setupFoldRowId,
    gapRowsKey,
    gapLoading: gapSeamsByRow.size > 0 && historyLoading,
  };

  const handleItemSizeChanged = (info: { readonly itemKey: string; readonly size: number }) => {
    checkJump.current?.();
    // A stream can resize rows every frame. Let an idle toggle finish if work starts mid-hold.
    if (!working && disclosureMotionRef.current && !disclosureMotionRef.current.playing) {
      settleDisclosureAfterLayout();
    }
    const reflowAnchor = reflowAnchorRef.current;
    if (reflowAnchor?.key !== info.itemKey) return;
    // Positions update after this callback; correct once the batch has settled.
    if (reflowFrameRef.current !== null) cancelAnimationFrame(reflowFrameRef.current);
    reflowFrameRef.current = requestAnimationFrame(() => {
      reflowFrameRef.current = null;
      const list = listRef.current;
      if (reflowAnchorRef.current !== reflowAnchor || !list) return;
      reflowAnchorRef.current = null;
      const state = list.getState();
      const position = state.positionByKey(reflowAnchor.key);
      const size = state.sizes.get(reflowAnchor.key);
      if (position === undefined || size === undefined) return;
      reflowScrollPendingRef.current = true;
      dispatchHistoryAutoLoad("sync");
      if (reflowSettleFrameRef.current !== null) {
        cancelAnimationFrame(reflowSettleFrameRef.current);
        reflowSettleFrameRef.current = null;
      }
      void Promise.resolve(
        list.scrollToOffset({
          offset:
            position + reflowAnchor.rowTopOffset + reflowAnchor.ratio * (size - reflowAnchor.size),
          animated: false,
        }),
      ).finally(() => {
        if (!reflowScrollPendingRef.current) return;
        reflowSettleFrameRef.current = requestAnimationFrame(() => {
          reflowSettleFrameRef.current = null;
          if (!reflowScrollPendingRef.current) return;
          reflowScrollPendingRef.current = false;
          if (historyAutoLoadRef.current.phase === "idle") {
            dispatchHistoryAutoLoad("sync");
          }
        });
      });
    });
  };

  const commitCopyWorkRow = (rowId: string, value: string) => {
    copyTextWithHaptic(value, {
      target: "thread-work-row",
      feedback: "selection",
    });
    setInteractionState((current) => ({ ...current, copiedRowId: rowId }));
    if (copyFeedbackTimeoutRef.current) {
      clearTimeout(copyFeedbackTimeoutRef.current);
    }
    copyFeedbackTimeoutRef.current = setTimeout(() => {
      setInteractionState((current) =>
        current.copiedRowId === rowId ? { ...current, copiedRowId: null } : current,
      );
      copyFeedbackTimeoutRef.current = null;
    }, 1200);
  };

  const onCopyWorkRow = (request: WorkRowCopyRequest) => {
    let coordinator = workRowCopyRef.current;
    if (coordinator === null) {
      coordinator = createWorkRowCopyCoordinator({ onCopyStart: notifyClipboardWriteStart });
      workRowCopyRef.current = coordinator;
    }
    void coordinator.copy({
      ...request,
      resolve: m,
      onCopy: commitCopyWorkRow,
    });
  };

  // Remember the physical tap before a disclosure can move a different
  // button under it. A captured pair never reaches that new child.
  type FoldPoint = { x: number; y: number; at: number };
  const pressed = useRef<FoldPoint | null>(null);
  const lastFold = useRef<(FoldPoint & { reverse: () => void }) | null>(null);
  const cancelFoldPress = () => {
    lastFold.current = null;
    pressed.current = null;
  };
  const rememberFold = (reverse: () => void) => {
    if (pressed.current) lastFold.current = { ...pressed.current, reverse };
    pressed.current = null;
  };
  const foldPress =
    <Args extends unknown[]>(toggle: (...args: Args) => void) =>
    (...args: Args) => {
      rememberFold(() => toggle(...args));
      toggle(...args);
    };
  const captureFoldReversal = (event: GestureResponderEvent) => {
    const { pageX: x, pageY: y, timestamp: at } = event.nativeEvent;
    const tap = lastFold.current;
    if (
      tap &&
      at >= tap.at &&
      at - tap.at <= SECOND_TAP_MS &&
      Math.abs(tap.x - x) <= 22 &&
      Math.abs(tap.y - y) <= 22
    ) {
      return true;
    }
    lastFold.current = null;
    pressed.current = { x, y, at };
    return false;
  };
  const reverseFold = () => {
    const tap = lastFold.current;
    cancelFoldPress();
    tap?.reverse();
  };

  const onToggleWorkGroup = foldPress(
    useStableCallback((groupId: string, anchorKey: string) => {
      preserveDisclosurePosition(
        anchorKey,
        "hold",
        minimal && groupId.startsWith("agents:") ? undefined : !expandedWorkGroups[groupId],
        { key: groupId, opening: !expandedWorkGroups[groupId] },
      );
      setInteractionState((current) => ({
        ...current,
        expandedWorkGroups: {
          ...current.expandedWorkGroups,
          [groupId]: !(current.expandedWorkGroups[groupId] ?? false),
        },
      }));
    }),
  );
  // Lone rows share their group's disclosure state so opened details survive a second call joining.
  const toggleWorkRow = (rowId: string, groupId?: string, defaultOpen = false) => {
    setInteractionState((current) => {
      const expanded = !(current.expandedWorkRows[rowId] ?? expandedWorkRows[rowId] ?? defaultOpen);
      return {
        ...current,
        expandedWorkRows: { ...current.expandedWorkRows, [rowId]: expanded },
        ...(groupId === undefined
          ? {}
          : { expandedWorkGroups: { ...current.expandedWorkGroups, [groupId]: expanded } }),
      };
    });
  };

  const onToggleWorkRow = foldPress(
    useStableCallback(
      (
        rowId: string,
        anchorKey: string,
        defaultOpen: boolean = false,
        opener?: ViewInstance | null,
      ) => {
        preserveDisclosurePosition(anchorKey, minimal ? "hold" : "toggle", undefined, {
          key: rowId,
          opener,
          opening: !(expandedWorkRows[rowId] ?? defaultOpen),
        });
        toggleWorkRow(rowId, undefined, defaultOpen);
      },
    ),
  );

  const onToggleToolRow = foldPress(
    useStableCallback((rowId: string, anchorKey: string, groupId?: string) => {
      preserveDisclosurePosition(anchorKey, "hold", undefined, {
        key: rowId,
        opening: !expandedWorkRows[rowId],
      });
      toggleWorkRow(rowId, groupId);
    }),
  );

  const onToggleUserMessage = useStableCallback((rowId: string, anchorKey: string) => {
    const list = listRef.current;
    if (!EASES_ROWS && expandedWorkRows[rowId] && list) {
      const anchor = list.anchorVisibleContent({ key: anchorKey, hold: false });
      const nextKey = groupedFeed[groupedFeed.findIndex((item) => item.id === anchorKey) + 1]?.id;
      if (anchor && anchor.offset > 0 && nextKey) {
        preserveDisclosurePosition(nextKey, "hold");
        toggleWorkRow(rowId);
        return;
      }
    }
    onToggleWorkRow(rowId, anchorKey);
  });

  const toggleTurn = useStableCallback((runId: RunId) => {
    preserveDisclosurePosition(
      `run-fold:${runId}`,
      minimal ? "hold" : "toggle",
      !expandedTurnIds.has(runId),
    );
    setInteractionState((current) => ({
      ...current,
      runFolds: toggleRunFold(current.runFolds, runId),
    }));
  });
  // Reanimated must receive the exit on the mounted cells before LegendList removes them.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Arm one committed frame on collapse, then let native RowEase carry the space.
  useEffect(() => {
    if (!foldMotion) return;
    if (foldMotion.action === "open") {
      const timer = setTimeout(() => setFoldMotion(null), MOBILE_MOTION.enter);
      return () => clearTimeout(timer);
    }
    const frame = requestAnimationFrame(() => {
      toggleTurn(foldMotion.runId);
      setFoldMotion(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [foldMotion, toggleTurn]);
  const onToggleTurnFold = foldPress(
    useStableCallback((runId: RunId) => {
      const closing = expandedTurnIds.has(runId);
      if (!EASES_ROWS || reduceMotion || (minimal && !closing)) return toggleTurn(runId);
      if (minimal && foldMotion?.runId === runId && foldMotion.action === "close") {
        setFoldMotion(null);
        return;
      }
      setFoldMotion({ runId, action: closing ? "close" : "open" });
      if (!closing) toggleTurn(runId);
    }),
  );

  const onPressPreview = useStableCallback((source: FilePreviewSource) => {
    markdownLinkRequest.current?.abort();
    openPreview(markdownLinkScope, { file: source });
  });

  // Without this, every row above the viewport is assumed to be
  // estimatedItemSize tall, and scrolling up through unmeasured content
  // corrects each row's height as it mounts — the feed visibly jumps.
  const getFixedItemSize = (entry: ThreadFeedRow) => {
    if (gapSeamsByRow.has(entry.id)) return undefined;
    if (entry.type === "guest-pending") return undefined;
    if (entry.type === "pending-fold") {
      return entry.reserve || entry.label ? foldRowHeight + waitHeight : foldRowHeight;
    }
    // These replace each other under a prompt. A guess at one of them would move the page.
    if (entry.type === "thinking") return waitHeight;
    if (entry.type === "run-fold" && entry.workingSince && !entry.agentsOnly) return foldRowHeight;
    if (workRowSizing.fixedRowHeight === undefined) {
      return undefined;
    }
    switch (entry.type) {
      case "run-fold":
        if (
          entry.runId === unsettledTurnId ||
          entry.agents ||
          entry.agentsOnly ||
          entry.deferredWorkItemIds?.length
        )
          return undefined;
        return resolveThreadFeedFixedItemSize(entry.type, minimal);
      case "work-toggle":
        return entry.thought || entry.streamingThoughtItemId
          ? undefined
          : resolveThreadFeedFixedItemSize(entry.type, minimal);
      case "activity-group":
        if (entry.activities[0]?.projectedItem.item.type === "subagent") {
          return undefined;
        }
        if (isContextCompactionActivityGroup(entry) || isContextHandoffActivityGroup(entry)) {
          return undefined;
        }
        if (
          entry.activities[0]?.groupedToolDetail &&
          entry.activities.every((activity) => activity.workEntry.itemType === "reasoning")
        ) {
          return undefined;
        }
        if (minimal) {
          const step = entry.activities[0];
          if (
            !step ||
            step.prominent ||
            expandedWorkRows[step.id] !== undefined ||
            step.workEntry.questionAnswer ||
            step.workEntry.itemType === "error" ||
            step.workEntry.itemType === "notification" ||
            step.workEntry.itemType === "dynamic_tool"
          )
            return undefined;
          return workRowSizing.fixedRowHeight;
        }
        return entry.activities.some(
          (activity) => activity.prominent || expandedWorkRows[activity.id],
        )
          ? undefined
          : collapsedWorkLogHeight(entry.activities, entry.continuesWorkLog);
      default:
        return undefined;
    }
  };
  // Row geometry inputs mostly arrive as props with no handler here. LegendList
  // reads getFixedItemSize only when it renders, so its size cache is cleared
  // after the commit that hands it rows at the new geometry; clearing earlier
  // re-caches old sizes.
  const { fontFamily, monoFontFamily } = markdownStyles.assistant.nativeTextStyle;
  const textSizeKey = `${workRowSizing.textSizeKey}:${fontFamily}:${monoFontFamily}:${mathRenderingEnabled}:${transcriptStyle}`;
  // Density changes invalidate the physical scroll offset before the next
  // layout. Read the old list while its scroll and row sizes still agree.
  const density = useRef(Dimensions.get("window").scale);
  const [displayAnchor, setDisplayAnchor] = useState<ThreadFeedReflowAnchor | null>(null);
  const changeDisplay = useEffectEvent(({ window }: { window: { scale: number } }) => {
    if (window.scale === density.current) return;
    density.current = window.scale;
    const state = listRef.current?.getState();
    if (!state || state.isAtEnd || state.isFollowingEnd || jumpToMessageId) return;
    const line = (anchorTopInset + state.scrollLength - bottomContentInset) / 2;
    const anchor = resolveThreadFeedReflowAnchor(
      groupedFeed,
      state,
      state.scroll - headerSizeRef.current + line,
    );
    if (anchor) setDisplayAnchor(anchor);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the system density before Android changes the viewport
  useLayoutEffect(() => {
    if (!EASES_ROWS) return;
    const subscription = Dimensions.addEventListener("change", changeDisplay);
    return () => subscription.remove();
  }, []);
  const previousRowGeometry = useRef({ textSizeKey, contentWidth, gapRowsKey, viewportScale });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears LegendList size caches after the commit that brings new row geometry
  useLayoutEffect(() => {
    const previous = previousRowGeometry.current;
    if (
      previous.textSizeKey === textSizeKey &&
      previous.contentWidth === contentWidth &&
      previous.gapRowsKey === gapRowsKey &&
      previous.viewportScale === viewportScale
    )
      return;
    previousRowGeometry.current = { textSizeKey, contentWidth, gapRowsKey, viewportScale };
    const list = listRef.current;
    // Rows re-wrap, so MVCP's hold on the first visible row's top would let a long message above
    // the reading line move the passage being read. Take the row under the line while the list
    // still has the old sizes, and put the same part of it back on the line once it re-measures.
    reflowAnchorRef.current = null;
    let reflowAnchor: ThreadFeedReflowAnchor | undefined;
    if (list && displayAnchor) {
      list.clearCaches({ mode: "sizes" });
      const index = list.getState().indexByKey(displayAnchor.key);
      const height = viewportHeight - bottomContentInset;
      if (index !== undefined) {
        const placed = () =>
          setDisplayAnchor((current) => (current === displayAnchor ? null : current));
        void list
          .scrollToIndex({
            index,
            viewPosition: displayAnchor.ratio,
            viewOffset: (anchorTopInset + height) / 2 - height * displayAnchor.ratio,
            animated: false,
          })
          .finally(placed);
        // Native shows bars until then, so a scroll that never reports must not keep them.
        setTimeout(placed, 1_500);
      } else setDisplayAnchor(null);
      return;
    }
    if (list && (previous.textSizeKey !== textSizeKey || previous.contentWidth !== contentWidth)) {
      const state = list.getState();
      const first =
        state.isFollowingEnd || state.isAtEnd || state.isAtStart
          ? undefined
          : list.anchorVisibleContent({ hold: false });
      const firstPosition = first && state.positionByKey(first.key);
      if (first && firstPosition !== undefined) {
        const readingLine = anchorTopInset + (state.scrollLength - anchorTopInset) / 2;
        reflowAnchor = resolveThreadFeedReflowAnchor(
          groupedFeed,
          state,
          firstPosition + first.offset + readingLine,
        );
      }
    }
    list?.clearCaches({ mode: "sizes" });
    if (list && reflowAnchor) {
      list.anchorVisibleContent({ key: reflowAnchor.key });
      const state = list.getState();
      const position = state.positionByKey(reflowAnchor.key);
      if (position !== undefined) {
        const anchor = { ...reflowAnchor, rowTopOffset: state.scroll - position };
        reflowAnchorRef.current = anchor;
        // A row whose height did not change never reports; don't let a later change use this anchor.
        setTimeout(() => {
          if (reflowAnchorRef.current === anchor) reflowAnchorRef.current = null;
        }, REFLOW_ANCHOR_TTL_MS);
      }
    }
  }, [
    textSizeKey,
    contentWidth,
    gapRowsKey,
    listRef,
    previousRowGeometry,
    viewportScale,
    viewportHeight,
    bottomContentInset,
    displayAnchor,
    anchorTopInset,
    groupedFeed,
    reflowAnchorRef,
  ]);

  const replacesViewport =
    disclosureLayout?.minimal === true &&
    disclosureLayout.duration === FOLD_OPEN_MS &&
    foldFillsViewport(
      groupedFeed,
      disclosureLayout.anchorIndex,
      disclosureLayout.positions,
      disclosureLayout.availableHeight,
      workRowSizing.estimatedRowHeight,
    );
  // During a snapshot swap LegendList can still render a cell from the previous
  // window. Its index belongs to info.data, even if the new feed is shorter.
  const renderItem = (info: LegendListRenderItemProps<GroupedThreadFeedRow>) => (
    <DisclosureRow
      key={info.item.id}
      row={info.item}
      openingTarget={
        info.index === openingIndex &&
        !!jumpToMessageId &&
        threadFeedEntryMatchesSource(info.item, jumpToMessageId)
      }
      sends={props.sends}
      arrivals={arrivals}
      workRowSizing={workRowSizing}
      iconSubtleColor={iconSubtleColor}
      rows={info.data}
      foldMotion={
        foldMotion &&
        info.item.type !== "guest-pending" &&
        info.item.type !== "pending-fold" &&
        (info.item.type === "message" ? info.item.message.runId : info.item.runId) ===
          foldMotion.runId
          ? foldMotion.action
          : undefined
      }
      reduced={reduceMotion}
      kind={
        info.item.type === "message"
          ? info.item.message.role === "assistant"
            ? "reply"
            : "other"
          : info.item.type === "thinking"
            ? "thinking"
            : info.item.type === "pending-fold"
              ? "other"
              : "step"
      }
      index={info.index}
      layout={disclosureLayout}
      replacesViewport={replacesViewport}
      exitOpacity={
        exiting &&
        (info.item.id === exiting.id ||
          (info.item.type === "thinking" && info.data[info.index - 1]?.id === exiting.id))
          ? exiting.opacity
          : undefined
      }
      // Messages waiting to send are this device's own, so they stay clear.
      dimmed={
        dimCachedRows &&
        info.item.type !== "guest-pending" &&
        info.item.type !== "pending-fold" &&
        info.item.pendingMessage === undefined
      }
    >
      <MessageImageGalleryScope
        entry={info.item}
        environmentId={props.environmentId}
        threadId={props.threadId}
        workspaceRoot={props.workspaceRoot}
      >
        <ThreadMediaVisibility rowId={info.item.id} setRetainedRowId={setRetainedMediaRowId}>
          {gapControls(info.item.id)}
          {info.item.type === "message" &&
          info.item.message.projectedItem?.item.type === "user_message" &&
          info.item.message.projectedItem.item.freshContext ? (
            <ThreadContextDivider
              label={gt`New session`}
              icon="arrow.clockwise"
              iconColor={iconSubtleColor}
            />
          ) : null}
          {renderFeedEntry(info, {
            sends: props.sends,
            waitingRunId: props.awaitingAnswer ? latestId : null,
            afterLanding:
              info.item.type === "thinking" && props.sends.entrance(info.data, info.index) !== null,
            afterReply: isReply(info.data[info.index - 1]),
            plans,
            arrivals,
            reveals:
              EASES_ROWS && !reduceMotion && props.sends.entrance(info.data, info.index) === null
                ? reveals
                : null,
            m,
            detailRef: props.detailRef,
            formatMessageTime,
            environmentId: props.environmentId,
            dispatchingMessageId: props.dispatchingMessageId,
            pendingFoldMessageId,
            setupFoldRowId,
            worktreeSetup: props.worktreeSetup,
            setupDetailsOpen,
            onOpenSetupDetails: openSetupDetails,
            onEditPendingMessage: props.onEditPendingMessage,
            onOpenAgents: props.onOpenAgents,
            onUseArtifactTemplate: props.onUseArtifactTemplate,
            canCiteInThread: props.canCiteInThread === true,
            onCiteAssistantText: props.onCiteAssistantText,
            threadId: props.threadId,
            copiedRowId,
            expandedWorkRows,
            workRowSizing,
            workGroupScrollPositions,
            unsettledTurnId,
            runlessWorkActive,
            compactionLabelsByEntryId,
            locale,
            onCancelPendingWorkRowCopy: cancelPendingWorkRowCopy,
            onCopyWorkRow,
            onToggleWorkGroup,
            onToggleWorkRow,
            onToggleToolRow,
            onToggleUserMessage,
            onToggleTurnFold,
            onPressPreview,
            onPlaybackStart: onInlinePlaybackStart,
            markdownLinkHandlers,
            renderMarkdownImage,
            renderViewedImage,
            resolveOpenedMedia,
            renderReasoning,
            iconSubtleColor,
            replyActionSize,
            screenColor,
            userBubbleColor,
            markdownStyles,
            reviewCommentColors,
            reviewCommentBubbleWidth,
            themeAppearance,
            duoColumns,
            userBubbleMaxWidth,
            markdownContentWidth,
            contentWidth,
            threadTitle: props.threadTitle,
            skills: props.skills,
            workspaceRoot: props.workspaceRoot,
            workflowOpening,
          })}
          {props.worktreeSetup && info.index === setupAnchorIndex ? (
            <WorktreeSetupCard
              key={props.threadId}
              {...props.worktreeSetup}
              chipCarried={setupFoldRowId !== null}
              detailsOpen={setupDetailsOpen}
              onOpenDetails={openSetupDetails}
            />
          ) : props.preparingWorktree && info.index === setupAnchorIndex ? (
            <WorktreePreparingHeader />
          ) : null}
        </ThreadMediaVisibility>
      </MessageImageGalleryScope>
    </DisclosureRow>
  );

  if (props.contentPresentation.kind === "unavailable" && props.queuedMessages.length === 0) {
    return (
      <View style={{ flex: 1, marginLeft: contentLeftInset, marginRight: contentRightInset }}>
        <ThreadFeedPlaceholder
          title={props.contentPresentation.title}
          detail={props.contentPresentation.detail}
          topInset={topContentInset}
          bottomInset={bottomContentInset}
          horizontalPadding={horizontalPadding}
        />
      </View>
    );
  }

  const loading =
    props.contentPresentation.kind === "loading" &&
    !props.worktreeSetup &&
    !props.preparingWorktree &&
    !props.draft &&
    (EASES_ROWS
      ? !presentedFeed.some((row) => row.type === "message")
      : presentedFeed.length === 0);
  const placeholder = (
    <Animated.View
      nativeID={EASES_ROWS ? "thread-opening-bars" : undefined}
      entering={
        EASES_ROWS ? undefined : reduceMotion ? FEED_PLACEHOLDER_REDUCED : FEED_PLACEHOLDER_IN
      }
      pointerEvents="none"
      aria-hidden
      className="absolute inset-0 justify-end gap-3 overflow-hidden bg-screen"
      style={{
        paddingTop: topContentInset,
        paddingBottom: bottomContentInset + 20,
        paddingLeft: contentHorizontalPadding + contentLeftInset,
        paddingRight: contentHorizontalPadding + contentRightInset,
      }}
    >
      <OpeningBars />
    </Animated.View>
  );
  // An empty initial scroll would leave the first populated commit without cells.
  if (
    EASES_ROWS &&
    (loading ||
      props.waitingForPanel ||
      (sourceId && !sourceLoaded && landedListKey !== feedThreadKey))
  ) {
    return <View className="flex-1">{placeholder}</View>;
  }
  return (
    <PresentationSource identifier={fileShareSourceIdentifier} style={{ flex: 1 }}>
      <View
        ref={viewportRef}
        className="flex-1"
        onLayout={handleViewportLayout}
        {...(EASES_ROWS
          ? {
              onStartShouldSetResponderCapture: captureFoldReversal,
              onResponderRelease: reverseFold,
              onResponderTerminate: cancelFoldPress,
            }
          : {})}
      >
        {/* In a split, rows only re-wrap in the render that hands the list its new width. A native
            column resize would re-wrap them first, and the list would place the taller or shorter
            rows at their old offsets until their measurements came back. */}
        <Animated.View
          className="flex-1"
          pointerEvents={covered ? "none" : "auto"}
          aria-hidden={covered}
          style={[
            splitLayout && viewportWidth > 0 ? { width: viewportWidth } : undefined,
            covered ? FEED_HIDDEN : undefined,
          ]}
        >
          {perfProbe && !covered && props.feed.length > 0 ? (
            <PerfContentMark key={feedThreadKey} probe={perfProbe} thread={feedThreadKey} />
          ) : null}
          <ListEase
            cue={
              placingInitialPage || reduceMotion || !appActive || !focused
                ? null
                : `${props.overlayCard ?? "none"}:${disclosureMoves}:${toggles}`
            }
            reservingReply={runShown || pendingFoldMessageId !== null}
            pinned={anchoredEndSpace !== undefined}
            openingInset={
              (placingInitialPage && !jumpToMessageId) || openingIndex !== null
                ? bottomContentInset
                : -1
            }
            openingOffset={jumpPlacement.viewOffset ?? -1}
            replacements={page.count}
            jumping={!!sourceId && openingIndex === null && jumpIndex !== null && jumpIndex >= 0}
            feedEdge={props.feedEdge}
            launchSend={props.launchSend}
            leaveForEnd={props.leaveForEnd}
            topInset={anchorTopInset}
            barColor={presentedFeed.length ? theme["--color-foreground"] : null}
            pageColor={theme["--color-screen"]}
            placedScale={displayAnchor ? 0 : viewportScale}
            // A measured height change can make JS report "away" before native
            // draws the new end. Only a jump or a native gesture leaves it.
            following={!jumpToMessageId && !displayAnchor}
          >
            {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- ThreadFeedScrollView is passed through the iOS-only spread below; the prop rejects undefined. */}
            <KeyboardAwareLegendList
              ref={attachList}
              dataKey={feedThreadKey}
              style={{ flex: 1 }}
              // RN 0.81+ drops inset-area touches (facebook/react-native#54123), making blank post-send space unscrollable.
              applyWorkaroundForContentInsetHitTestBug
              {...(Platform.OS === "ios" ? { ScrollViewComponent: ThreadFeedScrollView } : {})}
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustsScrollIndicatorInsets={usesNativeAutomaticInsets}
              scrollIndicatorInsets={{ top: anchorTopInset, bottom: 0 }}
              {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
              contentInsetEndAdjustment={props.contentInsetEndAdjustment}
              keyboardOffset={props.keyboardOffset}
              {...(usesNativeAutomaticInsets ? { contentInset: { top: anchorTopInset } } : {})}
              freeze={props.freeze}
              // On iOS a send with the keyboard open scrolls to the end once the keyboard has closed;
              // following the new row while it closes jumps the feed against the keyboard.
              maintainScrollAtEnd={
                // Native follows the measured end on Android. A queued JS scroll can
                // otherwise reclaim the list after the user takes over a flight.
                jumpReady || holdsSentRow || (EASES_ROWS && !settling)
                  ? false
                  : animateFollow
                    ? STREAM_END_FOLLOW
                    : THREAD_FEED_MAINTAIN_SCROLL_AT_END
              }
              maintainScrollAtEndThreshold={threadFeedEndThreshold(viewportHeight)}
              maintainVisibleContentPosition
              data={groupedFeed}
              extraData={listExtraData}
              renderItem={renderItem}
              viewabilityConfig={THREAD_MEDIA_VIEWABILITY_CONFIG}
              keyExtractor={(entry) => entry.id}
              getItemType={(entry) => {
                // Same container as the live fold that replaces it.
                if (entry.type === "pending-fold") return "run-fold";
                if (entry.type !== "message") return entry.type;
                if (isCompactionCommandFeedEntry(entry)) return "message:compaction";
                if (entry.message.role === "assistant") return "message:assistant";
                const { attribution } = resolveUserMessagePresentation(entry.message);
                return attribution === "automation" || attribution === "agent"
                  ? `message:${attribution}`
                  : `message:${entry.message.role}`;
              }}
              getFixedItemSize={getFixedItemSize}
              decelerationRate="normal"
              // Android already mounts the tail during placement. Leave offscreen
              // Markdown until the first window is ready, even on a cached open.
              drawDistance={
                settling && (startedEmpty || (EASES_ROWS && !jumpToMessageId)) ? 144 : 500
              }
              {...(pinTail || openingIndex !== null || retainedMediaRowId || presentSends.flying
                ? {
                    alwaysRender: {
                      keys: [
                        ...(retainedMediaRowId ? [retainedMediaRowId] : []),
                        ...(presentSends.flying ? presentSends.retained : []),
                      ],
                      indices: openingWindow,
                      bottom: presentSends.flying ? 2 : tailRows,
                    },
                  }
                : {})}
              keyboardShouldPersistTaps="always"
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
              // Android scrolls a tapped selectable message into view when it takes focus, which reads
              // as a user scroll and drops end following before the keyboard closes.
              scrollsChildToFocus={false}
              fadingEdgeLength={EASES_ROWS ? 0 : SCROLL_EDGE_FADE}
              keyboardLiftBehavior={holdsSentRow ? "persistent" : "whenAtEnd"}
              showImmediately={EASES_ROWS && !opensOnSentMessage}
              scrollToOverflowEnabled
              estimatedItemSize={144}
              // The anchor's own space fills a short feed. Both at once disagree while a row measures.
              alignItemsAtEnd={!anchoredEndSpace}
              // Don't let a later measurement restart the initial end scroll.
              initialScrollAtEnd={!EASES_ROWS || (placingInitialPage && openingIndex === null)}
              {...(openingIndex !== null
                ? { initialScrollIndex: { index: openingIndex, ...jumpPlacement } }
                : {})}
              onReady={() => {
                setLoadedListKey(feedThreadKey);
                reportMetrics(true);
                clearTimeout(landingFallback.current);
                stopLanding.current?.();
                const land = () => setLandedListKey(feedThreadKey);
                if (EASES_ROWS && !jumpToMessageId) land();
                if (opensOnSentMessage || (EASES_ROWS && !finding)) return;
                if (jumpToMessageId) {
                  // Never leave the feed hidden if the jump cannot reach its row. Android
                  // shows bars meanwhile, which beat a page that is about to change.
                  landingFallback.current = setTimeout(land, EASES_ROWS ? 3_000 : 1_000);
                  return;
                }
                stopLanding.current = landAtThreadFeedEnd({
                  list: () => listRef.current,
                  isDragging: () => isDraggingRef.current,
                  clearsCard,
                  onLanded: land,
                });
              }}
              onContentSizeChange={() => {
                // Retarget after native layout, not during speculative row measurement.
                const list = listRef.current;
                if (EASES_ROWS || !list || jumpToMessageId || holdsSentRow || settling) return;
                if (shouldCatchUpThreadFeed(list.getState(), isDraggingRef.current)) {
                  void list.scrollToEnd({ animated: false });
                }
              }}
              onLayout={handleMetricsChange}
              onMetricsChange={({ headerSize }) => {
                if (Number.isFinite(headerSize)) {
                  headerSizeRef.current = headerSize;
                }
              }}
              onItemSizeChanged={handleItemSizeChanged}
              onScroll={handleScroll}
              onScrollBeginDrag={(event) => {
                cancelFoldPress();
                if (displayAnchor) setDisplayAnchor(null);
                isDraggingRef.current = true;
                keyboardDismissDragOriginRef.current =
                  Platform.OS === "ios" && KeyboardController.isVisible()
                    ? event.nativeEvent.contentOffset.y
                    : null;
                reflowAnchorRef.current = null;
                markReadAloudUserScroll();
                reflowScrollPendingRef.current = false;
                if (reflowSettleFrameRef.current !== null) {
                  cancelAnimationFrame(reflowSettleFrameRef.current);
                  reflowSettleFrameRef.current = null;
                }
              }}
              onScrollEndDrag={() => {
                isDraggingRef.current = false;
                keyboardDismissDragOriginRef.current = null;
              }}
              scrollEventThrottle={16}
              ListHeaderComponent={
                <>
                  {usesNativeAutomaticInsets ? null : <View style={{ height: topContentInset }} />}
                  {setupAnchorIndex < 0 && props.worktreeSetup ? (
                    <WorktreeSetupCard
                      key={props.threadId}
                      {...props.worktreeSetup}
                      chipCarried={setupFoldRowId !== null}
                      detailsOpen={setupDetailsOpen}
                      onOpenDetails={openSetupDetails}
                    />
                  ) : setupAnchorIndex < 0 && props.preparingWorktree ? (
                    <WorktreePreparingHeader />
                  ) : null}
                  {props.historyControls ? (
                    <ThreadFeedLoadEarlierControl {...props.historyControls} />
                  ) : null}
                </>
              }
              ListFooterComponent={
                runShown ||
                props.pendingHandoff ||
                props.mergeBackPending ||
                props.statusLines?.length ||
                gapSeamsByRow.has(null) ||
                props.footer ? (
                  <>
                    {gapControls(null)}
                    {props.pendingHandoff ? (
                      <ThreadHandoffDivider
                        environmentId={props.environmentId}
                        endpoints={props.pendingHandoff}
                        iconColor={iconSubtleColor}
                        surfaceColor={screenColor}
                        label={gt`Context handoff pending`}
                      />
                    ) : null}
                    {props.mergeBackPending ? (
                      <ThreadContextDivider
                        icon={PullRequestGlyph.merged}
                        iconColor={iconSubtleColor}
                        label={gt`Context merged back. Your next message will include it.`}
                      />
                    ) : null}
                    {props.statusLines?.map((line) => (
                      <ThreadStatusLine key={line.key} line={line} iconColor={iconSubtleColor} />
                    ))}
                    {props.footer}
                    {/* Trade this reading space for the action row and its margins at completion. A
                        card over the composer needs the room itself. */}
                    {runShown && !props.awaitingAnswer ? (
                      <View style={{ height: answerSpace }} />
                    ) : null}
                  </>
                ) : null
              }
              contentContainerStyle={{
                // The anchor's own space already fills a short feed.
                ...(props.fitShortFeedToViewport && !anchoredEndSpace ? { minHeight: "100%" } : {}),
                paddingTop: FEED_PADDING_TOP,
                paddingLeft: contentHorizontalPadding + contentLeftInset,
                paddingRight: contentHorizontalPadding + contentRightInset,
              }}
            />
            {EASES_ROWS && settling && !finding ? placeholder : null}
          </ListEase>
          {/* Keep the fade stationary so Android can reuse it on every scroll frame. */}
          {EASES_ROWS ? (
            <EdgeFade
              edge="top"
              color={screenColor}
              className="absolute inset-x-0 top-0"
              style={{ height: SCROLL_EDGE_FADE.start }}
            />
          ) : null}
        </Animated.View>
        {covered || finding || loading ? placeholder : null}
        {!covered &&
        !props.draft &&
        presentedFeed.length === 0 &&
        !props.worktreeSetup &&
        !props.preparingWorktree &&
        props.contentPresentation.kind === "ready" ? (
          <View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { left: contentLeftInset, right: contentRightInset }]}
          >
            <ThreadFeedPlaceholder
              {...(props.awaitingAnswer
                ? {
                    title: (
                      <EmptyRunLabel
                        environmentId={props.environmentId}
                        startedAt={props.activeWorkStartedAt ?? props.latestRun?.startedAt ?? null}
                      />
                    ),
                  }
                : working
                  ? { title: gt`Working…` }
                  : {
                      title: gt`No conversation yet`,
                      detail: gt`Ask the agent to inspect the repo, run a command, or continue the active thread.`,
                    })}
              topInset={topContentInset}
              bottomInset={bottomContentInset}
              horizontalPadding={horizontalPadding}
            />
          </View>
        ) : null}
        <VideoPreviewModal
          source={expandedVideo}
          onRequestClose={closeVideoPreview}
          onAttachFile={props.onAttachPreviewFile}
        />
        {setupDetailsOpen && props.worktreeSetup ? (
          <WorktreeSetupDetails
            {...props.worktreeSetup}
            onClose={() => setSetupDetailsThreadId(null)}
          />
        ) : null}
        <FilePreviewModal
          source={expandedFile}
          onRequestClose={closeFilePreview}
          onAttachFile={props.onAttachPreviewFile}
        />
        {toast && !toastExpired ? (
          <View
            pointerEvents="none"
            className="absolute z-[100]"
            style={{
              top: barInset + 8,
              left: contentLeftInset + 12,
              right: contentRightInset + 12,
            }}
          >
            <Toast message={toast.message} singleLine />
          </View>
        ) : null}
      </View>
    </PresentationSource>
  );
});

function ThreadFeedGapControl(props: { loading?: boolean; onLoad: () => Promise<unknown> }) {
  const gt = useGT();
  const loading = props.loading === true;
  return (
    <View className="mb-3 items-center px-2">
      <Button
        label={loading ? gt`Loading skipped activity…` : gt`Load skipped activity`}
        tone="secondary"
        accessibilityLabel={gt`Load skipped activity`}
        disabled={loading}
        onPress={() => {
          void props.onLoad();
        }}
        icon="ellipsis"
        loading={loading}
      />
    </View>
  );
}

function ThreadFeedLoadEarlierControl(props: ThreadFeedHistoryControls) {
  const gt = useGT();
  const theme = useUniwindTheme();
  const mutedColor = theme["--color-icon-subtle"];
  if (!props.hasMoreHistory && props.error === null) {
    return null;
  }
  return (
    <View className="mb-3 items-center gap-1.5 px-2">
      {props.hasMoreHistory ? (
        <View className="self-center">
          <Button
            label={props.loading ? gt`Loading earlier activity…` : gt`Load earlier activity`}
            tone="secondary"
            accessibilityLabel={gt`Load earlier activity`}
            disabled={props.loading}
            onPress={props.onLoadEarlier}
            icon="chevron.up"
            loading={props.loading}
          />
        </View>
      ) : null}
      {props.error !== null ? (
        <Text className="text-center text-xs" style={{ color: mutedColor }}>
          {props.error}
        </Text>
      ) : null}
    </View>
  );
}

function MessageImageGalleryScope(props: {
  entry: ThreadFeedRow;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  workspaceRoot: string | null | undefined;
  children: ReactNode;
}) {
  const { entry, environmentId, threadId, workspaceRoot } = props;
  const images =
    entry.type === "message"
      ? [
          ...messageImageGallery(entry.message, { environmentId, threadId, workspaceRoot }),
          ...composerImageGallery(entry.pendingMessage?.attachments ?? [], environmentId),
        ]
      : [];
  return <FilePreviewGallery value={images}>{props.children}</FilePreviewGallery>;
}
