import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  sideThreadComposer,
  sideThreadKindOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
  subagentDetailPreview,
  summarizeSubagentStatuses,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  isTerminalSubagentStatus,
  promptTitle,
  workflowMemberModelSelection,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { subagentRequest, threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2Subagent,
  type OrchestrationV2SubagentLiveContent,
  type OrchestrationV2SubagentTranscriptEntry,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type ScopedThreadRef,
  type ServerProvider,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleXIcon,
  FileTextIcon,
  GitBranchIcon,
  GitForkIcon,
  SquareIcon,
} from "lucide-react";
import { createContext, Fragment, use, useId, useState, type ReactNode } from "react";

import ChatMarkdown from "../ChatMarkdown";
import { AsciiLoader } from "../ui/ascii-loader";
import { TerminalSpinner } from "../ui/terminal-spinner";
import { ActivityDisclosurePanel } from "./ActivityDisclosure";
import { GlyphSwap } from "./GlyphSwap";
import { RollingText } from "./RollingText";
import { ToolWorkEntryCard, type ToolWorkEntryCardEntry } from "./ToolWorkEntryCard";
import { TranscriptStyleCtx } from "./transcriptStyle";

import { RelativeTime } from "~/components/RelativeTime";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { LiveViewPausedNote, useSubagentLiveContent } from "~/hooks/useSubagentLiveContent";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  readThreadShell,
  useDescendantSubagentShells,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useReopenedRemoteTasks,
  useServerConfigs,
  useThreadVisibleTurnItems,
} from "~/state/entities";
import { useEnvironment, useEnvironmentProviders } from "~/state/environments";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { ScrollArea } from "../ui/scroll-area";
import { observeScrollFade } from "~/lib/scrollFade";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { AgentElapsed, WorkflowMemberElapsed } from "./AgentElapsed";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { phaseElapsed } from "./ThreadLineageWorkflowRow";
import { ThreadRelationshipIcon, threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { EnvironmentSubagentAvatar } from "./V2LifecycleRow";
import { TranscriptLinkScope } from "./TranscriptLinkScope";
import { useChildThreadLiveStep } from "./childThreadSteps";
import {
  formatLiveHookLine,
  formatNativeDuration,
  formatSubagentLiveText,
} from "./subagentHookFormat";
import {
  mergeSubagentTranscriptPage,
  selectSubagentTranscriptDisplay,
  selectSubagentTranscriptEntries,
  type SubagentTranscriptState,
  resolvePanelSubagentStopTarget,
  toSubagentElapsedInput,
  type PanelSubagentStopTarget,
} from "./threadSubagentsPanel.logic";

const ROW_CLASS =
  "group/subagent-row relative flex w-full items-center gap-2.5 rounded-md py-1.5 pr-1.5 text-left transition-colors hover:bg-accent/60";
const HOVER_HIDE_CLASS =
  "transition-opacity group-hover/subagent-row:opacity-0 group-has-[[data-subagent-action]:focus-visible]/subagent-row:opacity-0 pointer-coarse:opacity-0";
const TRIGGER_CLASS =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";
type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

function isMinimalTranscriptStyle(style: string): boolean {
  return style === "minimal" || style === "minimal-plus" || style === "km";
}

function isTerminalTranscriptStyle(style: string): boolean {
  return style === "terminal";
}

interface PanelCtxValue {
  readonly threadRef: ScopedThreadRef;
  readonly currentThread: Pick<
    OrchestrationV2ThreadShell,
    "projectId" | "worktreePath" | "branch"
  > | null;
  readonly currentProject: ReturnType<typeof useProjects>[number] | undefined;
  readonly projects: ReadonlyArray<ReturnType<typeof useProjects>[number]>;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>;
  readonly openSurfaceIds: ReadonlySet<string>;
  readonly workflowMemberDescendants: ReadonlyMap<
    ThreadId,
    ReadonlyArray<ThreadSubagentOverviewRow>
  >;
  readonly stoppingId: string | null;
  readonly subagentTurnItemsById: ReadonlyMap<string, SubagentTurnItem>;
  readonly canOperate: boolean;
  readonly canOperateWorkflow: boolean;
  readonly openSideThread: (threadId: ThreadId, intent: SideThreadOpenIntent) => void;
  readonly openInMain: (threadId: ThreadId) => void;
  readonly stopTarget: (stopKey: string, target: PanelSubagentStopTarget) => void;
  readonly openTranscript: (subagentId: string) => void;
}

const PanelCtx = createContext<PanelCtxValue | null>(null);
function usePanelContext(): PanelCtxValue {
  const context = use(PanelCtx);
  if (context === null) {
    throw new Error("Subagent panel rows must be rendered inside their provider");
  }
  return context;
}

function nonEmptyTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function formatCompactPreview(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^Requested model [^;\n]+;\s*the provider reported running [^.\n]+\.\s*/i, "")
    .replace(/\[([^\]]+)\]\([^)\s]*(?:\)|$)/g, "$1")
    .replace(/[*`#]+/g, "")
    .trim();
  return subagentCardDetail(cleaned.length > 0 ? cleaned : raw);
}

function focusOpenedPanelThread(parentRef: ScopedThreadRef, childThreadId: ThreadId) {
  const kind = sideThreadKindOf(
    readThreadShell(scopeThreadRef(parentRef.environmentId, childThreadId))?.source ?? null,
  );
  requestWorkspaceFocus(
    kind !== null && sideThreadComposer(kind) === "composer"
      ? {
          area: "panel",
          selector: `[data-side-chat-pane="${CSS.escape(childThreadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
        }
      : { area: "panel" },
  );
}

function RowActionButton(props: {
  readonly label: string;
  readonly tooltip?: ReactNode;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          data-subagent-action=""
          variant="ghost"
          size="icon-micro"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={(event) => {
            event.stopPropagation();
            props.onClick();
          }}
          className="relative"
        >
          {props.children}
        </Button>
      }
      label={props.tooltip ?? props.label}
    />
  );
}

