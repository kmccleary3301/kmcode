import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Tool } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import { WorkflowToolkit } from "./tools.ts";
type WorkflowReadInput = Tool.Parameters<(typeof WorkflowToolkit.tools)["t3_workflow_read"]>;
type WorkflowOperateInput = Tool.Parameters<(typeof WorkflowToolkit.tools)["t3_workflow_operate"]>;

const required = <A>(
  value: A | undefined,
  field: string,
): Effect.Effect<A, OrchestratorMcpFailure> =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${field} is required for this workflow action.`,
        }),
      )
    : Effect.succeed(value);

const workflowFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
const asJson = (value: unknown): Schema.Json => Schema.decodeUnknownSync(Schema.Json)(value);

const requireWorkflowCapability = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration")) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use workflows.",
    });
  }
});

const answeredBy = (scope: McpInvocationContext.McpInvocationScope) => {
  if (scope.client !== undefined) {
    return { label: scope.client.label, sessionId: scope.client.sessionId };
  }
  if (scope.thread !== undefined) {
    return {
      label: `Thread ${scope.thread.threadId}`,
      sessionId: scope.thread.providerSessionId,
    };
  }
  return { label: "MCP caller" };
};

const readers = McpToolAccess.reads((input: WorkflowReadInput) =>
  Effect.gen(function* () {
    yield* requireWorkflowCapability;
    const workflows = yield* Workflows.Workflows;
    const definitions = yield* WorkflowRuntime.WorkflowDefinitions;

    switch (input.action) {
      case "list": {
        const paged = input.before !== undefined || input.limit !== undefined;
        const limit = input.limit ?? 500;
        const runs = yield* workflows
          .list({
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.tag === undefined ? {} : { tag: input.tag }),
            ...(input.subject === undefined ? {} : { subject: input.subject }),
            ...(input.before === undefined ? {} : { before: input.before }),
            ...(paged ? { limit: limit + 1 } : {}),
          })
          .pipe(Effect.mapError(workflowFailure));
        return asJson(
          paged ? { runs: runs.slice(0, limit), more: runs.length > limit } : runs,
        );
      }
      case "read": {
        const runId = yield* required(input.runId, "runId");
        return yield* workflows
          .get(runId)
          .pipe(Effect.map(asJson), Effect.mapError(workflowFailure));
      }
      case "questions":
        return yield* workflows.questions.pipe(
          Effect.map(asJson),
          Effect.mapError(workflowFailure),
        );
      case "about": {
        const subject = yield* required(input.subject, "subject");
        return yield* workflows
          .about({
            subject,
            ...(input.pullRequest === undefined ? {} : { pullRequest: input.pullRequest }),
          })
          .pipe(Effect.map(asJson), Effect.mapError(workflowFailure));
      }
      case "hooks":
        return yield* workflows.hooks.pipe(Effect.map(asJson), Effect.mapError(workflowFailure));
      case "store": {
        const prefix = input.prefix ?? "";
        return yield* workflows
          .stored(prefix)
          .pipe(Effect.map(asJson), Effect.mapError(workflowFailure));
      }
      case "definitions":
        return yield* definitions.read.pipe(Effect.map(asJson));
    }
  }),
);

const operators = McpToolAccess.writes((input: WorkflowOperateInput) =>
  Effect.gen(function* () {
    yield* requireWorkflowCapability;
    const workflows = yield* Workflows.Workflows;

    switch (input.action) {
      case "start": {
        const workflow = yield* required(input.workflow, "workflow");
        const idempotencyKey = yield* required(input.idempotencyKey, "idempotencyKey");
        return yield* workflows
          .start(workflow, input.input ?? {}, { idempotencyKey })
          .pipe(Effect.mapError(workflowFailure));
      }
      case "answer": {
        const runId = yield* required(input.runId, "runId");
        const name = yield* required(input.name, "name");
        const choice = yield* required(input.choice, "choice");
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const value: Schema.Json = {
          choice,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        };
        return yield* workflows
          .answer(runId, name, value, answeredBy(scope))
          .pipe(Effect.as({ runId, answered: true }), Effect.mapError(workflowFailure));
      }
      case "withdraw": {
        const runId = yield* required(input.runId, "runId");
        const name = yield* required(input.name, "name");
        const scope = yield* McpInvocationContext.McpInvocationContext;
        return yield* workflows
          .withdraw(runId, name, {
            by: answeredBy(scope).label,
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          })
          .pipe(
            Effect.map((result) => ({ runId, result })),
            Effect.mapError(workflowFailure),
          );
      }
      case "resume": {
        const runId = yield* required(input.runId, "runId");
        return yield* workflows
          .resume(runId)
          .pipe(Effect.as({ runId, resumed: true }), Effect.mapError(workflowFailure));
      }
      case "cancel": {
        const runId = yield* required(input.runId, "runId");
        return yield* workflows
          .cancel(runId, input.reason)
          .pipe(Effect.as({ runId, cancelled: true }), Effect.mapError(workflowFailure));
      }
      case "store_set": {
        const key = yield* required(input.key, "key");
        const value = yield* required(input.value, "value");
        return yield* workflows
          .storeSet(key, value)
          .pipe(Effect.as({ key, stored: true }), Effect.mapError(workflowFailure));
      }
      case "store_delete": {
        const key = yield* required(input.key, "key");
        return yield* workflows
          .storeDelete(key)
          .pipe(Effect.as({ key, deleted: true }), Effect.mapError(workflowFailure));
      }
    }
  }),
);

export const layer = McpToolAccess.toLayer(WorkflowToolkit, {
  t3_workflow_read: readers,
  t3_workflow_operate: operators,
});
