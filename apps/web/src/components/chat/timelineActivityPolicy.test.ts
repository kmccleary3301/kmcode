import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import { deriveTimelineActivityDecisions } from "./timelineActivityPolicy";

function workEntry(
  id: string,
  itemType: NonNullable<WorkLogEntry["itemType"]>,
  toolLifecycleStatus: WorkLogEntry["toolLifecycleStatus"] = "completed",
  detail?: string,
): TimelineEntry {
  const createdAt = "2026-12-14T00:00:00.000Z";
  const entry = {
    id,
    createdAt,
    label: id,
    tone: itemType === "reasoning" ? "thinking" : "tool",
    itemType,
    toolLifecycleStatus,
    ...(detail === undefined ? {} : { detail }),
  } satisfies WorkLogEntry;
  return { id, kind: "work", createdAt, entry };
}

describe("deriveTimelineActivityDecisions", () => {
  it("keeps the configured number of latest excerpts open, counting live ones", () => {
    const decisions = deriveTimelineActivityDecisions({
      timelineEntries: [
        workEntry("older", "file_change"),
        workEntry("newest", "command_execution"),
        workEntry("running", "command_execution", "inProgress"),
      ],
      autoOpen: "live-excerpts",
      excerptsKeptOpen: 2,
    });

    expect(decisions.autoExpandedEntryIds.has("older")).toBe(false);
    expect(decisions.autoExpandedEntryIds.has("newest")).toBe(true);
    expect(decisions.autoExpandedEntryIds.has("running")).toBe(true);
  });

  it("keeps settled excerpts open during the fold delay", () => {
    const decisions = deriveTimelineActivityDecisions({
      timelineEntries: [workEntry("settled", "file_change")],
      autoOpen: "live-excerpts",
      settlingExcerptIds: new Set(["settled"]),
    });

    expect(decisions.autoExpandedEntryIds.has("settled")).toBe(true);
  });

  it("does not auto-open bodies in Minimal but holds the current work group open", () => {
    const decisions = deriveTimelineActivityDecisions({
      timelineEntries: [workEntry("running", "command_execution", "inProgress")],
      autoOpen: "none",
    });

    expect(decisions.autoExpandedEntryIds.has("running")).toBe(false);
    expect(decisions.isGroupAutoExpanded("work-group", ["running"])).toBe(true);
  });

  it("folds only the steps that are far enough back to be off screen while a turn runs", () => {
    const decisions = deriveTimelineActivityDecisions({
      timelineEntries: [
        workEntry("far", "command_execution"),
        workEntry("near", "command_execution"),
        workEntry("thought", "reasoning", "completed", "Done."),
      ],
      autoOpen: "none",
      stepsKeptInPlace: 2,
    });

    expect(decisions.isGroupAutoExpanded("far-group", ["far"])).toBe(false);
    expect(decisions.isGroupAutoExpanded("near-group", ["near"])).toBe(true);
    expect(decisions.autoExpandedEntryIds.has("near")).toBe(false);
  });

  it("preserves the upstream default without holding settled work open", () => {
    const live = deriveTimelineActivityDecisions({
      timelineEntries: [workEntry("running", "command_execution", "inProgress")],
      autoOpen: "upstream",
    });
    expect(live.autoExpandedEntryIds.has("running")).toBe(false);
    expect(live.heldOpenEntryIds.has("running")).toBe(false);
    expect(live.liveChildEntryIds.has("running")).toBe(true);
    expect(live.isGroupAutoExpanded("work-group", ["running"])).toBe(true);

    const settled = deriveTimelineActivityDecisions({
      timelineEntries: [workEntry("settled", "command_execution")],
      autoOpen: "upstream",
    });
    expect(settled.isGroupAutoExpanded("work-group", ["settled"])).toBe(false);
  });

  it("opens the current foreground body in Terminal and folds its predecessor", () => {
    const decisions = deriveTimelineActivityDecisions({
      timelineEntries: [
        workEntry("predecessor", "command_execution"),
        workEntry("current", "reasoning", "completed", "Thinking through the change."),
      ],
      autoOpen: "foreground",
    });

    expect(decisions.autoExpandedEntryIds.has("predecessor")).toBe(false);
    expect(decisions.autoExpandedEntryIds.has("current")).toBe(true);
  });

  it("keeps a group open only while one of its members remains current foreground work", () => {
    const decisions = deriveTimelineActivityDecisions({
      timelineEntries: [
        workEntry("predecessor", "command_execution"),
        workEntry("successor", "reasoning", "completed", "Done."),
      ],
      autoOpen: "none",
    });

    expect(decisions.isGroupAutoExpanded("predecessor-group", ["predecessor"])).toBe(false);
    expect(decisions.isGroupAutoExpanded("successor-group", ["successor"])).toBe(true);
  });
});
