import { describe, expect, it } from "vite-plus/test";

import { foldWorkspaceSearchText, matchesWorkspaceProjectQuery } from "./ThreadWorkspaceDialog";

describe("ThreadWorkspaceDialog search folding", () => {
  it("matches precomposed and decomposed accented characters", () => {
    const precomposed = { title: "Caf\u00e9", workspaceRoot: "/work/caf\u00e9" };
    const decomposed = { title: "Cafe\u0301", workspaceRoot: "/work/cafe\u0301" };

    const queryPrecomposed = foldWorkspaceSearchText("Caf\u00e9");
    const queryDecomposed = foldWorkspaceSearchText("Cafe\u0301");
    const queryPlain = foldWorkspaceSearchText("cafe");

    expect(matchesWorkspaceProjectQuery(precomposed, queryDecomposed)).toBe(true);
    expect(matchesWorkspaceProjectQuery(decomposed, queryPrecomposed)).toBe(true);
    expect(matchesWorkspaceProjectQuery(precomposed, queryPlain)).toBe(true);
    expect(matchesWorkspaceProjectQuery(decomposed, queryPlain)).toBe(true);
  });

  it("folds special Latin letters that NFKD leaves intact", () => {
    const projects = [
      { title: "\u0141\u00f3d\u017a", workspaceRoot: "/work/lodz-app" },
      { title: "\u00d8slo", workspaceRoot: "/work/norway" },
      { title: "Stra\u00dfe", workspaceRoot: "/work/berlin" },
    ];

    expect(matchesWorkspaceProjectQuery(projects[0]!, foldWorkspaceSearchText("lodz"))).toBe(true);
    expect(matchesWorkspaceProjectQuery(projects[1]!, foldWorkspaceSearchText("oslo"))).toBe(true);
    expect(matchesWorkspaceProjectQuery(projects[2]!, foldWorkspaceSearchText("strasse"))).toBe(
      true,
    );
  });

  it("matches workspaceRoot paths and keeps non-Latin scripts intact", () => {
    const project = { title: "\u6771\u4eac", workspaceRoot: "/Users/dev/r\u00e9sum\u00e9-api" };
    expect(matchesWorkspaceProjectQuery(project, foldWorkspaceSearchText("resume-api"))).toBe(true);
    expect(matchesWorkspaceProjectQuery(project, foldWorkspaceSearchText("\u6771\u4eac"))).toBe(
      true,
    );
    expect(matchesWorkspaceProjectQuery(project, foldWorkspaceSearchText("\u5927\u962a"))).toBe(
      false,
    );
  });
});
