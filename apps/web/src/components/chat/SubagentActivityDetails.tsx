import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { useId, useState } from "react";

import ChatMarkdown from "../ChatMarkdown";
import { formatSubagentLiveText } from "./subagentHookFormat";
import { WorkLogDetails } from "./WorkLog";

type SubagentTranscriptProps = {
  readonly active: boolean;
  readonly failed: boolean;
  readonly prompt: string;
  readonly progress: string | null | undefined;
  readonly result: string | null | undefined;
  readonly liveContent:
    | Extract<OrchestrationV2TurnItem, { type: "subagent" }>["liveContent"]
    | null
    | undefined;
};

export function SubagentTranscript(
  props: SubagentTranscriptProps & { readonly terminal?: boolean },
) {
  const m = useMessages();
  const prompt = props.prompt.trim();
  const progress = props.active ? props.progress?.trim() : null;
  const live = props.active ? props.liveContent : null;
  const liveText = live ? formatSubagentLiveText(live, m) : null;
  const result = !props.active ? props.result?.trim() : null;
  return (
    <>
      {prompt ? (
        <section className="subagent-details-task">
          <p className="sr-only">
            <T>Task</T>
          </p>
          <ChatMarkdown text={prompt} cwd={undefined} parseRawHtml={false} />
        </section>
      ) : null}
      {progress && progress !== live?.text ? (
        <div
          className="subagent-details-step"
          data-terminal-subagent-step={props.terminal || undefined}
        >
          <span className="subagent-details-step-glyph" aria-hidden>
            •
          </span>
          <span className="wrap-anywhere">{progress}</span>
        </div>
      ) : null}
      {live?.text ? (
        <section
          className="subagent-details-live"
          data-subagent-live-content={live.kind}
          data-t3-part="agent-live-content"
          data-subagent-live-activity
        >
          {live.kind === "tool" ? (
            <div
              className="subagent-details-step"
              data-terminal-subagent-step={props.terminal || undefined}
              data-native-current-tool
              data-t3-surface="tool-output"
            >
              {liveText === live.text ? (
                <span className="subagent-details-step-glyph" aria-hidden>
                  ›
                </span>
              ) : null}
              <code className="font-mono whitespace-pre-wrap wrap-anywhere">{liveText}</code>
            </div>
          ) : (
            <ChatMarkdown
              text={live.text}
              cwd={undefined}
              parseRawHtml={false}
              isStreaming
              className={live.kind === "reasoning" ? "italic text-muted-foreground" : ""}
            />
          )}
        </section>
      ) : null}
      {result ? (
        <section data-subagent-result>
          <p className="sr-only">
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
    </>
  );
}

export function SubagentActivityDetails(
  props: SubagentTranscriptProps & { readonly autoOpen: boolean | null },
) {
  const detailsId = useId();
  const [openedActive] = useState(props.active);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? props.autoOpen ?? openedActive;
  if (
    !props.prompt.trim() &&
    !(props.active
      ? props.progress?.trim() || props.liveContent?.text.trim()
      : props.result?.trim())
  )
    return null;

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
        data-t3-surface="subagent-transcript"
        aria-hidden={!open}
        inert={!open}
      >
        <div data-activity-disclosure-panel>
          <WorkLogDetails kind="text" followLive={props.active}>
            <SubagentTranscript {...props} />
          </WorkLogDetails>
        </div>
      </div>
    </div>
  );
}
