import * as Crypto from "effect/Crypto";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import {
  WorkflowAnswerInput,
  WorkflowRunSubject,
  type WorkflowCounts,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunStatus,
  type WorkflowRunsAbout,
  type WorkflowRunsSnapshot,
  type WorkflowRunsUpdate,
  type WorkflowSummary,
  workflowQuestionKey,
} from "@t3tools/contracts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { timingSafeEqualBase64Url } from "../auth/utils.ts";
import {
  currentFixedTimeSlot,
  isMissedFixedTimeRun,
  nextScheduledRunAt,
} from "../scheduledTasks/Schedule.ts";
import * as WorkflowAgents from "./WorkflowAgents.ts";
import * as Workflows from "./Workflows.ts";
import {
  StepFailed,
  WorkflowStop,
  engineTag,
  RunContext,
  type WorkflowDefinition,
  text,
} from "./workflow.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import { KeyValues, Runs, Signals } from "./stepServices.ts";
import type { WebhookRequest } from "./triggers.ts";
import { hookId as hookIdOf } from "./Workflows.ts";

const DEFAULT_SIGNAL_TTL = Duration.days(7);
const MAX_HOOK_RUNS_PER_MINUTE = 60;
const HOOK_WINDOW_MS = 60_000;

const isWorkflowStop = Schema.is(WorkflowStop);
const isStepFailed = Schema.is(StepFailed);

type WorkflowDefinitionSource = Pick<WorkflowDefinition, "registry">;
type RegisteredWorkflowDefinition = WorkflowDefinition["registry"];

class WorkflowResultError extends Schema.TaggedError<WorkflowResultError>()("WorkflowResultError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Workflow result does not fit its schema.";
  }
}
export class WorkflowEngineControl extends Context.Service<
  WorkflowEngineControl,
  {
    readonly replaceDefinitions: (
      next: ReadonlyArray<WorkflowDefinitionSource>,
      problem?: string | null,
    ) => Effect.Effect<void>;
  }
>()("t3/workflows/WorkflowEngine/WorkflowEngineControl") {}

const toRun = (
  row: WorkflowStore.RunRow,
  registered: ReadonlyArray<RegisteredWorkflowDefinition>,
): WorkflowRun => {
  const tags = Schema.decodeUnknownSync(Schema.Array(Schema.String))(
    WorkflowStore.jsonValue(row.tags_json),
  );
  return {
    runId: row.run_id,
    workflow: row.workflow,
    version: Number(row.version),
    title: row.title,
    status: row.status,
    detail: row.detail,
    result: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
    pauses: Number(row.pauses),
    retired:
      row.ended_at === null &&
      !registered.some((definition) => engineTag(definition) === row.engine_tag),
    resumesAt: null,
    parentRunId: row.parent_run_id,
    parentStep: row.parent_wait,
    ...(tags.length === 0 ? {} : { tags }),
    ...(row.subject_json === null ? {} : { subject: WorkflowStore.subjectOf(row.subject_json) }),
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
  };
};

const toStep = (row: WorkflowStore.StepRow) => ({
  name: row.name,
  kind: row.kind,
  status: row.status,
  attempts: Number(row.attempts),
  detail: row.detail,
  threadId: row.thread_id,
  environmentId: row.environment_id,
  result: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
  said: row.said,
  ...(row.ahead === null ? {} : { ahead: Number(row.ahead) }),
  startedAt: row.started_at,
  endedAt: row.ended_at,
});

const subjectAsReference = (run: WorkflowRun): WorkflowRunDetail["references"] =>
  run.subject === undefined
    ? []
    : [
        {
          ...run.subject,
          state: null,
          steps: [],
          origin: "trigger",
        },
      ];

const parseAnswer = (value: Schema.Json) => Schema.decodeUnknownSync(WorkflowAnswerInput)(value);

