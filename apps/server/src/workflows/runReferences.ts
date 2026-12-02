import type { WorkflowRunReference, WorkflowRunSubject } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RunSubjectInput, WorkflowStore } from "./WorkflowStore.ts";

export class StepReferences extends Context.Service<
  StepReferences,
  {
    readonly note: (reference: RunSubjectInput) => Effect.Effect<void>;
  }
>()("t3/workflows/runReferences/StepReferences") {}

export const subjectReference = (value: RunSubjectInput): WorkflowRunSubject =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      kind: Schema.String,
      key: Schema.String,
      address: Schema.Json,
      title: Schema.String,
      url: Schema.NullOr(Schema.String),
    }),
  )({ ...value, url: value.url ?? null });

export const noteFor = (
  store: WorkflowStore["Service"],
  runId: string,
  step: string | null,
  value: RunSubjectInput,
) =>
  Effect.gen(function* () {
    if (step === null) {
      yield* store.runSubject(runId, value);
      return;
    }
    yield* store.runSubject(runId, value);
  });

export const subjectSet = (
  store: WorkflowStore["Service"],
  runId: string,
  value: RunSubjectInput,
) => store.runSubject(runId, value);

export const stepReferences = (store: WorkflowStore["Service"], runId: string, step: string) =>
  StepReferences.of({ note: (reference) => noteFor(store, runId, step, reference) });

export const referenceOf = (subject: WorkflowRunSubject): WorkflowRunReference => ({
  ...subject,
  state: null,
  steps: [],
  origin: "step",
});
