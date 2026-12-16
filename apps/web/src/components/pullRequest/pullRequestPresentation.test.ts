import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";

import { PullRequestGlyph } from "./pullRequestIcons";
import { resolvePullRequestConflict, resolvePullRequestState } from "./pullRequestPresentation";

describe("resolvePullRequestState", () => {
  it.each([
    ["open", { state: "open", isDraft: false }, PullRequestGlyph.pullRequest, "Open"],
    ["draft", { state: "open", isDraft: true }, PullRequestGlyph.draft, "Draft"],
    ["closed", { state: "closed", isDraft: false }, PullRequestGlyph.closed, "Closed"],
    ["merged", { state: "merged", isDraft: false }, PullRequestGlyph.merged, "Merged"],
  ] as const)("resolves the %s lifecycle presentation", (_name, input, Icon, label) => {
    expect(resolvePullRequestState(input)).toMatchObject({ Icon, label });
  });

  it("keeps closed and merged states when stale draft metadata is present", () => {
    expect(resolvePullRequestState({ state: "merged", isDraft: true })).toMatchObject({
      Icon: PullRequestGlyph.merged,
      label: "Merged",
    });
    expect(resolvePullRequestState({ state: "closed", isDraft: true })).toMatchObject({
      Icon: PullRequestGlyph.closed,
      label: "Closed",
    });
  });

  it("keeps conflict presentation independent from open lifecycle presentation", () => {
    const input = {
      state: "open" as const,
      isDraft: false,
      mergeability: "conflicting" as const,
      baseBranch: "main",
    };

    expect(resolvePullRequestState(input)).toMatchObject({
      Icon: PullRequestGlyph.pullRequest,
      label: "Open",
    });
    expect(resolvePullRequestConflict(input, m)).toMatchObject({
      Icon: PullRequestGlyph.conflicting,
      label: "Conflicts with main",
      toneClassName: "text-destructive",
    });
  });
});
describe("resolvePullRequestConflict", () => {
  it.each([
    ["closed", { state: "closed", isDraft: false }],
    ["merged", { state: "merged", isDraft: false }],
    ["closed draft", { state: "closed", isDraft: true }],
    ["merged draft", { state: "merged", isDraft: true }],
    ["open draft", { state: "open", isDraft: true }],
  ] as const)("does not report a conflict for %s", (_name, input) => {
    expect(
      resolvePullRequestConflict({ ...input, mergeability: "conflicting", baseBranch: "main" }, m),
    ).toBeNull();
  });

  it.each([
    ["omitted", undefined],
    ["unknown", "unknown"],
    ["mergeable", "mergeable"],
  ] as const)("does not report an open conflict when mergeability is %s", (_name, mergeability) => {
    const input = {
      state: "open" as const,
      isDraft: false,
      ...(mergeability === undefined ? {} : { mergeability }),
    };
    expect(resolvePullRequestConflict(input, m)).toBeNull();
  });

  it("does not invent a base branch", () => {
    expect(
      resolvePullRequestConflict({ state: "open", isDraft: false, mergeability: "conflicting" }, m),
    ).toMatchObject({
      Icon: PullRequestGlyph.conflicting,
      label: "Has conflicts",
      toneClassName: "text-destructive",
    });
  });
});
