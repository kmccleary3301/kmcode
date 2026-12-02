import type { LegendListRef } from "@legendapp/list/react";
import {
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { createQuestionHistoryProjector } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { useTheme } from "~/hooks/useTheme";
import {
  deriveActiveWorkStartedAt,
  derivePhase,
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesProjection,
} from "~/session-logic";
import type { ChatMessage, TurnDiffSummary } from "~/types";

import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import { MessagesTimeline } from "./MessagesTimeline";

// No environment answers to this id. Keep it distinct from the environment holding the link so
// rows cannot accidentally ask either environment for an attachment or thread action.
const NO_ENVIRONMENT_ID = EnvironmentId.make("guest");
const NO_TURN_DIFFS: ReadonlyArray<TurnDiffSummary> = [];
const NO_OPTIMISTIC_MESSAGES: ReadonlyArray<ChatMessage> = [];
const NO_PROVIDER_STATUSES: ReadonlyArray<ServerProvider> = [];
const NO_ATTACHMENT_URLS: ReadonlyMap<string, string> = new Map();
const ignore = () => {};
const ignoreAsync = async () => {};

/**
 * A thread's own timeline, built from its projection alone and read-only. No callbacks resolve to
 * the linked environment, and remote visuals are withheld because their file lives there.
 */
export function ReadOnlyThreadTimeline(props: {
  /** Keys the list without a scoped environment thread behind it. */
  readonly threadKey: string;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly historyControls: MessagesTimelineHistoryControls | undefined;
  /** Preview URLs for local attachments, keyed by attachment id. */
  readonly attachmentUrls: (
    items: OrchestrationV2ThreadProjection["visibleTurnItems"],
  ) => ReadonlyMap<string, string>;
  readonly remoteVisualNote?: ReactNode;
  /** What stands below the timeline, where the composer would. */
  readonly children: (controls: { readonly scrollToEnd: () => void }) => ReactNode;
}) {
  const { threadKey, projection } = props;
  const listRef = useRef<LegendListRef | null>(null);
  const { resolvedTheme } = useTheme();
  const [projectQuestionHistory] = useState(() => createQuestionHistoryProjector());
  const items = projectQuestionHistory(projection);
  const attachmentUrlById = props.attachmentUrls(items);
  const previousProjectionRef = useRef<{
    readonly threadKey: string;
    readonly projection: TimelineEntriesProjection;
  } | null>(null);
  const timelineProjection = useMemo(() => {
    const previous = previousProjectionRef.current;
    const next = deriveTimelineEntriesFromVisibleTurnItemsWithState(
      {
        visibleTurnItems: items,
        optimisticMessages: NO_OPTIMISTIC_MESSAGES,
        attachmentUrlById,
        attempts: projection.attempts,
        nodes: projection.nodes,
        plans: projection.plans,
      },
      previous?.threadKey === threadKey ? previous.projection : null,
    );
    previousProjectionRef.current = { threadKey, projection: next };
    return next;
  }, [
    attachmentUrlById,
    items,
    projection.attempts,
    projection.nodes,
    projection.plans,
    threadKey,
  ]);
  const timeline = useMemo(() => {
    const entries = timelineProjection.entries.filter((entry) => entry.kind !== "html-render");
    return {
      entries,
      hasRemoteVisual: entries.length !== timelineProjection.entries.length,
    };
  }, [timelineProjection]);
  const activityRun = deriveThreadActivityRun(projection);
  const runtime = deriveThreadRuntime(projection);
  const runlessWorkStartedAt = deriveRunlessWorkStartedAt(projection);
  const isWorking =
    derivePhase(runtime, activityRun) === "running" || runlessWorkStartedAt !== null;
  const workStartedAt =
    deriveActiveWorkStartedAt(activityRun, runtime, null) ?? runlessWorkStartedAt;
  const runningRunId = runtime?.activeRunId ?? null;
  const [liveFollowEnabled, setLiveFollowEnabled] = useState(true);
  const onIsAtEndChange = useCallback((isAtEnd: boolean) => setLiveFollowEnabled(isAtEnd), []);
  const onManualNavigation = useCallback(() => setLiveFollowEnabled(false), []);
  const scrollToEnd = useCallback(() => {
    listRef.current?.scrollToEnd?.({ animated: true });
    setLiveFollowEnabled(true);
  }, []);

  return (
    <>
      <div className="relative min-h-0 flex-1">
        <MessagesTimeline
          listRef={listRef}
          timelineEntries={timeline.entries}
          isWorking={isWorking}
          activeTurnInProgress={isWorking}
          activeTurnStartedAt={workStartedAt}
          latestRun={activityRun}
          runningRunId={runningRunId}
          turnDiffSummaries={NO_TURN_DIFFS}
          runs={projection.runs}
          routeThreadKey={threadKey}
          onOpenTurnDiff={ignore}
          onOpenThread={ignore}
          onForkFromRun={ignoreAsync}
          onRollbackCheckpoint={ignore}
          supportsConversationRollback={false}
          onRevertToTurnCount={ignore}
          canOperateThread={false}
          isRevertingCheckpoint={false}
          onImageExpand={ignore}
          activeThreadEnvironmentId={NO_ENVIRONMENT_ID}
          markdownCwd={undefined}
          resolvedTheme={resolvedTheme}
          timestampFormat="locale"
          workspaceRoot={undefined}
          providerStatuses={NO_PROVIDER_STATUSES}
          anchorMessageId={null}
          onAnchorReady={ignore}
          onAnchorSizeChanged={ignore}
          contentInsetEndAdjustment={0}
          liveFollowEnabled={liveFollowEnabled}
          onIsAtEndChange={onIsAtEndChange}
          onManualNavigation={onManualNavigation}
          hideEmptyPlaceholder
          {...(props.historyControls === undefined
            ? {}
            : { historyControls: props.historyControls })}
          footer={timeline.hasRemoteVisual ? props.remoteVisualNote : null}
        />
      </div>
      {props.children({ scrollToEnd })}
    </>
  );
}
