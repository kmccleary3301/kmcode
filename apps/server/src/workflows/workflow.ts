import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as PubSub from "effect/PubSub";
import { checkOptions, durationOf } from "./options.ts";
import type { ScheduleTrigger, WebhookTrigger } from "./triggers.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import type * as WorkflowAgents from "./WorkflowAgents.ts";
import type * as WorkflowStepServices from "./stepServices.ts";
export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  step: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `${this.step}: ${this.reason}`;
  }
}

export class WorkflowStop extends Schema.TaggedError<WorkflowStop>()("WorkflowStop", {
  reason: Schema.String,
  skipped: Schema.optional(Schema.Boolean),
}) {
  override get message(): string {
    return this.reason;
  }
}

export interface WorkflowRunContext {
  readonly runId: string;
  readonly workflow: string;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly names: Set<string>;
  readonly randomUUID: Effect.Effect<string>;
}

export class RunContext extends Context.Service<RunContext, WorkflowRunContext>()(
  "t3/workflows/workflow/RunContext",
) {}

export type InRun =
  | RunContext
  | WorkflowAgents.WorkflowAgents
  | WorkflowStepServices.KeyValues
  | WorkflowStepServices.Runs
  | WorkflowStepServices.Signals;
export type InStep = InRun;

export const text = (error: unknown): string => {
  if (typeof error === "string") return error.slice(0, 2_000);
  if (error instanceof Error) return `${error.message}`.slice(0, 2_000);
  return String(error).slice(0, 2_000);
};

const claim = (run: WorkflowRunContext, name: string) => {
  if (name.trim() === "") throw new Error("A workflow step needs a name.");
  if (run.names.has(name)) throw new Error(`Workflow step '${name}' was used twice in one run.`);
  run.names.add(name);
};

export interface StepRetry {
  readonly times: number;
}

export interface StepOptions<A, I> {
  readonly returns: Schema.Codec<A, I>;
  readonly retry?: StepRetry;
}

const decodeStored = <A, I>(schema: Schema.Codec<A, I>, text: string) =>
  WorkflowStore.jsonValueEffect(text).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.toCodecJson(schema))),
  );
const encodeStored = <A, I>(schema: Schema.Codec<A, I>, value: A) =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(value);

/** A journaled step returns its saved result after a process restart. */
export const step = <A, I, E, R>(
  name: string,
  options: StepOptions<A, I>,
  code: Effect.Effect<A, E, R>,
): Effect.Effect<A, StepFailed, InRun | R> =>
  Effect.gen(function* () {
    const run = yield* RunContext;
    claim(run, name);
    const earlier = yield* run.store.step(run.runId, name);
    if (earlier?.status === "completed" && earlier.result_json !== null) {
      return yield* decodeStored(options.returns, earlier.result_json).pipe(
        Effect.mapError((error) => new StepFailed({ step: name, reason: text(error) })),
      );
    }

    const retries = options.retry?.times ?? 0;
    let attempt = 0;
    while (true) {
      yield* run.store.stepStarted(run.runId, name, "step");
      const exit = yield* Effect.exit(code);
      if (Exit.isSuccess(exit)) {
        const encoded = yield* encodeStored(options.returns, exit.value).pipe(
          Effect.mapError((error) => new StepFailed({ step: name, reason: text(error) })),
        );
        yield* run.store.stepEnded(run.runId, name, "completed", null, encoded);
        return exit.value;
      }
      if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
      const reason = text(Cause.squash(exit.cause));
      if (attempt < retries) {
        attempt++;
        continue;
      }
      yield* run.store.stepEnded(run.runId, name, "failed", reason);
      return yield* new StepFailed({ step: name, reason });
    }
  });

