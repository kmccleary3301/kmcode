import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { sortLogicalProjectsForSidebar } from "./Sidebar.logic";
import {
  archiveSelectedThreadEntries,
  resolveLegacyProjectDragIndices,
  resolveLegacySidebarProjectThreadPreview,
} from "./LegacySidebar.logic";
import { reorderProjects } from "../uiStateStore";

describe("legacy sidebar thread previews", () => {
  it("keeps the active thread visible outside the preview and excludes it from the hidden count", () => {
    const threads = [
      { key: "env-a:thread-a" },
      { key: "env-a:thread-b" },
      { key: "env-b:thread-c" },
    ];

    const preview = resolveLegacySidebarProjectThreadPreview({
      threads,
      previewCount: 1,
      activeThreadKey: "env-b:thread-c",
      collapsed: false,
      showAll: false,
      getThreadKey: (thread) => thread.key,
    });

    expect(preview.threads.map((thread) => thread.key)).toEqual([
      "env-a:thread-a",
      "env-b:thread-c",
    ]);
    expect(preview.hiddenThreads.map((thread) => thread.key)).toEqual(["env-a:thread-b"]);
  });
});
describe("legacy sidebar multi-select archiving", () => {
  it("retains archive successes when follow-up navigation fails", async () => {
    const result = await archiveSelectedThreadEntries({
      entries: [{ threadKey: "env-a:thread-a" }, { threadKey: "env-a:thread-b" }],
      archive: async (entry, onArchived) => {
        onArchived();
        return entry.threadKey === "env-a:thread-a"
          ? AsyncResult.failure(Cause.fail("navigation"))
          : AsyncResult.success(undefined);
      },
    });

    expect(result.archivedThreadKeys).toEqual(["env-a:thread-a", "env-a:thread-b"]);
    expect(result.followupFailures).toHaveLength(1);
    expect(result.followupFailures[0]?._tag).toBe("Failure");
    expect(result.mutationFailure).toBeNull();
  });
  it("returns a mutation failure when no archive completed", async () => {
    const result = await archiveSelectedThreadEntries({
      entries: [{ threadKey: "env-a:thread-a" }],
      archive: async () => AsyncResult.failure(Cause.fail("archive")),
    });

    expect(result.archivedThreadKeys).toEqual([]);
    expect(result.mutationFailure?._tag).toBe("Failure");
    expect(result.followupFailures).toEqual([]);
  });
});

describe("legacy sidebar project sorting and drag persistence", () => {
  it("sorts logical projects by activity across their scoped members", () => {
    const projects = [
      {
        id: "project-a",
        title: "Alpha",
        projectKey: "logical-a",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        memberProjectRefs: [
          { environmentId: "local", projectId: "project-a" },
          { environmentId: "remote", projectId: "project-a" },
        ],
      },
      {
        id: "project-b",
        title: "Beta",
        projectKey: "logical-b",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        memberProjectRefs: [{ environmentId: "local", projectId: "project-b" }],
      },
    ];
    const threads = [
      {
        id: "thread-a",
        environmentId: "remote",
        projectId: "project-a",
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        latestUserMessageAt: "2026-02-01T00:00:00.000Z",
      },
      {
        id: "thread-b",
        environmentId: "local",
        projectId: "project-b",
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        latestUserMessageAt: "2026-03-01T00:00:00.000Z",
      },
    ];

    const sorted = sortLogicalProjectsForSidebar(projects, threads, "updated_at");

    expect(sorted.map((project) => project.projectKey)).toEqual(["logical-b", "logical-a"]);
  });

  it("maps a project drop to the persisted group reorder", () => {
    const groups = [
      {
        projectKey: "logical-a",
        memberProjects: [{ physicalProjectKey: "a", workspaceRoot: "/a" }],
      },
      {
        projectKey: "logical-b",
        memberProjects: [{ physicalProjectKey: "b", workspaceRoot: "/b" }],
      },
      {
        projectKey: "logical-c",
        memberProjects: [{ physicalProjectKey: "c", workspaceRoot: "/c" }],
      },
    ];
    const indices = resolveLegacyProjectDragIndices(groups, "logical-a", "logical-c");
    const state = {
      projectExpandedById: {},
      projectOrder: ["a", "b", "c"],
      sidebarProjectScopeKeys: [],
      threadLastVisitedAtById: {},
      defaultAdvertisedEndpointKey: null,
      pullRequestMergeMethod: "merge" as const,
    };

    expect(indices).toEqual({ from: 0, to: 2 });
    if (indices === null) {
      throw new Error("The project drop should resolve to group indices.");
    }
    expect(reorderProjects(state, groups, indices.from, indices.to).projectOrder).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(resolveLegacyProjectDragIndices(groups, "missing", "logical-c")).toBeNull();
  });
});
