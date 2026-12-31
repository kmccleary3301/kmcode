import { describe, expect, it } from "vite-plus/test";

import { deriveMessagesTimelineRows } from "../components/chat/MessagesTimeline.logic";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../session-logic";
import { everythingOpen, transcriptItems, type TranscriptTurn } from "./transcriptItems";

const turns: readonly TranscriptTurn[] = [
  { id: "ask", label: "", steps: [{ kind: "request", text: "Move `a_b`." }] },
  {
    id: "1",
    label: "2 calls",
    steps: [
      { kind: "call", tool: "find", input: '{"name":"a_b"}', output: "a_b" },
      { kind: "call", tool: "move", input: "not json", outcome: "failed", output: "No such file" },
      { kind: "reply", text: "Moved it." },
    ],
  },
  {
    id: "2",
    label: "1 call",
    steps: [
      { kind: "call", tool: "check", input: "{}", outcome: "not-run" },
      { kind: "note", text: "Stopped at the call limit." },
      { kind: "reply", text: "And then the", cut: true },
    ],
  },
];

const entriesOf = () =>
  deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: transcriptItems(turns),
    optimisticMessages: [],
  });

const rowsOf = (disclosures: Partial<ReturnType<typeof everythingOpen>>) =>
  deriveMessagesTimelineRows({
    timelineEntries: entriesOf(),
    ...(disclosures.runs && { expandedRunIds: disclosures.runs }),
    ...(disclosures.workGroups && { expandedWorkGroupIds: disclosures.workGroups }),
    isWorking: false,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });

const shownItems = (rows: ReturnType<typeof rowsOf>) =>
  rows.flatMap((row) =>
    row.kind === "work"
      ? row.groupedEntries.map((entry) => entry.projectedItem?.item.id)
      : row.kind === "message"
        ? [row.projectedItem?.item.id]
        : [],
  );

describe("transcriptItems", () => {
  it("gives every turn a fold of its own and the request none", () => {
    const folds = rowsOf({}).filter((row) => row.kind === "turn-fold");
    expect(folds.map((row) => row.runId)).toEqual(["turn:1", "turn:2"]);
  });

  it("shows every step once everything is open", () => {
    expect(shownItems(rowsOf(everythingOpen(entriesOf())))).toEqual(
      transcriptItems(turns).map(({ item }) => item.id),
    );
  });

  it("keeps arguments that are not JSON as they came", () => {
    const inputs = transcriptItems(turns).flatMap(({ item }) =>
      item.type === "dynamic_tool" ? [item.input] : [],
    );
    expect(inputs).toEqual([{ name: "a_b" }, "not json", {}]);
  });
});
