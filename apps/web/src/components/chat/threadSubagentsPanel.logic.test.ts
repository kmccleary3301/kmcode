import {
  NodeId,
  TurnItemId,
  type OrchestrationV2GetSubagentTranscriptResult,
  type OrchestrationV2SubagentTranscriptEntry,
  type OrchestrationV2ThreadLiveItem,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  mergeSubagentTranscriptPage,
  reduceSubagentLiveState,
  selectSubagentTranscriptDisplay,
  selectSubagentTranscriptEntries,
  type SubagentTranscriptState,
} from "./threadSubagentsPanel.logic";

function transcriptEntry(
  id: string,
  kind: OrchestrationV2SubagentTranscriptEntry["kind"],
  text = id,
) {
  return {
    id,
    kind,
    text,
    timestamp: "2026-12-14T12:00:00.000Z",
  } satisfies OrchestrationV2SubagentTranscriptEntry;
}

function transcriptPage(
  entries: ReadonlyArray<OrchestrationV2SubagentTranscriptEntry>,
  nextCursor: string,
  reset: boolean,
) {
  return { entries, nextCursor, reset } satisfies OrchestrationV2GetSubagentTranscriptResult;
}

const EMPTY_TRANSCRIPT: SubagentTranscriptState = {
  entriesById: new Map<string, OrchestrationV2SubagentTranscriptEntry>(),
  order: [],
};

it("preserves first-seen transcript order, deduplicates entries, and replaces reset snapshots", () => {
  const assignment = transcriptEntry("entry-1", "user");
  const response = transcriptEntry("entry-2", "assistant");
  const initial = mergeSubagentTranscriptPage(
    EMPTY_TRANSCRIPT,
    transcriptPage([assignment, response], "cursor-1", true),
  );
  const appended = mergeSubagentTranscriptPage(
    initial,
    transcriptPage(
      [
        transcriptEntry("entry-2", "assistant", "updated duplicate"),
        transcriptEntry("entry-3", "tool"),
      ],
      "cursor-2",
      false,
    ),
  );

  expect(selectSubagentTranscriptEntries(appended)).toEqual([
    assignment,
    response,
    transcriptEntry("entry-3", "tool"),
  ]);

  const refreshed = mergeSubagentTranscriptPage(
    appended,
    transcriptPage([transcriptEntry("entry-4", "system")], "cursor-3", true),
  );
  expect(selectSubagentTranscriptEntries(refreshed)).toEqual([
    transcriptEntry("entry-4", "system"),
  ]);
});

it("selects loading, empty, unavailable, and partial transcript displays", () => {
  const entry = transcriptEntry("entry-1", "assistant");

  expect(selectSubagentTranscriptDisplay([], false, false)).toEqual({ kind: "loading" });
  expect(selectSubagentTranscriptDisplay([], true, false)).toEqual({ kind: "empty" });
  expect(selectSubagentTranscriptDisplay([], false, true)).toEqual({ kind: "unavailable" });
  expect(selectSubagentTranscriptDisplay([entry], false, true)).toEqual({
    kind: "entries",
    entries: [entry],
    partialFailure: true,
  });
});
it("retains the selected subagent frame across other children and clears it when rate limited", () => {
  const empty = { liveContent: null, rateLimited: false };
  const selectedFrame = {
    kind: "subagent-live",
    turnItemId: TurnItemId.make("turn-1"),
    subagentId: NodeId.make("agent-selected"),
    liveContent: { kind: "assistant", text: "last output" },
  } satisfies OrchestrationV2ThreadLiveItem;
  const otherFrame = {
    kind: "subagent-live",
    turnItemId: TurnItemId.make("turn-2"),
    subagentId: NodeId.make("agent-other"),
    liveContent: { kind: "tool", text: "other output" },
  } satisfies OrchestrationV2ThreadLiveItem;

  const selectedState = reduceSubagentLiveState(empty, selectedFrame, "agent-selected");
  expect(selectedState).toEqual({
    liveContent: { kind: "assistant", text: "last output" },
    rateLimited: false,
  });
  expect(reduceSubagentLiveState(selectedState, otherFrame, "agent-selected")).toBe(selectedState);
  expect(
    reduceSubagentLiveState(
      selectedState,
      { kind: "live-mode", mode: "events", reason: "rate-limited" },
      "agent-selected",
    ),
  ).toEqual({ liveContent: null, rateLimited: true });
});
