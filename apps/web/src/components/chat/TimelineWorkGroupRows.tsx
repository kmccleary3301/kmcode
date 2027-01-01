import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { threadSendTarget } from "@t3tools/client-runtime/work-log/item-detail";
import { WorkLogButton, WorkLogList, WorkLogRow } from "./WorkLog";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts";
import { type ToolActivityIcon } from "@t3tools/contracts";
import {
  liveThoughtLine,
  resolveViewedImageAsset,
  workEntriesViewedImagePaths,
} from "@t3tools/client-runtime/work-log/presentation";
import { resolveWorkGroupScrollAnchor } from "@t3tools/client-runtime/work-log/scroll-anchor";
import { useAssetUrls } from "~/assets/assetUrls";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { elapsedSecondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { RollingText } from "./RollingText";
import type { LiveStepRow } from "./timelineArrival";
import { TURN_END_HOLD_MS } from "./useTurnEndHold";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { T, Var, useGT, useMessages, plural, part } from "gt-react";
import {
  memo,
  use,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { workEntryDisplayIndicatesToolFailure, workLogEntryIsToolLike } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { escapeAsterisksOutsideMath } from "~/markdown/wordsHast";
import { assetMediaActionsSource } from "./ChatMarkdownMedia";
import { ArrowRightLeftIcon, ChevronRightIcon, Minimize2Icon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import {
  liveWorkEntryLabel,
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AsciiLoader } from "../ui/ascii-loader";
import { MonitoringEye } from "../ui/monitoring-eye";
import { TerminalSpinner, ThinkingPulse } from "../ui/terminal-spinner";
import { Spinner } from "../ui/spinner";
import { SpinningGlobe } from "../ui/spinning-globe";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { ShimmerLayers } from "../ui/shimmer";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type WorkGroupViewedImage,
  type TimelineWorkEntry,
  type TimelineRow,
} from "./timelineRowContext";
import { ProviderStartingIcon } from "./ProviderStartingIcon";
import { TimelineRowTimestamp, ActivityShimmerOverlay } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  type WorkEntryIconName,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  OutgoingMessageLabel,
  useThreadReadTarget,
  threadReadLabel,
  ThreadReadLabel,
  ReasoningTraceContent,
  SimpleWorkEntryRow,
} from "./TimelineWorkEntryRow";
import {
  sliceThoughtPreviewSource,
  thoughtPreviewMarkdown,
  toolGroupSummaryIconName,
  workEntryIconName,
  workEntryIdentityIcon,
} from "./TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { useDebouncedValue } from "../../state/queries";
import { TranscriptStyleCtx } from "./transcriptStyle";
import { workEntryPresentation } from "./toolWorkEntryCompactSummary";
import { StepChevron } from "./StepChevron";
import { ToolIntentTag } from "./ToolIntentTag";

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  groupedEntries,
  isExpandedToolGroup,
  displayLabel,
  nativeNoticeRepeat,
  settled,
}: {
  anchorKey: string;
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
  isExpandedToolGroup: boolean;
  displayLabel?: string | undefined;
  nativeNoticeRepeat?: Extract<MessagesTimelineRow, { kind: "work" }>["nativeNoticeRepeat"];
  settled?: LiveStepRow | undefined;
}) {
  const { workspaceRoot, routeThreadKey } = use(TimelineRowCtx);
  const from = useSettledLabel(settled);
  const gt = useGT();
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const nonEmptyEntries = groupedEntries.filter(
    (entry) => entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(entry),
  );

  if (nonEmptyEntries.length === 0) return null;
  const reasoningOnly =
    (terminal || isExpandedToolGroup) &&
    nonEmptyEntries.every((entry) => entry.itemType === "reasoning");
  if (reasoningOnly || isExpandedToolGroup) {
    const content = reasoningOnly ? (
      <div data-terminal-thinking-trace={terminal || undefined}>
        <ReasoningTraceContent entries={nonEmptyEntries} inTurn />
      </div>
    ) : (
      <ExpandedWorkGroupEntries
        key={`${routeThreadKey}:${anchorKey}`}
        anchorKey={anchorKey}
        entries={nonEmptyEntries}
        groupedEntries={groupedEntries}
        workspaceRoot={workspaceRoot}
      />
    );
    return (
      <section aria-label={gt`Activity`} data-t3-part="timeline-tool-call">
        {content}
      </section>
    );
  }

  return (
    <section aria-label={gt`Activity`} data-t3-part="timeline-tool-call">
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={workspaceRoot}
          displayLabel={displayLabel}
          groupAnchorKey={anchorKey}
          nativeNoticeRepeat={nativeNoticeRepeat}
          from={from}
        />
      ))}
    </section>
  );
});

