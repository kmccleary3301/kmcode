import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { T } from "gt-react";
import { useId, useState } from "react";

import ChatMarkdown from "../ChatMarkdown";
import { WorkLogDetails } from "./WorkLog";

export function SubagentActivityDetails(props: {
  readonly active: boolean;
  /** The transcript style's auto-open decision; null opens details that are active when first shown. */
  readonly autoOpen: boolean | null;
  readonly failed: boolean;
  readonly prompt: string;
  readonly progress: string | null | undefined;
  readonly result: string | null | undefined;
  readonly liveContent:
    | Extract<OrchestrationV2TurnItem, { type: "subagent" }>["liveContent"]
    | null
    | undefined;
}) {
  const detailsId = useId();
  const [openedActive] = useState(props.active);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? props.autoOpen ?? openedActive;
  const prompt = props.prompt.trim();
  const progress = props.active ? props.progress?.trim() || null : null;
  const liveContent =
    props.active && props.liveContent?.kind === "assistant"
      ? props.liveContent.text.trim() || null
      : null;
  const result = props.active ? null : props.result?.trim() || null;
  if (!prompt && !progress && !liveContent && !result) return null;

  return (
    <div className="min-w-0">
      <button
        type="button"
        data-subagent-activity-toggle
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setUserOpen(!open)}
        className="ms-6 rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        {open ? <T>Hide activity details</T> : <T>Show activity details</T>}
      </button>
      <div
        id={detailsId}
        data-activity-disclosure=""
        data-open={open ? "true" : "false"}
        data-subagent-activity-details
        aria-hidden={!open}
        inert={!open}
      >
        <div data-activity-disclosure-panel>
          <WorkLogDetails kind="text" followLive={props.active}>
            {prompt ? (
              <section className="min-w-0">
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  <T>Task</T>
                </p>
                <ChatMarkdown text={prompt} cwd={undefined} parseRawHtml={false} />
              </section>
            ) : null}
            {progress ? (
              <section className="min-w-0">
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  <T>Current activity</T>
                </p>
                <p className="whitespace-pre-wrap break-words text-sm text-foreground/80">
                  {progress}
                </p>
              </section>
            ) : null}
            {liveContent ? (
              <section className="min-w-0" data-subagent-live-activity>
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  <T>Live output</T>
                </p>
                <ChatMarkdown text={liveContent} cwd={undefined} parseRawHtml={false} isStreaming />
              </section>
            ) : null}
            {result ? (
              <section className="min-w-0">
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  <T>Result</T>
                </p>
                <ChatMarkdown
                  text={result}
                  cwd={undefined}
                  parseRawHtml={false}
                  className={props.failed ? "text-destructive" : "text-muted-foreground"}
                />
              </section>
            ) : null}
          </WorkLogDetails>
        </div>
      </div>
    </div>
  );
}
