import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { recentTranscriptTools } from "./transcript-disclosures";

const runId = RunId.make("active");
const threadId = ThreadId.make("thread");
const startedAt = "2026-06-20T00:00:01.000Z";
const time = DateTime.makeUnsafe(startedAt);
function command(position: number, running: boolean): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(`cmd-${position}`);
  return {
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: id,
    item: {
      type: "command_execution",
      id,
      threadId,
      runId,
      ordinal: position,
      input: "vp check",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      startedAt: time,
      updatedAt: time,
      completedAt: running ? null : time,
      status: running ? "running" : "completed",
      title: null,
      output: "",
      ...(running ? {} : { exitCode: 0 }),
    },
  };
}

it("limits automatic disclosures to eligible visible calls from the current turn", () => {
  const feed = buildThreadFeed([command(1, false), command(2, true), command(3, false)]);
  const present = (visibility: "showAll" | "hideAll") =>
    deriveThreadFeedPresentation(
      feed,
      { runId, status: "running", startedAt, completedAt: null },
      new Set(),
      new Set(),
      startedAt,
      false,
      undefined,
      { individualToolRows: true, toolCallVisibility: visibility, revealedMessageId: null },
    );
  const rows = present("showAll");
  const ids = rows.filter((row) => row.type === "activity-group").map((row) => row.id);
  const open = ids.slice(0, 2);
  expect(recentTranscriptTools(rows, runId, "minimal", open)).toEqual([]);
  expect(recentTranscriptTools(rows, runId, "km", open)).toEqual([ids[1]]);
  expect(recentTranscriptTools(rows, runId, "minimal-plus", open)).toEqual([ids[2], ids[1]]);
  expect(recentTranscriptTools(rows, runId, "terminal", open)).toEqual([ids[2]]);
  expect(recentTranscriptTools(rows, RunId.make("later"), "km", open)).toEqual([]);
  expect(recentTranscriptTools(rows, null, "minimal-plus", open)).toEqual([]);
  expect(recentTranscriptTools(present("hideAll"), runId, "terminal", open)).toEqual([]);

  // Batched commands must not open a panel above the live one.
  expect(recentTranscriptTools(rows, runId, "minimal-plus", [])).toEqual([ids[2]]);
  expect(recentTranscriptTools(rows, runId, "km", [])).toEqual([]);
});
