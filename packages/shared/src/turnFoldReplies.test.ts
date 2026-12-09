import { describe, expect, it } from "vite-plus/test";
import { looksLikeInterimNarration } from "./orchestrationV2Timeline.ts";
import {
  findBuriedTurnFoldReplyId,
  findTerminalTurnFoldAssistantIndex,
  selectRetainedTurnFoldAssistantIds,
  selectRetainedTurnFoldAssistantIdsForItems,
  selectTurnFoldSteerAnswerIds,
  turnItemFoldReplyEntry,
  type TurnFoldReplyEntry,
} from "./turnFoldReplies.ts";

describe("looksLikeInterimNarration", () => {
  it("matches first-person progress updates", () => {
    expect(looksLikeInterimNarration("Let me check the server logs.")).toBe(true);
    expect(looksLikeInterimNarration("I'll inspect the failing test now.")).toBe(true);
    expect(looksLikeInterimNarration("I am running the typecheck.")).toBe(true);
  });

  it("does not misclassify answer openers as interim narration", () => {
    expect(looksLikeInterimNarration("Let me know if you want anything else.")).toBe(false);
    expect(looksLikeInterimNarration("Let me summarize the root cause for you.")).toBe(false);
    expect(looksLikeInterimNarration("Let me be clear: the migration is reversible.")).toBe(false);
  });
});

describe("turnFoldReplies", () => {
  it("excludes async assistant notifications from terminal index and always retains them", () => {
    const entries: TurnFoldReplyEntry[] = [
      { kind: "assistant", id: "a1", text: "Let me check that." },
      { kind: "work", toolName: "bash" },
      { kind: "assistant", id: "a2", text: "Here is the final answer." },
      { kind: "assistant", id: "async-1", text: "Background job finished.", delivery: "async" },
    ];
    expect(findTerminalTurnFoldAssistantIndex(entries)).toBe(2);
    expect([...selectRetainedTurnFoldAssistantIds(entries)]).toEqual(["async-1"]);
  });

  it("retains a substantive answer followed by housekeeping tools and a short sign-off", () => {
    const answer =
      "I updated the bounded snapshot builder so completed folded turns stay compact on cold open, keeping only the terminal reply and any steer or question anchors visible until expanded.";
    const entries: TurnFoldReplyEntry[] = [
      { kind: "assistant", id: "narration", text: "Let me inspect the snapshot code." },
      { kind: "work", toolName: "read_file" },
      { kind: "assistant", id: "answer", text: answer },
      { kind: "work", toolName: "watch_pull_request" },
      { kind: "assistant", id: "signoff", text: "Done, watching the PR now." },
    ];
    expect([...selectRetainedTurnFoldAssistantIds(entries)]).toEqual(["answer"]);
  });

  it("retains replies before answered questions and substantive replies before steers", () => {
    const preSteer =
      "The migration updates the projection index and keeps backwards compatibility with existing rows while bounding the read window cleanly.";
    const entries: TurnFoldReplyEntry[] = [
      { kind: "assistant", id: "before-q", text: "Which port should we bind?" },
      { kind: "work", toolName: "ask_question" },
      { kind: "question-answer" },
      { kind: "assistant", id: "before-steer", text: preSteer },
      { kind: "steer" },
      { kind: "assistant", id: "steer-answer", text: "Switched to port 8080." },
      { kind: "assistant", id: "final", text: "All checks pass." },
    ];
    expect([...selectRetainedTurnFoldAssistantIds(entries)]).toEqual(["before-q", "before-steer"]);
    expect([...selectTurnFoldSteerAnswerIds(entries)]).toEqual(["steer-answer"]);
  });

  it("retains buried replies separated by todo updates or long replies before a short tail", () => {
    const entries: TurnFoldReplyEntry[] = [
      { kind: "assistant", id: "a1", text: "Detailed explanation of all changes made in this PR." },
      { kind: "todo" },
      { kind: "assistant", id: "a2", text: "Done." },
    ];
    expect(findBuriedTurnFoldReplyId(entries)).toBe("a1");
  });

  it("maps turn items and selects all retained assistant IDs consistently", () => {
    expect(turnItemFoldReplyEntry({ type: "reasoning" })).toEqual({ kind: "reasoning" });
    expect(turnItemFoldReplyEntry({ type: "user_input_request" })).toEqual({
      kind: "interactive-pause",
    });
    expect(turnItemFoldReplyEntry({ type: "todo_list" })).toEqual({ kind: "todo" });

    const retained = selectRetainedTurnFoldAssistantIdsForItems([
      { id: "interim", type: "assistant_message", text: "Let me check the logs." },
      { id: "cmd-1", type: "command_execution" },
      { id: "steer-1", type: "user_message", inputIntent: "steer" },
      { id: "steer-reply", type: "assistant_message", text: "Good point, updating now." },
      { id: "final", type: "assistant_message", text: "Updated and verified." },
    ]);
    expect(retained.has("interim")).toBe(false);
    expect(retained.has("steer-reply")).toBe(true);
    expect(retained.has("final")).toBe(true);
  });
});
