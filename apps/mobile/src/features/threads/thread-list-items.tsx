import {
  threadGroupRowLayout,
  type ThreadGroupRow,
} from "@t3tools/client-runtime/state/thread-groups";
import { useAtomValue } from "@effect/atom-react";
import * as Dialog from "../../components/ui/Dialog";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_ROW_DIVIDERS,
  THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
  selectedThreadRowColors,
  getThreadListNewBranchMenuTitle,
  getThreadListRowAppearance,
} from "./thread-list-row-appearance";
import { DisclosureTurn, MotionSwap, STEP_SLIDE, useRowEndSwap } from "../../components/ui/Motion";
import { RowPressable } from "../../components/ui/RowPressable";
import { ThreadJumpHintBadge } from "../keyboard/ThreadJumpHintBadge";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { staleThreadRowEnvironmentIdsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import type { ThreadMoveDestination } from "./threadOrder";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentThreadSearchMatch } from "@t3tools/client-runtime/state/thread-search";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
  workingDurationShownMs,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { issueChoiceLabels } from "@t3tools/client-runtime/issue-presentation";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { canMarkThreadUnread } from "@t3tools/client-runtime/state/thread-selection";
import { canSnooze, type SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  type M,
  mFallback,
  msg,
  T,
  useGT,
  useMessages,
  plural,
  part,
  type Msg,
} from "gt-react-native";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  Platform,
  Pressable,
  Text as RNText,
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
  type TextLayoutEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ThreadGroupIcon, ThreadGroupTint } from "./ThreadGroupEditSheet";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { groupIconFallbacks, sameProjects } from "@t3tools/client-runtime/state/project-grouping";
import type {
  ProjectFolderDot,
  ThreadListGroupHeading,
  ThreadListProjectFolderListItem,
  ThreadListProjectFolderMoreListItem,
  ThreadListVariant,
} from "@t3tools/client-runtime/state/thread-list";
import type { HomeProjectScope } from "../home/homeThreadList";
import {
  ProviderIcon,
  ProviderInstanceIcon,
  providerInstanceNameLabel,
} from "../../components/ProviderIcon";
import { useNowAfter } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { flattenThemeColor, themeColorWithAlpha } from "../../lib/mobileTheme";
import { useControlTheme } from "../../components/ui/useControlTheme";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  pendingDraftBranchNeedsRefs,
  resolvePendingDraftBranch,
} from "../../state/pending-new-tasks-model";
import { useBranches } from "../../state/queries";
import { useNewTaskProjectDefaults } from "./use-new-task-project-defaults";
import {
  presentThreadLinkedPullRequests,
  resolveThreadPrBadgeAction,
  type ThreadPrPresentation,
} from "../../state/thread-pr-presentation";
import { useThreadPr } from "../../state/use-thread-pr";
import { useSwipeRowDormant } from "../home/swipe-row-activation";
import type { SwipeAction } from "../home/swipe-pull";
import { ThreadSwipeable, type ThreadSwipeAccessibility } from "../home/thread-swipe-actions";
import { buildThreadTitleRegenerationMenuItems } from "./thread-title-regeneration-menu";
import { useCanMoveThreadWorkspace } from "./useThreadWorkspace";
import { canTurnThreadIntoProject, turnThreadIntoProject } from "./turnThreadIntoProject";
import {
  addThreadToNewGroup,
  joinThreadGroup,
  removeThreadFromGroup,
  runThreadGroupHeadingAction,
  ungroupThreadGroup,
  type ThreadGroupHeadingChoice,
} from "./threadGroupActions";
import type { BulkThreadListHandlers } from "./ThreadListSelectionBar";
import {
  layoutThreadListRowMenuActions,
  resolveThreadListProviderStack,
  resolveThreadListRowStatus,
  resolveThreadListSnoozeGateExpiryMs,
  resolveThreadListSnoozeMenuSelection,
  resolveThreadListSnoozePresets,
  resolveThreadListStatus,
  resolveThreadListSwipeActions,
  resolveThreadSwipeStages,
  type ThreadSwipeAction,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadHasUnseenCompletion,
  threadListMinute,
  type ThreadListStatus,
  type ThreadSwipePreferences,
} from "@t3tools/client-runtime/state/thread-list";
import { threadGroupPinnable } from "@t3tools/client-runtime/state/thread-groups";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { threadCanArchive } from "../home/threadArchive";
import {
  threadCanChangeProject,
  threadCanStartHandoff,
} from "@t3tools/client-runtime/state/peerLinks";
import {
  threadListRowAccessibilityLabel,
  threadListShowMoreAccessibilityLabel,
} from "./threadList";
import { QueuedMessageIcon } from "./queued-message-icon";
import { shouldFadeThreadRow } from "./thread-row-emphasis";
import { currentThreadRowPreviewText, useThreadRowPreview } from "../../state/thread-row-previews";
import { resolveThreadRowActivity, type ThreadRowActivity } from "./thread-row-activity";
import type { ThreadInboxSectionKind } from "./thread-inbox-sections";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import {
  ThreadHostPressureIcon,
  showThreadHostPressureNote,
  useThreadHostPressureNote,
} from "./ThreadHostPressureIcon";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_TRANSITION } from "../../lib/easing";
import { mobileDesign } from "../../lib/mobileDesign";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";
import {
  resolveSidebarRowLines,
  type SidebarRowLayout,
  type SidebarRowToken,
} from "@t3tools/client-runtime/thread-row-layout";

interface StatusLabel {
  // Null when the icon and timer carry the status on their own.
  readonly label: string | Msg | null;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}
const STATUS_LABEL_BY_STATUS: Partial<Record<ThreadListStatus, StatusLabel>> = {
  connecting: {
    label: msg({ context: "connection status" })`Connecting`,
    icon: "connection.waiting",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  reconnecting: {
    label: msg({ context: "connection status" })`Reconnecting`,
    icon: "connection.waiting",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  offline: {
    label: msg({ context: "connection status" })`Offline`,
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  approval: {
    label: msg({ context: "thread status, waiting for approval" })`Approval`,
    icon: "exclamationmark.shield.fill",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status, waiting for user input" })`Input`,
    icon: "questionmark.circle.fill",
    className: "text-primary-text",
    iconTintClassName: "accent-primary-text",
  },
  action: {
    label: msg({
      context: "thread status, the agent waits until the user does something outside the thread",
    })`Needs you`,
    icon: "person.crop.circle.badge.exclamationmark.fill",
    className: "text-primary-text",
    iconTintClassName: "accent-primary-text",
  },
  request: {
    label: msg({ context: "thread status, a guest request is waiting" })`Request`,
    icon: "person.fill",
    className: "text-primary-text",
    iconTintClassName: "accent-primary-text",
  },
  preparing: {
    label: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
    icon: "agent.working",
    className: "text-foreground-muted",
    iconTintClassName: "accent-primary-text",
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    icon: "agent.working",
    className: "text-foreground-muted",
    iconTintClassName: "accent-primary-text",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    icon: "circle.dashed.inset.filled",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    icon: "exclamationmark.circle.fill",
    className: "text-danger-foreground",
    iconTintClassName: "accent-danger-foreground",
  },
  limited: {
    label: msg({ context: "thread status, usage limit reached" })`Limited`,
    icon: "exclamationmark.circle.fill",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
};
// Work the agent left running holds the thread, as opposed to another thread it waits for.
const MONITORING_STATUS_LABEL: StatusLabel = {
  label: msg({ context: "thread status" })`Monitoring`,
  icon: "agent.monitoring",
  className: "text-foreground-muted",
  iconTintClassName: "accent-foreground-muted",
};
// Android's Tabler glyphs fill 20 of their 24 units (the filled alarm only 18); SF Symbols and
// Nitro's Pierre icons fill the whole box, so Android draws a size up to match them.
const STATUS_ICON_SIZE = Platform.OS === "android" ? (14 * 24) / 20 : 14;
const WOKE_ICON_SIZE = Platform.OS === "android" ? (14 * 24) / 18 : 14;
/** A row whose environment is checking in, so its content can be out of date. */
const SYNC_DIMMED_OPACITY = 0.76;
const FADED_CARD_STYLE = { opacity: 0.88 } as const;
/** Every row of an environment dims at once, so the change is eased. */
const ROW_FADE = {
  transitionProperty: "opacity",
  transitionDuration: MOBILE_MOTION.enter,
  transitionTimingFunction: MOBILE_TRANSITION.move,
} as const;
const DONE_STATUS_LABEL: StatusLabel = {
  label: msg({ context: "thread status, turn finished" })`Finished`,
  icon: "checkmark.circle.fill",
  className: "text-foreground-muted",
  iconTintClassName: "accent-success",
};

// DM Sans has no tabular figures, so a ticking timer in it reflows the row every second.
const TABULAR_DURATION_STYLE = {
  fontFamily: Platform.OS === "ios" ? "System" : "sans-serif",
  fontWeight: "500",
  fontVariant: ["tabular-nums"],
} as const;

function ThreadListDuration(props: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
  readonly leadingSpace: boolean;
}) {
  const messages = useMessages();
  const startedAtMs = Date.parse(props.startedAt ?? "");
  const active = Number.isFinite(startedAtMs);
  const shownMs = useVisibleSecondClock(active, (nowMs) =>
    active ? workingDurationShownMs(toServerClock(props.environmentId, nowMs) - startedAtMs) : 0,
  );
  if (!active) return null;
  return (
    <>
      {props.leadingSpace ? " " : null}
      <RNText style={TABULAR_DURATION_STYLE}>
        {formatWorkingDurationLabel(shownMs, messages)}
      </RNText>
    </>
  );
}

/** The status a row with `status` shows, or undefined when it shows none. */
export function threadRowStatusLabel(
  status: ThreadListStatus,
  options: {
    readonly goalActive: boolean;
    readonly unread: boolean;
    readonly monitoring: boolean;
  },
): StatusLabel | undefined {
  if (status === "waiting" && options.monitoring) return MONITORING_STATUS_LABEL;
  const label = STATUS_LABEL_BY_STATUS[status];
  if (label && status === "working" && options.goalActive) {
    return { ...label, label: msg({ context: "thread status, working toward a goal" })`Goal` };
  }
  return label ?? (options.unread ? DONE_STATUS_LABEL : undefined);
}

export type ThreadRowStatusValue =
  | { readonly kind: "woke"; readonly onDismiss: () => void }
  | { readonly kind: "needs-you"; readonly verb: "review" | "answer" }
  | { readonly kind: "unread" }
  | {
      readonly kind: "run";
      readonly label: StatusLabel;
      readonly quiet?: boolean;
      /** When the timer after the label started, or null for no timer. */
      readonly timerStartedAt: string | null;
    };

/** A thread row's run status, shared by the thread list and the Thread rows preview. */
export function ThreadRowStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  readonly value: ThreadRowStatusValue;
}) {
  const gt = useGT();
  const m = useMessages();
  const { selected, value } = props;
  if (value.kind === "woke") {
    return (
      <Pressable
        className="-m-2.5 flex-row items-center gap-1 p-2.5"
        accessibilityRole="button"
        accessibilityLabel={gt`Dismiss Woke notification`}
        onPress={value.onDismiss}
        onLongPress={() => undefined}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <SymbolView
          name="alarm.fill"
          size={WOKE_ICON_SIZE}
          tintColorClassName={
            selected ? selectedThreadRowColors.iconTintClassName : "accent-primary-text"
          }
          type="monochrome"
          weight="semibold"
        />
        <Text
          className={cn(
            "text-xs font-t3-medium",
            selected ? selectedThreadRowColors.foregroundClassName : "text-primary-text",
          )}
        >
          {gt({ context: "thread came back from snooze" })`Woke`}
        </Text>
      </Pressable>
    );
  }
  if (value.kind === "needs-you") {
    const label = value.verb === "review" ? gt`Review` : gt`Answer`;
    return (
      // Taller than the title it sits beside, and must not push the next line down.
      <View className="-my-0.5 rounded-full bg-primary px-2.5 py-1">
        <Text className="text-xs font-t3-medium text-primary-foreground">{label}</Text>
      </View>
    );
  }
  if (value.kind === "unread") {
    return (
      <View className="size-2 rounded-full bg-primary" accessibilityLabel={gt`Unread thread`} />
    );
  }
  const { label } = value;
  const icon = (
    <SymbolView
      name={label.icon}
      size={STATUS_ICON_SIZE}
      tintColorClassName={
        selected ? selectedThreadRowColors.iconTintClassName : label.iconTintClassName
      }
      type="monochrome"
      weight="semibold"
    />
  );
  return (
    <View className="flex-row items-center gap-1">
      {/* The row ends with the time, so another digit moves the icon. */}
      {value.timerStartedAt === null ? (
        icon
      ) : (
        <Animated.View layout={STEP_SLIDE}>{icon}</Animated.View>
      )}
      <Text
        className={cn(
          "text-xs font-t3-medium",
          selected ? selectedThreadRowColors.foregroundClassName : label.className,
        )}
      >
        {value.quiet ? null : label.label === null ? null : m(label.label)}
        {value.timerStartedAt === null ? null : (
          <ThreadListDuration
            environmentId={props.environmentId}
            startedAt={value.timerStartedAt}
            leadingSpace={!value.quiet && label.label !== null}
          />
        )}
      </Text>
    </View>
  );
}

/** A menu action as a table holds it: its `title` is a `msg()` message until the menu opens. */
type UnresolvedMenuAction = Omit<MenuAction, "title"> & { readonly title: string | Msg };

const CARD_MENU_ACTIONS: UnresolvedMenuAction[] = [
  { id: "settle", title: msg({ context: "verb, thread action" })`Settle`, image: "checkmark" },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const SLIM_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "unsettle",
    title: msg({ context: "verb, thread action" })`Un-settle`,
    image: "arrow.uturn.backward",
  },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const SNOOZED_MENU_ACTIONS: UnresolvedMenuAction[] = [
  { id: "unsnooze", title: msg("Wake thread"), image: "clock" },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const LEGACY_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "archive",
    title: msg({ context: "verb, thread action" })`Archive`,
    image: "archivebox",
  },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const INBOX_SECTION_LABEL = {
  unsent: msg({ context: "section of tasks not yet sent" })`Unsent`,
  "needs-you": msg({ context: "thread list section, threads waiting for the user" })`Needs you`,
  recent: msg({ context: "thread list section, threads that are not running" })`Recent`,
} as const;

/** Names a run of rows. The count sits by the label, since nothing here collapses. */
export const ThreadInboxSectionLabel = memo(function ThreadInboxSectionLabel(props: {
  readonly kind: ThreadInboxSectionKind;
  readonly count: number;
  readonly pane?: "screen" | "sidebar";
}) {
  const m = useMessages();
  const sidebarPane = props.pane === "sidebar";
  const toneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <View
      accessibilityRole="header"
      className={cn("flex-row items-center gap-1.5 pb-1 pt-4", sidebarPane ? "px-3" : "px-[16px]")}
    >
      <Text className={cn("text-xs", toneClassName)} numberOfLines={1}>
        {m(INBOX_SECTION_LABEL[props.kind])}
      </Text>
      {props.kind === "needs-you" ? (
        <MotionSwap key={props.kind} value={props.count} blend>
          {(count) => <Text className={cn("text-xs tabular-nums", toneClassName)}>{count}</Text>}
        </MotionSwap>
      ) : null}
    </View>
  );
});