function SubagentRowTrailing(props: {
  readonly status: ThreadSubagentOverviewRow["status"];
  readonly active: boolean;
  readonly attention?: string | null;
  readonly timing: ReturnType<typeof toSubagentElapsedInput>;
  readonly nativeDuration?: string | null;
}) {
  const m = useMessages();
  const failed = props.status === "failed";
  const hasElapsed = deriveSubagentElapsedMs(props.timing, 0) !== null;
  const showLabel =
    props.active || failed || props.status === "waiting" || Boolean(props.attention) || !hasElapsed;
  return (
    <span
      className={cn(
        "flex items-center gap-1",
        props.attention || props.active
          ? "text-info"
          : failed
            ? "text-destructive"
            : "text-muted-foreground",
      )}
    >
      {showLabel ? (
        <span className={props.attention ? "font-medium" : undefined}>
          {props.attention ?? threadRelationshipStatusLabel(props.status, m)}
        </span>
      ) : null}
      {hasElapsed ? (
        <>
          {props.active || failed || props.attention ? <span aria-hidden>·</span> : null}
          <span className="text-muted-foreground">
            {props.nativeDuration ?? <AgentElapsed agent={props.timing} compact />}
          </span>
        </>
      ) : null}
    </span>
  );
}

function SubagentRowLayout(props: {
  readonly rowId?: string;
  readonly depth: number;
  readonly rail?: boolean;
  readonly minimal?: boolean;
  readonly avatar: ReactNode;
  readonly title: string;
  readonly titleBadge?: ReactNode;
  readonly trailing?: ReactNode;
  readonly meta?: ReactNode;
  readonly updatedAt?: string | null;
  readonly tooltip?: ReactNode;
  readonly triggerProps?: Record<string, unknown> | null;
  readonly endAccessory?: ReactNode;
  readonly actions?: ReactNode;
}) {
  const clampedDepth = Math.min(props.depth, 3);
  const hasActions = Boolean(props.actions);
  const body = (
    <>
      {props.avatar}
      <span className={cn("min-w-0 flex-1", props.minimal && "minimal-agent-text")}>
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "min-w-0 truncate text-sm font-medium text-foreground",
              props.minimal && "minimal-agent-title",
            )}
          >
            {props.title}
          </span>
          {props.titleBadge}
          {props.trailing ? (
            <span
              className={cn(
                "ml-auto flex shrink-0 items-center gap-1 text-2xs tabular-nums",
                hasActions && HOVER_HIDE_CLASS,
                props.minimal && "minimal-agent-elapsed",
              )}
            >
              {props.trailing}
            </span>
          ) : null}
        </span>
        {props.meta || props.updatedAt ? (
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground",
              props.minimal && "minimal-agent-activity",
            )}
          >
            {props.meta}
            {props.updatedAt ? (
              <span
                className={cn(
                  "ml-auto shrink-0 whitespace-nowrap tabular-nums",
                  hasActions && HOVER_HIDE_CLASS,
                )}
              >
                <RelativeTime timestamp={props.updatedAt} />
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    </>
  );
  return (
    <div
      data-subagent-panel-row={props.rowId}
      data-t3-part="subagent-row"
      className={cn(
        ROW_CLASS,
        props.minimal && "minimal-agent-line rounded-none bg-transparent px-0 hover:bg-transparent",
      )}
      style={{ paddingLeft: `${0.5 + clampedDepth * 1.25}rem` }}
    >
      {props.rail ? (
        <span aria-hidden className="-ml-2 h-7 w-px shrink-0 bg-border/70" />
      ) : clampedDepth > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 h-1/2 w-2 rounded-bl-sm border-b border-l border-border/70"
          style={{ left: `${1.25 + (clampedDepth - 1) * 1.25}rem` }}
        />
      ) : null}
      {props.tooltip ? (
        <Tooltip>
          <TooltipTrigger
            delay={300}
            render={
              props.triggerProps ? (
                <button
                  type="button"
                  {...props.triggerProps}
                  className={cn(TRIGGER_CLASS, props.minimal && "minimal-agent-main")}
                />
              ) : (
                <div
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2.5 text-left",
                    props.minimal && "minimal-agent-main",
                  )}
                />
              )
            }
          >
            {body}
          </TooltipTrigger>
          {props.tooltip}
        </Tooltip>
      ) : props.triggerProps ? (
        <button
          type="button"
          {...props.triggerProps}
          className={cn(TRIGGER_CLASS, props.minimal && "minimal-agent-main")}
        >
          {body}
        </button>
      ) : (
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2.5 text-left",
            props.minimal && "minimal-agent-main",
          )}
        >
          {body}
        </div>
      )}
      {props.endAccessory}
      {props.actions ? (
        <span
          className={cn(
            "absolute top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-r-md bg-background py-0.5 pr-0.5 pl-4",
            props.endAccessory ? "right-9" : "right-1",
            "[mask-image:linear-gradient(to_right,transparent,black_1rem)]",
            "pointer-events-none opacity-0 group-hover/subagent-row:pointer-events-auto group-hover/subagent-row:opacity-100",
            "has-[[data-subagent-action]:focus-visible]:pointer-events-auto has-[[data-subagent-action]:focus-visible]:opacity-100",
            "pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
          )}
        >
          <span aria-hidden className="absolute inset-0 bg-accent/60" />
          {props.actions}
        </span>
      ) : null}
    </div>
  );
}
function MinimalSubagentsGroup(props: {
  readonly names: string;
  readonly active: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const panelId = useId();
  const [expanded, setExpanded] = useState(true);
  const groupLabel = props.active ? gt`Delegating to` : gt`Delegated to`;
  return (
    <>
      <button
        type="button"
        aria-label={`${groupLabel} ${props.names}`}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="minimal-agents-header"
      >
        <GlyphSwap
          state={props.active ? "live" : "settled"}
          render={(state) => (state === "live" ? <AsciiLoader /> : <BotIcon />)}
          className="step-glyph minimal-agents-glyph"
          aria-hidden="true"
        />
        <span className="minimal-agents-label" aria-hidden="true">
          <RollingText text={groupLabel} />
          <span className="minimal-agents-names">{props.names}</span>
        </span>
      </button>
      <ActivityDisclosurePanel open={expanded} id={panelId} className="min-w-0">
        <div className="minimal-agents-card">{props.children}</div>
      </ActivityDisclosurePanel>
    </>
  );
}

function PanelSubagentDetails(props: {
  readonly style: string;
  readonly task: string;
  readonly active: boolean;
  readonly liveContent: OrchestrationV2SubagentLiveContent | null;
  readonly rateLimited: boolean;
  readonly liveStep: string | null;
  readonly result: string | null;
  readonly failed: boolean;
  readonly model: string | null;
  readonly metadata: string | null;
  readonly threadId: ThreadId | null;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const threadId = props.threadId;
  const gt = useGT();
  const task = props.task.trim();
  const result = props.result?.trim() || null;
  const m = useMessages();
  const liveText =
    props.active && props.liveContent ? formatSubagentLiveText(props.liveContent, m).trim() : null;
  const step = props.active ? props.liveStep?.trim() : null;
  const separator = step?.indexOf(" ") ?? -1;
  const liveStep = step
    ? formatLiveHookLine(
        separator < 0
          ? { name: step }
          : { name: step.slice(0, separator), argsPreview: step.slice(separator + 1) },
        m,
      )
    : null;
  const metadata = [props.model, props.metadata].filter(Boolean).join(" · ");
  const isMinimal = isMinimalTranscriptStyle(props.style);
  const isTerminal = isTerminalTranscriptStyle(props.style);

  if (isMinimal) {
    return (
      <div className="minimal-agent-details">
        <ActivityDisclosurePanel open instant>
          <div className="minimal-agent-details-content">
            {task ? (
              <div ref={observeScrollFade} data-subagent-task className="subagent-details-task">
                <ChatMarkdown text={task} cwd={undefined} parseRawHtml={false} />
              </div>
            ) : null}
            {liveText ? (
              <div
                data-subagent-live-content={props.liveContent?.kind}
                data-t3-part="agent-live-content"
              >
                <ChatMarkdown
                  text={liveText}
                  cwd={undefined}
                  parseRawHtml={false}
                  isStreaming={props.active}
                  className="subagent-details-live"
                />
              </div>
            ) : props.active && props.rateLimited ? (
              <LiveViewPausedNote />
            ) : null}
            {liveStep ? (
              <p data-subagent-live-step className="subagent-details-step">
                <span aria-hidden="true" className="subagent-details-step-glyph">
                  <AsciiLoader />
                </span>
                <span className="font-mono">{liveStep}</span>
              </p>
            ) : null}
            {result ? (
              <div data-subagent-result="">
                <ChatMarkdown
                  text={result}
                  cwd={undefined}
                  parseRawHtml={false}
                  className={props.failed ? "text-destructive" : "text-muted-foreground"}
                />
              </div>
            ) : null}
            {metadata || threadId ? (
              <div className="minimal-agent-details-footer">
                {metadata ? (
                  <span data-subagent-metadata className="min-w-0 truncate">
                    {metadata}
                  </span>
                ) : null}
                {threadId ? (
                  <button
                    type="button"
                    data-subagent-open-thread
                    aria-label={gt`Open child thread`}
                    onClick={() => props.onOpenThread(threadId)}
                    className="minimal-agent-details-thread-link"
                  >
                    <T>Open thread →</T>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </ActivityDisclosurePanel>
      </div>
    );
  }

  if (isTerminal) {
    return (
      <div data-terminal-subagent-step="true" className="mt-1 grid gap-1 font-mono text-xs">
        {liveStep ? <div className="terminal-subagent-muted">{liveStep}</div> : null}
        {liveText ? (
          <div
            data-subagent-live-content={props.liveContent?.kind}
            data-t3-part="agent-live-content"
          >
            <div className="terminal-live-activity-label">{props.liveContent?.kind}</div>
            <ChatMarkdown
              text={liveText}
              cwd={undefined}
              parseRawHtml={false}
              isStreaming={props.active}
            />
          </div>
        ) : props.active && props.rateLimited ? (
          <LiveViewPausedNote />
        ) : null}
        {result ? (
          <div className={props.failed ? "terminal-subagent-failed" : "terminal-subagent-success"}>
            <ChatMarkdown text={result} cwd={undefined} parseRawHtml={false} />
          </div>
        ) : null}
      </div>
    );
  }

  return liveText || liveStep || (props.active && props.rateLimited) ? (
    <div className="px-9 pb-2 text-xs text-muted-foreground">
      {liveStep ? <p className="mb-1 font-mono">{liveStep}</p> : null}
      {liveText ? (
        <div data-subagent-live-content={props.liveContent?.kind} data-t3-part="agent-live-content">
          <ChatMarkdown
            text={liveText}
            cwd={undefined}
            parseRawHtml={false}
            isStreaming={props.active}
            className="subagent-details-live"
          />
        </div>
      ) : props.active && props.rateLimited ? (
        <LiveViewPausedNote />
      ) : null}
    </div>
  ) : null;
}

function RemoteSubagentRow(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly subagent: OrchestrationV2Subagent & {
    readonly remoteChild: NonNullable<OrchestrationV2Subagent["remoteChild"]>;
  };
}) {
  const ctx = usePanelContext();
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const { row, subagent } = props;
  const { remoteChild } = subagent;
  const childRef = scopeThreadRef(remoteChild.environmentId, remoteChild.threadId);
  const childShell = useQuietThreadShell(childRef);
  const connected = useEnvironment(remoteChild.environmentId)?.connection.phase === "connected";
  const titles = useEnvironmentQuery(
    connected && childShell === null
      ? orchestrationEnvironment.threadTitles({
          environmentId: childRef.environmentId,
          input: { threadIds: [childRef.threadId] },
        })
      : null,
  );
  const title = formatSubagentDisplayTitle(
    nonEmptyTitle(childShell?.title) ??
      nonEmptyTitle(titles.data?.[childRef.threadId]) ??
      nonEmptyTitle(subagent.title) ??
      gt`Subagent`,
  );
  const opener = useLinkedThreadOpener(ctx.threadRef, remoteChild, title);
  const provider = ctx.providersByEnvironment
    .get(remoteChild.environmentId)
    ?.find((entry) => entry.instanceId === subagent.providerInstanceId);
  const preview = formatCompactPreview(subagentDetailPreview(subagent));

  return (
    <li className="list-none">
      <SubagentRowLayout
        rowId={row.key}
        depth={row.depth}
        avatar={
          <EnvironmentSubagentAvatar
            environmentId={ctx.threadRef.environmentId}
            providerInstanceId={subagent.providerInstanceId}
            driver={provider?.driver}
            remote={remoteChild}
            status={row.status}
          />
        }
        title={title}
        titleBadge={
          <span className="shrink-0 text-2xs text-muted-foreground">
            <T>
              on <Var>{remoteChild.label}</Var>
            </T>
          </span>
        }
        trailing={
          <SubagentRowTrailing
            status={row.status}
            active={row.active}
            timing={toSubagentElapsedInput(row)}
          />
        }
        meta={
          preview ? (
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                row.status === "failed" ? "text-destructive/90" : "text-muted-foreground/85",
              )}
            >
              {preview}
            </span>
          ) : null
        }
        updatedAt={!row.active && row.updatedAt ? DateTime.formatIso(row.updatedAt) : null}
        triggerProps={opener ? trigger(opener.open, { panel: opener.mode === "linked" }) : null}
        tooltip={
          <TooltipPopup side="left">
            <span className="block font-medium">{title}</span>
            <span className="block text-muted-foreground">
              {opener?.mode === "linked"
                ? gt`Read the thread on ${{ label: remoteChild.label }}`
                : gt`Open on ${{ label: remoteChild.label }}`}
            </span>
          </TooltipPopup>
        }
        actions={
          <RowActionButton
            label={gt`View transcript`}
            onClick={() => ctx.openTranscript(subagent.id)}
          >
            <FileTextIcon aria-hidden className="size-3.5" />
          </RowActionButton>
        }
      />
    </li>
  );
}

function SubagentRowItem(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly depthOverride?: number;
}) {
  const ctx = usePanelContext();
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const { row } = props;
  const { subagent, rawSubagent, childShell, childThreadId, workflowGroup, status, active } = row;
  const transcriptStyle = use(TranscriptStyleCtx);
  const minimalStyle = isMinimalTranscriptStyle(transcriptStyle);
  const terminalStyle = isTerminalTranscriptStyle(transcriptStyle);
  const subagentId = rawSubagent?.id ?? subagent?.id;
  const turnItem = subagentId === undefined ? undefined : ctx.subagentTurnItemsById.get(subagentId);
  const { liveContent, rateLimited } = useSubagentLiveContent(ctx.threadRef, {
    active,
    subagentId,
    turnItemId: turnItem?.id,
    persisted: turnItem?.liveContent,
  });
  const liveStep = useChildThreadLiveStep(ctx.threadRef.environmentId, childThreadId);
  const depth = props.depthOverride ?? row.depth;
  const [workflowExpanded, setWorkflowExpanded] = useState(
    workflowGroup !== null && row.subtreeActive,
  );
  const [phaseOpen, setPhaseOpen] = useState<ReadonlyMap<number, boolean>>(() => new Map());

  if (subagent?.remoteChild !== undefined) {
    return (
      <RemoteSubagentRow row={row} subagent={{ ...subagent, remoteChild: subagent.remoteChild }} />
    );
  }

  const title = formatSubagentDisplayTitle(
    nonEmptyTitle(workflowGroup?.workflow.workflowName) ??
      nonEmptyTitle(childShell?.title) ??
      nonEmptyTitle(subagent?.title) ??
      (subagent && subagent.prompt.trim().length > 0 ? promptTitle(subagent.prompt) : null) ??
      gt`Subagent`,
  );
  const childSelection =
    subagent?.origin === "app_owned" ? childShell?.modelSelection : subagent?.modelSelection;
  const providerInstanceId =
    childSelection?.instanceId ?? subagent?.providerInstanceId ?? childShell?.providerInstanceId;
  const provider = ctx.providers?.find((entry) => entry.instanceId === providerInstanceId);
  const driver = provider?.driver ?? subagent?.driver;
  const childProject = ctx.projects.find((project) => project.id === childShell?.projectId);
  const metadata = resolveSubagentMetadata(
    {
      model: subagent?.model ?? null,
      modelSelection: childSelection ?? childShell?.modelSelection,
      provider,
      parentThread: ctx.currentThread,
      childThread: childShell,
      parentProject: ctx.currentProject,
      childProject,
    },
    m,
  );
  const modelLabel = metadata.modelSlug !== null ? metadata.modelLabel : null;
  const branchLabel =
    childShell?.branch && childShell.branch !== ctx.currentThread?.branch
      ? childShell.branch
      : null;
  const failed = status === "failed";
  const attentionKind = childShell === null ? null : subagentRequest(childShell);
  const attention =
    attentionKind === "approval"
      ? gt`Needs approval`
      : attentionKind === "user_input"
        ? gt`Needs input`
        : null;
  const preview = formatCompactPreview(
    (subagent ? subagentDetailPreview(subagent) : null) ??
      (childShell?.latestVisibleMessage?.role === "assistant"
        ? childShell.latestVisibleMessage.text
        : null),
  );
  const timing = toSubagentElapsedInput(row);
  const elapsedMs = deriveSubagentElapsedMs(timing, 0);
  const nativeDuration =
    !active && elapsedMs !== null && (rawSubagent ?? subagent)?.origin === "provider_native"
      ? formatNativeDuration(elapsedMs, m)
      : null;
  // A parked agent is idle but alive; only its label and hover read as waiting.
  const shownStatus = status === "idle" && rawSubagent?.parked === true ? "waiting" : status;
  const stopTarget = resolvePanelSubagentStopTarget({
    subagent: rawSubagent ?? subagent,
    childThreadId,
    childThread: childShell,
    active,
    canOperate: ctx.canOperate,
    canOperateWorkflow: ctx.canOperateWorkflow,
  });
  const stopKey =
    stopTarget?.kind === "workflow"
      ? stopTarget.input.subagentId
      : (childThreadId ?? subagent?.id ?? row.key);
  const transcriptSubagentId = rawSubagent?.id ?? subagent?.id ?? null;
  const openTrigger = (id: ThreadId | null) =>
    id !== null ? trigger((intent) => ctx.openSideThread(id, intent)) : null;
  const openDot = (id: ThreadId | null) =>
    id !== null && ctx.openSurfaceIds.has(`thread:${id}`) ? (
      <span className="size-1.5 shrink-0 rounded-full bg-primary/70" />
    ) : null;

  const renderWorkflowMembers = (members: ReadonlyArray<RuntimeSubagent>) => (
    <ul className="m-0 list-none p-0">
      {members.map((member) => {
        const memberThreadId = member.childThreadId as ThreadId | null;
        const memberFailed = member.status === "failed";
        const detail = subagentCardDetail(
          isTerminalSubagentStatus(member.status)
            ? (member.error ?? member.result ?? member.progress)
            : member.progress,
        );
        const descendants =
          memberThreadId !== null ? (ctx.workflowMemberDescendants.get(memberThreadId) ?? []) : [];
        return (
          <Fragment key={member.id}>
            <li className="list-none">
              <SubagentRowLayout
                depth={depth + 1}
                rail
                avatar={
                  providerInstanceId ? (
                    <EnvironmentSubagentAvatar
                      environmentId={ctx.threadRef.environmentId}
                      providerInstanceId={providerInstanceId}
                      driver={driver}
                      status={member.status}
                    />
                  ) : null
                }
                title={member.title}
                titleBadge={openDot(memberThreadId)}
                trailing={
                  <span className={memberFailed ? "text-destructive" : "text-muted-foreground"}>
                    {member.cached ? (
                      <span className="sr-only">
                        {threadRelationshipStatusLabel(member.status, m)}
                      </span>
                    ) : null}
                    {member.cached || member.startedAt ? (
                      <WorkflowMemberElapsed member={member} compact />
                    ) : (
                      threadRelationshipStatusLabel(member.status, m)
                    )}
                  </span>
                }
                meta={
                  detail ? (
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        memberFailed ? "text-destructive/90" : "text-muted-foreground/85",
                      )}
                    >
                      {detail}
                    </span>
                  ) : null
                }
                triggerProps={openTrigger(memberThreadId)}
                tooltip={
                  providerInstanceId ? (
                    <ThreadHoverCardPopup side="left">
                      <SubagentTooltipContent
                        title={member.title}
                        model={member.model}
                        providerInstanceId={providerInstanceId}
                        origin="provider_native"
                        modelSelection={workflowMemberModelSelection(member, providerInstanceId)}
                        provider={provider}
                        providers={ctx.providers}
                        driver={driver}
                        elapsed={<WorkflowMemberElapsed member={member} />}
                        status={member.status}
                        result={member.result ?? member.error}
                        progress={member.progress}
                      />
                    </ThreadHoverCardPopup>
                  ) : null
                }
              />
            </li>
            {descendants.map((descendant) => (
              <SubagentRowItem
                key={descendant.key}
                row={descendant}
                depthOverride={depth + 1 + descendant.depth}
              />
            ))}
          </Fragment>
        );
      })}
    </ul>
  );

  const phases = workflowGroup?.phases.filter((phase) => phase.members.length > 0) ?? [];

  return (
    <li
      className={cn("list-none", minimalStyle && "minimal-agent-row")}
      data-terminal-subagent-row={terminalStyle ? "true" : undefined}
    >
      <SubagentRowLayout
        minimal={minimalStyle}
        depth={depth}
        avatar={
          minimalStyle || terminalStyle ? (
            <span
              className={cn(
                minimalStyle ? "minimal-agent-glyph" : "terminal-subagent-muted",
                failed && "terminal-subagent-failed",
                !active && !failed && "terminal-subagent-success",
              )}
            >
              {active ? (
                terminalStyle ? (
                  <TerminalSpinner />
                ) : (
                  <AsciiLoader />
                )
              ) : failed ? (
                <CircleXIcon aria-hidden className="size-3.5" />
              ) : (
                <CheckIcon aria-hidden className="size-3.5" />
              )}
            </span>
          ) : providerInstanceId ? (
            <EnvironmentSubagentAvatar
              environmentId={ctx.threadRef.environmentId}
              providerInstanceId={providerInstanceId}
              driver={driver}
              status={status}
            />
          ) : (
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted">
              <ThreadRelationshipIcon
                driver={driver}
                provider={provider}
                fallbackIcon={BotIcon}
                status={status}
              />
            </span>
          )
        }
        title={title}
        titleBadge={
          <>
            {openDot(childThreadId)}
            {row.childCount > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground">
                <GitForkIcon aria-hidden className="size-3" />
                <span className="tabular-nums">{row.childCount}</span>
              </span>
            ) : null}
          </>
        }
        trailing={
          <SubagentRowTrailing
            status={shownStatus}
            active={active}
            attention={attention}
            timing={timing}
            nativeDuration={nativeDuration}
          />
        }
        meta={
          modelLabel || branchLabel || preview ? (
            <>
              {modelLabel ? <span className="shrink-0">{modelLabel}</span> : null}
              {branchLabel ? (
                <span className="inline-flex min-w-0 max-w-28 shrink-0 items-center gap-0.5 font-mono">
                  <GitBranchIcon aria-hidden className="size-2.5 shrink-0" />
                  <MiddleTruncate value={branchLabel} showTitle={false} />
                </span>
              ) : null}
              {preview ? (
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    failed ? "text-destructive/90" : "text-muted-foreground/85",
                  )}
                >
                  {modelLabel || branchLabel ? `· ${preview}` : preview}
                </span>
              ) : null}
            </>
          ) : null
        }
        updatedAt={!active && row.updatedAt ? DateTime.formatIso(row.updatedAt) : null}
        triggerProps={openTrigger(childThreadId)}
        tooltip={
          subagent && providerInstanceId ? (
            <ThreadHoverCardPopup side="left">
              <SubagentTooltipContent
                title={title}
                model={subagent.model ?? null}
                providerInstanceId={providerInstanceId}
                origin={subagent.origin}
                modelSelection={childSelection}
                provider={provider}
                providers={ctx.providers}
                driver={driver}
                elapsed={
                  elapsedMs === null ? null : (nativeDuration ?? <AgentElapsed agent={timing} />)
                }
                status={shownStatus}
                result={subagent.result}
                progress={subagent.progress}
                parentThread={ctx.currentThread ?? undefined}
                childThread={childShell ?? undefined}
                parentProject={ctx.currentProject}
                childProject={childProject}
              />
            </ThreadHoverCardPopup>
          ) : (
            <TooltipPopup side="left">
              <span className="block font-medium">{title}</span>
              <span className="block text-muted-foreground">
                {attention ?? threadRelationshipStatusLabel(shownStatus, m)}
              </span>
            </TooltipPopup>
          )
        }
        endAccessory={
          workflowGroup !== null ? (
            <Button
              variant="ghost"
              size="icon-micro"
              aria-expanded={workflowExpanded}
              aria-label={
                workflowExpanded ? gt`Collapse ${{ label: title }}` : gt`Expand ${{ label: title }}`
              }
              onClick={(event) => {
                event.stopPropagation();
                setWorkflowExpanded((value) => !value);
              }}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3.5 transition-transform", workflowExpanded && "rotate-180")}
              />
            </Button>
          ) : null
        }
        actions={
          stopTarget !== null || childThreadId !== null || transcriptSubagentId !== null ? (
            <>
              {stopTarget !== null ? (
                <RowActionButton
                  label={
                    stopTarget.kind === "workflow"
                      ? gt`Stop entire workflow`
                      : gt`Stop subagent ${{ threadTitle: title }}`
                  }
                  tooltip={
                    stopTarget.kind === "workflow" ? (
                      <T>Stop entire workflow</T>
                    ) : (
                      <T>Stop subagent</T>
                    )
                  }
                  disabled={ctx.stoppingId !== null}
                  onClick={() => ctx.stopTarget(stopKey, stopTarget)}
                >
                  {ctx.stoppingId === stopKey ? (
                    <Spinner size="xs" />
                  ) : (
                    <SquareIcon aria-hidden className="size-3 fill-current text-destructive" />
                  )}
                </RowActionButton>
              ) : null}
              {childThreadId !== null ? (
                <RowActionButton
                  label={gt`Open in main view`}
                  onClick={() => ctx.openInMain(childThreadId)}
                >
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                </RowActionButton>
              ) : null}
              {transcriptSubagentId !== null ? (
                <RowActionButton
                  label={gt`View transcript`}
                  onClick={() => ctx.openTranscript(transcriptSubagentId)}
                >
                  <FileTextIcon aria-hidden className="size-3.5" />
                </RowActionButton>
              ) : null}
            </>
          ) : null
        }
      />
      <PanelSubagentDetails
        style={transcriptStyle}
        task={rawSubagent?.prompt ?? subagent?.prompt ?? ""}
        active={active}
        liveContent={liveContent}
        rateLimited={rateLimited}
        liveStep={liveStep}
        result={rawSubagent?.result ?? subagent?.result ?? null}
        failed={failed}
        model={modelLabel}
        metadata={branchLabel}
        threadId={childThreadId}
        onOpenThread={ctx.openInMain}
      />

      {workflowGroup !== null && workflowExpanded && providerInstanceId ? (
        <div className="flex flex-col">
          {phases.map((phase) => {
            const isOpen = phaseOpen.get(phase.index) ?? phase.state === "running";
            return (
              <div key={phase.index} className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setPhaseOpen((current) => new Map(current).set(phase.index, !isOpen))
                  }
                  style={{ paddingLeft: `${0.5 + Math.min(depth + 1, 3) * 1.25}rem` }}
                  className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-2xs font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                >
                  <span aria-hidden className="-ml-2 h-5 w-px shrink-0 bg-border/70" />
                  <ChevronDownIcon
                    aria-hidden
                    className={cn("size-3 shrink-0 transition-transform", !isOpen && "-rotate-90")}
                  />
                  <span className="min-w-0 flex-1 truncate">{phase.title}</span>
                  <span className="shrink-0 tabular-nums">
                    {phase.settledCount}/{phase.members.length}
                  </span>
                  <span className="shrink-0 tabular-nums empty:hidden">
                    <AgentElapsed agent={phaseElapsed(phase)} compact />
                  </span>
                </button>
                {isOpen ? renderWorkflowMembers(phase.members) : null}
              </div>
            );
          })}
          {workflowGroup.unphasedMembers.length > 0
            ? renderWorkflowMembers(workflowGroup.unphasedMembers)
            : null}
        </div>
      ) : null}
    </li>
  );
}

