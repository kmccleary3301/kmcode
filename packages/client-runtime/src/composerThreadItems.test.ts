import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerProjectItems,
  matchComposerThreadItems,
  type ComposerProjectCandidate,
} from "./composerThreadItems.ts";

const env = EnvironmentId.make("env-1");

it("references project folders on the same environment while leaving out its scratch folder", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("common"),
    environmentId: env,
    title: "Common library",
    workspaceRoot: "/work/Shared code",
  };
  const projects = [
    project,
    { ...project, id: ProjectId.make("remote"), environmentId: EnvironmentId.make("other") },
    { ...project, id: ProjectId.make("scratch"), title: "Scratch", workspaceRoot: "/work/Scratch" },
  ];
  const input = {
    projects,
    environmentId: env,
    scratchWorkspaceRoot: "/work/Scratch/",
    query: " COMMON ",
  };
  const expected = [
    {
      id: "project:env-1:common",
      type: "path",
      path: "/work/Shared code",
      label: "Common library",
      description: "/work/Shared code",
    },
  ];
  expect(matchComposerProjectItems(input)).toEqual(expected);
  expect(matchComposerProjectItems({ ...input, query: "shared" })).toEqual(expected);
  expect(matchComposerProjectItems({ ...input, query: "scratch" })).toEqual([]);
  expect(matchComposerProjectItems({ ...input, query: "" })).toEqual([]);
  expect(matchComposerProjectItems({ ...input, query: "missing" })).toEqual([]);
});

const otherEnv = EnvironmentId.make("env-2");
const shell = (
  id: string,
  title: string,
  overrides: Partial<Parameters<typeof matchComposerThreadItems>[0]["shells"][number]> = {},
) => ({
  environmentId: env,
  id: ThreadId.make(id),
  title,
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

describe("matchComposerThreadItems", () => {
  it("offers nothing for a bare @ so the picker stays a file picker", () => {
    expect(
      matchComposerThreadItems({
        shells: [shell("t1", "Fix login")],
        environmentId: env,
        excludeThreadId: null,
        query: "  ",
      }),
    ).toEqual([]);
  });

  it("matches titles within the environment, newest first, skipping self and archived", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("old", "Login flow", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("new", "Login redesign", { updatedAt: "2026-02-01T00:00:00.000Z" }),
        shell("self", "Login self"),
        shell("gone", "Login archived", { archivedAt: "2026-01-02T00:00:00.000Z" }),
        shell("foreign", "Login elsewhere", { environmentId: otherEnv }),
        shell("nope", "Unrelated"),
      ],
      environmentId: env,
      excludeThreadId: ThreadId.make("self"),
      query: "LOGIN",
    });
    expect(items.map((item) => item.thread.threadId)).toEqual(["new", "old"]);
    expect(items[0]).toMatchObject({ type: "thread", label: "Login redesign" });
  });

  it("excludes subagents, remote delegates, workflow steps, and departed handoffs", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("top", "Login top-level"),
        shell("sub", "Login subagent", {
          lineage: {
            rootThreadId: ThreadId.make("top"),
            parentThreadId: ThreadId.make("top"),
            relationshipToParent: "subagent",
          },
        }),
        shell("wf", "Login workflow", {
          lineage: {
            rootThreadId: ThreadId.make("top"),
            parentThreadId: ThreadId.make("top"),
            relationshipToParent: null,
            workflowStep: true,
          },
        }),
        shell("del", "Login delegated", {
          delegatedFrom: {
            environmentId: otherEnv,
            threadId: ThreadId.make("caller"),
            title: "Caller thread",
          },
        }),
        shell("dep", "Login departed", {
          handoff: {
            state: "departed",
            handoffId: "h-1",
            environmentId: otherEnv,
            label: "Remote",
            threadId: ThreadId.make("remote"),
          },
        }),
      ],
      environmentId: env,
      excludeThreadId: null,
      query: "login",
    });
    expect(items.map((item) => item.thread.threadId)).toEqual(["top"]);
  });
});