export const stepTry = <A, I, E, R>(
  name: string,
  options: StepOptions<A, I>,
  code: Effect.Effect<A, E, R>,
): Effect.Effect<StepAttempt<A>, never, InRun | R> =>
  step(name, options, code).pipe(
    Effect.map((value): StepAttempt<A> => ({ outcome: "done", value })),
    Effect.catchTag("StepFailed", (error) =>
      Effect.succeed<StepAttempt<A>>({ outcome: "failed", reason: error.reason }),
    ),
  );

export type StepAttempt<A> =
  | { readonly outcome: "done"; readonly value: A }
  | { readonly outcome: "failed"; readonly reason: string };

const readWake = (
  text: string,
): {
  readonly expired: boolean;
  readonly value: Schema.Json;
  readonly withdrawn?: { readonly by: string; readonly reason: string | null } | undefined;
} =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      expired: Schema.Boolean,
      value: Schema.Json,
      withdrawn: Schema.optional(
        Schema.Struct({ by: Schema.String, reason: Schema.NullOr(Schema.String) }),
      ),
    }),
  )(WorkflowStore.jsonValue(text));

const waitForWake = Effect.fn("workflow.waitForWake")(function* (
  run: WorkflowRunContext,
  name: string,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(run.store.changes);
      while (true) {
        const wait = yield* run.store.wait(run.runId, name);
        if (wait?.woke_json !== null && wait?.woke_json !== undefined)
          return readWake(wait.woke_json);
        yield* Stream.fromSubscription(subscription).pipe(
          Stream.filter((changed) => changed === run.runId),
          Stream.runHead,
        );
      }
    }),
  );
});

const waitAs = <A, I>(
  kind: "wait" | "ask" | "sleep" | "queue",
  name: string,
  options: {
    readonly returns: Schema.Codec<A, I>;
    readonly timeout?: Duration.Input;
    readonly channel?: string;
    readonly request?: Schema.Json;
    readonly pool?: { readonly name: string; readonly size: number };
  },
): Effect.Effect<Option.Option<A>, StepFailed, InRun> =>
  Effect.gen(function* () {
    const run = yield* RunContext;
    claim(run, name);
    const priorStep = yield* run.store.step(run.runId, name);
    if (priorStep?.status === "completed" && priorStep.result_json !== null) {
      const saved = WorkflowStore.jsonValue(priorStep.result_json);
      if (
        saved !== null &&
        typeof saved === "object" &&
        !Array.isArray(saved) &&
        "expired" in saved &&
        saved.expired === true
      ) {
        return Option.none();
      }
      return yield* decodeStored(options.returns, priorStep.result_json).pipe(
        Effect.map(Option.some),
        Effect.mapError((error) => new StepFailed({ step: name, reason: text(error) })),
      );
    }
    yield* run.store.stepStarted(run.runId, name, kind);
    const timeout =
      options.timeout === undefined ? undefined : durationOf(`wait '${name}'`, options.timeout);
    const deadline =
      timeout === undefined || !Duration.isFinite(timeout)
        ? undefined
        : DateTime.formatIso(DateTime.addDuration(yield* DateTime.now, timeout));
    yield* run.store.waitOpened({
      runId: run.runId,
      name,
      workflow: run.workflow,
      ...(options.channel === undefined ? {} : { channel: options.channel }),
      token: yield* run.randomUUID,
      schemaJson: WorkflowStore.jsonText({}),
      ...(options.request === undefined
        ? {}
        : { requestJson: WorkflowStore.jsonText(options.request) }),
      ...(deadline === undefined ? {} : { deadline }),
    });
    yield* run.store.runStatus(run.runId, "waiting", name);
    const mail = yield* run.store.mailNext(
      options.channel === undefined
        ? [{ runId: run.runId, wait: name }]
        : [
            { runId: run.runId, wait: name },
            { workflow: run.workflow, channel: options.channel },
          ],
    );
    if (mail !== undefined) {
      let value = mail.value;
      if (
        kind === "ask" &&
        mail.sender !== undefined &&
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        value = {
          ...value,
          ...(mail.sender.answeredBy === undefined ? {} : { answeredBy: mail.sender.answeredBy }),
          ...(mail.sender.answeredBySession === undefined
            ? {}
            : { answeredBySession: mail.sender.answeredBySession }),
          answeredAt: mail.sender.answeredAt,
        };
      }
      yield* run.store.waitSignalled(run.runId, name, { expired: false, value });
      yield* run.store.mailDelete(mail.signalId);
    }
    const woke = yield* waitForWake(run, name);
    yield* run.store.waitClosed(run.runId, name);
    if (woke.expired) {
      yield* run.store.stepEnded(
        run.runId,
        name,
        "completed",
        woke.withdrawn === undefined ? "timed out" : `withdrawn by ${woke.withdrawn.by}`,
        {
          expired: true,
          ...(woke.withdrawn === undefined ? {} : { withdrawn: woke.withdrawn }),
          value: null,
        },
      );
      yield* run.store.runStatus(run.runId, "running", null);
      return Option.none();
    }
    const decoded = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(options.returns))(
      woke.value,
    ).pipe(Effect.mapError((error) => new StepFailed({ step: name, reason: text(error) })));
    const encoded = yield* encodeStored(options.returns, decoded).pipe(
      Effect.mapError((error) => new StepFailed({ step: name, reason: text(error) })),
    );
    yield* run.store.stepEnded(run.runId, name, "completed", null, encoded);
    yield* run.store.runStatus(run.runId, "running", null);
    return Option.some(decoded);
  });