function WorkingTimer({
  createdAt,
  workCompletedAt,
}: {
  createdAt: string;
  workCompletedAt?: string | null | undefined;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  // Counts whole seconds of the turn, not of the wall clock, so none is held longer than the next.
  const startedAt = Date.parse(createdAt) - toServerClock(activeThreadEnvironmentId, 0);
  const clock = elapsedSecondTick(startedAt);
  const text = useSyncExternalStore(
    workCompletedAt == null ? clock.subscribe : () => () => {},
    () => formatWorkingTimerNow(createdAt, activeThreadEnvironmentId, workCompletedAt),
  );
  return <RollingText text={text} className="tabular-nums" />;
}

const groupedWorkEntryHeight = 28;
const workGroupOverflowAllowance = 2 * groupedWorkEntryHeight;
const workGroupOverflowAllowanceVar = "--work-group-overflow-allowance";

// The thumbnail strip below the group is its own virtualized row, so the gallery an expanded
// entry opens is built from the same entries rather than from the strip's mounted images.
function useWorkGroupViewedImages(
  groupedEntries: ReadonlyArray<TimelineWorkEntry>,
): ReadonlyArray<WorkGroupViewedImage> {
  const { threadRef, workspaceRoot, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const gt = useGT();
  const fallbackName = gt({ context: "fallback name of an image without alt text" })`image`;
  const viewed = threadRef
    ? workEntriesViewedImagePaths(groupedEntries).flatMap((path) => {
        const asset = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return asset ? [{ path, asset }] : [];
      })
    : [];
  const environmentId = threadRef?.environmentId ?? activeThreadEnvironmentId;
  const urls = useAssetUrls(
    environmentId,
    viewed.map(({ asset }) => asset.resource),
  );
  return viewed.map(({ path, asset }, index) => {
    const url = urls[index];
    if (!url) return { path, item: null };
    const src = url + asset.srcFragment;
    const name = asset.alt.trim() || fallbackName;
    return {
      path,
      item: {
        src,
        name,
        actionsSource: assetMediaActionsSource({
          environmentId,
          resource: asset.resource,
          kind: "image",
          name: asset.alt || fallbackName,
          src,
          workspaceRoot,
        }),
      },
    };
  });
}

function ExpandedWorkGroupEntries({
  anchorKey,
  entries,
  groupedEntries,
  workspaceRoot,
}: {
  anchorKey: string;
  entries: TimelineWorkEntry[];
  groupedEntries: ReadonlyArray<TimelineWorkEntry>;
  workspaceRoot: string | undefined;
}) {
  const { workGroupViewState: viewState, onToggleWorkEntry } = use(TimelineRowCtx);
  const gt = useGT();
  const [initialScrollIndex] = useState(() =>
    resolveWorkGroupScrollIndex(entries, viewState.scrollPositions.get(anchorKey)),
  );
  const [restoringPosition, setRestoringPosition] = useState(initialScrollIndex !== undefined);
  const listRef = useRef<LegendListRef>(null);
  const [expandedContentHeight, setExpandedContentHeight] = useState(0);
  const [fades, setFades] = useState({ top: false, bottom: false, viewportHeight: 0 });
  const [appendState, setAppendState] = useState({ entries, follow: false });
  // Capture the pre-change edge once per incoming array, before new layout
  // metrics arrive. Edge/viewport changes never turn a status update into a follow.
  if (appendState.entries !== entries) {
    setAppendState({
      entries,
      follow:
        fades.viewportHeight > 0 &&
        shouldFollowWorkGroupAppend(appendState.entries, entries, fades.bottom ? Infinity : 0),
    });
  }

  const viewedImages = useWorkGroupViewedImages(groupedEntries);
  const groupView = {
    state: viewState,
    viewedImages,
    onToggleEntry: () => onToggleWorkEntry(anchorKey),
  };
  const updateScrollFades = useStableCallback(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    const distanceFromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
    const viewportHeight = element.clientHeight;
    const top = element.scrollTop > 1;
    const bottom = distanceFromEnd > 1;
    setFades((previous) =>
      previous.top === top &&
      previous.bottom === bottom &&
      previous.viewportHeight === viewportHeight
        ? previous
        : { top, bottom, viewportHeight },
    );
  });

  const handleScroll = () => {
    const state = listRef.current?.getState();
    const position = state && resolveWorkGroupScrollAnchor(state);
    if (position) {
      viewState.scrollPositions.set(anchorKey, {
        entryId: position.rowId,
        offset: position.offsetWithinRow,
      });
    }
    updateScrollFades();
  };

  const handleLoad = () => {
    const list = listRef.current;
    const element = list?.getScrollableNode();
    if (initialScrollIndex && list && element) {
      // Bootstrap can report the restored target before the DOM has applied it.
      // Reconcile once at load, before releasing the measured anchor row.
      const offset = Math.max(
        0,
        Math.min(list.getState().scroll, element.scrollHeight - element.clientHeight),
      );
      if (Math.abs(element.scrollTop - offset) > 1) {
        void list.scrollToOffset({ offset, animated: false });
      }
    }
    setRestoringPosition(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the list and its content to set the height limit and scroll fades
  useLayoutEffect(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    let hasAllowance = false;
    const setAllowance = (allowed: boolean) => {
      hasAllowance = allowed;
      element.style.setProperty(
        workGroupOverflowAllowanceVar,
        `${allowed ? workGroupOverflowAllowance : 0}px`,
      );
    };
    const overflow = () => element.scrollHeight - element.clientHeight;
    const updateLayout = () => {
      // Fractional zoom can round scrollHeight 1px above clientHeight on content that fits.
      if (!hasAllowance && overflow() <= workGroupOverflowAllowance - 1) setAllowance(true);
      // Content can measure taller with the allowance than without it, so it is checked once
      // applied; otherwise each resize it causes would undo it and the list would never settle.
      if (hasAllowance && overflow() > 1) setAllowance(false);
      updateScrollFades();
    };
    updateLayout();
    const content = element.firstElementChild;
    return observeResize(content ? [element, content] : element, updateLayout);
  }, [updateScrollFades]);

  const renderEntry = ({ item }: { item: TimelineWorkEntry }) => (
    <div className="min-h-7">
      <SimpleWorkEntryRow key={item.id} workEntry={item} workspaceRoot={workspaceRoot} />
    </div>
  );

  const updateExpandedContentHeight = () => {
    const state = listRef.current?.getState();
    let height = 0;
    for (const entryId of viewState.expandedEntries) {
      if (state?.indexByKey(entryId) === undefined) continue;
      height += Math.max(
        0,
        (state.sizes.get(entryId) ?? groupedWorkEntryHeight) - groupedWorkEntryHeight,
      );
    }
    setExpandedContentHeight(height);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads expanded row sizes from LegendList's measured state after layout
  useLayoutEffect(updateExpandedContentHeight, [entries, updateExpandedContentHeight]);

  return (
    <WorkGroupViewCtx value={groupView}>
      <WorkLogList>
        <LegendList
          ref={listRef}
          data={entries}
          extraData={workspaceRoot}
          keyExtractor={workEntryKey}
          renderItem={renderEntry}
          estimatedItemSize={groupedWorkEntryHeight}
          drawDistance={240}
          recycleItems
          {...(initialScrollIndex ? { initialScrollIndex } : {})}
          maintainScrollAtEnd={
            appendState.follow ? { animated: false, on: { dataChange: true } } : false
          }
          maintainScrollAtEndThreshold={1 / Math.max(1, fades.viewportHeight)}
          // Measure the restored row even when an intra-row offset puts its
          // estimated bounds outside the list's small bootstrap render window.
          {...(restoringPosition && initialScrollIndex
            ? { alwaysRender: { indices: [initialScrollIndex.index] } }
            : {})}
          maintainVisibleContentPosition
          onLoad={handleLoad}
          onScroll={handleScroll}
          onLayout={updateScrollFades}
          onItemSizeChanged={updateExpandedContentHeight}
          tabIndex={0}
          role="region"
          aria-label={gt`Tool calls`}
          data-tool-group-scroll
          style={{
            maxHeight: `calc(min(18rem, 50dvh) + ${expandedContentHeight}px + var(${workGroupOverflowAllowanceVar}, 0px))`,
          }}
          className={cn(
            "scrollbar-gutter-stable scroll-py-6 overflow-x-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            getVirtualizedScrollFadeClassName(fades),
          )}
        />
      </WorkLogList>
    </WorkGroupViewCtx>
  );
}

const workEntryKey = (entry: TimelineWorkEntry) => entry.id;

export function WorkDisclosure({
  expanded,
  loading,
  onToggle,
  onPrepare,
  agents,
  label,
}: {
  expanded: boolean;
  loading?: boolean;
  onToggle: () => void;
  /** Fetches what it holds, so a press opens it at once. */
  onPrepare?: (() => void) | undefined;
  agents: Extract<TimelineRow, { kind: "turn-fold" }>["agents"];
  label: ReactNode;
}) {
  const gt = useGT();
  const count = agents?.running ?? 0;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      data-scroll-anchor-ignore
      onClick={onToggle}
      onPointerMove={onPrepare}
      aria-busy={loading}
      className="flex min-w-0 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-relaxed text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <span>
        {label}
        {!expanded && count > 0 ? (
          <>
            {" "}
            ·{" "}
            {gt`${plural({ count }, { one: part`${{ count }} active agent`, other: part`${{ count }} active agents` })}`}
          </>
        ) : null}
      </span>
      <ChevronRightIcon
        className={cn("motion-chevron size-3.5 shrink-0", expanded && "rotate-90")}
      />
      {loading ? (
        <span data-waits>
          <Spinner size="xs" tone="muted" aria-label={gt`Loading work history`} />
        </span>
      ) : null}
    </button>
  );
}

export function WorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  const { onToggleWorkGroup } = use(TimelineRowCtx);
  const { isWorking, isCompacting, isPreparingWorktree, backgroundWorktreeSetup } =
    use(TimelineRowActivityCtx);
  const compacting = row.compacting === true || isCompacting;
  const terminal = use(TranscriptStyleCtx) === "terminal";
  // Don't flash a new status while the reply is still resolving. A turn that ends with agents
  // still at work waits for them for a moment, too.
  const passing = row.status === "finishing" || row.status === "waiting-for-agents";
  const settled = useDebouncedValue(isWorking && passing, TURN_END_HOLD_MS);
  const status = passing && !settled ? "working" : (row.status ?? "working");
  const shimmer = !terminal && status === "working" && (isPreparingWorktree || compacting);
  const timer = row.createdAt ? (
    <WorkingTimer createdAt={row.createdAt} workCompletedAt={row.workCompletedAt} />
  ) : null;
  const label =
    status === "monitoring" ? (
      <T>Monitoring</T>
    ) : isPreparingWorktree ? (
      <T>Setting up worktree…</T>
    ) : compacting ? (
      <CompactingLabel createdAt={row.createdAt} />
    ) : status === "waiting" ? (
      timer ? (
        <T>
          Waiting for input · Elapsed <Var>{timer}</Var>
        </T>
      ) : (
        <T>Waiting for input</T>
      )
    ) : status === "waiting-for-agents" ? (
      timer ? (
        <T>
          Waiting for agents · Worked <Var>{timer}</Var>
        </T>
      ) : (
        <T>Waiting for agents</T>
      )
    ) : status === "finishing" ? (
      timer ? (
        <T>
          Finishing · Worked <Var>{timer}</Var>
        </T>
      ) : (
        <T>Finishing</T>
      )
    ) : status === "retry" ? (
      timer ? (
        <T>
          Retrying · Elapsed <Var>{timer}</Var>
        </T>
      ) : (
        <T>Retrying</T>
      )
    ) : status === "disconnected" ? (
      timer ? (
        <T>
          Disconnected · Elapsed <Var>{timer}</Var>
        </T>
      ) : (
        <T>Disconnected</T>
      )
    ) : timer ? (
      <T>
        Working for <Var>{timer}</Var>
      </T>
    ) : (
      <T>Working...</T>
    );
  const agents = row.agents;
  return (
    <div
      className="border-b border-border/60 pb-2 pt-1"
      data-t3-surface="timeline-status"
      data-t3-part="timeline-status"
      data-terminal-working={terminal || undefined}
      data-terminal-working-status={terminal ? status : undefined}
    >
      <div
        className={cn(
          "flex min-w-0 gap-2 text-sm leading-relaxed text-muted-foreground tabular-nums",
          agents ? "min-h-6 items-center" : "h-6 items-baseline px-0.5",
        )}
      >
        {terminal ? (
          status === "disconnected" || status === "monitoring" ? (
            <span aria-hidden="true">○</span>
          ) : (
            <TerminalSpinner />
          )
        ) : status === "monitoring" ? (
          <MonitoringEye className="size-4 self-center" />
        ) : (
          <img
            src="/mascot/kyle-head.png"
            alt=""
            className={cn(
              "size-4 shrink-0 self-center object-contain object-left origin-[41%_50%] select-none",
              status === "working" && "motion-safe:animate-spin",
            )}
            draggable={false}
          />
        )}
        {agents ? (
          <WorkDisclosure
            label={label}
            expanded={agents.expanded}
            agents={agents}
            onToggle={() => onToggleWorkGroup(agents.groupId, row.id, agents.expanded)}
          />
        ) : (
          <span
            ref={shimmer ? observeVisibleAnimation : undefined}
            data-working-label=""
            className="relative shrink-0 overflow-hidden whitespace-nowrap"
          >
            {label}
            {shimmer ? <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay> : null}
          </span>
        )}
        {backgroundWorktreeSetup ? (
          <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
        ) : null}
      </div>
    </div>
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? gt`Setup script`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={gt`Background setup is still running: ${{ scriptName }}. Show setup progress.`}
          />
        }
      >
        <AsciiLoader size="xs" className="shrink-0" />
        <span className="truncate">
          <T>Background setup</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <WorktreeSetupCard
          snapshot={snapshot}
          embedded
          onCancel={null}
          onWorkLocally={null}
          onOpenTerminal={onOpenTerminal}
        />
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({ createdAt }: { createdAt: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Minimize2Icon aria-hidden="true" className="size-3" />
      {createdAt ? (
        <span>
          <T>
            Compacting for <WorkingTimer createdAt={createdAt} />
          </T>
        </span>
      ) : (
        <T>Compacting…</T>
      )}
    </span>
  );
}

/** A provider that starts within this goes straight to "Thinking", without its name in between. */
const STARTING_NAME_MS = 900;

export function ThinkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "thinking" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const {
    isCompacting,
    isPreparingWorktree,
    liveAnswerPreview,
    providerStartingLabel,
    providerStarting,
  } = use(TimelineRowActivityCtx);
  const startingLabel = useDelayedStatus("provider", providerStartingLabel, STARTING_NAME_MS);
  if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;
  // A failed group keeps this disclosure while an approval waits, but nothing is thinking then.
  const live = ctx.pendingApprovals.size === 0;
  const activity = (
    <LiveActivityRow
      label={
        (startingLabel === null ? null : m(startingLabel)) ??
        row.label ??
        liveAnswerPreview ??
        gt`Thinking`
      }
      iconName="brain"
      iconNode={
        startingLabel === null || providerStarting === null ? undefined : (
          <ProviderStartingIcon
            environmentId={ctx.activeThreadEnvironmentId ?? null}
            instanceId={providerStarting.instanceId}
            driver={providerStarting.driver}
          />
        )
      }
      active={live}
      createdAt={row.createdAt}
      shimmer={live}
    />
  );
  const { groupId } = row;
  if (groupId === undefined) return activity;
  return (
    <button
      type="button"
      className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      aria-expanded={row.expanded === true}
      onClick={() => ctx.onToggleWorkGroup(groupId, row.id, row.expanded === true)}
    >
      {activity}
    </button>
  );
}

export function LiveActivityRow({
  label,
  from,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  active = false,
  shimmer = false,
  intent,
  createdAt,
}: {
  label: ReactNode;
  from?: string | undefined;
  iconName?: WorkEntryIconName;
  /** Replaces the named icon. */
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  active?: boolean;
  shimmer?: boolean;
  createdAt?: string | null;
  intent?: string | undefined;
}) {
  const terminal = use(TranscriptStyleCtx) === "terminal";
  if (terminal)
    return (
      <div
        data-terminal-live-work="true"
        data-t3-part="timeline-tool-call"
        className="terminal-live-work-row"
      >
        <div className="relative flex items-center gap-2">
          <span
            className="terminal-live-status-glyph"
            data-terminal-status={failed ? "failed" : "running"}
          >
            {failed ? "✘" : iconName === "brain" ? <ThinkingPulse /> : <TerminalSpinner />}
          </span>
          <span className="terminal-live-activity-label">{label}</span>
        </div>
        {active && createdAt ? (
          <span className="terminal-live-elapsed">
            <WorkingTimer createdAt={createdAt} />
          </span>
        ) : null}
      </div>
    );
  const animated = active && !failed;
  const showShimmer = animated && shimmer;
  return (
    <div
      ref={animated ? observeVisibleAnimation : undefined}
      data-t3-part="timeline-tool-call"
      data-live-activity-intent={intent === undefined ? undefined : "true"}
      className="relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed"
    >
      <LiveActivityContent
        label={label}
        from={from}
        iconName={iconName}
        iconNode={iconNode}
        toolIcon={toolIcon}
        intent={intent}
        failed={failed}
        announceFailure={failed}
        active={animated && !shimmer}
      />
      {showShimmer ? (
        <ActivityShimmerOverlay>
          <LiveActivityContent
            label={label}
            iconName={iconName}
            iconNode={iconNode}
            toolIcon={toolIcon}
            highlighted
            intent={intent}
          />
        </ActivityShimmerOverlay>
      ) : null}
    </div>
  );
}

function LiveActivityContent({
  label,
  from,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  announceFailure = false,
  active = false,
  highlighted = false,
  intent,
}: {
  label: ReactNode;
  from?: string | undefined;
  iconName: WorkEntryIconName | undefined;
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  announceFailure?: boolean;
  active?: boolean;
  highlighted?: boolean;
  intent?: string | undefined;
}) {
  const gt = useGT();
  const showTrailingFailureMark =
    failed && iconName !== undefined && !toolIconAcceptsTint(toolIcon);

  return (
    <WorkLogRow
      icon={
        iconName ? (
          <span
            className={cn(
              "flex size-4 items-center justify-center",
              failed
                ? failedToolIconClassName
                : highlighted
                  ? "text-foreground"
                  : "text-icon-muted",
            )}
            role={announceFailure ? "img" : undefined}
            aria-label={announceFailure ? gt`Tool call failed` : undefined}
          >
            {active && iconName === "globe" ? (
              <SpinningGlobe className="size-3.5" />
            ) : iconNode ? (
              <span className={cn("flex", !highlighted && "opacity-70")}>{iconNode}</span>
            ) : (
              <ToolActivityIconView
                icon={toolIcon}
                fallbackName={iconName}
                className="block size-4 shrink-0 stroke-2"
                muted={!highlighted}
              />
            )}
          </span>
        ) : null
      }
      label={
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span
            className={cn(
              "min-w-0 truncate",
              highlighted && "text-foreground",
              active && "live-tool-shine",
            )}
          >
            <ShimmerLayers active={active} underlay>
              {typeof label === "string" ? (
                <RollingText className="block truncate" text={label} from={from} />
              ) : (
                <span className="block truncate">{label}</span>
              )}
            </ShimmerLayers>
          </span>
          {intent === undefined ? null : <ToolIntentTag intent={intent} />}
        </span>
      }
      trailing={
        showTrailingFailureMark ? (
          <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
        ) : null
      }
    />
  );
}

/** What a step's row said when another row took over from it. */
function useSettledLabel(step: LiveStepRow | undefined) {
  const { workspaceRoot, windowsHost } = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  if (step === undefined) return undefined;
  if (step.expanded && step.entry.itemType === "reasoning")
    return step.active ? gt`Thinking` : gt`Thought`;
  return liveWorkEntryLabel(step.entry, workspaceRoot, step.active, m, windowsHost);
}

export function LiveWorkEntryTimelineRow({
  row,
  settled,
}: {
  row: LiveStepRow;
  settled: LiveStepRow | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const transcriptStyle = use(TranscriptStyleCtx);
  const serverIcon = useMcpServerIcon(row.entry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const threadTarget = useThreadReadTarget(
    row.entry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const from = useSettledLabel(settled);
  const label =
    row.entry.toolSurface === "computer" &&
    row.entry.structuredPayload?.type === "dynamic_tool" &&
    row.entry.structuredPayload.toolName?.toLowerCase().includes("cua_")
      ? gt`Computer use`
      : liveWorkEntryLabel(row.entry, ctx.workspaceRoot, row.active, m, ctx.windowsHost);
  const threadLabel = threadReadLabel(label, row.entry, threadTarget, m);
  const intent =
    transcriptStyle !== "terminal" &&
    row.entry.questionAnswer === undefined &&
    workLogEntryIsToolLike(row.entry)
      ? workEntryPresentation(row.entry).intent
      : undefined;
  const visibleIntent = intent !== label ? intent : undefined;

  const item = row.entry.projectedItem?.item;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval)
    return (
      <div data-t3-part="timeline-approval">
        <TimelinePendingApprovalRow approval={pendingApproval} />
      </div>
    );

  const send = threadSendTarget(item ?? row.entry.structuredPayload, ctx.activeThreadEnvironmentId);
  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  const thoughtLine =
    row.thought && !row.expanded
      ? liveThoughtLine(sliceThoughtPreviewSource(row.thought.detail ?? ""))
      : "";
  const thoughtIsStatus =
    (row.expanded && row.entry.itemType === "reasoning") ||
    (thoughtLine !== "" && row.entry === row.thought);

  return (
    <button
      type="button"
      className={cn(
        "group/live-work flex w-full max-w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        thoughtLine ? "flex-col items-start" : "min-h-6 items-center",
      )}
      aria-label={
        failed
          ? gt`${{ label: `${thoughtLine ? `${thoughtLine} ` : ""}${threadLabel?.text ?? label}` }}, tool call failed`
          : undefined
      }
      aria-expanded={row.expanded}
      onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id, row.expanded)}
    >
      {thoughtLine ? (
        <WorkLogRow
          icon={
            <span className="flex size-4 items-center justify-center text-icon-muted">
              <ToolActivityIconView
                icon={undefined}
                fallbackName="brain"
                className="block size-4 shrink-0 stroke-2"
                muted
              />
            </span>
          }
          label={
            <span className="line-clamp-4">
              <ChatMarkdown
                inline
                className="thinking-trace"
                text={escapeAsterisksOutsideMath(thoughtLine)}
                cwd={ctx.markdownCwd}
                parseRawHtml={false}
                extensions={thoughtPreviewMarkdown(gt`Thought`, "text")}
              />
            </span>
          }
          wrapLabel
        />
      ) : null}
      <LiveActivityRow
        from={from}
        label={
          thoughtIsStatus ? (
            <span className="cursor-thinking-header">
              <RollingText text={row.active ? gt`Thinking` : gt`Thought`} from={from} />
            </span>
          ) : row.entry.itemType === "reasoning" ? (
            <ChatMarkdown
              inline
              className="thinking-trace"
              text={sliceThoughtPreviewSource(row.entry.detail ?? label)}
              cwd={ctx.markdownCwd}
              parseRawHtml={false}
              extensions={
                row.active
                  ? thoughtPreviewMarkdown(gt`Thinking`)
                  : thoughtPreviewMarkdown(gt`Thought`)
              }
            />
          ) : send ? (
            <OutgoingMessageLabel send={send} entry={row.entry} open={row.expanded} />
          ) : threadLabel ? (
            <ThreadReadLabel label={threadLabel} linked={false} />
          ) : (
            label
          )
        }
        iconName={workEntryIconName(row.entry)}
        iconNode={
          send ? <ArrowRightLeftIcon aria-hidden className="size-3.5 text-icon-muted" /> : undefined
        }
        toolIcon={send ? undefined : workEntryIdentityIcon(row.entry, serverIcon)}
        failed={failed}
        active={row.active}
        createdAt={row.createdAt}
        intent={visibleIntent}
      />
    </button>
  );
}

export function WorkGroupToggleTimelineRow({
  row,
  settled,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
  settled: LiveStepRow | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const transcriptStyle = use(TranscriptStyleCtx);
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  return (
    <WorkGroupHeader
      label={row.summary}
      from={useSettledLabel(settled)}
      iconName={row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)}
      toolIcon={row.toolIcon ?? serverIcon}
      failedCount={row.failedCount}
      expanded={row.expanded}
      createdAt={row.createdAt}
      timestampFormat={ctx.timestampFormat}
      onToggle={() => ctx.onToggleWorkGroup(row.groupId, row.id, row.expanded)}
      intent={transcriptStyle === "terminal" ? undefined : row.intent}
    />
  );
}

function WorkGroupHeader(props: {
  label: string;
  from: string | undefined;
  iconName: WorkEntryIconName;
  toolIcon?: ToolActivityIcon | undefined;
  intent?: string | undefined;
  failedCount: number;
  expanded: boolean;
  createdAt: string;
  timestampFormat: TimestampFormat;
  onToggle: () => void;
}) {
  const gt = useGT();
  const failures = props.failedCount > 0 ? gt`${{ failed: props.failedCount }} failed` : null;
  return (
    <WorkLogButton
      data-t3-part="timeline-tool-call"
      aria-label={failures === null ? props.label : `${props.label}, ${failures}`}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      icon={
        <ToolActivityIconView
          icon={props.toolIcon}
          fallbackName={props.iconName}
          className="size-4 shrink-0 stroke-2 text-icon-muted"
          muted
        />
      }
      label={
        <span className="terminal-work-group-label flex min-w-0 items-baseline gap-1.5">
          <RollingText className="block truncate" text={props.label} from={props.from} />
          {failures === null ? null : (
            <span className="tool-row-meta">
              <span aria-hidden>·</span>
              {failures}
            </span>
          )}
          <StepChevron open={props.expanded} always />
          {props.intent === undefined ? null : <ToolIntentTag intent={props.intent} />}
        </span>
      }
      trailing={
        <TimelineRowTimestamp createdAt={props.createdAt} timestampFormat={props.timestampFormat} />
      }
    />
  );
}