export const make = (registered: ReadonlyArray<WorkflowDefinitionSource>) =>
  Effect.gen(function* () {
    const store = yield* WorkflowStore.WorkflowStore;
    const agents = yield* WorkflowAgents.WorkflowAgents;
    const sql = yield* SqlClient.SqlClient;
    const scope = yield* Scope.Scope;
    const crypto = yield* Crypto.Crypto;
    const agentContext = yield* Effect.context<WorkflowAgents.WorkflowAgents>();
    const runFibers = new Map<string, Fiber.Fiber<void, never>>();
    const runLocks = yield* Semaphore.make(1);
    const cancelling = new Set<string>();
    let definitions = registered.map(({ registry }) => registry);
    let definitionsRevision = 0;
    let definitionsProblem: string | null = null;

    const definitionFor = (name: string, version?: number) => {
      const found = definitions
        .filter(
          (candidate) =>
            candidate.name === name && (version === undefined || candidate.version === version),
        )
        .toSorted((left, right) => right.version - left.version)[0];
      return found;
    };
    const definitionByTag = (tag: string) =>
      definitions.find((definition) => engineTag(definition) === tag);

    const runValue = (runId: string) =>
      Effect.gen(function* () {
        const row = yield* store.run(runId);
        return row === undefined ? undefined : toRun(row, definitions);
      });

    const contextServices = Effect.gen(function* () {
      const values = KeyValues.of({
        get: (key) =>
          sql<{
            readonly value_json: string;
          }>`SELECT value_json FROM workflow_store WHERE key = ${key}`.pipe(
            Effect.map((rows) =>
              rows[0] === undefined ? undefined : WorkflowStore.jsonValue(rows[0].value_json),
            ),
            Effect.orDie,
          ),
        set: (key, value) =>
          Effect.gen(function* () {
            const at = DateTime.formatIso(yield* DateTime.now);
            yield* sql`INSERT INTO workflow_store (key, value_json, updated_at) VALUES (${key}, ${WorkflowStore.jsonText(value)}, ${at}) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`.pipe(
              Effect.orDie,
            );
          }),
        delete: (key) =>
          sql`DELETE FROM workflow_store WHERE key = ${key}`.pipe(Effect.asVoid, Effect.orDie),
      });
      const runs = Runs.of({
        start: (definition, payload, key) =>
          start(definition.name, payload, { idempotencyKey: key, version: definition.version }),
        get: (runId) => Effect.map(runValue(runId), (run) => run?.subject),
      });
      const signals = Signals.of({
        signal: (address, value, options) =>
          Effect.map(signal(address, value, options), (outcome) =>
            outcome === "already_delivered" ? ("delivered" as const) : outcome,
          ),
      });
      return { values, runs, signals };
    });

    const launch = (runId: string) =>
      runLocks.withPermits(1)(
        Effect.gen(function* () {
          if (cancelling.has(runId) || runFibers.has(runId)) return;
          const row = yield* store.run(runId);
          if (row === undefined || row.ended_at !== null) return;
          const definition = definitionByTag(row.engine_tag);
          if (definition === undefined || row.input_json === null) return;
          const { values, runs, signals } = yield* contextServices;
          const context = RunContext.of({
            runId,
            workflow: definition.name,
            store,
            names: new Set(),
            randomUUID: crypto.randomUUIDv4.pipe(Effect.orDie),
          });
          const bodyContext = Context.add(
            Context.add(
              Context.add(Context.add(agentContext, RunContext, context), KeyValues, values),
              Runs,
              runs,
            ),
            Signals,
            signals,
          );
          const body = Effect.gen(function* () {
            const input = yield* WorkflowStore.jsonValueEffect(row.input_json!).pipe(Effect.orDie);
            const value = yield* definition.runBody(input, { id: runId });
            const result =
              definition.encodeResult === undefined
                ? yield* Schema.decodeUnknownEffect(Schema.Json)(
                    value === undefined ? null : value,
                  ).pipe(Effect.mapError((cause) => new WorkflowResultError({ cause })))
                : yield* definition
                    .encodeResult(value)
                    .pipe(Effect.mapError((cause) => new WorkflowResultError({ cause })));
            yield* store.runEnded(runId, "completed", null, result);
          }).pipe(
            Effect.provideContext(bodyContext),
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                if (Cause.hasInterruptsOnly(cause)) return yield* Effect.interrupt;
                const error = Cause.squash(cause);
                if (isWorkflowStop(error)) {
                  yield* store.runEnded(
                    runId,
                    error.skipped === true ? "skipped" : "stopped",
                    error.reason,
                    null,
                  );
                  return;
                }
                const reason = isStepFailed(error) ? error.message : text(error);
                yield* store.runPaused(runId, reason);
              }),
            ),
            Effect.ensuring(Effect.sync(() => runFibers.delete(runId))),
          );
          yield* store.runStatus(runId, "running", null);
          const fiber = yield* Effect.forkIn(body, scope);
          runFibers.set(runId, fiber);
        }),
      );

    const start: Workflows.Workflows["Service"]["start"] = (name, input, options) =>
      Effect.gen(function* () {
        const definition = definitionFor(name, options.version);
        if (definition === undefined)
          return yield* new Workflows.WorkflowNotRegisteredError({
            workflow: name,
            ...(options.version === undefined ? {} : { version: options.version }),
          });
        const encoded = yield* definition.encodePayload(input).pipe(
          Effect.mapError(
            (error) =>
              new Workflows.WorkflowInputError({
                problem: `Payload does not fit workflow ${name}: ${text(error)}`,
              }),
          ),
        );
        const existing = yield* store.runByKey(name, options.idempotencyKey);
        if (existing !== undefined) return { runId: existing.run_id };
        const runId = yield* crypto.randomUUIDv4.pipe(Effect.orDie);
        const inputJson = encoded;
        yield* store.runStarted({
          runId,
          workflow: name,
          version: definition.version,
          engineTag: engineTag(definition),
          idempotencyKey: options.idempotencyKey,
          input: inputJson,
          ...(options.parent === undefined ? {} : { parent: options.parent }),
        });
        const winner = yield* store.runByKey(name, options.idempotencyKey);
        if (winner === undefined)
          return yield* new Workflows.WorkflowInputError({
            problem: "The run could not be stored.",
          });
        if (winner.run_id !== runId) return { runId: winner.run_id };
        if (options.subject !== undefined) yield* store.runSubject(runId, options.subject);
        yield* launch(runId);
        return { runId };
      });

    const recordSignal = (signalId: string, expiresAt: string) =>
      sql`INSERT INTO workflow_signals (signal_id, kept_until) VALUES (${signalId}, ${expiresAt}) ON CONFLICT (signal_id) DO NOTHING RETURNING signal_id`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      );

    const signal = (
      address: WorkflowStore.SignalAddress,
      value: Schema.Json,
      options: {
        readonly id: string;
        readonly ttl?: Duration.Input;
        readonly answeredBy?: string;
        readonly answeredBySession?: string;
      },
    ) =>
      Effect.gen(function* () {
        if (yield* store.signalSeen(options.id)) return "already_delivered" as const;
        const now = yield* DateTime.now;
        const at = DateTime.formatIso(now);
        const ttl = Duration.fromInputUnsafe(
          options.ttl === undefined ? DEFAULT_SIGNAL_TTL : options.ttl,
        );
        // Expiries compare as ISO text; an infinite ttl keeps the signal until the end of year 9999.
        const expiresAt = Duration.isFinite(ttl)
          ? DateTime.formatIso(DateTime.addDuration(now, ttl))
          : Duration.isNegative(ttl)
            ? at
            : "9999-12-31T23:59:59.999Z";
        const sender = {
          ...(options.answeredBy === undefined ? {} : { answeredBy: options.answeredBy }),
          ...(options.answeredBySession === undefined
            ? {}
            : { answeredBySession: options.answeredBySession }),
          answeredAt: at,
        };
        const recorded = yield* recordSignal(options.id, expiresAt);
        if (!recorded) return "already_delivered" as const;
        const waits = yield* store.waits;
        const target =
          "runId" in address
            ? waits.find(
                (wait) =>
                  wait.run_id === address.runId &&
                  wait.name === address.wait &&
                  wait.woke_json === null,
              )
            : waits.find(
                (wait) =>
                  wait.workflow === address.workflow &&
                  wait.key === address.channel &&
                  wait.woke_json === null,
              );
        if (target !== undefined) {
          const woke = { expired: false, value };
          const accepted = yield* store.waitSignalled(target.run_id, target.name, woke);
          if (accepted) return "delivered" as const;
        }
        yield* store.mailPut({ signalId: options.id, address, value, sender, expiresAt });
        return "buffered" as const;
      });

    const answer: Workflows.Workflows["Service"]["answer"] = (runId, name, value, answeredBy) =>
      Effect.gen(function* () {
        const wait = yield* store.wait(runId, name);
        if (wait === undefined || wait.request_json === null || wait.woke_json !== null) {
          return yield* new Workflows.WorkflowInputError({
            problem: "That workflow question is no longer open.",
          });
        }
        const request = WorkflowStore.jsonValue(wait.request_json);
        const record = Schema.is(Schema.Record(Schema.String, Schema.Json))(request)
          ? request
          : undefined;
        const data = parseAnswer(value);
        const choices =
          record !== undefined && Schema.is(Schema.Array(Schema.Json))(record.choices)
            ? record.choices
            : [];
        const choiceExists = choices.some(
          (choice) =>
            Schema.is(Schema.Record(Schema.String, Schema.Json))(choice) &&
            choice.value === data.choice,
        );
        if (!choiceExists)
          return yield* new Workflows.WorkflowInputError({
            problem: "The answer is not one of the question's choices.",
          });
        const requiredReason = record !== undefined && record.requiredReason === true;
        if (requiredReason && (data.reason === undefined || data.reason.trim() === "")) {
          return yield* new Workflows.WorkflowInputError({
            problem: "This question requires a reason.",
          });
        }
        const at = DateTime.formatIso(yield* DateTime.now);
        const answerValue: Schema.Json = {
          choice: data.choice,
          ...(data.reason === undefined ? {} : { reason: data.reason }),
          ...(answeredBy === undefined ? {} : { answeredBy: answeredBy.label }),
          ...(answeredBy?.sessionId === undefined
            ? {}
            : { answeredBySession: answeredBy.sessionId }),
          answeredAt: at,
        };
        const accepted = yield* store.waitSignalled(runId, name, {
          expired: false,
          value: answerValue,
        });
        if (!accepted)
          return yield* new Workflows.WorkflowInputError({
            problem: "That workflow question is no longer open.",
          });
      });

    const resume: Workflows.Workflows["Service"]["resume"] = (runId) =>
      Effect.gen(function* () {
        const row = yield* store.run(runId);
        if (row === undefined) return yield* new Workflows.WorkflowRunNotFoundError({ runId });
        if (row.ended_at !== null)
          return yield* new Workflows.WorkflowInputError({
            problem: "An ended workflow run cannot be resumed.",
          });
        const changed = yield* store.runUnpaused(runId);
        if (!changed && row.status !== "paused")
          return yield* new Workflows.WorkflowInputError({
            problem: "The workflow run is not paused.",
          });
        yield* launch(runId);
      });

    const cancel: Workflows.Workflows["Service"]["cancel"] = (
      runId,
      reason = "Cancelled by user",
    ) =>
      Effect.uninterruptibleMask((restore) => {
        cancelling.add(runId);
        return restore(
          Effect.gen(function* () {
            const row = yield* store.run(runId);
            if (row === undefined) return yield* new Workflows.WorkflowRunNotFoundError({ runId });
            if (row.ended_at !== null) return;
            yield* runLocks.withPermits(1)(
              Effect.gen(function* () {
                const fiber = runFibers.get(runId);
                if (fiber !== undefined) yield* Fiber.interrupt(fiber);
                yield* store.runEnded(runId, "cancelled", reason, null);
              }),
            );
            const steps = yield* store.steps(runId);
            yield* Effect.forEach(
              steps.flatMap((step) =>
                step.thread_id === null ? [] : [{ threadId: step.thread_id, turnId: step.turn_id }],
              ),
              (thread) =>
                agents
                  .interrupt({
                    threadId: thread.threadId,
                    ...(thread.turnId === null ? {} : { turnId: thread.turnId }),
                  })
                  .pipe(Effect.ignore),
              { discard: true },
            );
          }),
        ).pipe(Effect.ensuring(Effect.sync(() => cancelling.delete(runId))));
      });

    const withdraw: Workflows.Workflows["Service"]["withdraw"] = (runId, name, options) =>
      Effect.gen(function* () {
        const wait = yield* store.wait(runId, name);
        if (wait === undefined || wait.request_json === null || wait.woke_json !== null)
          return "not_open" as const;
        const accepted = yield* store.waitSignalled(runId, name, {
          expired: true,
          value: null,
          withdrawn: { by: options.by, reason: options.reason ?? null },
        });
        return accepted ? ("withdrawn" as const) : ("not_open" as const);
      });

    const get: Workflows.Workflows["Service"]["get"] = (runId) =>
      Effect.gen(function* () {
        const row = yield* store.run(runId);
        if (row === undefined) return yield* new Workflows.WorkflowRunNotFoundError({ runId });
        const run = toRun(row, definitions);
        const steps = yield* store.steps(runId);
        const children = yield* store.children(runId, "preview");
        return {
          run,
          steps: steps.map(toStep),
          references: subjectAsReference(run),
          ...(children.length === 0
            ? {}
            : { children: children.map((child) => toRun(child, definitions)) }),
        };
      });

    const list: Workflows.Workflows["Service"]["list"] = (filter) =>
      Effect.gen(function* () {
        if (filter?.before !== undefined && (yield* store.run(filter.before)) === undefined) {
          return yield* new Workflows.WorkflowInputError({
            problem: `No run ${filter.before} to list after.`,
          });
        }
        const rows = yield* store.runs(filter);
        return rows.map((row) => toRun(row, definitions));
      });

    const questions = store.questions;
    const unfinished = Effect.map(store.unfinished, (rows) =>
      rows.map((row) => ({ workflow: row.workflow, version: Number(row.version) })),
    );

    const summaries = (): ReadonlyArray<WorkflowSummary> => {
      const latest = new Map<string, RegisteredWorkflowDefinition>();
      for (const definition of definitions) {
        const previous = latest.get(definition.name);
        if (previous === undefined || definition.version > previous.version)
          latest.set(definition.name, definition);
      }
      return [...latest.values()].map((definition) => ({
        name: definition.name,
        version: definition.version,
        triggers: definition.triggers.map((trigger) =>
          trigger.kind === "schedule" ? trigger.id : `webhook ${trigger.name}`,
        ),
        ...(Object.keys(definition.asks).length === 0
          ? {}
          : { asks: Object.entries(definition.asks).map(([kind, label]) => ({ kind, label })) }),
      }));
    };

    const snapshot = Effect.gen(function* () {
      const runs = yield* store.runs({ limit: 500, result: "preview" });
      const pending = yield* store.questions;
      const state =
        definitionsRevision === 0 && definitionsProblem === null
          ? undefined
          : { revision: definitionsRevision, problem: definitionsProblem };
      return {
        workflows: summaries(),
        runs: runs.map((row) => toRun(row, definitions)),
        questions: pending,
        ...(state === undefined ? {} : { definition: state }),
      } satisfies WorkflowRunsSnapshot;
    });

    const watch = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(store.changes);
        const initial = yield* snapshot;
        const changed = Stream.fromSubscription(subscription).pipe(
          Stream.mapEffect(() => snapshot),
        );
        return Stream.concat(Stream.make(initial), changed);
      }),
    );
    const counts: Stream.Stream<WorkflowCounts> = Stream.concat(
      Stream.fromEffect(store.counts),
      Stream.fromPubSub(store.changes).pipe(Stream.mapEffect(() => store.counts)),
    );

    const about: Workflows.Workflows["Service"]["about"] = ({ subject, pullRequest }) =>
      Effect.gen(function* () {
        const service = yield* Effect.serviceOption(PullRequestService.PullRequestService);
        const querySubject =
          pullRequest === undefined || Option.isNone(service)
            ? subject
            : yield* service.value.summary(pullRequest).pipe(
                Effect.map((summary) => summary.url),
                Effect.catch(() => Effect.succeed(subject)),
              );
        const rows = yield* store.runs({ subject: querySubject, limit: 500 });
        const runs = rows.map((row) => toRun(row, definitions));
        const runIds = new Set(runs.map((run) => run.runId));
        const allQuestions = yield* store.questions;
        return {
          runs,
          questions: allQuestions.filter((question) => runIds.has(question.runId)),
        } satisfies WorkflowRunsAbout;
      });

    const waitFor: Workflows.Workflows["Service"]["waitFor"] = (runId, done) =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(store.changes);
          while (true) {
            const run = yield* runValue(runId);
            if (run === undefined)
              return yield* Effect.die(new Workflows.WorkflowRunNotFoundError({ runId }));
            if (done(run)) return run;
            yield* Stream.fromSubscription(subscription).pipe(
              Stream.filter((changed) => changed === runId),
              Stream.runHead,
            );
          }
        }),
      );

    const hookRows = Effect.fn("WorkflowEngine.hookRows")(function* () {
      const output: Array<{
        readonly workflow: string;
        readonly name: string;
        readonly id: string;
      }> = [];
      for (const definition of definitions)
        for (const trigger of definition.triggers) {
          if (trigger.kind === "webhook")
            output.push({
              workflow: definition.name,
              name: trigger.name,
              id: hookIdOf(definition.name, trigger.name),
            });
        }
      return output;
    });

    const hookToken = (id: string) =>
      Effect.gen(function* () {
        const rows = yield* sql<{
          readonly token: string;
        }>`SELECT token FROM workflow_hooks WHERE hook_id = ${id}`.pipe(Effect.orDie);
        if (rows[0] !== undefined) return rows[0].token;
        const token = (yield* crypto.randomUUIDv4.pipe(Effect.orDie)).replaceAll("-", "");
        yield* sql`INSERT INTO workflow_hooks (hook_id, token) VALUES (${id}, ${token}) ON CONFLICT (hook_id) DO NOTHING`.pipe(
          Effect.orDie,
        );
        const saved = yield* sql<{
          readonly token: string;
        }>`SELECT token FROM workflow_hooks WHERE hook_id = ${id}`.pipe(Effect.orDie);
        return saved[0]?.token ?? token;
      });

    const hooks = Effect.gen(function* () {
      const rows = yield* hookRows();
      return yield* Effect.forEach(rows, (hook) =>
        Effect.map(hookToken(hook.id), (token) => ({
          workflow: hook.workflow,
          name: hook.name,
          path: `/api/workflows/${encodeURIComponent(hook.id)}/${token}`,
        })),
      );
    });

    const deliver: Workflows.Workflows["Service"]["deliver"] = (input) =>
      Effect.gen(function* () {
        const hooks = yield* hookRows();
        const hook = hooks.find((candidate) => candidate.id === input.hookId);
        if (hook === undefined) return Option.none();
        const definition = definitionFor(hook.workflow);
        const trigger = definition?.triggers.find(
          (candidate) =>
            candidate.kind === "webhook" && hookIdOf(hook.workflow, candidate.name) === hook.id,
        );
        if (definition === undefined || trigger === undefined || trigger.kind !== "webhook")
          return Option.none();
        const secret = yield* hookToken(hook.id);
        if (!timingSafeEqualBase64Url(secret, input.token)) return Option.none();
        const key =
          input.deliveryId ??
          trigger.key?.(input.request) ??
          (yield* crypto.randomUUIDv4.pipe(Effect.orDie));
        const started = yield* start(definition.name, input.request, {
          idempotencyKey: `hook:${hook.id}:${key}`,
          version: definition.version,
        });
        return Option.some(started);
      });

    const storeSet: Workflows.Workflows["Service"]["storeSet"] = (key, value) =>
      contextServices.pipe(Effect.flatMap(({ values }) => values.set(key, value)));
    const storeDelete: Workflows.Workflows["Service"]["storeDelete"] = (key) =>
      contextServices.pipe(Effect.flatMap(({ values }) => values.delete(key)));
    const stored: Workflows.Workflows["Service"]["stored"] = (prefix) =>
      sql<{
        readonly key: string;
        readonly value_json: string;
      }>`SELECT key, value_json FROM workflow_store WHERE key >= ${prefix} AND key < ${`${prefix}\uffff`} ORDER BY key`.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({ key: row.key, value: WorkflowStore.jsonValue(row.value_json) })),
        ),
        Effect.orDie,
      );

    const fireSchedules = Effect.fn("WorkflowEngine.fireSchedules")(function* () {
      const latest = new Map<string, RegisteredWorkflowDefinition>();
      for (const definition of definitions) {
        const existing = latest.get(definition.name);
        if (existing === undefined || definition.version > existing.version)
          latest.set(definition.name, definition);
      }
      const now = yield* DateTime.now;
      for (const definition of latest.values())
        for (const trigger of definition.triggers) {
          if (trigger.kind !== "schedule") continue;
          const id = `${definition.name}/${trigger.id}`;
          const rows = yield* sql<{
            readonly next_at: string;
          }>`SELECT next_at FROM workflow_triggers WHERE trigger_id = ${id}`.pipe(Effect.orDie);
          let nextAt = rows[0]?.next_at;
          if (nextAt === undefined) {
            const next =
              trigger.schedule.type === "interval"
                ? DateTime.addDuration(now, Duration.millis(trigger.schedule.everyMs))
                : nextScheduledRunAt(trigger.schedule, now);
            if (next === null) continue;
            nextAt = DateTime.formatIso(next);
            yield* sql`INSERT INTO workflow_triggers (trigger_id, next_at) VALUES (${id}, ${nextAt}) ON CONFLICT (trigger_id) DO NOTHING`.pipe(
              Effect.orDie,
            );
            continue;
          }
          const due = DateTime.makeUnsafe(nextAt);
          if (DateTime.isLessThan(now, due)) continue;
          const missed = isMissedFixedTimeRun(trigger.schedule, due, now);
          // A missed daily time does not skip a later one the server is back in time for.
          const slot = missed ? currentFixedTimeSlot(trigger.schedule, now) : due;
          if (slot !== null) {
            const scheduledAt = missed ? DateTime.formatIso(slot) : nextAt;
            const key = `trigger:${id}:${scheduledAt}`;
            const started = yield* start(
              definition.name,
              { scheduledAt },
              { idempotencyKey: key, version: definition.version },
            ).pipe(Effect.result);
            if (started._tag === "Failure") continue;
          }
          const next =
            trigger.schedule.type === "interval"
              ? DateTime.addDuration(now, Duration.millis(trigger.schedule.everyMs))
              : nextScheduledRunAt(trigger.schedule, now);
          if (next !== null)
            yield* sql`UPDATE workflow_triggers SET next_at = ${DateTime.formatIso(next)} WHERE trigger_id = ${id}`.pipe(
              Effect.orDie,
            );
        }
    });

    const sweep = Effect.gen(function* () {
      const now = yield* DateTime.now;
      const at = DateTime.formatIso(now);
      const waits = yield* store.waits;
      for (const wait of waits) {
        if (wait.deadline !== null && wait.woke_json === null && wait.deadline <= at) {
          yield* store.waitSignalled(wait.run_id, wait.name, { expired: true, value: null });
        }
      }
      const rows = yield* store.unfinished;
      for (const row of rows) {
        if (row.status === "running" || row.status === "waiting") {
          yield* launch(row.run_id);
        } else if (row.status === "paused" && Number(row.held) === 0) {
          const definition = definitionByTag(row.engine_tag);
          const delay = definition?.resumeAfter[Number(row.pauses) - 1];
          if (delay === undefined) continue;
          const due = DateTime.addDuration(
            DateTime.makeUnsafe(row.updated_at),
            Duration.fromInputUnsafe(delay),
          );
          if (!DateTime.isLessThan(now, due) && (yield* store.runUnpaused(row.run_id)))
            yield* launch(row.run_id);
        }
      }
      yield* sql`DELETE FROM workflow_mail WHERE expires_at <= ${at}`.pipe(Effect.orDie);
      yield* sql`DELETE FROM workflow_signals WHERE kept_until <= ${at} AND signal_id NOT IN (SELECT signal_id FROM workflow_mail)`.pipe(
        Effect.orDie,
      );
      yield* fireSchedules();
    });

    const replaceDefinitions = (
      next: ReadonlyArray<WorkflowDefinitionSource>,
      problem: string | null = null,
    ) =>
      Effect.sync(() => {
        definitions = next.map(({ registry }) => registry);
        definitionsRevision++;
        definitionsProblem = problem;
      });

    const service = Workflows.Workflows.of({
      start,
      signal: (address, value, options) => signal(address, value, options),
      answer,
      resume,
      cancel,
      withdraw,
      get,
      list,
      about,
      waitFor,
      questions,
      unfinished,
      hooks,
      deliver,
      stored,
      storeSet,
      storeDelete,
      watch,
      counts,
      sweep,
    });
    return { service, control: WorkflowEngineControl.of({ replaceDefinitions }) };
  });

export const layer = (definitions: ReadonlyArray<WorkflowDefinitionSource>) =>
  Layer.effectContext(
    Effect.map(make(definitions), ({ service, control }) =>
      Context.make(Workflows.Workflows, service).pipe(Context.add(WorkflowEngineControl, control)),
    ),
  );