export const wait = <A, I>(
  name: string,
  options: {
    readonly returns: Schema.Codec<A, I>;
    readonly timeout?: Duration.Input;
    readonly channel?: string;
  },
): Effect.Effect<Option.Option<A>, StepFailed, InRun> => {
  checkOptions(`wait('${name}')`, options, ["returns", "timeout", "channel"]);
  return waitAs("wait", name, options);
};

export type AskChoice<Value extends string = string> = {
  readonly value: Value;
  readonly label: string;
  readonly description?: string;
};

export type AskLink = { readonly label: string; readonly url: string };

export interface AskAnswer<Value extends string = string> {
  readonly choice: Value;
  readonly reason?: string;
  readonly answeredBy?: string;
  readonly answeredBySession?: string;
  readonly answeredAt: string;
}

export interface AskOptions<Value extends string> {
  readonly kind?: string;
  readonly title: string;
  readonly prompt?: string;
  readonly choices: ReadonlyArray<AskChoice<Value>>;
  readonly requiredReason?: boolean;
  readonly links?: ReadonlyArray<AskLink>;
  readonly timeout?: Duration.Input;
}

/** Ask a person a durable question. Choices, reasons, links and answer identity live with the run. */
export const ask = <const Choices extends ReadonlyArray<AskChoice>>(
  name: string,
  options: AskOptions<Choices[number]["value"]>,
): Effect.Effect<Option.Option<AskAnswer<Choices[number]["value"]>>, StepFailed, InRun> => {
  checkOptions(`ask('${name}')`, options, [
    "kind",
    "title",
    "prompt",
    "choices",
    "requiredReason",
    "links",
    "timeout",
  ]);
  if (options.title.trim() === "" || options.choices.length === 0)
    throw new Error("An ask needs a title and at least one described choice.");
  if (
    options.requiredReason === true &&
    options.choices.some((choice) => choice.value.trim() === "")
  )
    throw new Error("Ask choices must have values.");
  const request = Schema.decodeUnknownSync(Schema.Json)({
    title: options.title,
    ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
    ...(options.kind === undefined ? {} : { kind: options.kind }),
    choices: options.choices,
    requiredReason: options.requiredReason ?? false,
    links: options.links ?? [],
  });
  const answerSchema = Schema.Struct({
    choice: Schema.String,
    reason: Schema.optional(Schema.String),
    answeredBy: Schema.optional(Schema.String),
    answeredBySession: Schema.optional(Schema.String),
    answeredAt: Schema.String,
  });
  return Effect.gen(function* () {
    const answer = yield* waitAs("ask", name, {
      returns: answerSchema,
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      request,
    });
    if (Option.isNone(answer)) return Option.none<AskAnswer<Choices[number]["value"]>>();
    const choice = options.choices.find((candidate) => candidate.value === answer.value.choice);
    if (choice === undefined)
      return yield* new StepFailed({
        step: name,
        reason: "The answer is not one of the question's choices.",
      });
    return Option.some({
      choice: choice.value,
      ...(answer.value.reason === undefined ? {} : { reason: answer.value.reason }),
      ...(answer.value.answeredBy === undefined ? {} : { answeredBy: answer.value.answeredBy }),
      ...(answer.value.answeredBySession === undefined
        ? {}
        : { answeredBySession: answer.value.answeredBySession }),
      answeredAt: answer.value.answeredAt,
    });
  });
};

