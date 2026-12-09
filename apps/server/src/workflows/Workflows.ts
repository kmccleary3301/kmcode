import {
  WorkflowQuestion,
  type WorkflowCounts,
  type WorkflowHook,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunStatus,
  type WorkflowRunsAbout,
  type WorkflowRunsAboutInput,
  type WorkflowRunsSnapshot,
  type WorkflowRunsUpdate,
  applyWorkflowRunsUpdate,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { WebhookRequest } from "./triggers.ts";
import type * as WorkflowStore from "./WorkflowStore.ts";

export const HOOK_PREFIX = "wf-";
const hookPart = (part: string) => encodeURIComponent(part).replaceAll(".", "%2E");
export const hookId = (workflow: string, name: string) =>
  `${HOOK_PREFIX}${hookPart(workflow)}.${hookPart(name)}`;

export class WorkflowNotRegisteredError extends Schema.TaggedError<WorkflowNotRegisteredError>()(
  "WorkflowNotRegisteredError",
  {
    workflow: Schema.String,
    version: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    return this.version === undefined
      ? `No workflow named ${this.workflow} is registered.`
      : `Version ${this.version} of workflow ${this.workflow} is not registered.`;
  }
}

export class WorkflowRunNotFoundError extends Schema.TaggedError<WorkflowRunNotFoundError>()(
  "WorkflowRunNotFoundError",
  {
    runId: Schema.String,
  },
) {
  override get message(): string {
    return `Workflow run ${this.runId} was not found.`;
  }
}

export class WorkflowInputError extends Schema.TaggedError<WorkflowInputError>()(
  "WorkflowInputError",
  {
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export class WorkflowHookBusyError extends Schema.TaggedError<WorkflowHookBusyError>()(
  "WorkflowHookBusyError",
  {
    hook: Schema.String,
  },
) {
  override get message(): string {
    return `Hook ${this.hook} has started as many runs as it may in a minute.`;
  }
}

export { WorkflowQuestion };

export type WorkflowError =
  | WorkflowNotRegisteredError
  | WorkflowRunNotFoundError
  | WorkflowInputError
  | WorkflowHookBusyError;

export class Workflows extends Context.Service<
  Workflows,
  {
    readonly start: (
      workflow: string,
      input: unknown,
      options: {
        readonly idempotencyKey: string;
        readonly parent?: WorkflowStore.RunParent;
        readonly version?: number;
        readonly subject?: WorkflowStore.RunSubjectInput;
      },
    ) => Effect.Effect<{ readonly runId: string }, WorkflowError>;
    readonly signal: (
      address: WorkflowStore.SignalAddress,
      value: Schema.Json,
      options: {
        readonly id: string;
        readonly ttl?: Duration.Input;
        readonly answeredBy?: string;
        readonly answeredBySession?: string;
      },
    ) => Effect.Effect<"delivered" | "already_delivered" | "buffered", WorkflowInputError>;
    readonly answer: (
      runId: string,
      name: string,
      value: Schema.Json,
      answeredBy?: { readonly label: string; readonly sessionId?: string },
    ) => Effect.Effect<void, WorkflowInputError>;
    readonly resume: (runId: string) => Effect.Effect<void, WorkflowError>;
    readonly cancel: (runId: string, reason?: string) => Effect.Effect<void, WorkflowError>;
    readonly withdraw: (
      runId: string,
      name: string,
      options: { readonly by: string; readonly reason?: string },
    ) => Effect.Effect<"withdrawn" | "not_open", WorkflowError>;
    readonly get: (
      runId: string,
    ) => Effect.Effect<WorkflowRunDetail, WorkflowRunNotFoundError | WorkflowInputError>;
    readonly list: (filter?: {
      readonly status?: WorkflowRunStatus;
      readonly tag?: string;
      readonly subject?: string;
      readonly before?: string;
      readonly limit?: number;
    }) => Effect.Effect<ReadonlyArray<WorkflowRun>, WorkflowInputError>;
    readonly about: (
      item: WorkflowRunsAboutInput,
    ) => Effect.Effect<WorkflowRunsAbout, WorkflowInputError>;
    readonly waitFor: (
      runId: string,
      done: (run: WorkflowRun) => boolean,
    ) => Effect.Effect<WorkflowRun>;
    readonly questions: Effect.Effect<ReadonlyArray<WorkflowQuestion>, WorkflowInputError>;
    readonly unfinished: Effect.Effect<
      ReadonlyArray<{ readonly workflow: string; readonly version: number }>
    >;
    readonly hooks: Effect.Effect<ReadonlyArray<WorkflowHook>, WorkflowInputError>;
    readonly deliver: (input: {
      readonly hookId: string;
      readonly token: string;
      readonly request: WebhookRequest;
      readonly deliveryId?: string;
    }) => Effect.Effect<Option.Option<{ readonly runId: string }>, WorkflowError>;
    readonly stored: (
      prefix: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>,
      WorkflowInputError
    >;
    readonly storeSet: (key: string, value: Schema.Json) => Effect.Effect<void, WorkflowInputError>;
    readonly storeDelete: (key: string) => Effect.Effect<void, WorkflowInputError>;
    readonly watch: Stream.Stream<WorkflowRunsUpdate>;
    readonly counts: Stream.Stream<WorkflowCounts>;
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/workflows/Workflows") {}

export const wholeLists = (updates: Stream.Stream<WorkflowRunsUpdate>) =>
  updates.pipe(
    Stream.mapAccum(
      (): WorkflowRunsSnapshot | undefined => undefined,
      (snapshot, update) => {
        const next = applyWorkflowRunsUpdate(snapshot, update);
        return [next, [next]] as const;
      },
    ),
  );

export const OFF =
  'Workflows are off on this server. Turn them on in its Settings → Labs → Workflows, or without a desktop, set "workflowsEnabled": true in userdata/settings.json in its T3 home (~/.t3 by default).';

const refuseOff = Effect.fn("Workflows.off")(function* () {
  return yield* new WorkflowInputError({ problem: OFF });
});

const noRuns = Effect.fail(
  new WorkflowInputError({ problem: "This server has no workflow engine enabled." }),
);

const disabled = Workflows.of({
  start: () => noRuns,
  signal: () => noRuns,
  answer: () => noRuns,
  resume: () => noRuns,
  cancel: () => noRuns,
  withdraw: () => noRuns,
  get: () => noRuns,
  list: () => noRuns,
  about: () => noRuns,
  waitFor: () => Effect.never,
  questions: noRuns,
  unfinished: Effect.succeed([]),
  hooks: noRuns,
  deliver: () => Effect.succeedNone,
  stored: () => noRuns,
  storeSet: () => noRuns,
  storeDelete: () => noRuns,
  watch: Stream.concat(Stream.make({ workflows: [], runs: [], questions: [] }), Stream.never),
  counts: Stream.concat(Stream.make({ needsYou: 0, active: 0, total: 0 }), Stream.never),
  sweep: Effect.void,
});

export const off = Workflows.of({
  ...disabled,
  start: refuseOff,
  signal: refuseOff,
  answer: refuseOff,
  resume: refuseOff,
  cancel: refuseOff,
  withdraw: refuseOff,
  get: refuseOff,
  list: refuseOff,
  about: refuseOff,
  questions: refuseOff(),
  hooks: refuseOff(),
  stored: refuseOff,
  storeSet: refuseOff,
  storeDelete: refuseOff,
});

export const layerDisabled = Layer.succeed(Workflows, off);
