import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { WorkLogButton, WorkLogDetails, WorkLogRow } from "./WorkLog";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { markdownPlainText } from "./timelineMinimapItems";
import {
  getQuestionAnswerHistory,
  getQuestionTextPreview,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import {
  isOrchestrationV2WorkActive,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  type ScopedThreadRef,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import { useSyncLayout } from "@legendapp/list/react";
import { Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { notificationChildThreadId } from "@t3tools/client-runtime/state/thread-execution";
import {
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  toolGroupAction,
  workEntryViewedImagePath,
} from "@t3tools/client-runtime/work-log/presentation";
import { t3ToolResultIndicatesFailure } from "@t3tools/client-runtime/t3ToolSummary";
import {
  threadReadTarget,
  threadSendTarget,
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
} from "@t3tools/client-runtime/work-log/item-detail";
import { claudeSkillInvocation } from "@t3tools/shared/toolActivity";
import { msg, T, useGT, useMessages, Var, select, part } from "gt-react";
import {
  memo,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { BottomStickScrollArea } from "../ui/bottom-stick";
import { observeScrollFade } from "~/lib/scrollFade";
import { useTranscriptReveal } from "./timelineArrival";
import { TranscriptStyleCtx } from "./transcriptStyle";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
} from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { workGroupImageGallery } from "./markdownImageGallery";
import { useHeldOpen, useLineTravel } from "./lineTravel";
import { McpSignInAction } from "./McpSignInAction";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { McpSignInCard } from "./McpSignInCard";
import { NativeNotice } from "./NativeNotice";
import { NativeTodoPane } from "./NativeTodoPane";
import { ToolWorkEntryCard } from "./ToolWorkEntryCard";
import { readNativeTodoPlan } from "./todoPlan";
import { isNativeWaitTool, isT3ThreadWait } from "./NativeWaitingPane.logic";
import * as DateTime from "effect/DateTime";
import {
  ArrowRightLeftIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  MessagesSquareIcon,
  RotateCcwIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { Button, InlineButton } from "../ui/button";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useAssetUrls } from "../../assets/assetUrls";
import { observeResize } from "../../lib/observeResize";
import { useQuietThreadShell } from "../../state/entities";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentPresentations } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentQuerySelector } from "../../state/query";
import { environmentThreadDetails } from "../../state/threads";
import { useTurnItemDetail } from "../../state/queries";
import { workEntryDisplayLabel, workEntryReadOutput } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "~/i18n/messages";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { FetchedToolOutput, TurnItemDetailStatus, V2ItemInspector } from "./V2ItemInspector";
import { SubagentNotificationLink, SubagentTurnItemLink } from "./V2LifecycleRow";
import { StepChevron } from "./StepChevron";
import { SubagentTaskTracker } from "./SubagentTaskTracker";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type TimelineRow,
  type TimelineWorkEntry,
} from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  workToneIcon,
  workEntryRawCommand,
  buildToolCallExpandedBody,
  workEntryIconName,
  workEntryIdentityIcon,
  sliceThoughtPreviewSource,
  thoughtPreviewMarkdown,
} from "./TimelineWorkEntryRow.logic";
import { inspectorHasDetail, inspectorRepeatsLabel } from "./V2ItemInspector.logic";

const NO_TARGET_ENVIRONMENT = Atom.make(null);
const readThreadTitles = (result: AsyncResult.AsyncResult<Record<ThreadId, string>, unknown>) =>
  AsyncResult.getOrElse(result, () => null);

export function useThreadReadTarget(
  entry: TimelineWorkEntry,
  sourceEnvironmentId: EnvironmentId,
  canNavigate: boolean,
): ThreadReadTarget | null {
  return useResolvedThreadTarget(
    threadReadTarget(entry.structuredPayload, sourceEnvironmentId),
    sourceEnvironmentId,
    canNavigate,
  );
}

function useResolvedThreadTarget(
  target: { readonly ref: ScopedThreadRef; readonly title?: string | null | undefined } | null,
  sourceEnvironmentId: EnvironmentId,
  canNavigate: boolean,
): ThreadReadTarget | null {
  const ref = target?.ref ?? null;
  const remote = ref !== null && ref.environmentId !== sourceEnvironmentId;
  const connectionPhase = useAtomValue(
    canNavigate && remote
      ? environmentPresentations.presentationAtom(ref.environmentId)
      : NO_TARGET_ENVIRONMENT,
    (environment) => environment?.connection.phase ?? null,
  );
  const connected = connectionPhase === "connected";
  const shell = useQuietThreadShell(canNavigate ? ref : null);
  const titles = useEnvironmentQuerySelector(
    canNavigate && ref && shell === null && (!remote || connected)
      ? orchestrationEnvironment.threadTitles({
          environmentId: ref.environmentId,
          input: { threadIds: [ref.threadId] },
        })
      : null,
    readThreadTitles,
  );
  if (target === null) return null;
  const { environmentId, threadId } = target.ref;
  const lookedUpTitle = titles?.[threadId];
  const title =
    shell?.title.trim() ||
    (typeof lookedUpTitle === "string" ? lookedUpTitle.trim() : "") ||
    target.title;
  if (!title) return null;
  return {
    environmentId,
    threadId,
    sourceEnvironmentId,
    title,
    useLinkedRoute: remote && connectionPhase === null,
    checkLinkedRoute: remote && !connected,
  };
}

const THREAD_READ_STATUSES = ["inProgress", "completed", "failed", "declined", "stopped"] as const;
type ThreadReadStatus = (typeof THREAD_READ_STATUSES)[number];
type ThreadReadTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly title: string;
  readonly useLinkedRoute: boolean;
  readonly checkLinkedRoute: boolean;
};
type ThreadReadLabelData = ThreadReadTarget & {
  readonly status: ThreadReadStatus;
  readonly text: string;
};

