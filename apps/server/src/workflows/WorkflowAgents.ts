import type {
  ModelSelection,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProviderInteractionMode,
  RuntimeMode,
} from "@t3tools/contracts";
import { isWindowsDrivePath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class WorkflowAgentError extends Schema.TaggedError<WorkflowAgentError>()(
  "WorkflowAgentError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface AgentModel {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: ModelSelection["options"];
}

export interface AgentLaunch {
  readonly workspace?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
}

export const AgentTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  startedAt: Schema.optional(Schema.Number),
  outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
});
export type AgentTurn = typeof AgentTurn.Type;

export const AgentResult = Schema.Struct({
  ending: Schema.Literals(["completed", "failed", "stopped"]),
  detail: Schema.String,
  reply: Schema.String,
  output: Schema.optional(Schema.Json),
});
export type AgentResult = typeof AgentResult.Type;

export const isProjectPath = (project: string) =>
  project.startsWith("/") || isWindowsDrivePath(project);

export class WorkflowAgents extends Context.Service<
  WorkflowAgents,
  {
    readonly start: (input: {
      readonly key: string;
      readonly origin: { readonly runId: string; readonly workflow: string; readonly step: string };
      readonly title: string;
      readonly prompt: string;
      readonly outputSchema?: Readonly<Record<string, Schema.Json>>;
      readonly model?: AgentModel;
      readonly project?: string;
      readonly thread?: string;
      readonly launch?: AgentLaunch;
    }) => Effect.Effect<AgentTurn, WorkflowAgentError>;
    readonly result: (
      turn: AgentTurn,
      options?: { readonly quiet?: Duration.Duration },
    ) => Effect.Effect<AgentResult, WorkflowAgentError>;
    readonly interrupt: (thread: {
      readonly threadId: string;
      readonly turnId?: string;
    }) => Effect.Effect<"stopped" | "ended", WorkflowAgentError>;
  }
>()("t3/workflows/WorkflowAgents") {}
