import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { observeScrollFade } from "~/lib/scrollFade";
import ChatMarkdown from "../ChatMarkdown";
import { formatSubagentLiveText } from "./subagentHookFormat";
import { StepChevron } from "./StepChevron";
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

export function SubagentTask({ text }: { readonly text: string }) {
  const gt = useGT();
  return (
    <section
      ref={observeScrollFade}
      data-subagent-task
      aria-label={gt`Task`}
      className="subagent-details-task min-w-0 wrap-anywhere focus-visible:rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <ChatMarkdown text={text} cwd={undefined} parseRawHtml={false} />
    </section>
  );
}

export function SubagentResult(props: {
  readonly text: string;
  readonly failed: boolean;
  readonly hasTask: boolean;
}) {
  return (
    <section
      data-subagent-result
      className={props.hasTask ? "mt-0.5 min-w-0 border-t border-border/60 pt-2" : "min-w-0"}
    >
      <p className="sr-only">
        <T>Result</T>
      </p>
      <ChatMarkdown
        text={props.text}
        cwd={undefined}
        parseRawHtml={false}
        className={props.failed ? "text-destructive" : "text-muted-foreground"}
      />
    </section>
  );
}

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
      {prompt ? <SubagentTask text={prompt} /> : null}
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
      {result ? <SubagentResult text={result} failed={props.failed} hasTask={!!prompt} /> : null}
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
        className="step-fold ms-6 text-xs"
      >
        <T>Activity</T>
        <StepChevron open={open} always />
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
