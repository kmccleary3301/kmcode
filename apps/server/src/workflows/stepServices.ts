import type { WorkflowRunSubject } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { WorkflowDefinition } from "./workflow.ts";
import type { SignalAddress, WorkflowStore } from "./WorkflowStore.ts";
import type { WorkflowError } from "./Workflows.ts";
import * as WorkflowService from "./Workflows.ts";

export class KeyValues extends Context.Service<
  KeyValues,
  {
    readonly get: (key: string) => Effect.Effect<Schema.Json | undefined>;
    readonly set: (key: string, value: Schema.Json) => Effect.Effect<void>;
    readonly delete: (key: string) => Effect.Effect<void>;
  }
>()("t3/workflows/stepServices/KeyValues") {}

export class Runs extends Context.Service<
  Runs,
  {
    readonly start: <P, A>(
      workflow: WorkflowDefinition<P, A>,
      payload: P,
      key: string,
    ) => Effect.Effect<{ readonly runId: string }, WorkflowError>;
    readonly get: (runId: string) => Effect.Effect<WorkflowRunSubject | undefined>;
  }
>()("t3/workflows/stepServices/Runs") {}

export class Signals extends Context.Service<
  Signals,
  {
    readonly signal: (
      address: SignalAddress,
      value: Schema.Json,
      options: { readonly id: string; readonly ttl?: Duration.Input },
    ) => Effect.Effect<"delivered" | "buffered", WorkflowError>;
  }
>()("t3/workflows/stepServices/Signals") {}

export const store = {
  entry: (key: string) => Effect.flatMap(KeyValues, (values) => values.get(key)),
  set: (key: string, value: Schema.Json) =>
    Effect.flatMap(KeyValues, (values) => values.set(key, value)),
  delete: (key: string) => Effect.flatMap(KeyValues, (values) => values.delete(key)),
};

export const start = <P, A>(definition: WorkflowDefinition<P, A>, payload: P, key: string) =>
  Effect.flatMap(Runs, (runs) => runs.start(definition, payload, key));
export const runs = (runId: string) => Effect.flatMap(Runs, (service) => service.get(runId));
export const signal = (
  address: SignalAddress,
  value: Schema.Json,
  options: { readonly id: string },
) => Effect.flatMap(Signals, (service) => service.signal(address, value, options));
export const signalAll = (
  address: { readonly workflow: string; readonly channel: string },
  value: Schema.Json,
  options: { readonly id: string },
) => Effect.flatMap(Signals, (service) => service.signal(address, value, options));
export const cancel = (runId: string, reason: string) =>
  Effect.flatMap(WorkflowService.Workflows, (service) => service.cancel(runId, reason));
export const withdraw = (options: {
  readonly runId: string;
  readonly name: string;
  readonly by: string;
  readonly reason?: string;
}) =>
  Effect.flatMap(WorkflowService.Workflows, (service) =>
    service.withdraw(options.runId, options.name, options),
  );