type ThreadListShelfHeaderProps = {
  readonly count: number;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
};

const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle", "snooze", "unsettle", "unsnooze"]);

const SHELF_COPY = {
  working: {
    label: msg({ context: "thread list section" })`Working`,
    count: ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} working thread`,
          other: part`${{ count }} working threads`,
        },
      )}`,
    collapse: msg("Collapses the working threads."),
    expand: msg("Expands the working threads."),
  },
  snoozed: {
    label: msg({ context: "thread list section" })`Snoozed`,
    count: ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} snoozed thread`,
          other: part`${{ count }} snoozed threads`,
        },
      )}`,
    collapse: msg("Collapses the snoozed threads."),
    expand: msg("Expands the snoozed threads."),
  },
  settled: {
    label: msg({ context: "thread list section" })`Settled`,
    count: ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} settled thread`,
          other: part`${{ count }} settled threads`,
        },
      )}`,
    collapse: msg("Collapses the settled threads."),
    expand: msg("Expands the settled threads."),
  },
} as const;

function ThreadListShelfHeader(
  props: ThreadListShelfHeaderProps & { readonly kind: keyof typeof SHELF_COPY },
) {
  const m = useMessages();
  const copy = SHELF_COPY[props.kind];
  const sidebarPane = props.pane === "sidebar";
  const textToneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <Pressable
      accessibilityHint={m(props.expanded ? copy.collapse : copy.expand)}
      accessibilityLabel={m(copy.count({ count: props.count }))}
      accessibilityRole="button"
      accessibilityState={{
        disabled: props.disabled,
        expanded: props.expanded,
      }}
      // Bottom-aligned, so the label sits as close to its rows as a section label does.
      className={cn("flex-row items-end gap-1.5 pb-1", sidebarPane ? "px-3" : "px-[16px]")}
      disabled={props.disabled}
      onPress={props.onToggle}
      style={({ pressed }) => ({ minHeight: mobileDesign.touch, opacity: pressed ? 0.6 : 1 })}
    >
      <Text className={cn("shrink text-xs", textToneClassName)} numberOfLines={1}>
        {m(copy.label)}
      </Text>
      <MotionSwap className="flex-1" value={props.count} blend>
        {(count) => <Text className={cn("text-xs tabular-nums", textToneClassName)}>{count}</Text>}
      </MotionSwap>
      <DisclosureTurn expanded={props.expanded} from={-90} to={0}>
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
          }
          type="monochrome"
        />
      </DisclosureTurn>
    </Pressable>
  );
}

export const ThreadListWorkingShelfHeader = memo(function ThreadListWorkingShelfHeader(
  props: ThreadListShelfHeaderProps,
) {
  return <ThreadListShelfHeader {...props} kind="working" />;
});

export const ThreadListSnoozedShelfHeader = memo(function ThreadListSnoozedShelfHeader(
  props: ThreadListShelfHeaderProps,
) {
  return <ThreadListShelfHeader {...props} kind="snoozed" />;
});

export const ThreadListSettledShelfHeader = memo(function ThreadListSettledShelfHeader(
  props: ThreadListShelfHeaderProps,
) {
  return <ThreadListShelfHeader {...props} kind="settled" />;
});

const FOLDER_DOT_CLASS_NAME: Record<Exclude<ProjectFolderDot, "working">, string> = {
  attention: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  unread: "bg-success",
};

function FolderDot({ dot }: { readonly dot: ProjectFolderDot }) {
  return dot === "working" ? (
    <SymbolView name="agent.working" size={14} tintColorClassName="accent-primary-text" />
  ) : (
    <View className={cn("h-1.5 w-1.5 rounded-full", FOLDER_DOT_CLASS_NAME[dot])} />
  );
}