export interface ThreadSubagentTranscriptOption {
  readonly id: string;
  readonly title: string;
  readonly status: ThreadSubagentOverviewRow["status"];
  readonly active: boolean;
  readonly turnItemId?: TurnItemId | null | undefined;
  readonly persistedLiveContent?: OrchestrationV2SubagentLiveContent | null | undefined;
}

const subagentTranscriptPages = Atom.family(
  (input: {
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly threadId: ScopedThreadRef["threadId"];
    readonly subagentId: string;
  }) =>
    Atom.make((get) => {
      let transcript: SubagentTranscriptState = { entriesById: new Map(), order: [] };
      const visitedCursors = new Set<string>();
      let cursor: string | undefined;
      let page = get(
        orchestrationEnvironment.subagentTranscript({
          environmentId: input.environmentId,
          input: {
            threadId: input.threadId,
            subagentId: input.subagentId,
          },
        }),
      );
      while (page._tag === "Success") {
        transcript = mergeSubagentTranscriptPage(transcript, page.value);
        const nextCursor = page.value.nextCursor;
        if (nextCursor === cursor || visitedCursors.has(nextCursor)) break;
        visitedCursors.add(nextCursor);
        cursor = nextCursor;
        page = get(
          orchestrationEnvironment.subagentTranscript({
            environmentId: input.environmentId,
            input: {
              threadId: input.threadId,
              subagentId: input.subagentId,
              cursor,
            },
          }),
        );
      }
      return { entries: selectSubagentTranscriptEntries(transcript), page };
    }).pipe(Atom.withLabel(`subagent-transcript:${input.threadId}:${input.subagentId}`)),
);

