import { createContext, use, useId, useState, type ReactNode } from "react";
import { ShimmerLayers } from "../ui/shimmer";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useGT, T, part, plural } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  CircleXIcon,
} from "lucide-react";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
} from "@t3tools/client-runtime/state/subagent-display";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { OrchestrationV2TurnItem, ScopedThreadRef } from "@t3tools/contracts";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { LiveViewPausedNote, useSubagentLiveContent } from "../../hooks/useSubagentLiveContent";
import { useChangedSinceMount } from "~/lib/motion";
import { cn } from "~/lib/utils";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { AsciiLoader } from "../ui/ascii-loader";
import { TerminalSpinner } from "../ui/terminal-spinner";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { GlyphSwap } from "./GlyphSwap";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { RollingText } from "./RollingText";
import { SubagentTranscript } from "./SubagentActivityDetails";
import { TimelineRowCtx } from "./timelineRowContext";
import { TranscriptStyleCtx } from "./transcriptStyle";
import { useHeldSubagentActivity } from "./useHeldSubagentActivity";
import { useSubagentAnswer } from "./useSubagentAnswer";

type Task = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

/** The agents their group first appeared with. The group brings those in itself. */
const FirstAgentsCtx = createContext<ReadonlySet<Task["id"]> | null>(null);

