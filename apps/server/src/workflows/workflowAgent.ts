import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  AgentResult,
  AgentTurn,
  WorkflowAgents,
  type AgentLaunch,
  type AgentModel,
} from "./WorkflowAgents.ts";
import { RunContext, StepFailed, step } from "./workflow.ts";

export interface AgentOptions<A, I> {
  readonly name: string;
  readonly title: string;
  readonly prompt: string;
  readonly returns?: Schema.Codec<A, I>;
  readonly outputSchema?: Readonly<Record<string, Schema.Json>>;
  readonly model?: AgentModel;
  readonly project?: string;
  readonly thread?: string;
  readonly launch?: AgentLaunch;
}

export const agent = <A = string, I = string>(options: AgentOptions<A, I>) =>
  Effect.gen(function* () {
    const run = yield* RunContext;
    const agents = yield* WorkflowAgents;
    const turn = yield* step(
      `${options.name}/start`,
      { returns: AgentTurn },
      agents.start({
        key: `${run.runId}/${options.name}`,
        origin: { runId: run.runId, workflow: run.workflow, step: options.name },
        title: options.title,
        prompt: options.prompt,
        ...(options.outputSchema === undefined ? {} : { outputSchema: options.outputSchema }),
        ...(options.model === undefined ? {} : { model: options.model }),
        ...(options.project === undefined ? {} : { project: options.project }),
        ...(options.thread === undefined ? {} : { thread: options.thread }),
        ...(options.launch === undefined ? {} : { launch: options.launch }),
      }),
    );
    yield* run.store.stepThread(
      run.runId,
      `${options.name}/start`,
      turn.threadId,
      null,
      turn.turnId,
    );
    const result = yield* step(
      `${options.name}/result`,
      { returns: AgentResult },
      agents.result(turn),
    );
    if (result.ending !== "completed")
      return yield* new StepFailed({ step: options.name, reason: result.detail || result.ending });
    if (options.returns === undefined) return result.reply;
    if (result.output === undefined)
      return yield* new StepFailed({
        step: options.name,
        reason: "The agent did not return the required structured output.",
      });
    return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(options.returns))(
      result.output,
    ).pipe(
      Effect.mapError((error) => new StepFailed({ step: options.name, reason: error.message })),
    );
  });
