import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerThreadItems } from "./composerThreadItems.ts";

const env = EnvironmentId.make("env-1");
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
            depth: 1,
            relationshipToParent: "subagent",
            origin: "provider_subagent",
          },
        }),
        shell("wf", "Login workflow", {
          lineage: {
            rootThreadId: ThreadId.make("top"),
            parentThreadId: ThreadId.make("top"),
            depth: 1,
            relationshipToParent: "child",
            origin: "user",
            workflowStep: true,
          },
        }),
        shell("del", "Login delegated", {
          delegatedFrom: {
            environmentId: otherEnv,
            threadId: ThreadId.make("caller"),
            taskId: "task-1",
          },
        }),
        shell("dep", "Login departed", {
          handoff: {
            state: "departed",
            peerEnvironmentId: otherEnv,
            peerThreadId: ThreadId.make("remote"),
            peerProjectId: "p-1" as never,
            updatedAt: "2026-01-01T00:00:00.000Z" as never,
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