function toToolWorkEntryCardEntry(
  entry: OrchestrationV2SubagentTranscriptEntry,
  fallbackLabel: string,
): ToolWorkEntryCardEntry {
  const toolData = entry.tool?.phase === "call" ? entry.tool.arguments : undefined;
  return {
    id: entry.id,
    createdAt: entry.timestamp,
    label: entry.toolName ?? fallbackLabel,
    detail: entry.text,
    tone: "tool",
    ...(entry.tool?.callId === undefined ? {} : { toolCallId: entry.tool.callId }),
    ...(entry.toolName === undefined ? {} : { toolTitle: entry.toolName }),
    ...(toolData === undefined ? {} : { toolData }),
  };
}

function SubagentTranscriptEntry(props: {
  readonly entry: OrchestrationV2SubagentTranscriptEntry;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const { entry } = props;
  const label =
    entry.kind === "user"
      ? gt`Assignment`
      : entry.kind === "assistant"
        ? gt`Assistant`
        : entry.kind === "reasoning"
          ? gt`Reasoning`
          : gt`System`;

  return entry.kind === "tool" ? (
    <ToolWorkEntryCard
      entry={toToolWorkEntryCardEntry(entry, gt`Tool`)}
      environmentId={props.threadRef.environmentId}
      icon={null}
    />
  ) : (
    <article className="min-w-0 rounded-md border border-border/50 bg-card/40 px-2.5 py-2">
      <header
        className={cn(
          "mb-1 flex items-center gap-1.5 font-mono text-3xs uppercase tracking-wide text-muted-foreground",
          entry.isError && "text-destructive",
        )}
      >
        <span>{label}</span>
        {entry.truncated ? (
          <span className="shrink-0 normal-case">
            <T>· Truncated</T>
          </span>
        ) : null}
        <span className="ml-auto shrink-0 normal-case">
          <RelativeTime timestamp={entry.timestamp} />
        </span>
      </header>
      <ChatMarkdown
        text={entry.text}
        className={cn(entry.kind === "reasoning" && "thinking-trace")}
        cwd={undefined}
        threadRef={props.threadRef}
        parseRawHtml={false}
      />
    </article>
  );
}

export function SubagentTranscriptView(props: {
  readonly threadRef: ScopedThreadRef;
  readonly selected: ThreadSubagentTranscriptOption;
  readonly options: ReadonlyArray<ThreadSubagentTranscriptOption>;
  readonly onBack: () => void;
  readonly onSelect: (subagentId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const transcript = useAtomValue(
    subagentTranscriptPages({
      environmentId: props.threadRef.environmentId,
      threadId: props.threadRef.threadId,
      subagentId: props.selected.id,
    }),
  );
  const { liveContent, rateLimited } = useSubagentLiveContent(props.threadRef, {
    active: props.selected.active,
    subagentId: props.selected.id,
    turnItemId: props.selected.turnItemId,
    persisted: props.selected.persistedLiveContent,
  });
  const display = selectSubagentTranscriptDisplay(
    transcript.entries,
    transcript.page._tag === "Success",
    transcript.page._tag === "Failure",
  );
  const status = threadRelationshipStatusLabel(props.selected.status, m);

  return (
    <TranscriptLinkScope
      threadRef={props.threadRef}
      className="flex h-full min-h-0 flex-col"
      data-testid="thread-subagent-transcript"
      data-t3-surface="subagent-transcript"
    >
      <header className="flex min-w-0 items-center gap-2 border-b border-border/60 px-2 py-1.5">
        <Button
          size="icon-sm"
          variant="ghost-muted"
          onClick={props.onBack}
          aria-label={gt`Back to subagents`}
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{props.selected.title}</div>
          <div className="truncate font-mono text-3xs text-muted-foreground">{status}</div>
        </div>
        {props.options.length > 1 ? (
          <select
            aria-label={gt`Switch subagent transcript`}
            value={props.selected.id}
            onChange={(event) => props.onSelect(event.currentTarget.value)}
            className="max-w-36 rounded-md border border-border/60 bg-background px-1.5 py-1 text-2xs text-muted-foreground"
          >
            {props.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.title}
              </option>
            ))}
          </select>
        ) : null}
      </header>

      {props.selected.active && liveContent ? (
        <section
          className="shrink-0 border-b border-border/60 bg-muted/20 px-3 py-2"
          data-subagent-live-content={liveContent.kind}
          data-t3-part="agent-live-content"
        >
          <div className="mb-1 font-mono text-3xs uppercase tracking-wide text-muted-foreground">
            {liveContent.kind === "assistant"
              ? gt`Live assistant`
              : liveContent.kind === "reasoning"
                ? gt`Live reasoning`
                : gt`Live tool`}
            {liveContent.truncated ? <T> · preview truncated</T> : null}
          </div>
          <div ref={observeScrollFade} className="max-h-40 overflow-auto text-foreground/90">
            <ChatMarkdown
              text={formatSubagentLiveText(liveContent, m)}
              cwd={undefined}
              threadRef={props.threadRef}
              parseRawHtml={false}
              isStreaming={props.selected.active}
            />
          </div>
        </section>
      ) : props.selected.active && rateLimited ? (
        <div className="shrink-0 border-b border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          <LiveViewPausedNote />
        </div>
      ) : null}

      <ScrollArea scrollFade observeContent className="min-h-0 flex-1">
        <div className="flex flex-col gap-2 p-3">
          {display.kind === "entries" ? (
            display.entries.map((entry) => (
              <SubagentTranscriptEntry key={entry.id} entry={entry} threadRef={props.threadRef} />
            ))
          ) : display.kind === "unavailable" ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              <T>Transcript unavailable for this subagent.</T>
            </p>
          ) : display.kind === "empty" ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              <T>No transcript entries are available.</T>
            </p>
          ) : (
            <div className="flex items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <T>Loading transcript…</T>
            </div>
          )}
          {display.kind === "entries" && display.partialFailure ? (
            <p role="status" className="text-center text-2xs text-muted-foreground">
              <T>Some transcript entries could not be loaded.</T>
            </p>
          ) : null}
        </div>
      </ScrollArea>
    </TranscriptLinkScope>
  );
}

