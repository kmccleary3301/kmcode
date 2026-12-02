import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as WorkflowHandlers from "./handlers.ts";
import { WorkflowToolkit } from "./tools.ts";

it.effect("agents start durable runs through MCP with the supplied idempotency key", () =>
  Effect.gen(function* () {
    const call = yield* Ref.make<
      | {
          readonly workflow: string;
          readonly input: unknown;
          readonly idempotencyKey: string;
        }
      | undefined
    >(undefined);
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:workflow-mcp"),
        requestNamespace: "client:workflow-mcp",
        thread: undefined,
        client: {
          sessionId: "session:workflow-mcp",
          label: "Workflow test client",
          access: "approval-required",
        },
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(WorkflowRuntime.WorkflowDefinitions)({}),
      Layer.mock(Workflows.Workflows)({
        list: () => Effect.succeed([]),
        start: (workflow, input, { idempotencyKey }) =>
          Ref.set(call, { workflow, input, idempotencyKey }).pipe(
            Effect.as({ runId: "workflow-run:mcp" }),
          ),
      }),
    );

    const result = yield* Effect.gen(function* () {
      const toolkit = yield* WorkflowToolkit;
      return yield* toolkit
        .handle("t3_workflow_operate", {
          action: "start",
          workflow: "release",
          input: { revision: "abc123" },
          idempotencyKey: "delivery:abc123",
        })
        .pipe(Stream.unwrap, Stream.runCollect);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
          Layer.provideMerge(dependencies),
        ),
      ),
    );

    assert.deepStrictEqual(result.at(-1)?.result, { runId: "workflow-run:mcp" });
    assert.deepStrictEqual(yield* Ref.get(call), {
      workflow: "release",
      input: { revision: "abc123" },
      idempotencyKey: "delivery:abc123",
    });
  }),
);
