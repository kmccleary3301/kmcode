import {
  MessageId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import {
  deriveMessagesTimelineRows,
  type MessagesTimelineRowsInput,
} from "../components/chat/MessagesTimeline.logic";
import type { RememberedTimelinePosition } from "../components/chat/timelineScrollAnchoring";
import { m } from "../i18n/messages";

/** One step of a recorded agent, in the words of the recording. */
export type TranscriptStep =
  | { readonly kind: "request" | "thinking" | "note"; readonly text: string }
  | {
      readonly kind: "reply";
      readonly text: string;
      /** The model was cut off here. */
      readonly cut?: boolean | undefined;
    }
  | {
      readonly kind: "call";
      readonly tool: string;
      /** Its arguments, read if they are JSON and shown as they came if not. */
      readonly input: string;
      readonly output?: string | undefined;
      /** `not-run`: the model asked for it and nothing carried it out. */
      readonly outcome?: "done" | "failed" | "not-run" | undefined;
    };

export interface TranscriptTurn {
  readonly id: string;
  /** Stands on the turn's fold line, such as "2 calls · test failed". */
  readonly label: string;
  readonly steps: readonly TranscriptStep[];
}

const THREAD = ThreadId.make("recorded-transcript");
// A recording has no clock, and no row shows this one.
const NO_TIME = DateTime.makeUnsafe(0);

function readInput(input: string): unknown {
  try {
    const value: unknown = JSON.parse(input);
    if (typeof value === "object" && value !== null) return value;
  } catch {
    // Not JSON: shown as it came.
  }
  return input;
}

export const runIdOf = (turnId: string): RunId => RunId.make(`turn:${turnId}`);

const baseOf = (step: TranscriptStep, turnId: string, index: number, ordinal: number) => ({
  id: TurnItemId.make(`${turnId}:${index}`),
  threadId: THREAD,
  // A request starts the conversation; it is no turn of the agent's.
  runId: step.kind === "request" ? null : runIdOf(turnId),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: NO_TIME,
  completedAt: NO_TIME,
  updatedAt: NO_TIME,
});

export function transcriptItems(
  turns: readonly TranscriptTurn[],
): OrchestrationV2ProjectedTurnItem[] {
  return turns
    .flatMap((turn) => turn.steps.map((step, index) => ({ step, index, turnId: turn.id })))
    .map(({ step, index, turnId }, ordinal) => {
      const item = itemOf(step, baseOf(step, turnId, index, ordinal));
      return {
        item,
        position: ordinal,
        visibility: "local",
        sourceThreadId: THREAD,
        sourceItemId: item.id,
      };
    });
}

function itemOf(step: TranscriptStep, base: ReturnType<typeof baseOf>): OrchestrationV2TurnItem {
  const messageId = MessageId.make(base.id);
  switch (step.kind) {
    case "request":
      return {
        ...base,
        type: "user_message",
        messageId,
        text: step.text,
        attachments: [],
        inputIntent: "turn_start",
        createdBy: "user",
        creationSource: "web",
      };
    case "thinking":
      return { ...base, type: "reasoning", text: step.text, streaming: false };
    case "note":
      return { ...base, type: "system_notice", message: step.text };
    case "reply":
      return {
        ...base,
        status: step.cut ? "interrupted" : "completed",
        type: "assistant_message",
        messageId,
        text: step.text,
        streaming: false,
      };
    case "call": {
      const notRun = step.outcome === "not-run";
      return {
        ...base,
        status: step.outcome === "failed" ? "failed" : "completed",
        type: "dynamic_tool",
        // A tool's own row says it "ran". One that never did is named by its title instead, which
        // the timeline shows for a tool it does not know.
        toolName: notRun ? `never-ran:${step.tool}` : step.tool.trim() || null,
        title: notRun ? m(msg`Never ran ${{ tool: step.tool }}`) : null,
        input: readInput(step.input),
        ...(step.output === undefined ? {} : { output: step.output }),
      };
    }
  }
}

/** What the timeline remembers of a thread whose every fold the reader opened. */
export function everythingOpen(
  timelineEntries: MessagesTimelineRowsInput["timelineEntries"],
): NonNullable<RememberedTimelinePosition["disclosures"]> {
  const runs = new Set<RunId>();
  const expandedEntries = new Set<string>();
  for (const entry of timelineEntries) {
    if (entry.kind !== "work") continue;
    const item = entry.entry.projectedItem?.item;
    // A thought is remembered by its entry and a tool's card by its item. A note shows whole as it is.
    if (item?.type === "reasoning") expandedEntries.add(entry.entry.id);
    else if (item?.type === "dynamic_tool") expandedEntries.add(`tool:${item.id}`);
    if (item?.runId) runs.add(item.runId);
  }
  const rows = deriveMessagesTimelineRows({
    timelineEntries,
    expandedRunIds: runs,
    isWorking: false,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });
  return {
    runs,
    workGroups: new Set(rows.flatMap((row) => (row.kind === "work-toggle" ? [row.groupId] : []))),
    attempts: new Set(),
    workGroupState: {
      scrollPositions: new Map(),
      expandedEntries,
      collapsedEntries: new Set(),
    },
  };
}