// The label arrives resolved (or still English), so its status is found by resolving each one.
function threadReadStatus(
  label: string,
  entry: TimelineWorkEntry,
  resolve: MessageResolver,
): ThreadReadStatus | null {
  const payload = entry.structuredPayload;
  if (payload?.type !== "dynamic_tool") return null;
  if (t3ToolResultIndicatesFailure(payload.output)) return "failed";
  for (const resolver of [resolve, undefined]) {
    for (const status of THREAD_READ_STATUSES) {
      const presentation = resolveWorkEntryToolPresentation(
        { ...entry, toolLifecycleStatus: status },
        undefined,
        resolver,
      );
      if (presentation?.displayName === label) return status;
    }
  }
  return null;
}

export function threadReadLabel(
  label: string,
  entry: TimelineWorkEntry,
  target: ThreadReadTarget | null,
  resolve: MessageResolver,
): ThreadReadLabelData | null {
  const status = target && threadReadStatus(label, entry, resolve);
  if (!target || !status) return null;
  return {
    ...target,
    status,
    text: resolve(
      msg`${select(
        { status },
        {
          inProgress: part`Reading thread “${{ title: target.title }}”`,
          completed: part`Read thread “${{ title: target.title }}”`,
          failed: part`Failed to read thread “${{ title: target.title }}”`,
          declined: part`Declined to read thread “${{ title: target.title }}”`,
          stopped: part`Stopped reading thread “${{ title: target.title }}”`,
          other: part`Reading thread “${{ title: target.title }}”`,
        },
      )}`,
    ),
  };
}

export function ThreadReadLabel({
  label,
  linked,
  titleOnly = false,
}: {
  label: ThreadReadLabelData;
  linked: boolean;
  titleOnly?: boolean;
}) {
  const title = <ThreadTargetTitle label={label} linked={linked} />;
  if (titleOnly) return <span className="flex min-w-0">{title}</span>;
  return <ThreadReadSentence label={label} title={title} />;
}

function ThreadTargetTitle({ label, linked }: { label: ThreadReadTarget; linked: boolean }) {
  const links = useLinkedEnvironments(
    linked && label.checkLinkedRoute ? label.sourceEnvironmentId : null,
    linked && label.checkLinkedRoute ? label.environmentId : undefined,
  );
  const linkProps = {
    className:
      "min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring",
    onClick: stopRowToggle,
    onKeyDown: stopRowToggle,
    children: label.title,
  };
  return !linked ? (
    <span className="min-w-0 truncate">{label.title}</span>
  ) : label.useLinkedRoute || links.has(label.environmentId) ? (
    <Link
      {...linkProps}
      to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
      params={{
        viaEnvironmentId: label.sourceEnvironmentId,
        linkedEnvironmentId: label.environmentId,
        linkedThreadId: label.threadId,
      }}
    />
  ) : (
    <Link
      {...linkProps}
      to="/$environmentId/$threadId"
      params={{ environmentId: label.environmentId, threadId: label.threadId }}
    />
  );
}