export function SubagentTaskTracker({
  members,
  names,
  children,
}: {
  readonly members: readonly Task[];
  /** The agents as their delegation lists them, also those not here yet. */
  readonly names?: readonly string[] | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const id = useId();
  const first = members[0];
  const [firstAgents] = useState(() => new Set(members.map((member) => member.id)));
  let running = 0;
  let done = 0;
  let failed = 0;
  for (const member of members) {
    if (isActiveSubagentStatus(member.status)) running++;
    else if (member.status === "completed") done++;
    else if (member.status === "failed") failed++;
  }
  const newFailure = useChangedSinceMount(failed > 0);
  const disclosure = useActivityDisclosure({
    cache: ctx.workGroupViewState.expandedEntries,
    disclosureKey: `subagent-group:${first?.id}`,
    // A failure stays in view after the work ends, until the reader folds it away.
    defaultOpen:
      running > 0 ||
      failed > 0 ||
      members.some((member) => ctx.autoExpandedSubagentItemIds?.has(member.id)),
  });
  if (!first) return null;
  const named =
    names ?? members.map((member) => formatSubagentDisplayTitle(member.title || gt`Subagent`));
  if (terminal)
    return (
      <section data-subagent-task-tracker data-terminal-subagent-tracker="true">
        <div>{gt`${plural({ count: members.length }, { one: part`${{ count: members.length }} agent`, other: part`${{ count: members.length }} agents` })} · ${{ running }} running · ${{ done }} done · ${{ failed }} failed`}</div>
        {children}
      </section>
    );
  return (
    <section data-subagent-task-tracker>
      <button
        type="button"
        className="minimal-agents-header"
        aria-expanded={disclosure.open}
        aria-controls={id}
        data-instant={disclosure.instant || undefined}
        onClick={disclosure.toggle}
      >
        <GlyphSwap
          className="step-glyph minimal-agents-glyph"
          aria-hidden
          state={running ? "running" : "done"}
          render={(state) =>
            state === "running" ? <AsciiLoader /> : <BotIcon className="size-3.5" />
          }
        />
        <span className="minimal-agents-label">
          <RollingText text={running ? gt`Delegating to` : gt`Delegated to`} />
          <ProviderInstanceIcon
            driverKind={first.driver}
            displayName={first.driver}
            iconClassName="size-3.5"
          />
          <span className="minimal-agents-names">
            {/* The rows below say who they are. */}
            {named.length === 1
              ? named[0]
              : gt`${plural({ count: named.length }, { one: part`${{ count: named.length }} agent`, other: part`${{ count: named.length }} agents` })}`}
          </span>
          {failed > 0 ? (
            <span className={cn("tool-row-meta shrink-0", newFailure && "minimal-word-in")}>
              <span aria-hidden>·</span>
              <RollingText className="text-destructive" text={gt`${{ failed }} failed`} />
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn("motion-chevron ms-auto size-3 shrink-0", !disclosure.open && "-rotate-90")}
        />
      </button>
      <ActivityDisclosurePanel id={id} open={disclosure.open} instant={disclosure.instant}>
        <div className="minimal-agents-card">
          <FirstAgentsCtx value={firstAgents}>{children}</FirstAgentsCtx>
        </div>
      </ActivityDisclosurePanel>
    </section>
  );
}

export function SubagentTaskRow(props: {
  readonly parentRef: ScopedThreadRef;
  readonly itemId: Task["id"];
  readonly subagentId: Task["subagentId"];
  readonly status: Task["status"];
  readonly statusLabel: string;
  readonly title: string;
  readonly prompt: string;
  readonly progress: string | undefined;
  readonly result: string | undefined;
  readonly liveContent: Task["liveContent"] | null;
  readonly autoOpen: boolean | null;
  readonly provider: ReactNode;
  readonly elapsed: ReactNode;
  readonly attention: string | null;
  readonly model: string | null;
  readonly tooltip: ReactNode;
  readonly open: ((intent: SideThreadOpenIntent) => void) | null;
  readonly panel: boolean;
}) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const trigger = useSideThreadTrigger();
  const joins = use(FirstAgentsCtx)?.has(props.itemId) === false;
  const active = isActiveSubagentStatus(props.status);
  const failed = props.status === "failed";
  const completed = props.status === "completed";
  const detailsId = useId();
  const disclosure = useActivityDisclosure({
    cache: ctx?.workGroupViewState.expandedEntries,
    disclosureKey: `subagent-details:${props.itemId}`,
    defaultOpen: terminal ? active : (props.autoOpen ?? active),
  });
  const { liveContent, rateLimited } = useSubagentLiveContent(active ? props.parentRef : null, {
    active,
    subagentId: props.subagentId,
    turnItemId: props.itemId,
    persisted: props.liveContent,
  });
  const held = useHeldSubagentActivity({
    subagentId: props.subagentId,
    status: props.status,
    liveContent,
    progress: props.progress,
    task: props.prompt,
  });
  const { answer, opens } = useSubagentAnswer({
    parentRef: props.parentRef,
    subagentId: props.subagentId,
    preview: props.result,
    open: disclosure.open,
  });
  const activity =
    props.attention ??
    (active ? held : subagentCardDetail(props.result || props.progress) || props.statusLabel);
  const toggleLabel = disclosure.open
    ? gt`Hide details for ${{ title: props.title }}`
    : gt`Show details for ${{ title: props.title }}`;
  const link = props.open ? trigger(props.open, { panel: props.panel }) : null;
  return (
    <article
      data-subagent-id={props.subagentId}
      data-t3-part="subagent-row"
      data-v2-item-type="subagent"
      data-settled={active ? undefined : ""}
      data-failed={failed ? "" : undefined}
      data-terminal-subagent-row={terminal || undefined}
      className={cn("minimal-agent-row", joins && "motion-enter")}
    >
      <div className="minimal-agent-line flex min-w-0 items-center gap-2">
        <Tooltip>
          <TooltipTrigger
            delay={200}
            render={
              <button
                type="button"
                className="minimal-agent-main flex min-w-0 flex-1 items-center gap-2 text-start"
                data-subagent-open-thread={link ? "" : undefined}
                aria-label={link ? gt`Open ${{ title: props.title }}` : toggleLabel}
                aria-description={props.statusLabel}
                {...(link ?? {
                  onClick: disclosure.toggle,
                  "aria-expanded": disclosure.open,
                  "aria-controls": detailsId,
                })}
              />
            }
          >
            {terminal ? (
              <span
                className={cn(
                  "minimal-agent-glyph",
                  failed
                    ? "terminal-subagent-failed"
                    : completed
                      ? "terminal-subagent-success"
                      : "terminal-subagent-muted",
                )}
                aria-hidden
              >
                {active ? <TerminalSpinner /> : completed ? "✔" : failed ? "✘" : "○"}
              </span>
            ) : (
              <GlyphSwap
                className="minimal-agent-glyph"
                aria-hidden
                state={active ? "running" : props.status}
                render={(state) =>
                  state === "running" ? (
                    <AsciiLoader />
                  ) : state === "completed" ? (
                    <CheckIcon />
                  ) : state === "failed" || state === "cancelled" || state === "interrupted" ? (
                    <CircleXIcon />
                  ) : (
                    <CircleDashedIcon />
                  )
                }
              />
            )}
            {!terminal && props.provider ? (
              <span className="minimal-agent-provider" aria-hidden>
                {props.provider}
              </span>
            ) : null}
            <span className="minimal-agent-text flex min-w-0 items-baseline gap-1.5">
              <span className="minimal-agent-title truncate">{props.title}</span>
              <span
                ref={active && !terminal ? observeVisibleAnimation : undefined}
                className={cn(
                  "minimal-agent-activity truncate text-muted-foreground",
                  active && !terminal && "cursor-subagent-shimmer",
                  failed && terminal && "minimal-agent-activity-failed",
                  props.attention && "text-warning",
                )}
              >
                {terminal ? (
                  activity
                ) : (
                  <ShimmerLayers active={active}>
                    <GlyphSwap
                      state={activity}
                      className="block"
                      // Only what it says once it failed is an error, not the step that leaves.
                      render={(text) => (
                        <span
                          className={cn(
                            "truncate",
                            failed && text === activity && "minimal-agent-activity-failed",
                          )}
                        >
                          {text}
                        </span>
                      )}
                    />
                  </ShimmerLayers>
                )}
              </span>
            </span>
          </TooltipTrigger>
          <ThreadHoverCardPopup>{props.tooltip}</ThreadHoverCardPopup>
        </Tooltip>
        <span className="minimal-agent-elapsed">{props.elapsed}</span>
        <button
          type="button"
          className="minimal-agent-details-toggle"
          data-subagent-details-toggle
          data-subagent-activity-toggle
          aria-label={toggleLabel}
          aria-expanded={disclosure.open}
          aria-controls={detailsId}
          data-instant={disclosure.instant || undefined}
          onClick={disclosure.toggle}
        >
          <ChevronDownIcon aria-hidden className="motion-chevron size-3.5" />
        </button>
      </div>
      <ActivityDisclosurePanel
        id={detailsId}
        open={opens}
        instant={disclosure.instant}
        className={cn(
          "minimal-agent-details",
          props.provider && "minimal-agent-details-has-provider",
        )}
        data-subagent-activity-details
      >
        <div
          className="minimal-agent-details-content min-w-0"
          data-t3-surface="subagent-transcript"
        >
          <SubagentTranscript
            active={active}
            terminal={terminal}
            failed={failed}
            prompt={props.prompt}
            progress={props.progress}
            liveContent={liveContent}
            result={answer}
          />
          {rateLimited && active ? <LiveViewPausedNote /> : null}
          <div className="minimal-agent-details-footer flex gap-2 text-muted-foreground">
            <span>{props.statusLabel}</span>
            {props.model ? <span className="truncate">{props.model}</span> : null}
            {link ? (
              <button
                type="button"
                className="minimal-agent-details-thread-link inline-flex items-center gap-1"
                {...link}
              >
                <T>Open thread</T>
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </button>
            ) : null}
          </div>
        </div>
      </ActivityDisclosurePanel>
    </article>
  );
}