const ThreadListProjectFolderHeader = memo(function ThreadListProjectFolderHeader(props: {
  readonly scope: HomeProjectScope;
  readonly collapsed: boolean;
  readonly hiddenCount: number;
  readonly dot: ProjectFolderDot | null;
  readonly disabled?: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: (folderKey: string) => void;
  readonly targetProject?: EnvironmentProject | undefined;
  readonly onNewThreadInProject?: ((project: EnvironmentProject) => void) | undefined;
}) {
  const gt = useGT();
  const { scope, targetProject, onNewThreadInProject } = props;
  const project = scope.representative;
  const sidebarPane = props.pane === "sidebar";
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const folderLabel =
    props.dot === "attention"
      ? gt`${{ project: scope.title }}, needs you`
      : props.dot === "failed"
        ? gt`${{ project: scope.title }}, failed`
        : props.dot === "unread"
          ? gt`${{ project: scope.title }}, done`
          : props.dot === "working"
            ? gt`${{ project: scope.title }}, working`
            : scope.title;
  return (
    <View className={cn("mt-2 flex-row items-center", sidebarPane ? "pl-3 pr-1" : "pl-5 pr-3")}>
      <Pressable
        accessibilityLabel={folderLabel}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.disabled, expanded: !props.collapsed }}
        className="flex-1 flex-row items-center gap-2 pr-2"
        disabled={props.disabled}
        onPress={() => props.onToggle(scope.key)}
        style={({ pressed }) => ({ minHeight: mobileDesign.touch, opacity: pressed ? 0.6 : 1 })}
      >
        <ProjectFavicon
          environmentId={project.environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={20}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          fallbackProjects={groupIconFallbacks(scope.projects, project)}
        />
        <Text
          className={cn(
            "min-w-0 flex-1 text-base font-t3-medium",
            sidebarPane ? "text-drawer-foreground" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {scope.title}
        </Text>
        {props.dot ? <FolderDot dot={props.dot} /> : null}
        {props.collapsed && props.hiddenCount > 0 ? (
          <Text className={cn("shrink-0 text-xs tabular-nums", mutedText)}>
            {props.hiddenCount}
          </Text>
        ) : null}
      </Pressable>
      {targetProject && onNewThreadInProject ? (
        <Pressable
          accessibilityLabel={gt`New thread in ${{ project: scope.title }}`}
          accessibilityRole="button"
          className="h-12 w-12 items-center justify-center"
          onPress={() => onNewThreadInProject(targetProject)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <SymbolView name="plus" size={14} tintColorClassName={mutedTint} type="monochrome" />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no"
        className="h-12 w-10 items-center justify-center"
        disabled={props.disabled}
        onPress={() => props.onToggle(scope.key)}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <DisclosureTurn key={scope.key} expanded={!props.collapsed} from={-90} to={0}>
          <SymbolView
            name="chevron.down"
            size={12}
            tintColorClassName={mutedTint}
            type="monochrome"
          />
        </DisclosureTurn>
      </Pressable>
    </View>
  );
});

const GROUP_RAIL_RADIUS = 4;

/**
 * The web sidebar's group connector: a line under the heading's chevron that branches into the
 * middle of each row with a rounded elbow and ends at the last row's elbow.
 */
function ThreadGroupRail(props: {
  readonly end: boolean;
  readonly active: boolean;
  readonly sidebarPane: boolean;
  /** The column row icons sit in; the line runs down its middle. */
  readonly tileSize: number;
}) {
  const color = props.sidebarPane ? "border-drawer-foreground" : "border-foreground";
  const elbowWidth = props.tileSize / 2;
  const opacity =
    useControlTheme().colorScheme === "dark"
      ? { idle: 0.2, active: 0.4 }
      : THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY;
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      className={props.sidebarPane ? undefined : THREAD_LIST_GROUP_INSETS.railClassName}
      style={{
        position: "absolute",
        ...(props.sidebarPane ? { left: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
        marginLeft: elbowWidth,
        top: 0,
        bottom: 0,
        width: elbowWidth,
        opacity: props.active ? opacity.active : opacity.idle,
      }}
    >
      {props.end ? null : (
        <View
          className={color}
          style={{
            position: "absolute",
            left: 0,
            top: "50%",
            marginTop: -GROUP_RAIL_RADIUS,
            bottom: 0,
            borderLeftWidth: 1,
          }}
        />
      )}
      <View
        className={color}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: elbowWidth,
          height: "50%",
          borderLeftWidth: 1,
          borderBottomWidth: 1,
          borderBottomLeftRadius: GROUP_RAIL_RADIUS,
        }}
      />
    </View>
  );
}

const GROUP_MENU_ACTION_IDS = {
  edit: "group:edit",
  ungroup: "group:ungroup",
  pin: "group:pin",
  settle: "group:settle",
  wake: "group:wake",
  snooze: "group:snooze",
} as const;

/** The bulk thread actions a group heading's Pin, Settle, Snooze and Wake run. */
export type ThreadGroupHeadingActions = Pick<
  BulkThreadListHandlers,
  | "pinThreads"
  | "unpinThreads"
  | "settleThreads"
  | "unsettleThreads"
  | "snoozeThreads"
  | "unsnoozeThreads"
>;

/**
 * A thread group's heading: toggles its rows, and long press or ⋯ pins, settles, snoozes,
 * renames or ungroups it.
 */
export const ThreadListGroupHeader = memo(function ThreadListGroupHeader(props: {
  readonly heading: ThreadListGroupHeading;
  readonly sharedWakeLabelText: string | undefined;
  /** Every machine under the heading lets this connection change its threads. */
  readonly canEdit: boolean;
  /** Every machine under the heading supports pinning and lets this connection change threads. */
  readonly canPin: boolean;
  /** Every machine under the heading supports settling and lets this connection triage. */
  readonly canSettle: boolean;
  /** Every machine under the heading supports snoozing and lets this connection triage. */
  readonly canSnooze: boolean;
  /** The snooze choices of the heading's first machine. */
  readonly snoozePresets: ReadonlyArray<SnoozePreset> | undefined;
  readonly snoozePresetSettings: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly actions: ThreadGroupHeadingActions;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: (heading: ThreadListGroupHeading) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { heading } = props;
  const navigation = useNavigation();
  const { projectTileSize } = useThreadRowMetrics();
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  const sidebarPane = props.pane === "sidebar";
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const theme = useUniwindTheme();
  const inactiveNameColor = flattenThemeColor(
    themeColorWithAlpha(
      theme[sidebarPane ? "--color-drawer-foreground" : "--color-foreground"],
      0.25,
    ),
    theme[sidebarPane ? "--color-drawer-foreground-muted" : "--color-foreground-muted"],
  );
  const countLabel = `${heading.count}${heading.partial ? "+" : ""}`;
  const pullRequestLabel = `${heading.pullRequestCount}${heading.partial ? "+" : ""}`;
  const settled = heading.section === "settled";
  const snoozed = heading.section === "snoozed";
  const pinned = heading.section === "pinned";
  const menuActions: MenuAction[] = [
    ...(threadGroupPinnable(heading.section)
      ? [
          {
            id: GROUP_MENU_ACTION_IDS.pin,
            title: pinned ? gt`Unpin group` : gt`Pin group`,
            image: pinned ? "pin.slash" : "pin",
            attributes: { disabled: !props.canPin },
          } satisfies MenuAction,
        ]
      : []),
    {
      id: GROUP_MENU_ACTION_IDS.settle,
      title: settled ? gt`Reopen group` : gt`Settle group`,
      image: settled ? "arrow.uturn.backward" : "checkmark",
      attributes: { disabled: !props.canSettle },
    },
    snoozed
      ? {
          id: GROUP_MENU_ACTION_IDS.wake,
          title: gt`Wake group`,
          image: "clock",
          attributes: { disabled: !props.canSnooze },
        }
      : {
          id: GROUP_MENU_ACTION_IDS.snooze,
          title: gt`Snooze group`,
          image: "clock",
          attributes: { disabled: !props.canSnooze },
          // Native submenus do not inherit the parent's disabled state.
          subactions: [
            ...(props.snoozePresets ?? []).map((preset) => ({
              id: `snooze:${preset.id}`,
              title: preset.label,
              subtitle: preset.whenLabel,
              attributes: { disabled: !props.canSnooze },
            })),
            {
              id: "snooze:custom",
              title: gt({ context: "custom snooze time" })`Custom…`,
              attributes: { disabled: !props.canSnooze },
            },
          ],
        },
    {
      id: GROUP_MENU_ACTION_IDS.edit,
      title: gt`Edit group`,
      image: "pencil",
      attributes: { disabled: !props.canEdit },
    },
    {
      id: GROUP_MENU_ACTION_IDS.ungroup,
      title: gt`Ungroup threads`,
      image: "list.bullet.indent",
      attributes: { disabled: !props.canEdit, destructive: true },
    },
  ];
  const run = (choice: ThreadGroupHeadingChoice) =>
    runThreadGroupHeadingAction(heading, choice, props.actions, m);
  const onMenuAction = ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
    const { event } = nativeEvent;
    if (event === GROUP_MENU_ACTION_IDS.edit) navigation.navigate("ThreadGroupEdit", heading.group);
    if (event === GROUP_MENU_ACTION_IDS.ungroup) ungroupThreadGroup(heading.group, m);
    if (event === GROUP_MENU_ACTION_IDS.pin && props.canPin) run("pin");
    if (event === GROUP_MENU_ACTION_IDS.settle && props.canSettle) run("settle");
    if (event === GROUP_MENU_ACTION_IDS.wake && props.canSnooze) run("wake");
    if (!props.canSnooze) return;
    if (event === "snooze:custom") {
      setCustomSnoozeOpen(true);
      return;
    }
    const selection = resolveThreadListSnoozeMenuSelection({
      event,
      displayedPresets: props.snoozePresets ?? [],
      now: new Date(),
      presets: props.snoozePresetSettings,
      resolve: m,
    });
    if (selection._tag === "selected") run({ snoozedUntil: selection.preset.snoozedUntil });
    else if (selection._tag === "expired") {
      Dialog.alert(
        gt`Could not snooze group`,
        gt`That snooze time has passed. Choose another time.`,
      );
    }
  };
  const accessibilityLabel = [
    heading.group.name,
    gt`${plural(
      { count: heading.count },
      {
        one: part`${{ shown: countLabel }} thread`,
        other: part`${{ shown: countLabel }} threads`,
      },
    )}`,
    ...(props.sharedWakeLabelText ? [props.sharedWakeLabelText] : []),
    ...(heading.pullRequestCount > 0 ? [gt`Pull requests: ${{ count: pullRequestLabel }}`] : []),
  ].join(", ");
  return (
    <View
      className={cn(
        "mt-1 flex-row items-center pr-1",
        !sidebarPane && THREAD_LIST_GROUP_INSETS.headingClassName,
      )}
      style={{
        marginLeft: THREAD_LIST_GROUP_INSETS.marginLeft,
        ...(sidebarPane ? { paddingLeft: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
      }}
    >
      {heading.group.icon && heading.group.icon.kind !== "emoji" ? (
        <ThreadGroupTint
          color={heading.group.icon.color}
          heading
          end={heading.collapsed && !heading.active}
        />
      ) : null}
      <Menu
        accessibilityLabel={accessibilityLabel}
        actions={menuActions}
        style={{ minWidth: 0, flex: 1 }}
        onPressAction={onMenuAction}
        shouldOpenOnLongPress
      >
        <Pressable
          accessibilityHint={
            heading.collapsed ? gt`Shows the group's threads.` : gt`Hides the group's threads.`
          }
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="button"
          accessibilityState={{ expanded: !heading.collapsed }}
          className="min-h-[44px] flex-row items-center gap-3 pr-1 android:min-h-[48px]"
          onPress={() => props.onToggle(heading)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {/* As wide as a row's project icon, so the name starts where row titles do. */}
          <View style={{ width: projectTileSize, alignItems: "center" }}>
            <DisclosureTurn key={heading.group.id} expanded={!heading.collapsed} from={-90} to={0}>
              <SymbolView
                name="chevron.down"
                size={14}
                tintColorClassName={mutedTint}
                type="monochrome"
              />
            </DisclosureTurn>
          </View>
          {heading.group.icon ? <ThreadGroupIcon icon={heading.group.icon} size={18} /> : null}
          <Text
            className={cn(
              "min-w-0 flex-1 text-sm font-t3-medium",
              heading.active && (sidebarPane ? "text-drawer-foreground" : "text-foreground"),
            )}
            style={heading.active ? undefined : { color: inactiveNameColor }}
            numberOfLines={1}
          >
            {heading.group.name}
          </Text>
          {heading.dot ? <FolderDot dot={heading.dot} /> : null}
          {props.sharedWakeLabelText ? (
            <View className="shrink-0 flex-row items-center gap-1">
              <SymbolView
                name="clock"
                size={11}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {props.sharedWakeLabelText}
              </Text>
            </View>
          ) : null}
          {heading.pullRequestCount > 0 ? (
            <View className="shrink-0 flex-row items-center gap-0.5">
              <SymbolView
                name={PullRequestGlyph.pullRequest}
                size={11}
                tintColorClassName={mutedTint}
              />
              <Text className={cn("text-xs tabular-nums", mutedText)}>{pullRequestLabel}</Text>
            </View>
          ) : null}
          <Text className={cn("min-w-3 text-center text-xs tabular-nums", mutedText)}>
            {countLabel}
          </Text>
        </Pressable>
      </Menu>
      <Menu
        accessible
        accessibilityLabel={gt`Group actions for ${{ name: heading.group.name }}`}
        accessibilityRole="button"
        actions={menuActions}
        onPressAction={onMenuAction}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="size-[44px] items-center justify-center android:size-[48px]"
        >
          <SymbolView name="ellipsis" size={14} tintColorClassName={mutedTint} type="monochrome" />
        </View>
      </Menu>
      {customSnoozeOpen ? (
        <CustomSnoozeSheet
          onClose={() => setCustomSnoozeOpen(false)}
          onSnooze={(snoozedUntil) => run({ snoozedUntil })}
        />
      ) : null}
    </View>
  );
});

const ThreadListProjectFolderMoreRow = memo(function ThreadListProjectFolderMoreRow(props: {
  readonly folderKey: string;
  readonly hiddenCount: number;
  readonly pane?: "screen" | "sidebar";
  readonly onPress: (folderKey: string) => void;
}) {
  const gt = useGT();
  const sidebarPane = props.pane === "sidebar";
  const count = props.hiddenCount;
  const label =
    count > 0
      ? gt`${plural({ count }, { one: part`Show ${{ count }} more`, other: part`Show ${{ count }} more` })}`
      : gt`Show less`;
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={() => props.onPress(props.folderKey)}
      className={cn(
        "min-h-9 flex-row items-center gap-2",
        sidebarPane ? "pl-[38px] pr-3" : "pl-[45px] pr-5",
      )}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <DisclosureTurn key={props.folderKey} expanded={count === 0} to={180}>
        <SymbolView
          name="chevron.down"
          size={13}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
          }
          type="monochrome"
        />
      </DisclosureTurn>
      <Text
        className={cn(
          "text-sm",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
});

export function renderThreadListProjectFolderRow(input: {
  readonly item: ThreadListProjectFolderListItem | ThreadListProjectFolderMoreListItem;
  readonly scopeByKey: ReadonlyMap<string, HomeProjectScope>;
  readonly resolveNewThreadProject: (scope: HomeProjectScope) => EnvironmentProject | undefined;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onToggle: (folderKey: string) => void;
  readonly onToggleShowAll: (folderKey: string) => void;
  readonly pane: "screen" | "sidebar";
}) {
  if (input.item.type === "list-project-folder-more") {
    return (
      <ThreadListProjectFolderMoreRow
        folderKey={input.item.folderKey}
        hiddenCount={input.item.hiddenCount}
        onPress={input.onToggleShowAll}
        pane={input.pane}
      />
    );
  }
  const scope = input.scopeByKey.get(input.item.folderKey);
  if (scope === undefined) return null;
  const targetProject = input.resolveNewThreadProject(scope);
  return (
    <ThreadListProjectFolderHeader
      scope={scope}
      collapsed={input.item.collapsed}
      hiddenCount={input.item.hiddenCount}
      dot={input.item.dot}
      disabled={input.item.disabled}
      onToggle={input.onToggle}
      targetProject={targetProject}
      onNewThreadInProject={input.onNewThreadInProject}
      pane={input.pane}
    />
  );
}

export const ThreadListShowMoreRow = memo(function ThreadListShowMoreRow(props: {
  readonly pane?: "screen" | "sidebar";
  readonly hiddenCount: number;
  /** Older settled threads are loading, or their last read failed. */
  readonly state?: "loading" | "failed";
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const sidebarPane = props.pane === "sidebar";
  const nextPageCount = Math.min(props.hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT);
  const label =
    props.state === "loading"
      ? gt({ context: "older threads are loading" })`Loading`
      : props.state === "failed"
        ? gt`Could not load older threads. Retry`
        : gt`${plural(
            { count: nextPageCount },
            {
              one: part`Show ${{ count: nextPageCount }} more`,
              other: part`Show ${{ count: nextPageCount }} more`,
            },
          )}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.state === undefined
          ? threadListShowMoreAccessibilityLabel(props.hiddenCount, messages)
          : label
      }
      disabled={props.state === "loading"}
      onPress={props.onPress}
      className={cn("min-h-9 flex-row items-center gap-2.5", sidebarPane ? "px-3" : "px-[16px]")}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="chevron.down"
        size={14}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
        type="monochrome"
      />
      <Text
        className={cn(
          "min-w-0 flex-1 text-sm",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
});

const PENDING_TASK_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const DRAFT_TASK_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Discard`,
    image: "trash",
    attributes: { destructive: true },
  },
];

// Fallback lists are rebuilt whenever any project changes; their projects are not.
function rowPropsEqual<
  TProps extends { readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject> | undefined },
>(left: TProps, right: TProps) {
  const keys = Object.keys(left) as Array<keyof TProps>;
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        (key === "projectIconFallbacks"
          ? sameProjects(left.projectIconFallbacks, right.projectIconFallbacks)
          : Object.is(left[key], right[key])),
    )
  );
}

export const ThreadListPendingRow = memo(function ThreadListPendingRow(props: {
  readonly pendingTask: PendingNewTask;
  readonly rowLayout: SidebarRowLayout;
  readonly selected?: boolean;
  readonly project: EnvironmentProject | null;
  readonly projectDisplayName: string | null;
  /** Projects whose icons the row tries, in order, when its own checkout has none. */
  readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject> | undefined;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly pane?: "screen" | "sidebar";
  /** The thread jump shortcut, while its modifier is held. */
  readonly jumpHint?: string | undefined;
  readonly showTrailingDivider?: boolean;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly fullSwipeWidth?: number;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { pendingTask, rowLayout, onSelectPendingTask, onDeletePendingTask } = props;
  const { width: windowWidth } = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const dormant = useSwipeRowDormant(props.activationKey);
  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected ?? false;
  const rowAppearance = getThreadListRowAppearance(theme, sidebarPane, selected);
  const gt = useGT();
  const m = useMessages();
  const isDraft = pendingTask.kind === "draft";
  const deleteLabel = isDraft
    ? gt({ context: "verb, thread action" })`Discard`
    : gt({ context: "verb, thread action" })`Delete`;
  const handleDelete = useCallback(
    () => onDeletePendingTask(pendingTask),
    [onDeletePendingTask, pendingTask],
  );
  const swipeActions = useMemo(
    () => [
      {
        accessibilityLabel: isDraft
          ? gt`Discard ${{ title: pendingTask.title }}`
          : gt`Delete ${{ title: pendingTask.title }}`,
        icon: "trash" as const,
        label: deleteLabel,
        tone: "danger" as const,
        onPress: handleDelete,
      },
    ],
    [deleteLabel, gt, handleDelete, isDraft, pendingTask.title],
  );
  const projectCwd = props.project?.workspaceRoot || null;
  // Drafts only; the reads are shared per-project atoms, and queued rows skip them.
  const projectDefaults = useNewTaskProjectDefaults(isDraft ? props.project : null);
  const draftDefaults = {
    canChooseWorkspace: !projectDefaults.isScratch,
    defaultMode: projectDefaults.defaultWorkspaceMode,
    defaultModeSettled: projectDefaults.defaultWorkspaceModeSettled,
  };
  const draftBranchRefs = useBranches({
    environmentId: pendingTask.environmentId,
    cwd:
      isDraft && pendingDraftBranchNeedsRefs(pendingTask.draft, draftDefaults) ? projectCwd : null,
  });
  const branch = isDraft
    ? resolvePendingDraftBranch({
        draft: pendingTask.draft,
        defaults: draftDefaults,
        isGitRepo: draftBranchRefs.data?.isRepo ?? true,
        branches: draftBranchRefs.data?.refs ?? [],
        projectCwd,
      })
    : pendingTask.branch;

  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (nativeEvent.event === "delete") onDeletePendingTask(pendingTask);
    },
    [onDeletePendingTask, pendingTask],
  );

  const rowItemContent: ThreadRowItemContent = {
    environmentId: pendingTask.environmentId,
    title: pendingTask.title,
    titleClassName: cn(
      "text-base",
      selected ? selectedThreadRowColors.foregroundClassName : rowAppearance.foregroundClassName,
    ),
    project: props.project,
    projectDisplayName: props.projectDisplayName,
    projectIconFallbacks: props.projectIconFallbacks,
    branch: branch ?? null,
    isWorktree: false,
    issues: undefined,
    pr: null,
    environmentLabel: props.environmentLabel,
    environmentMachine: props.environmentMachine,
    agents: null,
    subagents: 0,
    timeLabel: "",
    activity: null,
    metrics,
    tone: {
      text: selected
        ? selectedThreadRowColors.mutedForegroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      icon: selected
        ? selectedThreadRowColors.mutedIconTintClassName
        : rowAppearance.tertiaryIconTintClassName,
      mutedIcon: rowAppearance.mutedIconTintClassName,
      time: selected
        ? selectedThreadRowColors.foregroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      activity: "text-foreground-secondary",
      providerSurfaceColor: rowAppearance.providerIconSurfaceColor,
    },
  };
  const draftStatus = isDraft ? (
    <View className="flex-row items-center gap-1" style={{ minHeight: metrics.titleLineHeight }}>
      <SymbolView
        name="square.and.pencil"
        size={15}
        tintColorClassName={
          selected ? selectedThreadRowColors.iconTintClassName : "accent-foreground-muted"
        }
        type="monochrome"
      />
      <Text
        className={cn(
          "text-xs font-t3-medium",
          selected ? selectedThreadRowColors.foregroundClassName : "text-foreground-muted",
        )}
      >
        <T>Draft</T>
      </Text>
    </View>
  ) : undefined;
  const rowContent = (
    <ThreadRowLines
      content={rowItemContent}
      // Kept lines hold their place for facts that arrive later. An unsent task has none coming.
      layout={{ ...rowLayout, keepLines: [] }}
      status={draftStatus}
      belowTitle={
        !isDraft ? (
          <Text
            className={cn(
              "text-xs",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : rowAppearance.tertiaryForegroundClassName,
            )}
          >
            <T>Sends on reconnect</T>
          </Text>
        ) : null
      }
    />
  );

  return (
    <View>
      <ThreadSwipeable
        dormant={dormant}
        threadKey={pendingTask.key}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        containerStyle={rowAppearance.swipeContainerStyle}
        enableTrackpadSwipe
        actions={swipeActions}
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        resetKey={pendingTask.key}
        simultaneousWith={props.simultaneousSwipeGesture}
      >
        {(_close, swipeAccessibility) => (
          <Menu
            {...swipeAccessibility}
            accessibilityLabel={pendingTask.title}
            actions={(isDraft ? DRAFT_TASK_MENU_ACTIONS : PENDING_TASK_MENU_ACTIONS).map(
              (action) => ({
                ...action,
                title: m(action.title),
              }),
            )}
            onPressAction={handleMenuAction}
            shouldOpenOnLongPress
          >
            <RowPressable
              {...swipeAccessibility}
              accessibilityHint={
                isDraft
                  ? gt`Opens the draft in the new task composer.`
                  : gt`Sends when the environment reconnects. Opens the task for editing.`
              }
              accessibilityLabel={pendingTask.title}
              accessibilityRole="button"
              accessibilityState={{ selected: props.selected ?? false }}
              key={pendingTask.key}
              className={rowAppearance.className}
              interactionClassName={rowAppearance.interactionClassName}
              interactionOpacity={rowAppearance.interactionOpacity}
              onPress={() => onSelectPendingTask(pendingTask)}
              style={rowAppearance.cardStyle}
            >
              {sidebarPane ? (
                rowContent
              ) : (
                <View>
                  <View className={THREAD_LIST_ROW_CONTENT_CLASS_NAME}>{rowContent}</View>
                  {THREAD_LIST_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
                    <View className="ml-5 h-hairline bg-border-subtle" />
                  ) : null}
                </View>
              )}
            </RowPressable>
          </Menu>
        )}
      </ThreadSwipeable>
      {props.jumpHint ? <ThreadJumpHintBadge label={props.jumpHint} /> : null}
    </View>
  );
}, rowPropsEqual);

export const ThreadListRow = memo(function ThreadListRow(props: {
  readonly outline?: ThreadGroupRow | undefined;
  /** The last row under its group's heading: the connector ends here. */
  readonly groupEnd?: boolean;
  /** The group holds the selected thread, which brightens its connector. */
  readonly groupActive?: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListVariant;
  readonly hasQueuedMessages?: boolean;
  readonly snoozed?: boolean;
  readonly pinned?: boolean;
  readonly wokeAt: string | null;
  readonly snoozeWakeLabelText?: string;
  readonly timeLabel: string;
  /** The list's minute when this row last rendered; the row resolves later minutes itself. */
  readonly snoozePresetMinute: string | undefined;
  /** The thread's machine snooze presets resolved at `snoozePresetMinute`. */
  readonly resolvedSnoozePresets: ReadonlyArray<SnoozePreset> | undefined;
  readonly project: EnvironmentProject | null;
  readonly projectDisplayName: string | null;
  /** Projects whose icons the row tries, in order, when its own checkout has none. */
  readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject> | undefined;
  readonly providers: ReadonlyArray<ThreadListProvider> | undefined;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly rowLayout: SidebarRowLayout;
  readonly threadSwipes?: ThreadSwipePreferences;
  readonly pane?: "screen" | "sidebar";
  readonly showTrailingDivider?: boolean;
  readonly selected?: boolean;
  readonly selectionMode?: boolean;
  readonly multiSelected?: boolean;
  readonly onStartMultiSelect?: (thread: EnvironmentThreadShell) => void;
  readonly onToggleMultiSelect?: (thread: EnvironmentThreadShell) => void;
  readonly fullSwipeWidth?: number;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => void;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => void;
  readonly onSetThreadAutoSettle: (thread: EnvironmentThreadShell, enabled: boolean) => void;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozePresets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly pinningSupported: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly titleRegenerationSupported: boolean;
  readonly canOperateThread: boolean;
  readonly triageOnly: boolean;
  readonly canShareWithGuest: boolean;
  readonly canMoveThreads: boolean;
  /** The thread's machine has Thread groups on and this connection may change its threads. */
  readonly canGroupThreads?: boolean;
  /** The listed groups by name, for Add to group. */
  readonly threadGroups?: ReadonlyArray<ThreadGroup>;
  readonly reorderSupported?: boolean;
  readonly onMoveThread?: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => void;
  readonly canMoveUp?: boolean;
  readonly canMoveDown?: boolean;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly searchMatch?: EnvironmentThreadSearchMatch;
  readonly searchQuery?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
  /** A sample row in the layout editor: no swipe actions, context menu, or live lookups. */
  readonly preview?: boolean;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const gt = useGT();
  const m = useMessages();
  const {
    thread,
    variant,
    rowLayout,
    onSelectThread,
    onOpenThreadPullRequests,
    onDeleteThread,
    onRenameThread,
    onRegenerateThreadTitle,
    onNewThreadOnBranch,
    onSettleThread,
    onSnoozeThread,
    onUnsnoozeThread,
    onUnsettleThread,
    onArchiveThread,
    onPinThread,
    onUnpinThread,
    onSetThreadAutoSettle,
    onMoveThread,
    onStartMultiSelect,
    onToggleMultiSelect,
  } = props;
  const snoozedRow = props.snoozed === true;
  const pinnedRow = props.pinned === true;
  const selectionMode = props.selectionMode === true;
  const multiSelected = selectionMode && props.multiSelected === true;
  const inFolder = variant === "folder";
  const dormant = useSwipeRowDormant(props.activationKey);

  const { providerStack, providerIconUrl } = useMemo(() => {
    const provider = props.providers?.find(
      (candidate) =>
        candidate.instanceId ===
        (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId),
    );
    return {
      providerStack: resolveThreadListProviderStack(thread, props.providers),
      providerIconUrl: provider?.iconUrl,
    };
  }, [thread, props.providers]);

  const providerInstance = props.providerInstance;
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        iconUrl: providerIconUrl,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
      })
    : null;
  const livePr = useThreadPr(props.preview ? null : thread);
  const pr = props.preview ? presentThreadLinkedPullRequests(thread.pullRequests, m) : livePr;
  const prBadgeLabel = pr ? resolveThreadPrBadgeAction(pr, m).accessibilityLabel : null;
  const handleOpenPullRequests = useCallback(() => {
    if (pr) onOpenThreadPullRequests(thread, pr);
  }, [onOpenThreadPullRequests, pr, thread]);

  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected === true;
  const grouped = props.outline !== undefined;
  const rowAppearance = getThreadListRowAppearance(theme, sidebarPane, selected);

  const swipeContainerStyle =
    grouped && rowAppearance.swipeContainerStyle
      ? { ...rowAppearance.swipeContainerStyle, marginVertical: 0 }
      : rowAppearance.swipeContainerStyle;

  const rawStatus = resolveThreadListStatus(thread);
  const phase = resolveThreadListRowStatus(thread);
  // A retry opens a fresh socket. It is still the same outage.
  const [retrying, setRetrying] = useState<EnvironmentId | null>(null);
  const status =
    phase === "connecting" && retrying === thread.environmentId ? "reconnecting" : phase;
  const retry = status === "reconnecting" ? thread.environmentId : null;
  if (retrying !== retry) setRetrying(retry);
  const isUnread = status === "ready" && threadHasUnseenCompletion(thread);
  const showsWoke = status === "ready" && props.wokeAt !== null;
  const liveSyncing = useAtomValue(staleThreadRowEnvironmentIdsAtom, (ids) =>
    ids.has(thread.environmentId),
  );
  const syncing = !props.preview && liveSyncing;
  const statusEntry = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    monitoring:
      thread.blockedOnThreadWait !== true &&
      backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks),
    // A completion read from rows that are still checking in can be old news.
    unread: isUnread && !syncing,
  });
  const statusLabel = statusEntry && {
    ...statusEntry,
    label: statusEntry.label === null ? null : m(statusEntry.label),
  };
  const fadeCard = shouldFadeThreadRow({ status, selected });
  const livePendingSync = useAtomValue(
    threadEnvironment.pendingSyncAtom(thread.environmentId),
    (threads) => threads.has(thread.id),
  );
  const pendingSync = !props.preview && livePendingSync;
  // Busy rows already fade, and rows that ask for something or wait to send stay clear.
  const syncDimmed = syncing && status === "ready" && !pendingSync;
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const pendingLabel = gt({ context: "thread waiting to sync with its environment" })`Pending`;
  const timeLabel = pendingSync ? pendingLabel : props.timeLabel;
  const { snoozeWakeLabelText } = props;
  const liveHostPressure = useThreadHostPressureNote(thread.environmentId, thread.id);
  const hostPressure = props.preview ? null : liveHostPressure;
  const firstIssue = thread.issues?.[0];
  const issueCount = thread.issues?.length ?? 0;
  const issueBadgeLabel =
    issueCount === 1 && firstIssue
      ? gt`Open issue ${{ key: firstIssue.displayKey }}`
      : issueCount > 1
        ? gt`${plural(
            { count: issueCount },
            {
              one: part`${{ count: issueCount }} linked issue`,
              other: part`${{ count: issueCount }} linked issues`,
            },
          )}`
        : null;
  const baseAccessibilityLabel = threadListRowAccessibilityLabel(
    {
      title: thread.title,
      variant,
      woke: !pendingSync && showsWoke,
      statusLabel: pendingSync ? undefined : (statusLabel?.label ?? undefined),
      timeLabel,
      snoozeWakeLabel: snoozedRow && !pendingSync ? snoozeWakeLabelText : undefined,
      providerNameLabel,
      hasQueuedMessages: props.hasQueuedMessages === true,
      regeneratingTitle: isRegeneratingTitle,
    },
    m,
  );
  const rowAccessibilityLabel =
    hostPressure === null
      ? baseAccessibilityLabel
      : `${baseAccessibilityLabel}, ${hostPressure.title}`;

  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  const handleAcknowledgeWoke = useCallback(() => {
    if (selectionMode) {
      onToggleMultiSelect?.(thread);
      return;
    }
    if (props.preview || props.wokeAt === null) return;
    void visitThread({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, visitedAt: props.wokeAt },
    });
  }, [onToggleMultiSelect, props.preview, props.wokeAt, selectionMode, thread, visitThread]);
  // VoiceOver cannot focus buttons inside the accessible row.
  const rowAccessibilityActions = useMemo(
    () => [
      ...(prBadgeLabel && !props.preview
        ? [{ name: "openPullRequests", label: prBadgeLabel }]
        : []),
      ...(issueBadgeLabel && !props.preview
        ? [{ name: "openIssues", label: issueBadgeLabel }]
        : []),
      ...(showsWoke && !pendingSync && !props.preview
        ? [{ name: "dismissWoke", label: gt`Dismiss Woke notification` }]
        : []),
      ...(hostPressure ? [{ name: "hostPressure", label: hostPressure.title }] : []),
    ],
    [gt, hostPressure, issueBadgeLabel, pendingSync, prBadgeLabel, props.preview, showsWoke],
  );

  const handleDelete = useCallback(() => onDeleteThread(thread), [onDeleteThread, thread]);
  const handleRename = useCallback(() => onRenameThread(thread), [onRenameThread, thread]);
  const { canOperateThread, triageOnly, canShareWithGuest } = props;
  const canContinueElsewhere = props.canMoveThreads && threadCanStartHandoff(thread.handoff);
  const canMoveWorkspace =
    useCanMoveThreadWorkspace(thread.environmentId) &&
    threadCanChangeProject(thread) &&
    thread.archivedAt === null;
  const navigation = useNavigation();
  const handleOpenIssues = useCallback(() => {
    const issues = thread.issues;
    if (!issues || !firstIssue || !issueBadgeLabel) return;
    const openIssue = (issue: ThreadIssueLink) =>
      navigation.dispatch(
        StackActions.push("Issue", {
          environmentId: String(thread.environmentId),
          projectId: String(issue.projectId),
          tracker: issue.tracker,
          host: issue.host,
          scope: issue.scope,
          issueKey: issue.key,
        }),
      );
    if (issues.length === 1) return openIssue(firstIssue);
    const labels = issueChoiceLabels(issues);
    void Dialog.choose(
      issueBadgeLabel,
      issues.map((issue, index) => ({
        text: labels[index]!,
        onPress: () => openIssue(issue),
      })),
    );
  }, [firstIssue, issueBadgeLabel, navigation, thread.environmentId, thread.issues]);
  const handleRegenerateTitle = useCallback(
    () => onRegenerateThreadTitle(thread),
    [onRegenerateThreadTitle, thread],
  );
  const handleSettle = useCallback(() => onSettleThread(thread), [onSettleThread, thread]);
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  // Recycling changes identity without remounting; clear local UI directly because equality may skip the render closure.
  const rowIdentity = `${thread.environmentId}:${thread.id}`;
  const [boundIdentity, setBoundIdentity] = useState(rowIdentity);
  if (boundIdentity !== rowIdentity) {
    setBoundIdentity(rowIdentity);
    setCustomSnoozeOpen(false);
  }
  const handleSnooze = useCallback(
    (snoozedUntil: string) => onSnoozeThread(thread, snoozedUntil),
    [onSnoozeThread, thread],
  );
  const handleUnsnooze = useCallback(() => onUnsnoozeThread(thread), [onUnsnoozeThread, thread]);
  const handleUnsettle = useCallback(() => onUnsettleThread(thread), [onUnsettleThread, thread]);
  const handlePin = useCallback(() => onPinThread(thread), [onPinThread, thread]);
  const handleUnpin = useCallback(() => onUnpinThread(thread), [onUnpinThread, thread]);
  const handleSetAutoSettle = useCallback(
    (enabled: boolean) => onSetThreadAutoSettle(thread, enabled),
    [onSetThreadAutoSettle, thread],
  );
  const handleMoveUp = useCallback(() => onMoveThread?.(thread, "up"), [onMoveThread, thread]);
  const handleMoveDown = useCallback(() => onMoveThread?.(thread, "down"), [onMoveThread, thread]);
  const handleArchive = useCallback(() => onArchiveThread(thread), [onArchiveThread, thread]);

  const canUnsettle = variant === "slim";
  // The gate's only time-dependent edge is the queued-turn grace window, so its
  // expiry is known without a clock: evaluate at the message's own timestamp.
  // A gate held by runtime status has no expiry, and no clock tick opens it.
  const snoozeGateExpiryMs = props.snoozeSupported
    ? resolveThreadListSnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
    : null;
  // The window is inclusive, so wake just past it.
  const snoozeGateNowMs = useNowAfter(snoozeGateExpiryMs === null ? null : snoozeGateExpiryMs + 1);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  const swipeActions = resolveThreadListSwipeActions({
    variant,
    settlementSupported: props.settlementSupported,
    snoozeSupported: props.snoozeSupported,
    snoozable: canSnooze(thread, { now: snoozeGateNow }),
    snoozed: snoozedRow,
  });
  // List minute ticks skip unchanged rows, so a touch or swipe brings the snooze times up to date.
  const [touchedSnoozeMinute, setTouchedSnoozeMinute] = useState<string | null>(null);
  const listSnoozeMinute = props.snoozePresetMinute;
  const snoozeMinute =
    touchedSnoozeMinute !== null &&
    (listSnoozeMinute === undefined || touchedSnoozeMinute > listSnoozeMinute)
      ? touchedSnoozeMinute
      : (listSnoozeMinute ?? snoozeGateNow);
  const snoozeSecondary = swipeActions.secondary;
  const sharedSnoozePresets =
    snoozeMinute === listSnoozeMinute ? props.resolvedSnoozePresets : undefined;
  const snoozePresetSettings = props.snoozePresets;
  const snoozePresets = useMemo(
    () =>
      snoozeSecondary === "snooze" && sharedSnoozePresets
        ? sharedSnoozePresets
        : resolveThreadListSnoozePresets(
            { secondary: snoozeSecondary, now: snoozeMinute, presets: snoozePresetSettings },
            m,
          ),
    [m, sharedSnoozePresets, snoozeMinute, snoozePresetSettings, snoozeSecondary],
  );
  const refreshSnoozeMinute = () => {
    if (snoozeSecondary !== "snooze") return;
    const minute = threadListMinute(new Date().toISOString());
    if (minute > snoozeMinute) setTouchedSnoozeMinute(minute);
  };
  const snoozeMenuItems = useCallback(
    (presets: typeof snoozePresets) => [
      ...presets.map((preset) => ({
        id: `snooze:${preset.id}`,
        title: preset.label,
        subtitle: preset.whenLabel,
      })),
      { id: "snooze:custom", title: gt({ context: "custom snooze time" })`Custom…`, subtitle: "" },
    ],
    [gt],
  );
  const snoozePresetActions = useMemo(
    () => snoozeMenuItems(snoozePresets),
    [snoozeMenuItems, snoozePresets],
  );
  const reorderMenuItems = useMemo<MenuAction[]>(
    () =>
      props.reorderSupported === true
        ? [
            { id: "arrange", title: gt`Arrange threads…`, image: "line.3.horizontal" },
            {
              id: "move-up",
              title: gt`Move up`,
              image: "arrow.up",
              attributes: { disabled: props.canMoveUp !== true },
            } satisfies MenuAction,
            {
              id: "move-down",
              title: gt`Move down`,
              image: "arrow.down",
              attributes: { disabled: props.canMoveDown !== true },
            } satisfies MenuAction,
          ]
        : props.pinningSupported
          ? [{ id: "arrange", title: gt`Arrange threads…`, image: "line.3.horizontal" }]
          : [],
    [gt, props.canMoveDown, props.canMoveUp, props.pinningSupported, props.reorderSupported],
  );
  const pinMenuItems = useMemo<MenuAction[]>(
    () =>
      props.pinningSupported
        ? [
            thread.pinnedAt != null
              ? {
                  id: "unpin",
                  title: gt({ context: "verb, thread action" })`Unpin`,
                  image: "pin.slash",
                }
              : { id: "pin", title: gt({ context: "verb, thread action" })`Pin`, image: "pin" },
          ]
        : [],
    [gt, props.pinningSupported, thread.pinnedAt],
  );
  const autoSettleMenuItems = useMemo<MenuAction[]>(
    () =>
      props.autoSettleOptOutSupported
        ? [
            {
              id: "auto-settle",
              title: gt`Auto-settle behavior`,
              image: "timer",
              subactions: [
                {
                  id: "auto-settle:enabled",
                  title: gt`Follow settings`,
                  state: thread.autoSettleDisabledAt == null ? "on" : "off",
                },
                {
                  id: "auto-settle:disabled",
                  title: gt({ context: "never auto-settle this thread" })`Never`,
                  state: thread.autoSettleDisabledAt == null ? "off" : "on",
                },
              ],
            } satisfies MenuAction,
          ]
        : [],
    [gt, props.autoSettleOptOutSupported, thread.autoSettleDisabledAt],
  );
  const canTurnIntoProject = canTurnThreadIntoProject(thread);
  const groupMenuItems = useMemo<MenuAction[]>(() => {
    if (props.canGroupThreads !== true) return [];
    const joinable = (props.threadGroups ?? []).filter((group) => group.id !== thread.group?.id);
    const grouped = thread.group != null;
    // iOS menus hold three levels, so a grouped thread's moves and removal share one submenu.
    if (grouped && Platform.OS === "ios") {
      return [
        {
          id: "group-menu",
          title: gt({ context: "submenu, a thread's group actions" })`Group`,
          image: "list.bullet.indent",
          subactions: [
            ...joinable.map((group) => ({ id: `group:join:${group.id}`, title: group.name })),
            { id: "group:new", title: gt`New group…`, image: "plus" },
            { id: "group:remove", title: gt`Remove from group`, image: "minus" },
          ],
        },
      ];
    }
    const title = grouped
      ? gt({ context: "submenu, moves a thread into another thread group" })`Move to group`
      : gt({ context: "submenu, adds a thread to a thread group" })`Add to group`;
    return [
      joinable.length === 0
        ? { id: "group:new", title: `${title}…`, image: "list.bullet.indent" }
        : {
            id: "group-menu",
            title,
            image: "list.bullet.indent",
            subactions: [
              ...joinable.map((group) => ({ id: `group:join:${group.id}`, title: group.name })),
              { id: "group:new", title: gt`New group…`, image: "plus" },
            ],
          },
      ...(grouped ? [{ id: "group:remove", title: gt`Remove from group`, image: "minus" }] : []),
    ];
  }, [gt, props.canGroupThreads, props.threadGroups, thread.group]);
  const canMarkUnread = canMarkThreadUnread(thread);
  const secondaryMetaItems = useMemo<MenuAction[]>(
    () => [
      ...(canMarkUnread
        ? [{ id: "mark-unread", title: gt`Mark unread`, image: "envelope.badge" }]
        : []),
      ...buildThreadTitleRegenerationMenuItems(
        {
          supported: props.titleRegenerationSupported,
          isRegenerating: isRegeneratingTitle,
        },
        m,
      ),
    ],
    [canMarkUnread, gt, m, props.titleRegenerationSupported, isRegeneratingTitle],
  );
  const menuActions = useMemo<MenuAction[]>(() => {
    const localized = (action: UnresolvedMenuAction): MenuAction => ({
      ...action,
      title: m(action.title),
    });
    const quickTail: MenuAction[] = [
      ...(onStartMultiSelect
        ? [
            {
              id: "select",
              title: gt({ context: "verb, enters multi-select mode for threads" })`Select`,
              image: "checkmark.circle",
            },
          ]
        : []),
      {
        id: "rename",
        title: gt({ context: "verb, thread action" })`Rename`,
        image: "square.and.pencil",
      },
    ];
    // iOS MenuView encodes only three menu levels, so More > Organize > group
    // submenu would lose its children there.
    const groupsUnderMore = Platform.OS === "ios";
    const organizeBase: MenuAction[] = [
      ...(groupsUnderMore ? [] : groupMenuItems),
      ...(canMoveWorkspace
        ? [
            {
              id: "move-workspace",
              title: gt`Move to project…`,
              image: "folder",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(canTurnIntoProject
        ? [
            {
              id: "turn-into-project",
              title: gt`Turn into project`,
              image: "folder.badge.plus",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(thread.branch
        ? [
            {
              id: "new-thread-on-branch",
              title: getThreadListNewBranchMenuTitle(thread.branch, m),
              image: "square.and.pencil",
            },
          ]
        : []),
    ];
    const handOffActions: MenuAction[] = [
      ...(canContinueElsewhere
        ? [
            {
              id: "continue-elsewhere",
              title: gt`Continue on another machine`,
              image: "arrow.up.right",
              // The server refuses a move while a turn runs.
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(canShareWithGuest
        ? [{ id: "share-guest", title: gt`Share with guest`, image: "person.badge.plus" }]
        : []),
    ];
    const copyActions: MenuAction[] = [
      { id: "copy-thread", title: gt`Copy thread`, image: "text.bubble" },
      { id: "copy-thread-id", title: gt`Copy thread ID`, image: "doc.on.doc" },
    ];
    const archiveAction = localized(LEGACY_MENU_ACTIONS[0]!);
    const shared = {
      secondary: groupsUnderMore ? [...secondaryMetaItems, ...groupMenuItems] : secondaryMetaItems,
      handOff: handOffActions,
    };
    const trailingWithArchive = [...copyActions, ...autoSettleMenuItems, archiveAction];
    if (snoozedRow) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [localized(SNOOZED_MENU_ACTIONS[0]!), ...quickTail],
          organize: organizeBase,
          trailing: trailingWithArchive,
          destructive: [localized(SNOOZED_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    if (!props.settlementSupported) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [archiveAction, ...pinMenuItems, ...quickTail],
          organize: [...organizeBase, ...reorderMenuItems],
          trailing: copyActions,
          destructive: [localized(LEGACY_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    if (canUnsettle) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [localized(SLIM_MENU_ACTIONS[0]!), ...pinMenuItems, ...quickTail],
          organize: [
            ...organizeBase,
            ...reorderMenuItems.filter(
              (action) => action.id !== "move-up" && action.id !== "move-down",
            ),
          ],
          trailing: trailingWithArchive,
          destructive: [localized(SLIM_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    return layoutThreadListRowMenuActions(
      {
        ...shared,
        direct: [
          localized(CARD_MENU_ACTIONS[0]!),
          ...(swipeActions.secondary === "snooze"
            ? [
                {
                  id: "snooze",
                  title: gt({ context: "verb, thread action" })`Snooze`,
                  image: "clock",
                  subactions: snoozePresetActions,
                },
              ]
            : []),
          ...pinMenuItems,
          ...quickTail,
        ],
        organize: [...organizeBase, ...reorderMenuItems],
        trailing: trailingWithArchive,
        destructive: [localized(CARD_MENU_ACTIONS[1]!)],
      },
      m,
    );
  }, [
    autoSettleMenuItems,
    canShareWithGuest,
    canContinueElsewhere,
    canMoveWorkspace,
    canTurnIntoProject,
    groupMenuItems,
    onStartMultiSelect,
    thread.runtime,
    canUnsettle,
    pinMenuItems,
    props.settlementSupported,
    reorderMenuItems,
    secondaryMetaItems,
    snoozePresetActions,
    snoozedRow,
    gt,
    m,
    swipeActions.secondary,
    thread.branch,
  ]);
  const handleMenuAction = useCallback(
    (
      { nativeEvent }: { readonly nativeEvent: { readonly event: string } },
      displayedPresets = snoozePresets,
    ) => {
      if (nativeEvent.event === "select") {
        onStartMultiSelect?.(thread);
        return;
      }
      if (nativeEvent.event === "new-thread-on-branch") onNewThreadOnBranch(thread);
      if (nativeEvent.event === "group:new") addThreadToNewGroup(thread, m);
      if (nativeEvent.event === "group:remove") removeThreadFromGroup(thread, m);
      if (nativeEvent.event.startsWith("group:join:")) {
        const id = nativeEvent.event.slice("group:join:".length);
        joinThreadGroup(thread, id, m);
      }
      if (nativeEvent.event === "settle") handleSettle();
      if (nativeEvent.event === "unsettle") handleUnsettle();
      if (nativeEvent.event === "unsnooze") handleUnsnooze();
      if (nativeEvent.event === "pin") handlePin();
      if (nativeEvent.event === "unpin") handleUnpin();
      if (nativeEvent.event === "auto-settle:enabled") handleSetAutoSettle(true);
      if (nativeEvent.event === "auto-settle:disabled") handleSetAutoSettle(false);
      if (nativeEvent.event === "arrange") appAtomRegistry.set(threadArrangementOpenAtom, true);
      if (nativeEvent.event === "move-up") handleMoveUp();
      if (nativeEvent.event === "move-down") handleMoveDown();
      if (nativeEvent.event === "archive") handleArchive();
      if (nativeEvent.event === "rename") handleRename();
      if (nativeEvent.event === "regenerate-title") handleRegenerateTitle();
      if (nativeEvent.event === "turn-into-project") void turnThreadIntoProject(thread);
      if (nativeEvent.event === "mark-unread") {
        void markThreadUnread({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        }).then((result) => {
          if (result._tag === "Success") return;
          const error = squashAtomCommandFailure(result);
          Dialog.alert(
            m(msg("Could not mark thread unread")),
            (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
              m(msg("The thread could not be marked unread.")),
          );
        });
      }
      if (nativeEvent.event === "copy-thread") {
        const target = threadChipCopyTarget(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.title,
          undefined,
          m,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, gt`Try copying this thread again.`);
        });
      }
      if (nativeEvent.event === "copy-thread-id") {
        copyTextWithHaptic(thread.id, { target: "thread-id" });
      }
      if (nativeEvent.event === "share-guest") {
        navigation.navigate("ThreadGuestShare", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "move-workspace") {
        navigation.navigate("ThreadWorkspace", {
          environmentId: thread.environmentId,
          threadId: thread.id,
          mode: "project",
        });
      }
      if (nativeEvent.event === "continue-elsewhere") {
        navigation.navigate("ThreadHandoff", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "delete") handleDelete();
      if (nativeEvent.event === "snooze:custom") {
        setCustomSnoozeOpen(true);
        return;
      }
      const snoozeSelection = resolveThreadListSnoozeMenuSelection({
        event: nativeEvent.event,
        displayedPresets,
        now: new Date(),
        presets: props.snoozePresets,
        resolve: m,
      });
      if (snoozeSelection._tag === "selected") {
        handleSnooze(snoozeSelection.preset.snoozedUntil);
      } else if (snoozeSelection._tag === "expired") {
        Dialog.alert(
          gt`Could not snooze thread`,
          gt`That snooze time has passed. Choose another time.`,
        );
      }
    },
    [
      gt,
      m,
      onNewThreadOnBranch,
      onStartMultiSelect,
      thread,
      navigation,
      handleArchive,
      handleDelete,
      handleRegenerateTitle,
      handleRename,
      handleMoveDown,
      handleMoveUp,
      handlePin,
      handleSettle,
      handleSnooze,
      handleSetAutoSettle,
      handleUnpin,
      handleUnsettle,
      handleUnsnooze,
      markThreadUnread,
      setCustomSnoozeOpen,
      snoozePresets,
      props.snoozePresets,
    ],
  );
  const defaultAction = useMemo(() => {
    if (swipeActions.primary === "archive") {
      return {
        accessibilityLabel: gt`Archive ${{ title: thread.title }}`,
        tone: "done" as const,
        icon: "archivebox" as const,
        label: gt({ context: "verb, thread action" })`Archive`,
        onPress: handleArchive,
      };
    }
    if (swipeActions.primary === "unsnooze") {
      return {
        accessibilityLabel: gt`Wake ${{ title: thread.title }} now`,
        tone: "back" as const,
        icon: "clock" as const,
        label: gt({ context: "verb, thread action" })`Wake`,
        onPress: handleUnsnooze,
      };
    }
    return swipeActions.primary === "unsettle"
      ? {
          accessibilityLabel: gt`Un-settle ${{ title: thread.title }}`,
          tone: "back" as const,
          icon: "arrow.uturn.backward" as const,
          label: gt({ context: "verb, thread action" })`Un-settle`,
          onPress: handleUnsettle,
        }
      : {
          accessibilityLabel: gt`Settle ${{ title: thread.title }}`,
          tone: "done" as const,
          icon: "checkmark" as const,
          label: gt({ context: "verb, thread action" })`Settle`,
          onPress: handleSettle,
        };
  }, [
    gt,
    handleArchive,
    handleSettle,
    handleUnsettle,
    handleUnsnooze,
    swipeActions.primary,
    thread.title,
  ]);
  const pulls = resolveThreadSwipeStages(
    swipeActions,
    props.threadSwipes,
    thread,
    canOperateThread,
    props.pinningSupported,
  );
  function swipeAction(id: ThreadSwipeAction): SwipeAction {
    if (id === swipeActions.primary) return defaultAction;
    if (id === "snooze") {
      const title = gt`Snooze until`;
      return {
        accessibilityLabel: gt`Choose when to snooze ${{ title: thread.title }}`,
        tone: "later",
        icon: "clock" as const,
        label: gt({ context: "verb, thread action" })`Snooze`,
        menu: { actions: snoozePresetActions, onPressAction: handleMenuAction, title },
        onPress: () => {
          // A screen reader gets here without the touch that brings the row's snooze times up to date.
          const presets = resolveThreadListSnoozePresets(
            {
              secondary: snoozeSecondary,
              now: threadListMinute(new Date().toISOString()),
              presets: snoozePresetSettings,
            },
            m,
          );
          return Dialog.choose(
            title,
            snoozeMenuItems(presets).map((item) => ({
              text: [item.title, item.subtitle].filter(Boolean).join(" · "),
              onPress: () => handleMenuAction({ nativeEvent: { event: item.id } }, presets),
            })),
          );
        },
      };
    }
    const [label, icon] =
      id === "pin"
        ? ([gt({ context: "verb, thread action" })`Pin`, "pin"] as const)
        : id === "unpin"
          ? ([gt({ context: "verb, thread action" })`Unpin`, "pin.slash"] as const)
          : id === "copy-thread"
            ? ([gt`Copy`, "text.bubble"] as const)
            : ([
                gt({ context: "short swipe button to mark a thread unread" })`Unread`,
                "envelope.badge",
              ] as const);
    const name =
      id === "copy-thread" ? gt`Copy thread` : id === "mark-unread" ? gt`Mark unread` : label;
    return {
      label,
      icon,
      tone: id === "copy-thread" ? "copy" : id === "mark-unread" ? "mark" : "keep",
      accessibilityLabel: `${name}, ${thread.title}`,
      onPress: () => handleMenuAction({ nativeEvent: { event: id } }),
    };
  }
  const canUseMenu =
    canOperateThread || (triageOnly && TRIAGE_MENU_ACTION_IDS.has(swipeActions.primary));
  const rowMenuActions = triageOnly
    ? menuActions.filter((action) => TRIAGE_MENU_ACTION_IDS.has(action.id ?? ""))
    : menuActions;
  const pullActions = pulls.stages.map(swipeAction);
  const stripActions: SwipeAction[] =
    pulls.strip.length === 0
      ? []
      : [
          ...pulls.strip.map(swipeAction),
          {
            accessibilityLabel: gt`More actions for ${{ title: thread.title }}`,
            icon: "ellipsis",
            label: gt({ context: "button, opens a thread's other actions" })`More`,
            tone: "copy",
            menu: { actions: rowMenuActions, onPressAction: handleMenuAction },
          },
        ];

  const projectIconFallbacks = props.projectIconFallbacks ?? [];
  const preview = useThreadRowPreview({ environmentId: thread.environmentId, threadId: thread.id });
  const titleColor = selected
    ? selectedThreadRowColors.foregroundClassName
    : rowAppearance.foregroundClassName;
  const rowItemContent: ThreadRowItemContent = {
    environmentId: thread.environmentId,
    title: thread.title,
    titleClassName: cn(
      "text-base",
      isUnread && "font-t3-medium",
      titleColor,
      isRegeneratingTitle && "opacity-55",
    ),
    project: props.project,
    projectDisplayName: props.projectDisplayName,
    projectIconFallbacks,
    branch: thread.branch,
    isWorktree: Boolean(thread.worktreePath?.trim()),
    issues: thread.issues,
    issueAction:
      !props.preview && !selectionMode && issueBadgeLabel
        ? { label: issueBadgeLabel, onPress: handleOpenIssues }
        : null,
    pr,
    pullRequestAction:
      !props.preview && !selectionMode && prBadgeLabel
        ? { label: prBadgeLabel, onPress: handleOpenPullRequests }
        : null,
    environmentLabel: props.environmentLabel,
    environmentMachine: props.environmentMachine,
    agents: providerInstance
      ? {
          instance: providerInstance,
          iconUrl: providerIconUrl,
          earlier: providerStack.slice(0, -1),
        }
      : null,
    subagents: thread.runningSubagentCount ?? 0,
    timeLabel,
    activity: resolveThreadRowActivity({
      status,
      pendingRuntimeRequest: thread.source.pendingRuntimeRequest,
      reply: currentThreadRowPreviewText(thread, preview),
      lastError: thread.runtime?.lastError ?? null,
      goal: thread.goal?.objective ?? null,
      runningSubagentCount: thread.runningSubagentCount ?? 0,
    }),
    metrics,
    tone: {
      text: selected
        ? selectedThreadRowColors.mutedForegroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      icon: selected
        ? selectedThreadRowColors.mutedIconTintClassName
        : rowAppearance.tertiaryIconTintClassName,
      mutedIcon: rowAppearance.mutedIconTintClassName,
      time: selected
        ? selectedThreadRowColors.foregroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      activity: selected
        ? selectedThreadRowColors.mutedForegroundClassName
        : sidebarPane
          ? "text-drawer-foreground-muted"
          : "text-foreground-secondary",
      providerSurfaceColor: rowAppearance.providerIconSurfaceColor,
    },
  };
  const showsError =
    (rawStatus === "failed" || rawStatus === "limited") && Boolean(thread.runtime?.lastError);
  const hasTopTrailing = Boolean(props.hasQueuedMessages || pinnedRow || hostPressure);
  const statusKey = pendingSync
    ? "pending"
    : showsWoke
      ? "woke"
      : status === "approval"
        ? "review"
        : status === "input" || status === "action" || status === "request"
          ? "answer"
          : isUnread
            ? "unread"
            : status === "failed" || status === "limited" || !statusEntry
              ? ""
              : status === "preparing"
                ? "working"
                : status;
  const statusShown = pendingSync ? (
    <Text className={cn("text-xs", rowItemContent.tone.time)}>{pendingLabel}</Text>
  ) : showsWoke ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      value={{ kind: "woke", onDismiss: handleAcknowledgeWoke }}
    />
  ) : status === "approval" || status === "input" || status === "action" || status === "request" ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      value={{ kind: "needs-you", verb: status === "approval" ? "review" : "answer" }}
    />
  ) : isUnread ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      value={{ kind: "unread" }}
    />
  ) : status === "failed" || status === "limited" ? undefined : statusEntry ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      value={{
        kind: "run",
        label: statusEntry,
        // The words of a connection are on the line below. Here they would push the title to wrap.
        quiet:
          status === "preparing" ||
          status === "working" ||
          rowItemContent.activity?.kind === "connection",
        timerStartedAt:
          status === "preparing" || status === "working"
            ? resolveThreadWorkingStartedAt(thread)
            : status === "waiting"
              ? (thread.latestRun?.completedAt ?? null)
              : null,
      }}
    />
  ) : null;
  const isCard = variant === "card" || props.outline !== undefined;
  const showsStatus = isCard || (inFolder && statusShown !== null);
  // The end of the row: its status, or for a row on one line without one its time.
  const swappedEnd = useRowEndSwap(
    showsStatus ? statusKey : "time",
    showsStatus ? (
      !isCard && fadeCard ? (
        <View style={FADED_CARD_STYLE}>{statusShown}</View>
      ) : (
        statusShown
      )
    ) : !pendingSync && snoozedRow && snoozeWakeLabelText !== undefined ? (
      <View className="flex-row items-center gap-1">
        <SymbolView
          name="alarm"
          size={14}
          tintColorClassName={
            selected ? selectedThreadRowColors.mutedIconTintClassName : "accent-foreground-muted"
          }
          type="monochrome"
        />
        <Text
          className={cn(
            "text-xs tabular-nums",
            selected ? selectedThreadRowColors.mutedForegroundClassName : "text-foreground-muted",
          )}
        >
          {snoozeWakeLabelText}
        </Text>
      </View>
    ) : (
      <Text
        className={cn(
          "text-xs tabular-nums",
          selected
            ? selectedThreadRowColors.mutedForegroundClassName
            : rowAppearance.tertiaryForegroundClassName,
        )}
      >
        {timeLabel}
      </Text>
    ),
  );
  const rowEnd =
    pinnedRow &&
    showsStatus &&
    (statusKey === "working" || rowItemContent.activity?.kind === "connection") ? (
      <View className="min-w-16 items-end">{swappedEnd}</View>
    ) : (
      swappedEnd
    );
  const replacesProjectIcon =
    selectionMode &&
    !grouped &&
    Boolean(props.project) &&
    VISIBLE_ROW_LINES.some((line) => rowLayout[line].some((token) => token.id === "projectIcon"));
  const checkboxSize =
    replacesProjectIcon ||
    (selectionMode && variant !== "card" && !inFolder && Boolean(props.project))
      ? 24
      : 22;
  const selectionCheckbox = selectionMode ? (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      className="justify-center"
      style={
        variant === "card" && !replacesProjectIcon ? { height: metrics.titleLineHeight } : undefined
      }
    >
      <View
        className={cn(
          "items-center justify-center",
          multiSelected ? "border-primary bg-primary" : "border-secondary-border bg-transparent",
        )}
        style={{
          width: checkboxSize,
          height: checkboxSize,
          borderRadius: checkboxSize / 2,
          borderWidth: 1.75,
        }}
      >
        {multiSelected ? (
          <SymbolView
            name="checkmark"
            size={12}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
            weight="bold"
          />
        ) : null}
      </View>
    </View>
  ) : null;

  const cardContent = (
    <ThreadRowLines
      content={rowItemContent}
      layout={
        props.outline ? threadGroupRowLayout(props.outline.differences, rowLayout) : rowLayout
      }
      projectIconReplacement={replacesProjectIcon ? selectionCheckbox : undefined}
      error={
        showsError
          ? {
              text: thread.runtime?.lastError ?? "",
              className: selected
                ? selectedThreadRowColors.mutedForegroundClassName
                : status === "limited"
                  ? "text-warning-foreground"
                  : "text-danger-foreground",
            }
          : null
      }
      topTrailing={
        hasTopTrailing ? (
          <>
            {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
            {pinnedRow ? (
              <SymbolView
                name="pin"
                size={14}
                tintColorClassName={
                  selected
                    ? selectedThreadRowColors.mutedIconTintClassName
                    : rowAppearance.mutedIconTintClassName
                }
                type="monochrome"
              />
            ) : null}
            {hostPressure ? (
              <ThreadHostPressureIcon
                note={hostPressure}
                tintColorClassName={
                  selected ? selectedThreadRowColors.iconTintClassName : "accent-warning-foreground"
                }
              />
            ) : null}
          </>
        ) : undefined
      }
      status={rowEnd}
      belowTitle={
        props.searchMatch ? (
          <ThreadSearchMatchExcerpt
            sidebar={sidebarPane}
            match={props.searchMatch}
            query={props.searchQuery ?? ""}
            selected={selected}
          />
        ) : null
      }
    />
  );

  // Keep one View around ThreadRowLines so sync/busy opacity changes do not remount its subtree mid-tap.
  const dimmedCardContent = (
    <Animated.View
      style={[
        fadeCard ? FADED_CARD_STYLE : { opacity: syncDimmed ? SYNC_DIMMED_OPACITY : 1 },
        ROW_FADE,
      ]}
    >
      {cardContent}
    </Animated.View>
  );

  const fadedCardContent = props.outline ? (
    <View>
      <View className="pl-3" style={{ marginLeft: metrics.projectTileSize }}>
        {dimmedCardContent}
        {snoozedRow && snoozeWakeLabelText ? (
          <Text className={cn("text-xs", rowItemContent.tone.text)}>{snoozeWakeLabelText}</Text>
        ) : null}
      </View>
    </View>
  ) : (
    dimmedCardContent
  );

  const selectableCardContent =
    selectionMode && !replacesProjectIcon ? (
      <View className="flex-row items-start gap-3">
        {selectionCheckbox}
        <View className="min-w-0 flex-1">{fadedCardContent}</View>
      </View>
    ) : (
      fadedCardContent
    );

  const showsSlimIssues =
    Boolean(firstIssue) && !rowLayout.hidden.some((token) => token.id === "issues");
  const slimAccessibilityActions = useMemo(
    () => [
      ...(showsSlimIssues && issueBadgeLabel && !props.preview
        ? [{ name: "openIssues", label: issueBadgeLabel }]
        : []),
      ...(inFolder && showsWoke && !pendingSync && !props.preview
        ? [{ name: "dismissWoke", label: gt`Dismiss Woke notification` }]
        : []),
      ...(hostPressure ? [{ name: "hostPressure", label: hostPressure.title }] : []),
    ],
    [
      gt,
      hostPressure,
      inFolder,
      issueBadgeLabel,
      pendingSync,
      props.preview,
      showsSlimIssues,
      showsWoke,
    ],
  );

  const selectionHint = multiSelected ? gt`Deselects this thread.` : gt`Selects this thread.`;
  const rowBackgroundClassName = rowAppearance.className;
  const cardStyle =
    multiSelected && !selected
      ? { ...rowAppearance.cardStyle, backgroundColor: theme["--color-thread-hover"] }
      : rowAppearance.cardStyle;
  const slimStyle =
    multiSelected && !selected
      ? { ...rowAppearance.style, backgroundColor: theme["--color-thread-hover"] }
      : rowAppearance.style;

  // Without a swipeable, Pressable treats a drag across the row as a tap.
  const pressStartX = useRef<number | null>(null);
  const rowPress = (close: () => void) => ({
    onPressIn:
      pullActions.length === 0
        ? (event: GestureResponderEvent) => {
            pressStartX.current = event.nativeEvent.pageX;
          }
        : undefined,
    onPress: (event: GestureResponderEvent) => {
      if (
        pullActions.length === 0 &&
        pressStartX.current !== null &&
        Math.abs(event.nativeEvent.pageX - pressStartX.current) > 8
      )
        return;
      close();
      if (selectionMode) onToggleMultiSelect?.(thread);
      else onSelectThread(thread);
    },
  });
  // iOS exposes the menu around the row to VoiceOver, not the row, so both carry the actions.
  const rowAccessibility = (swipe?: ThreadSwipeAccessibility) => ({
    accessibilityActions: [
      ...(isCard ? rowAccessibilityActions : slimAccessibilityActions),
      ...(swipe?.accessibilityActions ?? []),
    ],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === "openPullRequests") handleOpenPullRequests();
      if (event.nativeEvent.actionName === "openIssues") handleOpenIssues();
      if (event.nativeEvent.actionName === "dismissWoke") handleAcknowledgeWoke();
      if (event.nativeEvent.actionName === "hostPressure" && hostPressure) {
        showThreadHostPressureNote(hostPressure);
      }
      swipe?.onAccessibilityAction(event);
    },
  });
  const rowContent = (close: () => void, accessibility?: ReturnType<typeof rowAccessibility>) =>
    isCard ? (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        className={cn(
          rowBackgroundClassName,
          grouped && "min-h-[44px] justify-center android:min-h-[48px]",
        )}
        accessibilityHint={
          selectionMode ? selectionHint : props.preview ? undefined : gt`Opens the thread`
        }
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        accessibilityState={selectionMode ? { checked: multiSelected } : { selected }}
        {...accessibility}
        {...rowPress(close)}
        style={cardStyle}
      >
        {props.outline?.color ? (
          <ThreadGroupTint color={props.outline.color} end={props.groupEnd === true} />
        ) : null}
        {grouped ? (
          <ThreadGroupRail
            end={props.groupEnd === true}
            active={props.groupActive === true}
            sidebarPane={sidebarPane}
            tileSize={metrics.projectTileSize}
          />
        ) : null}
        {sidebarPane ? (
          selectableCardContent
        ) : (
          <View>
            <View className={THREAD_LIST_ROW_CONTENT_CLASS_NAME}>{selectableCardContent}</View>
            {THREAD_LIST_ROW_DIVIDERS &&
            props.showTrailingDivider !== false &&
            (!grouped || props.groupEnd) ? (
              <View className="ml-5 h-hairline bg-border-subtle" />
            ) : null}
          </View>
        )}
      </RowPressable>
    ) : (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        accessibilityHint={
          selectionMode ? selectionHint : props.preview ? undefined : gt`Opens the thread`
        }
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        accessibilityState={selectionMode ? { checked: multiSelected } : { selected }}
        {...accessibility}
        className={rowBackgroundClassName}
        {...rowPress(close)}
        style={slimStyle}
      >
        <Animated.View
          style={[{ opacity: syncDimmed ? SYNC_DIMMED_OPACITY : 1 }, ROW_FADE]}
          className={cn(
            "flex-row items-center",
            inFolder ? "gap-2" : "gap-3",
            inFolder
              ? cn(
                  "min-h-[38px] py-1.5",
                  sidebarPane
                    ? THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME
                    : THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
                )
              : cn("min-h-[44px] py-2", THREAD_LIST_ROW_CONTENT_CLASS_NAME, sidebarPane && "px-3"),
          )}
        >
          {selectionMode && !inFolder && props.project ? (
            <View className="items-center" style={{ width: metrics.projectTileSize }}>
              {selectionCheckbox}
            </View>
          ) : (
            <>
              {selectionCheckbox}
              {!inFolder &&
              props.project &&
              !rowLayout.hidden.some((token) => token.id === "projectIcon") ? (
                // A put-away row keeps the tile's column but shows a small icon in it.
                <View
                  className={cn("items-center", !(selected && snoozedRow) && "opacity-50")}
                  style={{ width: metrics.projectTileSize }}
                >
                  <ProjectFavicon
                    environmentId={thread.environmentId}
                    faviconPath={props.project.faviconPath}
                    projectIcon={props.project.projectIcon}
                    size={metrics.projectIconSize}
                    projectTitle={props.project.title}
                    workspaceRoot={props.project.workspaceRoot}
                    fallbackProjects={projectIconFallbacks}
                  />
                </View>
              ) : null}
            </>
          )}
          <View className="min-w-0 flex-1">
            <Text
              className={cn(
                "text-base",
                inFolder && isUnread && "font-t3-medium",
                inFolder || selected ? titleColor : rowAppearance.mutedForegroundClassName,
                isRegeneratingTitle && "opacity-55",
                inFolder && fadeCard && "opacity-90",
              )}
              numberOfLines={1}
            >
              {thread.title}
            </Text>
            {!inFolder && providerNameLabel ? (
              <Text
                className={cn(
                  "text-xs",
                  selected
                    ? selectedThreadRowColors.mutedForegroundClassName
                    : rowAppearance.tertiaryForegroundClassName,
                )}
                ellipsizeMode="middle"
                numberOfLines={1}
              >
                {providerNameLabel}
              </Text>
            ) : null}
            {props.searchMatch ? (
              <ThreadSearchMatchExcerpt
                sidebar={sidebarPane}
                match={props.searchMatch}
                query={props.searchQuery ?? ""}
                selected={selected}
              />
            ) : null}
          </View>
          {pinnedRow ? (
            <SymbolView
              name="pin"
              size={14}
              tintColorClassName={
                selected
                  ? selectedThreadRowColors.mutedIconTintClassName
                  : rowAppearance.mutedIconTintClassName
              }
              type="monochrome"
            />
          ) : null}
          {hostPressure ? (
            <ThreadHostPressureIcon
              note={hostPressure}
              tintColorClassName={
                selected ? selectedThreadRowColors.iconTintClassName : "accent-warning-foreground"
              }
            />
          ) : null}
          {showsSlimIssues
            ? threadRowItemNode({ id: "issues", form: null, key: "issues" }, rowItemContent, m)
            : null}
          {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
          {rowEnd}
        </Animated.View>
      </RowPressable>
    );

  if (props.preview || selectionMode || !canUseMenu)
    return (
      <View style={swipeContainerStyle}>
        {rowContent(() => {}, selectionMode ? undefined : rowAccessibility())}
      </View>
    );

  const withMenu = (close: () => void, swipe?: ThreadSwipeAccessibility) => {
    const accessibility = rowAccessibility(swipe);
    return (
      <Menu
        {...accessibility}
        accessibilityLabel={rowAccessibilityLabel}
        actions={rowMenuActions}
        onPressAction={handleMenuAction}
        shouldOpenOnLongPress
      >
        {rowContent(close, accessibility)}
      </Menu>
    );
  };
  return (
    <View collapsable={false} onTouchStart={refreshSnoozeMinute}>
      {customSnoozeOpen && (
        <CustomSnoozeSheet onClose={() => setCustomSnoozeOpen(false)} onSnooze={handleSnooze} />
      )}
      {pullActions.length === 0 ? (
        <View style={swipeContainerStyle}>{withMenu(() => {})}</View>
      ) : (
        <ThreadSwipeable
          dormant={dormant}
          threadKey={`${thread.environmentId}:${thread.id}`}
          backgroundColor={rowAppearance.swipeBackgroundColor}
          containerStyle={swipeContainerStyle}
          enableTrackpadSwipe
          actions={pullActions}
          strip={stripActions}
          fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
          listAnimatesLayout
          onSwipeableClose={props.onSwipeableClose}
          onSwipeableWillOpen={(methods) => {
            refreshSnoozeMinute();
            props.onSwipeableWillOpen(methods);
          }}
          resetKey={`${thread.environmentId}:${thread.id}:${variant}:${snoozedRow}:${thread.settledAt}:${thread.unsettledAt}:${thread.snoozedUntil}:${thread.pinnedAt}:${pulls.stages.join()}`}
          simultaneousWith={props.simultaneousSwipeGesture}
        >
          {withMenu}
        </ThreadSwipeable>
      )}
    </View>
  );
}, rowPropsEqual);

export type ThreadRowMetrics = ReturnType<typeof useThreadRowMetrics>;

export function useThreadRowMetrics() {
  const { fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const metadataTypography = useScaledTextRole("label");
  // Android's nonlinear system text scaling can differ from the fontScale estimate.
  const [androidTitleLineHeight, setTitleLineHeight] = useState(
    titleTypography.lineHeight * fontScale,
  );
  const titleLineHeight =
    Platform.OS === "android" ? androidTitleLineHeight : titleTypography.lineHeight * fontScale;
  return {
    titleLineHeight,
    metadataLineHeight: metadataTypography.lineHeight * fontScale,
    projectIconSize: titleTypography.fontSize * 1.25 * fontScale,
    /** The icon that leads a two-line row, as tall as its text. */
    projectTileSize: Math.round(titleTypography.fontSize * 2.25 * fontScale),
    machineIconSize: metadataTypography.fontSize * fontScale,
    onTitleTextLayout:
      Platform.OS === "android"
        ? ({ nativeEvent }: TextLayoutEvent) => {
            const firstLine = nativeEvent.lines[0];
            if (firstLine && Math.abs(firstLine.height - titleLineHeight) > 0.5) {
              setTitleLineHeight(firstLine.height);
            }
          }
        : undefined,
  };
}

/** What a thread row shows for each layout item, so the list and the settings preview match. */
export interface ThreadRowItemContent {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly titleClassName: string;
  readonly project:
    | (Pick<
        ComponentProps<typeof ProjectFavicon>,
        "faviconPath" | "projectIcon" | "workspaceRoot"
      > & {
        readonly title: string;
      })
    | null;
  readonly projectDisplayName: string | null;
  readonly projectIconFallbacks?: ComponentProps<typeof ProjectFavicon>["fallbackProjects"];
  readonly branch: string | null;
  readonly isWorktree?: boolean;
  readonly issues: ReadonlyArray<{ readonly displayKey: string }> | undefined;
  /** Makes the linked issue badge a button; the settings preview leaves it inert. */
  readonly issueAction?: { readonly label: string; readonly onPress: () => void } | null;
  readonly pr: ThreadPrPresentation | null;
  /** Makes the pull request badge a button; the settings preview leaves it inert. */
  readonly pullRequestAction?: { readonly label: string; readonly onPress: () => void } | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind | undefined;
  readonly agents: {
    readonly instance: ThreadRowProviderInstance;
    readonly iconUrl: string | null | undefined;
    /** Providers the thread was handed off from, oldest first. */
    readonly earlier?: ReadonlyArray<ThreadListProvider>;
  } | null;
  /** Subagents the thread is running. */
  readonly subagents: number;
  readonly timeLabel: string;
  readonly activity: ThreadRowActivity | null;
  readonly metrics: ThreadRowMetrics;
  readonly tone: {
    readonly text: string;
    readonly icon: string;
    readonly mutedIcon: string;
    readonly time: string;
    readonly activity: string;
    readonly providerSurfaceColor: string | undefined;
  };
}

function ThreadWorktreeSymbol(props: {
  readonly size: number;
  readonly tintColorClassName: string;
}) {
  const badgeSize = Math.max(7, Math.round((9 * props.size) / 16));
  return (
    <View style={{ width: props.size, height: props.size }}>
      <SymbolView
        name="folder"
        size={props.size}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
      <View
        className="absolute"
        style={{ right: -Math.round(props.size / 6), bottom: -Math.round(props.size / 6) }}
      >
        <SymbolView
          name="arrow.triangle.branch"
          size={badgeSize}
          tintColorClassName={props.tintColorClassName}
          type="monochrome"
        />
      </View>
    </View>
  );
}

/** Null when the thread has nothing to show for the item. */
export function threadRowItemNode(
  token: SidebarRowToken,
  content: ThreadRowItemContent,
  m: M = mFallback,
  /** `leading` draws the project icon as the tile beside the row's lines. */
  options: { readonly leading?: boolean } = {},
): ReactNode {
  const { metrics, tone, project, pr, agents } = content;
  switch (token.id) {
    case "title":
      return (
        <Text
          className={content.titleClassName}
          numberOfLines={token.form === "truncate" ? 1 : 2}
          onTextLayout={metrics.onTitleTextLayout}
        >
          {content.title}
        </Text>
      );
    case "projectIcon":
      return project ? (
        <ProjectFavicon
          environmentId={content.environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={options.leading ? metrics.projectTileSize : metrics.projectIconSize}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          fallbackProjects={content.projectIconFallbacks ?? []}
        />
      ) : null;
    case "projectName":
      return content.projectDisplayName ? (
        <Text className={cn("text-xs", tone.text)} numberOfLines={1}>
          {content.projectDisplayName}
        </Text>
      ) : null;
    case "environment":
      return content.environmentLabel ? (
        <View className="min-w-0 flex-row items-center gap-1">
          {content.environmentMachine ? (
            <EnvironmentMachineSymbol
              kind={content.environmentMachine}
              size={metrics.machineIconSize}
              tintColorClassName={tone.icon}
            />
          ) : null}
          {/* Icon only needs an icon: a machine of unknown kind shows its name instead. */}
          {token.form === "compact" && content.environmentMachine ? null : (
            <Text className={cn("shrink text-xs", tone.text)} numberOfLines={1}>
              {content.environmentLabel}
            </Text>
          )}
        </View>
      ) : null;
    case "branch":
      return content.branch ? (
        <View className="min-w-0 flex-row items-center gap-1">
          {content.isWorktree ? (
            <ThreadWorktreeSymbol size={metrics.machineIconSize} tintColorClassName={tone.icon} />
          ) : (
            <SymbolView
              name="arrow.triangle.branch"
              size={metrics.machineIconSize}
              tintColorClassName={tone.icon}
            />
          )}
          {token.form === "compact" ? null : (
            <Text
              className={cn("shrink text-xs", tone.text)}
              ellipsizeMode="middle"
              numberOfLines={1}
            >
              {content.branch}
            </Text>
          )}
        </View>
      ) : null;
    case "issues": {
      if (!content.issues?.[0]) return null;
      const badge = (
        <>
          <SymbolView name="git.issue" size={14} tintColorClassName={tone.icon} />
          <Text className={cn("text-xs tabular-nums", tone.text)}>
            {content.issues.length === 1
              ? content.issues[0].displayKey.replace(/^#/, "")
              : `+${content.issues.length}`}
          </Text>
        </>
      );
      return content.issueAction ? (
        <Pressable
          className="-m-2.5 flex-row items-center gap-1 p-2.5"
          accessibilityRole="button"
          accessibilityLabel={content.issueAction.label}
          onPress={content.issueAction.onPress}
          onLongPress={() => undefined}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {badge}
        </Pressable>
      ) : (
        <View className="flex-row items-center gap-1">{badge}</View>
      );
    }
    case "pullRequest": {
      if (!pr) return null;
      const badge = (
        <>
          <SymbolView
            name={
              pr.kind === "stack"
                ? PullRequestGlyph.stack
                : pr.state === null
                  ? PullRequestGlyph.pullRequest
                  : pullRequestStatus({ state: pr.state, isDraft: pr.isDraft }, m).icon
            }
            size={14}
            tintColorClassName={
              pr.state === null || pr.isDraft
                ? tone.mutedIcon
                : pr.state === "open"
                  ? "accent-success"
                  : pr.state === "closed"
                    ? "accent-danger-foreground"
                    : "accent-foreground-muted"
            }
          />
          <Text
            accessibilityLabel={pr.accessibilityLabel}
            className={cn("text-xs tabular-nums", pr.textClassName)}
          >
            {pr.label}
          </Text>
        </>
      );
      return content.pullRequestAction ? (
        <Pressable
          // Padding cancelled by negative margin grows the touch target into
          // the row padding without moving the badge.
          className="-m-2.5 flex-row items-center gap-1 p-2.5"
          accessibilityRole="button"
          accessibilityLabel={content.pullRequestAction.label}
          onPress={content.pullRequestAction.onPress}
          // Handle long-press so opening the iOS row menu cannot also open the PR on release.
          onLongPress={() => undefined}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {badge}
        </Pressable>
      ) : (
        <View className="flex-row items-center gap-1">{badge}</View>
      );
    }
    case "agents":
      return agents ? (
        <View className="flex-row items-center">
          {agents.earlier?.map((provider) => (
            // Clipped, not covered: the next logo starts 7px in, and a clip holds on any row
            // background, including the hover one.
            <View key={provider.instanceId} className="mr-px w-[6px] overflow-hidden opacity-30">
              <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={14} />
            </View>
          ))}
          <ProviderInstanceIcon
            iconUrl={agents.iconUrl}
            provider={agents.instance.driverKind}
            size={16}
            displayName={agents.instance.displayName}
            accentColor={agents.instance.accentColor}
            showBadge={agents.instance.showBadge}
            surfaceColor={tone.providerSurfaceColor}
          />
        </View>
      ) : null;
    case "subagents":
      return content.subagents > 0 ? (
        <View className="flex-row items-center gap-1">
          <SymbolView name="robot" size={14} tintColorClassName={tone.icon} />
          <Text className={cn("text-xs tabular-nums", tone.text)}>{content.subagents}</Text>
        </View>
      ) : null;
    case "time":
      return content.timeLabel ? (
        <Text className={cn("text-xs tabular-nums", tone.time)}>{content.timeLabel}</Text>
      ) : null;
    case "spacer":
      return <View className="flex-1" />;
    case "terminals":
      return null;
  }
}

const isTextItem = (token: SidebarRowToken) =>
  token.id === "title" ||
  token.id === "projectName" ||
  ((token.id === "branch" || token.id === "environment") && token.form !== "compact");

const VISIBLE_ROW_LINES = ["top", "middle", "bottom"] as const;

/** Where a row says what its agent is doing, or null when the saved layout fills the row itself. */
function activityLineFor(layout: SidebarRowLayout, titleLine: (typeof VISIBLE_ROW_LINES)[number]) {
  if (titleLine === "bottom") return null;
  // The machine shrinks to its icon; other text someone placed here stays.
  const bottomTaken = layout.bottom.some(
    (token) => isTextItem(token) && token.id !== "environment",
  );
  if (titleLine === "top" && layout.middle.length === 0) return bottomTaken ? "middle" : "bottom";
  return bottomTaken || titleLine === "top" ? null : "bottom";
}

/** A detail line's items: badges as they are, the machine as its icon, no other text. */
function detailLineBadges(tokens: ReadonlyArray<SidebarRowToken>): SidebarRowToken[] {
  return tokens.flatMap((token) =>
    token.id === "environment"
      ? [{ ...token, form: "compact" as const }]
      : token.id === "spacer" || isTextItem(token)
        ? []
        : [token],
  );
}

/** The line under a title. It makes way for the state of the connection and comes back after. */
function ConnectionLine(props: { readonly state: string; readonly children: ReactNode }) {
  const line = useRowEndSwap(
    props.state,
    <View className="flex-row items-center gap-2">{props.children}</View>,
    true,
  );
  return <View className="min-w-0 flex-1">{line}</View>;
}

function ThreadRowActivityLine(props: {
  readonly environmentLabel: string | null;
  readonly activity: ThreadRowActivity;
  readonly className: string;
}) {
  const gt = useGT();
  if (props.activity.kind === "error") return null;
  if (props.activity.kind === "connection") {
    const { status } = props.activity;
    const environment = props.environmentLabel;
    const label =
      status === "offline"
        ? environment
          ? gt`${{ environment }} is offline`
          : gt({ context: "connection status" })`Offline`
        : status === "connecting"
          ? environment
            ? gt`Connecting to ${{ environment }}`
            : gt({ context: "connection status" })`Connecting`
          : environment
            ? gt`Reconnecting to ${{ environment }}`
            : gt({ context: "connection status" })`Reconnecting`;
    return (
      <Text className={props.className} numberOfLines={1}>
        {label}
      </Text>
    );
  }
  if (props.activity.kind === "approval") {
    const label =
      props.activity.requestKind === "command"
        ? gt`Wants to run a command`
        : props.activity.requestKind === "file-read"
          ? gt`Wants to read files`
          : props.activity.requestKind === "file-change"
            ? gt`Wants to change files`
            : gt`Needs approval`;
    return (
      <Text className={props.className} numberOfLines={1}>
        {label}
      </Text>
    );
  }
  if (props.activity.kind === "question") {
    return (
      <Text className={props.className} numberOfLines={1}>
        {gt`Asks a question`}
      </Text>
    );
  }
  return (
    <Text className={props.className} numberOfLines={1}>
      {props.activity.text}
      {props.activity.subagentCount > 0
        ? `${props.activity.text ? " · " : ""}${gt`${plural(
            { count: props.activity.subagentCount },
            {
              one: part`${{ count: props.activity.subagentCount }} subagent`,
              other: part`${{ count: props.activity.subagentCount }} subagents`,
            },
          )}`}`
        : null}
    </Text>
  );
}

/** The lines of a thread card, laid out as `layout` says. */
export function ThreadRowLines(props: {
  readonly content: ThreadRowItemContent;
  readonly layout: SidebarRowLayout;
  /** Replaces the project icon in place (e.g. multi-select checkbox without shifting titles). */
  readonly projectIconReplacement?: ReactNode;
  /** A failed run's error, shown on the line under the title. */
  readonly error?: { readonly text: string; readonly className: string } | null;
  /** The run status. It takes the Time item's place, or ends the top line when Time is hidden. */
  readonly status?: ReactNode;
  readonly topTrailing?: ReactNode;
  readonly belowTitle?: ReactNode;
}) {
  const m = useMessages();
  const { content, layout } = props;
  const { metrics } = content;
  const status = props.status ?? null;
  const titleLine =
    VISIBLE_ROW_LINES.find((line) => layout[line].some((token) => token.id === "title")) ?? "top";
  const titleLineIndex = VISIBLE_ROW_LINES.indexOf(titleLine);
  // A failed run's error, or what the agent is doing, takes the line under the title even when that
  // line would fold. It replaces the line's text items and keeps its badges.
  const detailLine = props.error
    ? titleLine === "bottom"
      ? "middle"
      : "bottom"
    : content.activity && content.activity.kind !== "error"
      ? activityLineFor(layout, titleLine)
      : null;
  // An icon that opens the title line leads the whole row instead, as a tile beside its lines.
  const firstTitleToken = layout[titleLine][0];
  const tile =
    firstTitleToken?.id === "projectIcon" && content.project ? firstTitleToken : undefined;
  const nodes = new Map<SidebarRowToken, ReactNode>();
  const itemNode = (token: SidebarRowToken) => {
    if (nodes.has(token)) return nodes.get(token);
    const node =
      token.id === "projectIcon" && props.projectIconReplacement !== undefined && content.project
        ? props.projectIconReplacement
        : threadRowItemNode(token, content, m, { leading: token === tile });
    nodes.set(token, node);
    return node;
  };
  const activityLine = props.error ? null : activityLineFor(layout, titleLine);
  const connection = content.activity?.kind === "connection" ? content.activity.status : "";
  const resolvedLines = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: detailLine ? [...layout.keepLines, detailLine] : layout.keepLines,
    hasContent: (token) => itemNode(token) !== null,
  });
  // A line with no items still folds, so the detail gets an empty one.
  const lines =
    detailLine && resolvedLines[detailLine] === null
      ? { ...resolvedLines, [detailLine]: [] }
      : resolvedLines;
  // A time that ends the top line sits in the trailing slot. Agents from a folded line join
  // after it, so the slot reads the layout, not the resolved line.
  const slotTime = layout.top.at(-1)?.id === "time" ? layout.top.at(-1) : undefined;
  const trailing = slotTime ? (
    <View className="flex-row items-center gap-1.5">
      {status}
      {itemNode(slotTime)}
    </View>
  ) : (
    status
  );
  const showsTopTrailing = trailing !== null || Boolean(props.topTrailing);
  // Lines under the title start where the title text does.
  const titleTextInset =
    !tile &&
    layout[titleLine]
      .slice(
        0,
        layout[titleLine].findIndex((token) => token.id === "title"),
      )
      .some((token) => token.id === "projectIcon" && content.project)
      ? metrics.projectIconSize + 8
      : 0;
  const renderItems = (tokens: ReadonlyArray<SidebarRowToken>, onTitleLine: boolean) =>
    tokens.map((token) => {
      const node = itemNode(token);
      if (node === null) return null;
      const grows =
        token.id === "spacer" ||
        (token.id === "title" && !tokens.some((other) => other.id === "spacer"));
      // Title lines use items-start so wrapped titles stay anchored; center sibling items on line 1.
      const alignToTitleFirstLine = onTitleLine && token.id !== "title" && token.id !== "spacer";
      return (
        <View
          key={token.key}
          className={cn(
            token.id === "title" ? "min-w-12" : "min-w-0",
            grows ? "flex-1" : isTextItem(token) ? "shrink" : "shrink-0",
            alignToTitleFirstLine && "justify-center",
          )}
          style={alignToTitleFirstLine ? { minHeight: metrics.titleLineHeight } : undefined}
        >
          {node}
        </View>
      );
    });
  const visibleLines = VISIBLE_ROW_LINES.filter((line) => lines[line] !== null);
  const rowLines = (
    <>
      {visibleLines.map((line, visibleIndex) => {
        const isTitleLine = line === titleLine;
        const lineIndex = VISIBLE_ROW_LINES.indexOf(line);
        const placed = lines[line]!.filter(
          (token) => token !== tile && !(line === "top" && token === slotTime),
        );
        // When nothing on the left has content, the right side moves over instead of floating alone.
        const spacerIndex = placed.findIndex((token) => token.id === "spacer");
        const leftIsEmpty =
          spacerIndex > 0 &&
          lineIndex > titleLineIndex &&
          line !== detailLine &&
          placed.slice(0, spacerIndex).every((token) => itemNode(token) === null);
        const shown = leftIsEmpty ? placed.slice(spacerIndex + 1) : placed;
        // A saved layout can put the machine name before the spacer. Keep
        // the trailing badges outside the swap even when no preview is shown.
        const split = line === activityLine && !leftIsEmpty && spacerIndex >= 0;
        const words = split ? placed.slice(0, spacerIndex) : shown;
        const badges = split ? placed.slice(spacerIndex + 1) : [];
        return (
          <View key={line}>
            <View
              className={cn(
                "flex-row gap-2",
                visibleIndex > 0 && "mt-0.5",
                isTitleLine ? "items-start" : "items-center",
              )}
              style={{
                // A kept line holds its height even when it has nothing to show.
                minHeight: isTitleLine ? metrics.titleLineHeight : metrics.metadataLineHeight,
                paddingLeft: lineIndex > titleLineIndex ? titleTextInset : 0,
              }}
            >
              {line === activityLine ? (
                <>
                  <ConnectionLine state={connection}>
                    {line === detailLine && content.activity ? (
                      <ThreadRowActivityLine
                        environmentLabel={content.environmentLabel}
                        activity={content.activity}
                        className={cn("flex-1 text-xs", content.tone.activity)}
                      />
                    ) : (
                      renderItems(words, isTitleLine)
                    )}
                  </ConnectionLine>
                  {renderItems(line === detailLine ? detailLineBadges(shown) : badges, isTitleLine)}
                </>
              ) : line === detailLine ? (
                <>
                  {props.error ? (
                    <Text className={cn("flex-1 text-xs", props.error.className)} numberOfLines={1}>
                      {props.error.text}
                    </Text>
                  ) : null}
                  {renderItems(detailLineBadges(shown), isTitleLine)}
                </>
              ) : (
                renderItems(shown, isTitleLine)
              )}
              {line === "top" && showsTopTrailing ? (
                <View
                  className="ml-auto flex-row items-center gap-1.5"
                  style={{
                    minHeight: isTitleLine ? metrics.titleLineHeight : metrics.metadataLineHeight,
                  }}
                >
                  {props.topTrailing ? (
                    <Animated.View layout={STEP_SLIDE} className="flex-row items-center gap-1.5">
                      {props.topTrailing}
                    </Animated.View>
                  ) : null}
                  {trailing}
                </View>
              ) : null}
            </View>
            {isTitleLine && props.belowTitle ? (
              <View className="mt-0.5" style={{ paddingLeft: titleTextInset }}>
                {props.belowTitle}
              </View>
            ) : null}
          </View>
        );
      })}
    </>
  );
  if (!tile) return rowLines;
  // Centered on the title and one line under it, so a longer row grows down and the tile stays put.
  const textHeight =
    metrics.titleLineHeight +
    (visibleLines.length > 1 || props.belowTitle ? metrics.metadataLineHeight + 2 : 0);
  return (
    <View className="flex-row gap-3">
      <View
        className="items-center justify-center"
        style={{
          width: metrics.projectTileSize,
          height: metrics.projectTileSize,
          marginTop: Math.max(0, (textHeight - metrics.projectTileSize) / 2),
        }}
      >
        {itemNode(tile)}
      </View>
      <View
        className="min-w-0 flex-1 justify-center"
        style={{ minHeight: metrics.projectTileSize }}
      >
        {rowLines}
      </View>
    </View>
  );
}
