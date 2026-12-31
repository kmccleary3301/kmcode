import { useGT, T } from "gt-react";
import type { NodeId, ScopedThreadRef } from "@t3tools/contracts";
import { ArrowUpRightIcon, XIcon } from "lucide-react";
import { use, useId, type ReactNode } from "react";

import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { cn } from "~/lib/utils";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { AsciiLoader } from "../ui/ascii-loader";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { GlyphSwap } from "./GlyphSwap";
import { RollingText } from "./RollingText";
import { StepChevron } from "./StepChevron";
import { SubagentTranscript } from "./SubagentActivityDetails";
import { TimelineRowCtx } from "./timelineRowContext";
import { useSubagentAnswer } from "./useSubagentAnswer";

/**
 * An agent's return, as one more line of the trace: "Finished", whose work it was, and how long
 * it took. It opens to the answer like any other step; the answer is not quoted in the line.
 */
export function SubagentNoticeRow(props: {
  readonly id: string;
  readonly parentRef: ScopedThreadRef;
  readonly subagentId: NodeId;
  readonly outcome: string;
  readonly title: string;
  readonly state: "running" | "settled" | "failed";
  readonly provider: ReactNode;
  readonly elapsed: ReactNode;
  readonly attention: string | null;
  readonly time: string | null;
  readonly model: string | null;
  readonly result: string | undefined;
  readonly tooltip: ReactNode;
  readonly open: ((intent: SideThreadOpenIntent) => void) | null;
  readonly panel: boolean;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const cache = use(TimelineRowCtx)?.workGroupViewState.expandedEntries;
  const detailsId = useId();
  const disclosure = useActivityDisclosure({
    cache,
    disclosureKey: `subagent-notice:${props.id}`,
    defaultOpen: false,
  });
  const { answer, opens: bodyOpen } = useSubagentAnswer({
    parentRef: props.parentRef,
    subagentId: props.subagentId,
    preview: props.result,
    open: disclosure.open,
  });
  const link = props.open ? trigger(props.open, { panel: props.panel }) : null;
  const opens = props.state !== "running" && Boolean(props.result);
  const action = opens
    ? {
        onClick: disclosure.toggle,
        "aria-expanded": disclosure.open,
        "aria-controls": detailsId,
      }
    : link;
  return (
    <div
      className="tool-io-pane assistant-trace borderless-step-row"
      data-t3-part="subagent-row"
      data-v2-item-type="subagent"
      data-instant={disclosure.instant || undefined}
    >
      <div className="tool-header">
        <Tooltip>
          <TooltipTrigger
            delay={200}
            render={
              <button
                type="button"
                className={cn(
                  "tool-header-disclosure",
                  action === null && "tool-header-disclosure--static",
                )}
                data-instant={disclosure.instant || undefined}
                aria-description={props.time ?? undefined}
                {...action}
              />
            }
          >
            <span className="tool-header-left">
              <GlyphSwap
                aria-hidden
                className="tool-status-gutter step-glyph mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                state={props.state}
                render={(state) =>
                  state === "failed" ? (
                    <XIcon className="status-failed-mark size-3.5" />
                  ) : state === "running" ? (
                    <AsciiLoader />
                  ) : (
                    props.provider
                  )
                }
              />
              <span
                data-roll-line
                className="tool-heading flex min-w-0 flex-1 items-baseline gap-1.5 text-sm"
              >
                <span className="shrink-0 font-sans font-medium text-foreground/90">
                  <RollingText text={props.outcome} />
                </span>
                <span data-tool-object className="min-w-0 truncate font-sans text-muted-foreground">
                  {props.title}
                </span>
                <span data-tool-object className="tool-row-meta">
                  <span aria-hidden>·</span>
                  {props.attention ?? props.elapsed}
                </span>
                {opens ? <StepChevron open={disclosure.open} /> : null}
              </span>
            </span>
          </TooltipTrigger>
          <ThreadHoverCardPopup>{props.tooltip}</ThreadHoverCardPopup>
        </Tooltip>
      </div>
      {opens ? (
        <ActivityDisclosurePanel
          id={detailsId}
          open={bodyOpen}
          instant={disclosure.instant}
          role="region"
          aria-label={gt`Answer from ${{ title: props.title }}`}
          className="tool-body"
          data-subagent-activity-details
        >
          <SubagentTranscript
            active={false}
            failed={props.state === "failed"}
            prompt=""
            progress={undefined}
            liveContent={null}
            result={answer}
          />
          <div className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
            {props.time ? <span className="shrink-0 tabular-nums">{props.time}</span> : null}
            {props.model ? <span className="truncate">{props.model}</span> : null}
            {link ? (
              <button
                type="button"
                className="ms-auto inline-flex shrink-0 items-center gap-1 rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                {...link}
              >
                <T>Open thread</T>
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </button>
            ) : null}
          </div>
        </ActivityDisclosurePanel>
      ) : null}
    </div>
  );
}
