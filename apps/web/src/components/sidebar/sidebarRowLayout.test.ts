import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  moveSidebarRowItem,
  resolveSidebarRowLayout,
  resolveSidebarRowLineItems,
  storedSidebarRowLayout,
  type SidebarRowLayout,
} from "./sidebarRowLayout";

const ids = (layout: SidebarRowLayout) => ({
  top: [...layout.top],
  middle: [...layout.middle],
  bottom: [...layout.bottom],
  hidden: [...layout.hidden],
});

describe("sidebar row layouts", () => {
  it("keeps the current card arrangement as the unsaved default", () => {
    expect(ids(resolveSidebarRowLayout({}))).toEqual({
      top: ["projectIcon", "projectName", "time"],
      middle: ["title"],
      bottom: ["branch", "terminals", "pullRequest", "diff", "environment", "agents"],
      hidden: [],
    });
    expect(storedSidebarRowLayout(DEFAULT_SIDEBAR_ROW_LAYOUT)).toEqual({});
  });

  it("folds the otherwise empty metadata line onto the title line", () => {
    expect(resolveSidebarRowLineItems(DEFAULT_SIDEBAR_ROW_LAYOUT, true)).toEqual({
      top: ["projectIcon", "projectName", "time"],
      middle: ["title", "environment", "agents"],
      bottom: null,
    });
    expect(resolveSidebarRowLineItems(DEFAULT_SIDEBAR_ROW_LAYOUT, false).bottom).toEqual([
      "branch",
      "terminals",
      "pullRequest",
      "diff",
      "environment",
      "agents",
    ]);
  });

  it("ignores unknown and duplicate ids, restores missing items, and keeps the title visible", () => {
    const layout = resolveSidebarRowLayout({
      top: ["branch", "branch", "futureItem"],
      middle: [],
      bottom: ["projectIcon"],
      hidden: ["title"],
    });

    expect(ids(layout)).toEqual({
      top: ["branch", "projectName", "time"],
      middle: ["title"],
      bottom: ["projectIcon", "terminals", "pullRequest", "diff", "environment", "agents"],
      hidden: [],
    });
  });

  it("moves and hides items, then reloads the saved positions", () => {
    const customized = moveSidebarRowItem(
      moveSidebarRowItem(DEFAULT_SIDEBAR_ROW_LAYOUT, "branch", "top", 2),
      "projectIcon",
      "hidden",
      0,
    );
    const saved = storedSidebarRowLayout(customized);

    expect(saved.top).toEqual(["projectName", "branch", "time"]);
    expect(saved.hidden).toEqual(["projectIcon"]);
    expect(ids(resolveSidebarRowLayout(saved))).toEqual({
      top: ["projectName", "branch", "time"],
      middle: ["title"],
      bottom: ["terminals", "pullRequest", "diff", "environment", "agents"],
      hidden: ["projectIcon"],
    });
  });
});