function ThreadReadSentence({
  label,
  title,
}: {
  label: ThreadReadLabelData;
  title: React.ReactElement;
}) {
  return (
    <span className="flex min-w-0">
      {label.status === "completed" ? (
        <T>
          <span className="shrink-0">Read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "failed" ? (
        <T>
          <span className="shrink-0">Failed to read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "declined" ? (
        <T>
          <span className="shrink-0">Declined to read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "stopped" ? (
        <T>
          <span className="shrink-0">Stopped reading thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : (
        <T>
          <span className="shrink-0">Reading thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      )}
    </span>
  );
}

type OutgoingMessage = NonNullable<ReturnType<typeof threadSendTarget>>;

function Recipient({
  recipient,
  linked,
}: {
  recipient: OutgoingMessage["recipients"][number];
  linked: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const target = useResolvedThreadTarget(
    recipient,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
      {target ? (
        <ThreadTargetTitle label={target} linked={linked && ctx.threadRef !== null} />
      ) : (
        gt`Thread`
      )}
      {linked && recipient.failed ? <span className="text-destructive">{gt`Failed`}</span> : null}
    </span>
  );
}

export function OutgoingMessageLabel({
  send,
  entry,
  open,
}: {
  send: OutgoingMessage;
  entry: TimelineWorkEntry;
  open: boolean;
}) {
  const gt = useGT();
  const status = entry.toolLifecycleStatus;
  const failed = status === "failed" || workEntryDisplayIndicatesToolFailure(entry);
  const action =
    status === "stopped"
      ? gt`Stopped`
      : status === "declined"
        ? gt`Declined`
        : status === "inProgress"
          ? gt`Sending`
          : failed
            ? gt`Failed`
            : gt`Sent`;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className={cn("shrink-0", failed && "text-destructive")}>{action}</span>
      <span
        className={cn(
          "flex min-w-0 items-center gap-2 font-medium text-foreground/90",
          !open && "max-w-[60%] shrink-0",
        )}
      >
        {send.recipients.slice(0, 2).map((recipient) => (
          <Recipient key={recipient.ref.threadId} recipient={recipient} linked={false} />
        ))}
      </span>
      {send.recipients.length > 2 ? (
        <span className="shrink-0 tabular-nums">+{send.recipients.length - 2}</span>
      ) : null}
      {!failed && send.recipients.some((recipient) => recipient.failed) ? (
        <CircleAlertIcon aria-label={gt`Failed`} className="size-3.5 shrink-0 text-destructive" />
      ) : null}
      <StepChevron open={open} always />
      {!open && send.message ? (
        <span dir="auto" className="min-w-0 flex-1 truncate text-muted-foreground/75">
          {markdownPlainText(send.message.slice(0, 400))}
        </span>
      ) : null}
    </span>
  );
}

function OutgoingMessageRow({
  send,
  workEntry,
  groupAnchorKey,
}: WorkEntryRowProps & { send: OutgoingMessage }) {
  const ctx = use(TimelineRowCtx);
  const group = use(WorkGroupViewCtx);
  const id = useId();
  const syncLayout = useSyncLayout();
  const disclosure = useActivityDisclosure({
    cache: group?.state.expandedEntries ?? ctx.workGroupViewState.expandedEntries,
    disclosureKey: workEntry.id,
    defaultOpen: ctx.autoExpandedEntryIds.has(workEntry.id),
  });
  const item = workEntry.projectedItem;
  const [inspect, setInspect] = useState(false);
  const gt = useGT();
  return (
    <div data-t3-part="outgoing-message">
      <WorkLogButton
        icon={<ArrowRightLeftIcon aria-hidden className="size-3.5 text-icon-muted" />}
        aria-expanded={disclosure.open}
        aria-controls={id}
        onClick={() => {
          if (group) group.onToggleEntry();
          else if (groupAnchorKey !== undefined) ctx.onToggleWorkEntry(groupAnchorKey);
          disclosure.toggle();
          syncLayout();
        }}
        label={<OutgoingMessageLabel send={send} entry={workEntry} open={disclosure.open} />}
      />
      <ActivityDisclosurePanel id={id} open={disclosure.open} instant={disclosure.instant}>
        {disclosure.open ? (
          <WorkLogDetails>
            <div className="flex min-w-0 flex-col gap-1.5 py-1 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {send.recipients.map((recipient) => (
                  <Recipient key={recipient.ref.threadId} recipient={recipient} linked />
                ))}
              </div>
              {send.message ? (
                <div
                  dir="auto"
                  className="whitespace-pre-wrap wrap-anywhere leading-relaxed text-foreground"
                >
                  {send.message}
                </div>
              ) : null}
              {item ? (
                <details
                  open={inspect}
                  onToggle={(event) => setInspect(event.currentTarget.open)}
                  className="text-xs text-muted-foreground"
                >
                  <summary className="w-fit cursor-pointer select-none hover:text-foreground">{gt`Details`}</summary>
                  {inspect ? (
                    <V2ItemInspector
                      projectedItem={item}
                      environmentId={ctx.activeThreadEnvironmentId}
                      cwd={ctx.markdownCwd}
                      workspaceRoot={ctx.workspaceRoot}
                      onOpenToolDiff={ctx.onOpenToolDiff}
                      onImageExpand={ctx.onImageExpand}
                      source={ctx.turnItemSource}
                      rowLabel={workEntry.label}
                    />
                  ) : null}
                </details>
              ) : null}
            </div>
          </WorkLogDetails>
        ) : null}
      </ActivityDisclosurePanel>
    </div>
  );
}

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text";

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

function ReasoningTraceEntry({
  entry,
  isStreaming,
}: {
  readonly entry: TimelineWorkEntry;
  readonly isStreaming: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const projected = entry.projectedItem;
  const fetches =
    projected !== undefined &&
    projected.item.type === "reasoning" &&
    turnItemNeedsDetailFetch(projected.item);
  const detail = useTurnItemDetail(
    fetches && projected !== undefined
      ? {
          environmentId: ctx.activeThreadEnvironmentId,
          threadId: projected.sourceThreadId,
          itemId: projected.sourceItemId,
          revision: turnItemDetailRevision(projected.item),
        }
      : null,
    ctx.turnItemSource?.detail,
  );
  const fetchedItem = detail.data?.item;
  const fetchedReasoning = fetchedItem?.type === "reasoning" ? fetchedItem : null;
  const text = fetchedReasoning !== null ? fetchedReasoning.text : (entry.detail ?? "");
  const reveal = useTranscriptReveal(text, isStreaming, fetches);
  const pending = fetches && fetchedReasoning === null && detail.isPending;
  const unavailable = fetches && fetchedReasoning === null && detail.data?.item === null;
  const error = fetches && fetchedReasoning === null && !unavailable ? detail.error : null;
  return (
    <>
      {text ? (
        <ChatMarkdown
          className="thinking-trace"
          {...reveal}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          skills={ctx.skills}
          streamingId={entry.id}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onImageExpand={ctx.onImageExpand}
          lineBreaks
        />
      ) : null}
      {pending || error || unavailable ? (
        <TurnItemDetailStatus pending={pending} error={error} unavailable={unavailable} />
      ) : null}
    </>
  );
}

export function ReasoningTraceContent({
  entries,
  inTurn = false,
}: {
  readonly entries: ReadonlyArray<TimelineWorkEntry>;
  /** Opened by the turn at work, not by the reader, so it takes no more room than a live one. */
  readonly inTurn?: boolean;
}) {
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const isStreaming = (entry: TimelineWorkEntry) =>
    isWorking && entry.runId === latestRunId && entry.toolLifecycleStatus === "inProgress";
  const live = entries.some(isStreaming);
  // Keep the reader's scroll position on completion, without attaching observers to history.
  const [startedLive] = useState(
    live || (inTurn && isWorking && entries.at(-1)?.runId === latestRunId),
  );
  const content = entries.map((entry) => (
    <ReasoningTraceEntry key={entry.id} entry={entry} isStreaming={isStreaming(entry)} />
  ));
  return (
    <WorkLogDetails>
      {(live || startedLive) && !terminal ? (
        <div className="cursor-thinking-scroller">
          <BottomStickScrollArea live carried>
            {content}
          </BottomStickScrollArea>
        </div>
      ) : (
        content
      )}
    </WorkLogDetails>
  );
}

type WorkEntryRowProps = {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
  displayLabel?: string | undefined;
  groupAnchorKey?: string;
  nativeNoticeRepeat?: Extract<TimelineRow, { kind: "work" }>["nativeNoticeRepeat"];
  /** What the row this one takes over from said. */
  from?: string | undefined;
};
const NO_LIFECYCLE_ITEMS: ReadonlyArray<OrchestrationV2TurnItem> = [];

type TimelineThreadTurnItemProjection = {
  readonly projection: {
    readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem> | undefined;
  };
};

const selectTimelineThreadTurnItems = (
  thread: TimelineThreadTurnItemProjection | null | undefined,
) => thread?.projection.turnItems ?? NO_LIFECYCLE_ITEMS;

function isToolWorkEntry(workEntry: TimelineWorkEntry): boolean {
  if (workEntry.questionAnswer !== undefined) return false;
  const itemType =
    workEntry.projectedItem?.item.type ?? workEntry.structuredPayload?.type ?? workEntry.itemType;
  if (itemType !== undefined) {
    return (
      itemType === "command_execution" ||
      itemType === "file_change" ||
      itemType === "dynamic_tool" ||
      itemType === "web_search" ||
      itemType === "file_search"
    );
  }
  return workEntry.command !== undefined || workEntry.toolData !== undefined;
}

function TimelineToolWorkEntryCardRow(props: {
  readonly workEntry: TimelineWorkEntry;
  readonly workspaceRoot: string | undefined;
  readonly groupAnchorKey?: string | undefined;
  readonly autoExpanded?: boolean | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const groupView = use(WorkGroupViewCtx);
  const { workEntry } = props;
  const messages = useMessages();
  const threadTarget = useThreadReadTarget(
    workEntry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const threadLabel = threadReadLabel(
    workEntryDisplayLabel(workEntry, props.workspaceRoot, messages),
    workEntry,
    threadTarget,
    messages,
  );
  const item = workEntry.projectedItem?.item ?? workEntry.structuredPayload;
  const iconName = workEntryIconName(workEntry);
  const identityIcon = workEntryIdentityIcon(workEntry);
  const icon =
    identityIcon !== undefined ||
    iconName === "t3-code" ||
    iconName === "browser" ||
    iconName === "computer" ||
    iconName === "computer-running" ||
    iconName === "device" ||
    iconName === "pull-request" ? (
      <ToolActivityIconView
        icon={identityIcon}
        fallbackName={iconName}
        className="icon size-3.5 shrink-0"
        muted
      />
    ) : null;
  // Recorded items already contain their complete bodies and have no server to hydrate from.
  const detailSource =
    workEntry.projectedItem && ctx.replaySpeed === undefined
      ? {
          kind: "projected" as const,
          projectedItem: workEntry.projectedItem,
          environmentId: ctx.activeThreadEnvironmentId,
        }
      : undefined;
  const groupAnchorKey = props.groupAnchorKey;
  const onToggleEntry =
    groupView !== null
      ? () => groupView.onToggleEntry()
      : groupAnchorKey === undefined
        ? undefined
        : () => ctx.onToggleWorkEntry(groupAnchorKey);
  const cardProps = {
    environmentId: ctx.activeThreadEnvironmentId,
    entry: workEntry,
    workspaceRoot: props.workspaceRoot,
    cwd: ctx.markdownCwd ?? props.workspaceRoot,
    icon,
    detailSource,
    turnItemSource: ctx.turnItemSource,
    disclosureCache: ctx.workGroupViewState.expandedEntries,
    autoExpanded: props.autoExpanded ?? ctx.autoExpandedEntryIds.has(workEntry.id),
    onToggleEntry,
    onImageExpand: (source: string, alt: string) =>
      ctx.onImageExpand({ images: [{ src: source, name: alt }], index: 0 }),
    threadReadTitle:
      threadLabel === null || ctx.threadRef === null ? undefined : (
        <ThreadReadLabel label={threadLabel} linked titleOnly />
      ),
  };
  const readsLifecycle =
    item !== undefined &&
    (isT3ThreadWait(item) || (isNativeWaitTool(item) && isOrchestrationV2WorkActive(item.status)));
  return readsLifecycle ? (
    <TimelineWaitToolWorkEntryCardRow item={item} cardProps={cardProps} />
  ) : (
    <ToolWorkEntryCard {...cardProps} />
  );
}

function TimelineWaitToolWorkEntryCardRow(props: {
  readonly item: OrchestrationV2TurnItem;
  readonly cardProps: ComponentProps<typeof ToolWorkEntryCard>;
}) {
  const ctx = use(TimelineRowCtx);
  const lifecycleItems = useAtomValue(
    environmentThreadDetails.threadAtom(
      scopeThreadRef(ctx.activeThreadEnvironmentId, props.item.threadId),
    ),
    selectTimelineThreadTurnItems,
  );
  return <ToolWorkEntryCard {...props.cardProps} lifecycleItems={lifecycleItems} />;
}

export function TimelineNativeWorkflowToolRow({
  row,
}: {
  readonly row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const item = row.projectedItem.item;
  const workEntry: TimelineWorkEntry = {
    id: item.id,
    createdAt: row.createdAt,
    label:
      item.type === "notification"
        ? item.summary
        : item.title?.trim() || item.type.replaceAll("_", " "),
    tone: item.type === "notification" || item.type === "system_notice" ? "info" : "tool",
    itemType: item.type,
    structuredPayload: item,
    projectedItem: row.projectedItem,
  };
  return (
    <div data-t3-part="timeline-tool-call">
      <SimpleWorkEntryRow workEntry={workEntry} workspaceRoot={ctx.workspaceRoot} />
    </div>
  );
}

export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {
  const ctx = use(TimelineRowCtx);
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const item = props.workEntry.projectedItem?.item ?? props.workEntry.structuredPayload;
  if (item?.type === "subagent") {
    return (
      <SubagentTaskTracker members={[item]}>
        <SubagentTurnItemLink
          parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
          item={item}
          onOpenThread={ctx.onOpenThread}
        />
      </SubagentTaskTracker>
    );
  }
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  if (item?.type === "notification" && childThreadId !== undefined) {
    return (
      <SubagentNotificationLink
        parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
        childThreadId={childThreadId}
        taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
        outcome={item.outcome}
        createdAt={props.workEntry.createdAt}
        timestampFormat={ctx.timestampFormat}
        onOpenThread={ctx.onOpenThread}
        fallback={<WorkEntryLogRow {...props} />}
      />
    );
  }
  // A harness's own to-do tool says what it changed, so it stays a step like any other.
  const todoPlan =
    item?.type === "todo_list" || (terminal && item?.type === "dynamic_tool")
      ? readNativeTodoPlan(item)
      : null;
  if (todoPlan !== null) {
    return (
      <NativeTodoPane
        plan={todoPlan}
        runId={item?.runId ?? null}
        disclosureCache={ctx.workGroupViewState.expandedEntries}
      />
    );
  }
  if (isToolWorkEntry(props.workEntry)) {
    const send = threadSendTarget(item, ctx.activeThreadEnvironmentId);
    if (send) return <OutgoingMessageRow {...props} send={send} />;
    return (
      <TimelineToolWorkEntryCardRow
        workEntry={props.workEntry}
        workspaceRoot={props.workspaceRoot}
        groupAnchorKey={props.groupAnchorKey}
      />
    );
  }
  return <WorkEntryLogRow {...props} />;
});

export function ViewedImagesTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "viewed-images" }>;
}) {
  const { threadRef, workspaceRoot, onImageExpand } = use(TimelineRowCtx);
  if (!threadRef) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 px-0.5" data-image-gallery>
      {row.images.map(({ path, pending }) => {
        const image = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return image ? (
          <ChatMarkdownAssetImage
            key={path}
            environmentId={threadRef.environmentId}
            resource={image.resource}
            pending={pending}
            alt={image.alt}
            srcFragment={image.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={10}
            onImageExpand={onImageExpand}
          />
        ) : null;
      })}
    </div>
  );
}

function WorkEntryLogRow(props: WorkEntryRowProps) {
  const { workEntry, workspaceRoot, displayLabel, groupAnchorKey } = props;
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(workEntry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const { threadRef, onImageExpand, timestampFormat } = ctx;
  const { retryableWorkspacePreparationRunIds, onRetryWorkspacePreparation } = ctx;
  const threadTarget = useThreadReadTarget(
    workEntry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const createdThread =
    workEntry.projectedItem?.item.type === "thread_created"
      ? workEntry.projectedItem.item
      : undefined;
  const notifiedSubagentThreadId =
    workEntry.projectedItem?.item.type === "notification"
      ? notificationChildThreadId(workEntry.projectedItem.item.source)
      : undefined;
  const groupView = use(WorkGroupViewCtx);
  const expandedEntries =
    groupView?.state.expandedEntries ?? ctx.workGroupViewState.expandedEntries;
  const collapsedEntries =
    groupView?.state.collapsedEntries ?? ctx.workGroupViewState.collapsedEntries;
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(() => {
    if (expandedEntries.has(workEntry.id)) return true;
    if (collapsedEntries.has(workEntry.id)) return false;
    return null;
  });
  const expanded = expandedOverride ?? ctx.autoExpandedEntryIds.has(workEntry.id);
  const syncLayout = useSyncLayout();
  const labelRef = useRef<HTMLSpanElement>(null);
  const [labelCutOff, setLabelCutOff] = useState(false);
  const toggleExpanded = () => {
    const next = !expanded;
    if (groupView) groupView.onToggleEntry();
    else if (groupAnchorKey !== undefined) ctx.onToggleWorkEntry(groupAnchorKey);
    if (next) {
      expandedEntries.add(workEntry.id);
      collapsedEntries.delete(workEntry.id);
    } else {
      expandedEntries.delete(workEntry.id);
      collapsedEntries.add(workEntry.id);
    }
    if (!next && workEntry.projectedItem?.item.type === "file_change") setLabelCutOff(false);
    setExpandedOverride(next);
    syncLayout();
  };
  const isReasoning = workEntry.itemType === "reasoning";
  const thoughtHeld = useHeldOpen(isReasoning && expanded);
  const { line: thoughtLine, body: thoughtBody } = useLineTravel(expanded);
  const questionHeading = workEntry.questionAnswer
    ? getQuestionTextPreview(workEntry.questionAnswer)
    : "";
  const thoughtName = workEntry.toolLifecycleStatus === "inProgress" ? gt`Thinking` : gt`Thought`;
  const previewText =
    isReasoning && expanded
      ? thoughtName
      : questionHeading || (displayLabel ?? workEntryDisplayLabel(workEntry, workspaceRoot, m));
  const item = workEntry.projectedItem?.item;
  const labelOnly = item !== undefined && inspectorRepeatsLabel(item, previewText);
  // An opened edit row wraps a cut-off file name, since its panel no longer repeats the path.
  const opensFileName = expanded && item?.type === "file_change";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether the label fits on one line
  useLayoutEffect(() => {
    const label = labelRef.current;
    const measures = labelOnly ? !expanded : opensFileName && !labelCutOff;
    if (!label || !measures || !previewText) return;
    const measure = () => setLabelCutOff(label.scrollWidth > label.clientWidth + 1);
    measure();
    return observeResize(label, measure);
  }, [labelOnly, expanded, opensFileName, labelCutOff, previewText]);
  const wrapLabel = expanded && (labelOnly || (opensFileName && labelCutOff));
  const selectableLabel = wrapLabel || opensFileName;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval)
    return (
      <div data-t3-part="timeline-approval">
        <TimelinePendingApprovalRow approval={pendingApproval} />
      </div>
    );
  const notice = item ?? workEntry.structuredPayload;
  const fallback = workEntry.nativeTerminalFallback;
  const nativeTerminalAction =
    fallback !== undefined && ctx.onOpenNativeTerminal !== undefined ? (
      <button
        type="button"
        className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded px-1.5 text-xs font-medium text-muted-foreground hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={(event) => {
          event.stopPropagation();
          ctx.onOpenNativeTerminal?.(fallback);
        }}
        onKeyDown={stopRowToggle}
      >
        <TerminalIcon aria-hidden className="size-3.5" />
        <T>Open in terminal</T>
      </button>
    ) : null;
  const signInAction =
    notice?.type === "system_notice" &&
    notice.mcpSignIn !== undefined &&
    notice.providerThreadId !== null ? (
      <McpSignInAction
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={notice.threadId}
        providerThreadId={notice.providerThreadId}
        server={notice.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(notice.updatedAt)}
      />
    ) : null;
  const noticeAction =
    signInAction !== null || nativeTerminalAction !== null ? (
      <span className="inline-flex items-center gap-1.5">
        {signInAction}
        {nativeTerminalAction}
      </span>
    ) : undefined;
  // The sign-in that finishes a server an agent added for the user; other notices stay rows.
  if (
    notice?.type === "system_notice" &&
    notice.mcpSignIn?.requested === true &&
    notice.providerThreadId !== null
  ) {
    return (
      <McpSignInCard
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={notice.threadId}
        providerThreadId={notice.providerThreadId}
        server={notice.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(notice.updatedAt)}
      />
    );
  }
  if (
    notice?.type === "system_notice" ||
    (notice?.type === "notification" &&
      (notice.source.kind === "system" || notice.source.kind === "command"))
  ) {
    return (
      <NativeNotice
        item={notice}
        fullDetail={
          notice.type === "notification" && notice.detailTruncated && workEntry.projectedItem ? (
            <V2ItemInspector
              projectedItem={workEntry.projectedItem}
              environmentId={ctx.activeThreadEnvironmentId}
              cwd={ctx.markdownCwd}
              workspaceRoot={workspaceRoot}
              onOpenToolDiff={ctx.onOpenToolDiff}
              onImageExpand={ctx.onImageExpand}
              source={ctx.turnItemSource}
              rowLabel={previewText}
            />
          ) : null
        }
        repeat={props.nativeNoticeRepeat}
        timestampFormat={timestampFormat}
        expanded={expanded}
        action={noticeAction}
        onExpandedChange={(open) => {
          if (open !== expanded) toggleExpanded();
        }}
      />
    );
  }
  if (item?.type === "error" && item.status === "failed") {
    const warning = item.failure.class === "usage_limit";
    const resetAt = item.failure.resetAt;
    const verificationUrl = item.failure.verificationUrl;
    // The reset time is the viewer's local time; naming the zone keeps it
    // unambiguous. Both read the zone now, since the device's can change.
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const resetTime = resetAt
      ? `${formatUpcomingTimestamp(resetAt, timestampFormat, undefined, timeZone, m)} (${timeZone})`
      : null;
    const label = warning
      ? resetTime
        ? gt`Usage limit reached. Retry after ${{ resetTime }}.`
        : gt`Usage limit reached.`
      : workEntry.label;
    const retryRunId =
      item.runId !== null &&
      retryableWorkspacePreparationRunIds.has(item.runId) &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
        ? item.runId
        : null;
    return (
      <WorkLogRow
        data-v2-item-type="error"
        data-v2-item-visibility={workEntry.projectedItem?.visibility}
        wrapLabel
        icon={
          <CircleAlertIcon
            className={cn("size-4", warning ? "text-warning" : "text-destructive")}
          />
        }
        label={
          <span
            className={cn("text-sm font-medium", warning ? "text-warning" : "text-destructive")}
          >
            {label}
          </span>
        }
        trailing={
          <TimelineRowTimestamp
            createdAt={workEntry.createdAt}
            timestampFormat={timestampFormat}
            alwaysVisible
          />
        }
      >
        {!warning ? (
          <p className="ms-6 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80">
            {item.failure.message}
          </p>
        ) : null}
        {verificationUrl !== undefined ? (
          <div className="ms-6 pb-1">
            <Button
              size="xs"
              variant="outline"
              render={<a href={verificationUrl} target="_blank" rel="noopener noreferrer" />}
            >
              <T>Verify Google account</T>
              <ExternalLinkIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        {retryRunId !== null && onRetryWorkspacePreparation ? (
          <div className="ms-6 pb-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onRetryWorkspacePreparation(retryRunId)}
            >
              <RotateCcwIcon aria-hidden />
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
      </WorkLogRow>
    );
  }
  const iconConfig = workToneIcon(workEntry.tone);
  const showWarningIndicator = workEntry.sourceActivityKind === "runtime.warning";
  const showFailedIndicator =
    !showWarningIndicator && workEntryDisplayIndicatesToolFailure(workEntry);
  const showDestructiveRowStyle =
    !showWarningIndicator &&
    showFailedIndicator &&
    (workEntrySignalsSevereFailure(workEntry) || !workLogEntryIsToolLike(workEntry));
  const entryIconName =
    showWarningIndicator || showDestructiveRowStyle ? "circle-alert" : workEntryIconName(workEntry);
  const entryToolIcon =
    showWarningIndicator || showDestructiveRowStyle
      ? undefined
      : workEntryIdentityIcon(workEntry, serverIcon);
  const answerPreview = workEntry.questionAnswer
    ? getQuestionAnswerHistory(
        workEntry.questionAnswer,
        userInputRequestQuestions(workEntry.structuredPayload),
        m,
      ).preview
    : null;
  const viewedImagePath = workEntryViewedImagePath(workEntry);
  const payload = workEntry.structuredPayload;
  const mcpSignIn =
    payload?.type === "system_notice" &&
    payload.mcpSignIn !== undefined &&
    payload.providerThreadId !== null ? (
      <McpSignInAction
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={payload.threadId}
        providerThreadId={payload.providerThreadId}
        server={payload.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(payload.updatedAt)}
      />
    ) : null;
  const skill =
    payload?.type === "dynamic_tool"
      ? claudeSkillInvocation(payload.toolName, payload.input)
      : undefined;
  const fileRead = toolGroupAction(workEntry) === "read";
  const plainOutput = fileRead
    ? workEntryReadOutput(workEntry, workspaceRoot)
    : skill
      ? (skill.args ?? null)
      : undefined;
  const viewedImage =
    viewedImagePath && threadRef
      ? resolveViewedImageAsset(viewedImagePath, {
          threadId: threadRef.threadId,
          workspaceRoot,
        })
      : null;
  const groupViewedImages = groupView?.viewedImages;
  // Images in this entry's expanded body page through the group's viewed images, like its strip.
  const expandImage =
    viewedImage && groupViewedImages
      ? (preview: ExpandedImagePreview) =>
          onImageExpand(workGroupImageGallery(groupViewedImages, viewedImagePath, preview))
      : onImageExpand;
  const canExpand =
    previewText.trim().length > 0 ||
    (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) ||
    Boolean(
      workEntryRawCommand(workEntry) ||
      workEntry.command?.trim() ||
      workEntry.detail?.trim() ||
      workEntry.changedFiles?.length ||
      viewedImage,
    );
  const expandedBody =
    expanded && !isReasoning && (plainOutput !== undefined || item === undefined)
      ? plainOutput !== undefined
        ? plainOutput
        : buildToolCallExpandedBody(
            workEntry,
            workspaceRoot,
            previewText,
            viewedImage ? viewedImagePath : null,
            m,
          )
      : null;
  const plainBody = expandedBody ? (
    <pre ref={observeScrollFade} className={toolCallExpandedBodyClassName}>
      <span className="block">{expandedBody}</span>
    </pre>
  ) : null;
  const showsPlainToolOutput =
    plainOutput !== undefined &&
    item !== undefined &&
    (turnItemNeedsDetailFetch(item) ||
      (fileRead && item.type === "dynamic_tool" && item.output != null));
  const canExpandProjectedItem = labelOnly
    ? expanded || labelCutOff
    : plainOutput !== undefined
      ? Boolean(plainOutput || viewedImage || workEntry.questionAnswer || showsPlainToolOutput)
      : item === undefined
        ? canExpand
        : isReasoning
          ? Boolean(
              workEntry.detail?.trim() || (item.type === "reasoning" && item.textOmitted === true),
            )
          : Boolean(viewedImage || workEntry.questionAnswer || inspectorHasDetail(item));
  const iconWrapperClass = cn(
    "flex size-4 items-center justify-center",
    showWarningIndicator
      ? "text-warning"
      : showDestructiveRowStyle
        ? "text-destructive"
        : showFailedIndicator
          ? failedToolIconClassName
          : workEntry.tone === "tool"
            ? "text-icon-muted"
            : iconConfig.className,
  );
  const headingClass = showWarningIndicator
    ? "font-medium text-warning"
    : showDestructiveRowStyle
      ? "font-medium text-destructive"
      : workLogEntryIsToolLike(workEntry)
        ? "text-secondary-label"
        : "text-foreground/80";
  const threadLabel = isReasoning ? null : threadReadLabel(previewText, workEntry, threadTarget, m);
  const accessiblePreview = [threadLabel?.text ?? previewText, answerPreview]
    .filter(Boolean)
    .join(": ");
  const accessibleDisplayText = showFailedIndicator
    ? gt`${{ label: accessiblePreview }}, tool call failed`
    : accessiblePreview;
  const rowToggleProps = canExpandProjectedItem
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": accessibleDisplayText,
        "aria-expanded": expanded,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            toggleExpanded();
          }
        },
      }
    : undefined;

  return (
    <WorkLogRow
      data-work-entry-id={workEntry.id}
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-tool-name={
        workEntry.projectedItem?.item.type === "dynamic_tool"
          ? workEntry.projectedItem.item.toolName
          : undefined
      }
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      onClick={
        canExpandProjectedItem
          ? (event) => {
              const selection = selectableLabel
                ? event.currentTarget.ownerDocument.defaultView?.getSelection()
                : null;
              if (
                selection &&
                !selection.isCollapsed &&
                labelRef.current?.contains(selection.anchorNode) &&
                selection.containsNode(event.target as Node, true)
              ) {
                event.stopPropagation();
                return;
              }
              toggleExpanded();
            }
          : undefined
      }
      toggle={rowToggleProps}
      wrapLabel={wrapLabel}
      labelLeaves={isReasoning}
      icon={
        <span
          className={iconWrapperClass}
          role={showFailedIndicator ? "img" : undefined}
          aria-label={showFailedIndicator ? gt`Tool call failed` : undefined}
        >
          <ToolActivityIconView
            icon={entryToolIcon}
            fallbackName={entryIconName}
            className="block size-4 shrink-0 stroke-2"
            muted
          />
        </span>
      }
      label={
        <div className={cn("min-w-0 flex-1", !isReasoning && "overflow-hidden")}>
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-relaxed">
            <span
              ref={labelRef}
              className={cn(
                "min-w-0",
                wrapLabel
                  ? "whitespace-pre-wrap wrap-anywhere"
                  : isReasoning
                    ? "cursor-thinking-header relative"
                    : "truncate",
                selectableLabel && "select-text!",
                !isReasoning && headingClass,
              )}
            >
              {isReasoning && props.from ? (
                <span aria-hidden className="roll-out" data-from={props.from} />
              ) : null}
              {isReasoning ? (
                <>
                  <span
                    aria-hidden={!expanded}
                    className={cn(
                      "absolute inset-y-0 start-0 flex gap-1.5 transition-opacity ease-linear motion-reduce:transition-none",
                      // It shares its place with the line it names: in once that has left, out
                      // before it is back.
                      expanded ? "delay-100 duration-(--motion-exit)" : "opacity-0 duration-50",
                    )}
                  >
                    {thoughtName}
                    <StepChevron open={expanded} />
                  </span>
                  <span
                    ref={thoughtLine}
                    data-thought-line
                    aria-hidden={expanded}
                    className={cn("min-w-0 truncate", expanded && "opacity-0")}
                  >
                    <ChatMarkdown
                      inline
                      className={cn("thinking-trace truncate", props.from && "motion-swap-text")}
                      text={sliceThoughtPreviewSource(workEntry.detail ?? thoughtName)}
                      cwd={ctx.markdownCwd}
                      parseRawHtml={false}
                      extensions={thoughtPreviewMarkdown(thoughtName)}
                    />
                  </span>
                </>
              ) : threadLabel ? (
                <ThreadReadLabel label={threadLabel} linked={ctx.threadRef !== null} />
              ) : (
                previewText
              )}
            </span>
            {answerPreview ? (
              <span
                className={cn(
                  "min-w-0 truncate",
                  expanded ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {answerPreview}
              </span>
            ) : null}
            {mcpSignIn}
            {canExpandProjectedItem ? (
              <StepChevron
                open={expanded && !isReasoning}
                className={isReasoning && expanded ? "invisible" : undefined}
              />
            ) : null}
          </p>
        </div>
      }
      trailing={
        <>
          {nativeTerminalAction}
          {/* Notices skip the timestamp so hovering never moves Sign in. */}
          {item?.type !== "system_notice" ? (
            <TimelineRowTimestamp
              createdAt={workEntry.createdAt}
              timestampFormat={timestampFormat}
            />
          ) : null}
          {createdThread ? (
            <button
              type="button"
              className="shrink-0 rounded-sm text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={
                createdThread.title != null
                  ? gt`Open ${{ title: createdThread.title }}`
                  : gt`Open created thread`
              }
              onClick={(event) => {
                event.stopPropagation();
                ctx.onOpenThread(createdThread.targetThreadId);
              }}
              onKeyDown={stopRowToggle}
            >
              <T>Open chat</T>
            </button>
          ) : null}
          {notifiedSubagentThreadId ? (
            <NotifiedSubagentOpenButton
              threadId={notifiedSubagentThreadId}
              onOpenThread={ctx.onOpenThread}
              onKeyDown={stopRowToggle}
            />
          ) : null}
          {showFailedIndicator &&
          !showDestructiveRowStyle &&
          !toolIconAcceptsTint(entryToolIcon) ? (
            <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
          ) : null}
        </>
      }
    >
      {expanded && viewedImage && threadRef ? (
        <WorkLogDetails kind="media">
          <ChatMarkdownAssetImage
            environmentId={threadRef.environmentId}
            resource={viewedImage.resource}
            alt={viewedImage.alt}
            srcFragment={viewedImage.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={16}
            onImageExpand={expandImage}
          />
        </WorkLogDetails>
      ) : null}
      {expanded && workEntry.questionAnswer ? (
        <QuestionAnswerHistory
          answer={workEntry.questionAnswer}
          questions={userInputRequestQuestions(workEntry.structuredPayload)}
        />
      ) : null}
      {thoughtHeld ? (
        <div ref={thoughtBody} inert={!expanded} className={cn(!expanded && "h-0 opacity-0")}>
          <ReasoningTraceContent entries={[workEntry]} />
        </div>
      ) : null}
      {expanded &&
      !isReasoning &&
      !labelOnly &&
      !workEntry.questionAnswer &&
      canExpandProjectedItem &&
      (expandedBody ||
        showsPlainToolOutput ||
        (workEntry.projectedItem && plainOutput === undefined)) ? (
        <WorkLogDetails kind={item?.type === "file_change" ? "compact-panel" : "panel"}>
          {workEntry.projectedItem && plainOutput === undefined ? (
            <V2ItemInspector
              projectedItem={workEntry.projectedItem}
              environmentId={ctx.activeThreadEnvironmentId}
              cwd={ctx.markdownCwd}
              workspaceRoot={workspaceRoot}
              onOpenToolDiff={ctx.onOpenToolDiff}
              onImageExpand={expandImage}
              source={ctx.turnItemSource}
              rowLabel={previewText}
            />
          ) : showsPlainToolOutput && workEntry.projectedItem ? (
            <FetchedToolOutput
              projectedItem={workEntry.projectedItem}
              environmentId={ctx.activeThreadEnvironmentId}
              fileRead={fileRead}
              cwd={ctx.markdownCwd ?? workspaceRoot}
              workspaceRoot={workspaceRoot}
              fallbackBody={plainBody}
              onImageExpand={expandImage}
              source={ctx.turnItemSource}
              showsViewedImage={Boolean(viewedImage)}
            />
          ) : (
            plainBody
          )}
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}

function QuestionAnswerHistory({
  answer,
  questions,
}: {
  answer: import("@t3tools/contracts").UserInputAttachmentAnswerPayload;
  questions: ReturnType<typeof userInputRequestQuestions>;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const { entries } = getQuestionAnswerHistory(answer, questions, useMessages());
  const attachments = Object.values(answer.attachmentsByQuestionId).flat();
  const resources = attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(activeThreadEnvironmentId, resources);
  return (
    <div className="ms-6 mt-2 space-y-2" onClick={stopRowToggle}>
      {entries.map((entry) => {
        return (
          <div key={entry.id} className="space-y-1">
            {answer.questionTextById?.[entry.id] ? (
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {answer.questionTextById[entry.id]}
              </p>
            ) : null}
            {entry.text ? (
              <p className="ms-3 whitespace-pre-wrap text-sm text-muted-foreground">{entry.text}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {entry.attachments.map((attachment) => {
                const url = urls[attachments.indexOf(attachment)];
                return (
                  <a
                    key={attachment.id}
                    href={url ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm underline"
                  >
                    {attachment.type === "image" && url ? (
                      <img
                        src={url}
                        alt={attachment.name}
                        className="h-20 max-w-32 rounded object-contain"
                      />
                    ) : (
                      attachment.name
                    )}
                  </a>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function NotifiedSubagentOpenButton(props: {
  readonly threadId: ThreadId;
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const handlers = trigger((intent) => props.onOpenThread(props.threadId, undefined, intent));
  return (
    <InlineButton
      aria-label={gt`Open subagent thread`}
      {...handlers}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onClick?.(event);
      }}
      onKeyDown={(event) => {
        props.onKeyDown(event);
        handlers.onKeyDown?.(event);
      }}
    >
      <T>Open subagent</T>
    </InlineButton>
  );
}