export const sleep = Effect.fn("workflow.sleep")(function* (
  name: string,
  duration: Duration.Input,
) {
  const length = durationOf(`sleep("${name}")`, duration);
  if (!Duration.isFinite(length)) {
    throw new Error(
      `sleep("${name}") needs a finite duration. Use wait(...) to wait without a timeout.`,
    );
  }
  yield* waitAs("sleep", name, { returns: Schema.Null, timeout: length });
});

export const title = (value: string): Effect.Effect<void, never, InRun> =>
  Effect.gen(function* () {
    const run = yield* RunContext;
    yield* run.store.runTitle(run.runId, value);
  });

export const tags = (values: ReadonlyArray<string>): Effect.Effect<void, never, InRun> =>
  Effect.gen(function* () {
    if (values.some((value) => value.trim() === ""))
      throw new Error("Workflow tags cannot be empty.");
    const run = yield* RunContext;
    yield* run.store.runTags(run.runId, [...new Set(values)]);
  });

export type SubjectInput = WorkflowStore.RunSubjectInput;
export const subject = (value: SubjectInput): Effect.Effect<void, never, InRun> =>
  Effect.gen(function* () {
    const run = yield* RunContext;
    yield* run.store.runSubject(run.runId, value);
  });

export const stop = (reason: string): Effect.Effect<never, WorkflowStop> =>
  Effect.fail(new WorkflowStop({ reason }));
export const skip = (reason: string): Effect.Effect<never, WorkflowStop> =>
  Effect.fail(new WorkflowStop({ reason, skipped: true }));

export const within = <A, E, R>(
  pool: string,
  options: { readonly limit: number },
  body: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | StepFailed, InRun | R> =>
  Effect.gen(function* () {
    if (pool.trim() === "" || !Number.isInteger(options.limit) || options.limit < 1) {
      throw new Error("A workflow pool needs a name and a positive whole-number limit.");
    }
    const run = yield* RunContext;
    const name = `@pool:${pool}:${run.names.size}`;
    claim(run, name);
    yield* run.store.stepStarted(run.runId, name, "queue");
    const held = yield* run.store.placeAsked({ runId: run.runId, name, pool, size: options.limit });
    if (!held) {
      yield* run.store.runStatus(run.runId, "waiting", `queue ${pool}`);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(run.store.changes);
          while (true) {
            const current = yield* run.store.placeState(run.runId, name);
            if (current?.state === "held") break;
            yield* Stream.fromSubscription(subscription).pipe(
              Stream.filter((changed) => changed === run.runId),
              Stream.runHead,
            );
          }
        }),
      );
    }
    const exit = yield* Effect.exit(body);
    if (Exit.isFailure(exit) && Schema.is(StepFailed)(Cause.squash(exit.cause))) {
      yield* run.store.stepEnded(run.runId, name, "failed", text(Cause.squash(exit.cause)));
    } else {
      yield* run.store.placeLeft(run.runId, name);
    }
    if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
    yield* run.store.stepEnded(run.runId, name, "completed", null);
    return exit.value;
  });