export function ThreadSubagentsPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const configs = useServerConfigs();
  if (configs.get(threadRef.environmentId) === undefined) return null;
  return <EnabledThreadSubagentsPanel threadRef={threadRef} />;
}

function EnabledThreadSubagentsPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const transcriptStyle = use(TranscriptStyleCtx);
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId, threadId } = threadRef;

  useOpenThreadFamily(threadRef, true);
  const familyReadState = threadFamilyRead(
    useAtomValue(threadFamilies.familyAtom(environmentId, threadId)),
  );
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const currentShell = useQuietThreadShell(threadRef);
  const visibleTurnItems = useThreadVisibleTurnItems(threadRef);
  const descendantShells = useDescendantSubagentShells(threadRef);
  const providersByEnvironment = useEnvironmentProviders();
  const hiddenKeys = useHiddenThreadKeys();
  const allProjects = useProjects();
  const reopenedRemoteTasks = useReopenedRemoteTasks(threadRef);
  const openSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(environmentId),
  );
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [selectedTranscriptId, setSelectedTranscriptId] = useState<string | null>(null);

  const currentThread = projection?.thread ?? currentShell?.source ?? null;
  const subagentTurnItemsById = new Map<string, SubagentTurnItem>();
  for (const visibleTurnItem of visibleTurnItems) {
    const item = visibleTurnItem.item;
    if (item.type === "subagent") subagentTurnItemsById.set(item.subagentId, item);
  }
  const overview = deriveThreadSubagentsOverview({
    currentThreadId: threadId,
    projection,
    shells: descendantShells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
    isThreadHidden: (targetId) => hiddenKeys.has(threadKey({ environmentId, threadId: targetId })),
    resolve: m,
  });
  const transcriptOptions: ThreadSubagentTranscriptOption[] = [];
  const seenTranscriptIds = new Set<string>();
  for (const row of overview.rows) {
    const subagent = row.subagent ?? row.rawSubagent;
    if (subagent === null || seenTranscriptIds.has(subagent.id)) continue;
    seenTranscriptIds.add(subagent.id);
    const title = formatSubagentDisplayTitle(
      nonEmptyTitle(row.workflowGroup?.workflow.workflowName) ??
        nonEmptyTitle(row.childShell?.title) ??
        nonEmptyTitle(subagent.title) ??
        (subagent.prompt.trim().length > 0 ? promptTitle(subagent.prompt) : null) ??
        gt`Subagent`,
    );
    const turnItem = subagentTurnItemsById.get(subagent.id);
    transcriptOptions.push({
      id: subagent.id,
      title,
      status: row.status,
      active: row.active,
      turnItemId: turnItem?.id,
      persistedLiveContent: turnItem?.liveContent,
    });
  }
  const selectedTranscript =
    selectedTranscriptId === null
      ? null
      : (transcriptOptions.find((option) => option.id === selectedTranscriptId) ?? null);

  const projects = allProjects.filter((project) => project.environmentId === environmentId);
  const openInMain = (targetThreadId: ThreadId) => {
    if (targetThreadId === threadId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, targetThreadId)),
    });
  };
  const stopTarget = async (stopKey: string, target: PanelSubagentStopTarget) => {
    if (stoppingId !== null) return;
    setStoppingId(stopKey);
    const result =
      target.kind === "workflow"
        ? await stopWorkflowCommand({ environmentId, input: target.input })
        : await interruptTurn({ environmentId, input: target.input });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title:
          target.kind === "workflow" ? gt`Could not stop workflow` : gt`Could not stop subagent`,
      });
    }
  };

  if (overview.rows.length === 0) {
    const loadingEmpty =
      familyReadState === "pending" ||
      (familyReadState !== "failed" &&
        ((currentShell?.runningSubagentCount ?? 0) > 0 ||
          (currentShell?.pendingBackgroundTasks.some((task) => task.kind === "subagent") ??
            false)));
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        {loadingEmpty ? (
          <>
            <Spinner size="sm" />
            <p className="text-xs text-muted-foreground">
              <T>Loading…</T>
            </p>
          </>
        ) : (
          <>
            <BotIcon aria-hidden className="size-6 text-muted-foreground/60" />
            <p className="text-sm font-medium">
              {familyReadState === "failed" ? (
                <T>Could not load subagents</T>
              ) : (
                <T>No subagents yet</T>
              )}
            </p>
            {familyReadState === "failed" ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => threadFamilies.refresh(appAtomRegistry, environmentId, threadId)}
              >
                <T>Retry</T>
              </Button>
            ) : null}
          </>
        )}
      </div>
    );
  }

  return (
    <TooltipProvider>
      <PanelCtx
        value={{
          threadRef,
          currentThread,
          currentProject: projects.find((project) => project.id === currentThread?.projectId),
          projects,
          providers: providersByEnvironment.get(environmentId),
          providersByEnvironment,
          openSurfaceIds: new Set(openSurfaces.map((surface) => surface.id)),
          workflowMemberDescendants: overview.workflowMemberDescendants,
          stoppingId,
          subagentTurnItemsById,
          canOperate,
          canOperateWorkflow,
          openSideThread: (targetThreadId, intent) => {
            const target = openSideThread({
              threadRef: scopeThreadRef(environmentId, targetThreadId),
              panelRef: threadRef,
              intent,
              navigate: (ref) =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(ref),
                }),
            });
            if (target === "panel") focusOpenedPanelThread(threadRef, targetThreadId);
          },
          openInMain,
          stopTarget: (stopKey, target) => void stopTarget(stopKey, target),
          openTranscript: (subagentId) => setSelectedTranscriptId(subagentId),
        }}
      >
        <div
          data-testid="thread-subagents-panel"
          data-t3-surface="tool-output"
          className="km-transcript flex h-full min-h-0 flex-col"
          data-transcript-style={transcriptStyle}
        >
          {selectedTranscript !== null ? (
            <SubagentTranscriptView
              key={selectedTranscript.id}
              threadRef={threadRef}
              selected={selectedTranscript}
              options={transcriptOptions}
              onBack={() => setSelectedTranscriptId(null)}
              onSelect={(subagentId) => setSelectedTranscriptId(subagentId)}
            />
          ) : (
            <>
              <ScrollArea scrollFade className="min-h-0 flex-1">
                <div className="flex flex-col p-1.5">
                  {isMinimalTranscriptStyle(transcriptStyle) ? (
                    <MinimalSubagentsGroup
                      names={transcriptOptions.map((option) => option.title).join(", ")}
                      active={overview.rows.some((row) => row.active)}
                    >
                      <ul aria-label={gt`Subagents`} className="m-0 list-none p-0">
                        {overview.rows.map((row) => (
                          <SubagentRowItem key={row.key} row={row} />
                        ))}
                      </ul>
                    </MinimalSubagentsGroup>
                  ) : (
                    <ul aria-label={gt`Subagents`} className="m-0 flex list-none flex-col p-0">
                      {overview.rows.map((row) => (
                        <SubagentRowItem key={row.key} row={row} />
                      ))}
                    </ul>
                  )}
                  {familyReadState === "failed" ? (
                    <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 px-2 pt-2 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        <T>Could not load subagents</T>
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          threadFamilies.refresh(appAtomRegistry, environmentId, threadId)
                        }
                      >
                        <T>Retry</T>
                      </Button>
                    </div>
                  ) : null}
                </div>
              </ScrollArea>

              <footer className="flex items-center justify-between border-t border-border/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
                <span className="min-w-0 truncate tabular-nums">
                  {summarizeSubagentStatuses(overview.statuses, m)}
                  {" · "}
                  {gt`${plural(
                    { count: overview.totalCount },
                    {
                      one: part`${{ count: overview.totalCount }} subagent`,
                      other: part`${{ count: overview.totalCount }} subagents`,
                    },
                  )}`}
                </span>
              </footer>
            </>
          )}
        </div>
      </PanelCtx>
    </TooltipProvider>
  );
}
