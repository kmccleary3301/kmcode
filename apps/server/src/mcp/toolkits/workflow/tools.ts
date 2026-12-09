import {
  OrchestratorMcpFailure,
  PullRequestRef,
  TrimmedNonEmptyString,
  WorkflowRunStatus,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  WorkflowRuntime.WorkflowDefinitions,
  Workflows.Workflows,
];

const WorkflowReadTool = Tool.make("t3_workflow_read", {
  description:
    "List or inspect durable workflow runs, open questions, hooks, stored values, or definitions. `list` returns runs newest first and pages with `limit` and `before` (the last run's id), returning `{ runs, more }` when paged. `about` finds runs and open questions for a subject URL; include a pull request reference when available.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "list",
      "read",
      "questions",
      "about",
      "hooks",
      "store",
      "definitions",
    ]),
    runId: Schema.optional(Schema.String),
    status: Schema.optional(WorkflowRunStatus),
    tag: Schema.optional(Schema.String),
    subject: Schema.optional(Schema.String),
    before: Schema.optional(TrimmedNonEmptyString),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
    pullRequest: Schema.optional(PullRequestRef),
    prefix: Schema.optional(Schema.String),
  }),
  success: Schema.Json,
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Title, "Read workflows")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WorkflowOperateTool = Tool.make("t3_workflow_operate", {
  description:
    "Start, answer, withdraw, resume, or cancel a durable workflow run, or update a workflow's stored value. Provide `idempotencyKey` when starting.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "start",
      "answer",
      "withdraw",
      "resume",
      "cancel",
      "store_set",
      "store_delete",
    ]),
    workflow: Schema.optional(Schema.String),
    input: Schema.optional(Schema.Json),
    idempotencyKey: Schema.optional(Schema.String),
    runId: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    choice: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    key: Schema.optional(Schema.String),
    value: Schema.optional(Schema.Json),
  }),
  success: Schema.Json,
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Title, "Operate workflows")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const WorkflowToolkit = Toolkit.make(WorkflowReadTool, WorkflowOperateTool);
