import {
  EnvironmentId,
  NodeId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2SubagentLiveContent,
  type OrchestrationV2ThreadLiveItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  EMPTY_THREAD_LIVE_OVERLAY,
  environmentThreadLiveOverlayAtom,
  reduceThreadLiveOverlay,
  resetThreadLiveOverlay,
} from "./threadLiveOverlay.ts";

const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const turnItemId = TurnItemId.make("turn-item-1");
const subagentId = NodeId.make("subagent-1");
const liveContent: OrchestrationV2SubagentLiveContent = {
  kind: "assistant",
  text: "Drafting a response",
  truncated: false,
};

const update: OrchestrationV2ThreadLiveItem = {
  kind: "subagent-live",
  turnItemId,
  subagentId,
  liveContent,
};

describe("thread live overlay", () => {
  it("applies streamed subagent content and clears it on the terminal item", () => {
    const atom = environmentThreadLiveOverlayAtom(environmentId, threadId);
    expect(atom).toBe(environmentThreadLiveOverlayAtom(environmentId, threadId));

    const updated = reduceThreadLiveOverlay(EMPTY_THREAD_LIVE_OVERLAY, update);
    expect(updated.subagentContentByTurnItemId.get(turnItemId)).toEqual({
      subagentId,
      liveContent,
    });

    const terminal = reduceThreadLiveOverlay(updated, { ...update, liveContent: null });
    expect(terminal.subagentContentByTurnItemId.has(turnItemId)).toBe(false);
    expect(resetThreadLiveOverlay()).toBe(EMPTY_THREAD_LIVE_OVERLAY);
  });
});
