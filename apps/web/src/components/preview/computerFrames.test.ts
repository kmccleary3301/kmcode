import {
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { recentComputerFrames } from "./computerFrames";

const threadId = ThreadId.make("local");
const runId = RunId.make("current");
function observation(key: string, target: string | null): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(key);
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: id,
    item: {
      type: "dynamic_tool",
      toolName: "mcp__t3_code__cua_desktop",
      input: { action: "observe" },
      outputOmitted: true,
      output: {
        computerUseFrame: target === null ? "suppressed" : { targetKey: target, index: 0 },
      },
      id,
      threadId,
      runId,
      status: "completed",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe(0),
    },
  };
}

it("follows the two most recent distinct windows, never another thread or run", () => {
  const foreign = observation("foreign", "mail");
  const frames = recentComputerFrames(
    [
      observation("old", "browser"),
      observation("editor", "editor"),
      observation("before", "calendar"),
      observation("after", "calendar"),
      { ...foreign, visibility: "inherited" },
      { ...foreign, sourceThreadId: ThreadId.make("other") },
      { ...foreign, item: { ...foreign.item, runId: RunId.make("other") } },
      { ...foreign, item: { ...foreign.item, status: "failed" } },
    ],
    threadId,
    runId,
  );
  expect(frames.map((frame) => frame.itemId)).toEqual(["after", "editor"]);
});

it("drops both screens at suppression and cannot pull either back under a later image", () => {
  const rows = [observation("a", "desktop"), observation("b", "mail"), observation("lock", null)];
  expect(recentComputerFrames(rows, threadId, runId)).toEqual([]);
  expect(recentComputerFrames([...rows, observation("new", "desktop")], threadId, runId)).toEqual([
    { targetKey: "desktop", itemId: "new", index: 0 },
  ]);
});
