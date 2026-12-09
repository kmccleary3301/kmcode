import { assert, it } from "@effect/vitest";
import { EnvironmentId, type WorkflowRun } from "@t3tools/contracts";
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

const sampleRun = (runId: string): WorkflowRun => ({
  runId,
  workflow: "release",
  version: 1,
  title: runId,
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  tags: [],
  startedAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  endedAt: "2026-12-01T00:00:00.000Z",
});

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

it.effect(
  "returns paged runs with more flag when before or limit is passed to t3_workflow_read list",
  () =>
    Effect.gen(function* () {
      const received = yield* Ref.make<
        { readonly before?: string; readonly limit?: number } | undefined
      >(undefined);
      const runA = sampleRun("workflow-run:a");
      const runB = sampleRun("workflow-run:b");
      const runC = sampleRun("workflow-run:c");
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
          list: (filter) =>
            Ref.set(received, {
              ...(filter?.before === undefined ? {} : { before: filter.before }),
              ...(filter?.limit === undefined ? {} : { limit: filter.limit }),
            }).pipe(Effect.as([runA, runB, runC])),
        }),
      );

      const result = yield* Effect.gen(function* () {
        const toolkit = yield* WorkflowToolkit;
        return yield* toolkit
          .handle("t3_workflow_read", {
            action: "list",
            before: "workflow-run:prev",
            limit: 2,
          })
          .pipe(Stream.unwrap, Stream.runCollect);
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
            Layer.provideMerge(dependencies),
          ),
        ),
      );

      assert.deepStrictEqual(yield* Ref.get(received), {
        before: "workflow-run:prev",
        limit: 3,
      });
      assert.deepStrictEqual(result.at(-1)?.result as unknown, {
        runs: [runA, runB],
        more: true,
      });
    }),
);