export type AskKinds = Readonly<Record<string, string>>;

export interface WorkflowRegistryDefinition {
  readonly name: string;
  readonly version: number;
  readonly encodePayload: (input: unknown) => Effect.Effect<Schema.Json, Schema.SchemaError>;
  readonly encodeResult?: (value: unknown) => Effect.Effect<Schema.Json, Schema.SchemaError>;
  readonly triggers: ReadonlyArray<ScheduleTrigger | WebhookTrigger>;
  readonly asks: AskKinds;
  readonly resumeAfter: ReadonlyArray<Duration.Input>;
  readonly concurrency?: number;
  readonly runBody: (
    payload: Schema.Json,
    run: { readonly id: string },
  ) => Effect.Effect<unknown, Schema.SchemaError | StepFailed | WorkflowStop, InRun>;
}

export interface WorkflowDefinition<P = unknown, A = unknown> {
  readonly name: string;
  readonly version: number;
  readonly payload: Schema.Codec<P, unknown>;
  readonly returns?: Schema.Codec<A, unknown>;
  readonly triggers: ReadonlyArray<ScheduleTrigger | WebhookTrigger>;
  readonly asks: AskKinds;
  readonly resumeAfter: ReadonlyArray<Duration.Input>;
  readonly concurrency?: number;
  readonly body: (
    payload: P,
    run: { readonly id: string },
  ) => Effect.Effect<A, StepFailed | WorkflowStop, InRun>;
  readonly registry: WorkflowRegistryDefinition;
}

export const workflow = <P, PI, A = void, AI = void>(
  name: string,
  options: {
    readonly version: number;
    readonly payload: Schema.Codec<P, PI>;
    readonly returns?: Schema.Codec<A, AI>;
    readonly triggers?: ReadonlyArray<ScheduleTrigger | WebhookTrigger>;
    readonly asks?: AskKinds;
    readonly resumeAfter?: ReadonlyArray<Duration.Input>;
    readonly concurrency?: number;
  },
  body: WorkflowDefinition<P, A>["body"],
): WorkflowDefinition<P, A> => {
  if (name.trim() === "" || !Number.isInteger(options.version) || options.version < 1) {
    throw new Error("A workflow needs a name and positive whole-number version.");
  }
  if (
    options.concurrency !== undefined &&
    (!Number.isInteger(options.concurrency) || options.concurrency < 1)
  ) {
    throw new Error("Workflow concurrency must be a positive whole number.");
  }
  checkOptions(`workflow('${name}')`, options, [
    "version",
    "payload",
    "returns",
    "triggers",
    "asks",
    "resumeAfter",
    "concurrency",
  ]);
  for (const duration of options.resumeAfter ?? [])
    durationOf(`workflow '${name}' resume delay`, duration);
  const triggers = options.triggers ?? [];
  const asks = options.asks ?? {};
  const resumeAfter = options.resumeAfter ?? ["5 minutes", "20 minutes", "80 minutes"];
  const payloadSchema = Schema.toCodecJson(options.payload);
  const registry: WorkflowRegistryDefinition = {
    name,
    version: options.version,
    encodePayload: Schema.encodeUnknownEffect(payloadSchema),
    ...(options.returns === undefined
      ? {}
      : { encodeResult: Schema.encodeUnknownEffect(Schema.toCodecJson(options.returns)) }),
    triggers,
    asks,
    resumeAfter,
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    runBody: (input, run) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(payloadSchema)(input);
        return yield* body(payload, run);
      }),
  };
  return {
    name,
    version: options.version,
    payload: options.payload,
    ...(options.returns === undefined ? {} : { returns: options.returns }),
    triggers,
    asks,
    resumeAfter,
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    body,
    registry,
  };
};

export const engineTag = (definition: Pick<WorkflowDefinition, "name" | "version">) =>
  `${definition.name}@${definition.version}`;
