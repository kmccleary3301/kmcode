import { assert, it } from "@effect/vitest";

import { ProjectId, RunId, ThreadId } from "./baseSchemas.ts";

import { MilestoneId, milestoneMatches, type MilestoneEvent } from "./milestones.ts";

const settled = (id: string, isSubagentChild = false): MilestoneEvent => ({
  id: MilestoneId.make(id),
  type: "thread.run_settled",
  occurredAt: "2026-11-20T00:00:00.000Z",
  projectId: ProjectId.make("project:a"),
  threadId: ThreadId.make(`thread:${id}`),
  parentThreadId: isSubagentChild ? ThreadId.make("thread:parent") : null,
  actor: { type: "agent" },
  isSubagentChild,
  runId: RunId.make(`run:${id}`),
  outcome: "completed",
});

it("matches every supplied milestone filter and mutes child threads by default", () => {
  const event = settled("child", true);

  assert.isFalse(milestoneMatches(event));
  assert.isTrue(
    milestoneMatches(event, {
      types: ["thread.run_settled"],
      projectIds: [ProjectId.make("project:a")],
      threadIds: [ThreadId.make("thread:child")],
      includeSubagentChildren: true,
    }),
  );
  assert.isFalse(
    milestoneMatches(event, {
      projectIds: [ProjectId.make("project:b")],
      includeSubagentChildren: true,
    }),
  );
  assert.isFalse(
    milestoneMatches(event, {
      threadIds: [ThreadId.make("thread:other")],
      includeSubagentChildren: true,
    }),
  );
});
