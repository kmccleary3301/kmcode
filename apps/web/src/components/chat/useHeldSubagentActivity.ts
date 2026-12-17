import { useEffect, useState } from "react";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2SubagentLiveContent,
} from "@t3tools/contracts";
import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import { useGT } from "gt-react";

const ACTIVITY_MIN_DWELL_MS = 1_500;
/** Past this, a streaming sentence shows its newest words instead. */
const PREVIEW_MAX_LENGTH = 120;

type DisplayedActivity = {
  readonly text: string | null;
  readonly shownAt: number;
};

type SubagentActivityInput = {
  readonly status: OrchestrationV2Subagent["status"];
  readonly liveContent: OrchestrationV2SubagentLiveContent | null | undefined;
  readonly progress: string | null | undefined;
  /** The agent's assignment, shown until it reports a step. */
  readonly task: string | null | undefined;
};

/** One markdown line as plain text, without its heading, quote, or list marker. */
function plainLine(line: string): string {
  return (subagentCardDetail(line) ?? "").replace(/^(?:#+|>|\d+[.)])\s+/, "");
}

/** The first prose line of an agent's assignment; headings and one-word labels are skipped. */
export function taskPreview(task: string | null | undefined): string | null {
  for (const line of task?.split(/\r?\n/) ?? []) {
    if (/^\s*#/.test(line)) continue;
    const plain = plainLine(line);
    if (/\s/.test(plain)) return plain;
  }
  return null;
}

/**
 * The sentence an agent is writing or reasoning through, as one plain line.
 * A sentence that has only just begun shows the one before it, so the line
 * grows by words rather than resetting to a stub.
 */
export function liveContentPreview(
  liveContent: OrchestrationV2SubagentLiveContent | null | undefined,
): string | null {
  if (!liveContent || liveContent.kind === "tool") return null;
  const lines = liveContent.text.split(/\r?\n/);
  let line = "";
  for (let index = lines.length - 1; index >= 0 && line === ""; index -= 1) {
    line = plainLine(lines[index] ?? "");
  }
  if (line === "") return null;
  const sentences = line.split(/(?<=[.!?])\s+/);
  const last = sentences.at(-1) ?? line;
  const sentence = last.length < 16 && sentences.length > 1 ? (sentences.at(-2) ?? last) : last;
  if (sentence.length <= PREVIEW_MAX_LENGTH) return sentence;
  const tail = sentence.slice(-PREVIEW_MAX_LENGTH);
  return `…${tail.slice(tail.indexOf(" ") + 1)}`;
}

export function useHeldSubagentActivity({
  status,
  liveContent,
  progress,
  task,
}: SubagentActivityInput) {
  const gt = useGT();
  const active = isOrchestrationV2WorkActive(status);
  const text =
    liveContent?.kind === "tool" ? liveContent.text.trim() : liveContentPreview(liveContent);
  const step = text || progress?.trim() || null;
  const fallback = taskPreview(task) ?? (status === "pending" ? gt`Starting up` : gt`Thinking`);
  const [displayed, setDisplayed] = useState<DisplayedActivity>(() => ({
    text: step,
    shownAt: Date.now(),
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the dwell timer holds each live step long enough to read before showing the newest one.
  useEffect(() => {
    if (!active || step === null || step === displayed.text) return;
    const remaining =
      displayed.text !== null ? ACTIVITY_MIN_DWELL_MS - (Date.now() - displayed.shownAt) : 0;
    const timer = setTimeout(
      () => {
        setDisplayed({ text: step, shownAt: Date.now() });
      },
      Math.max(0, remaining),
    );
    return () => clearTimeout(timer);
  }, [active, displayed, step]);

  return displayed.text ?? step ?? fallback;
}
