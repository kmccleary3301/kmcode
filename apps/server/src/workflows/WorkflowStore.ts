import {
  WorkflowReferenceKind,
  WorkflowRunSubject,
  type WorkflowCounts,
  type WorkflowQuestion,
  type WorkflowRunStatus,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type SignalAddress =
  | { readonly runId: string; readonly wait: string }
  | { readonly workflow: string; readonly channel: string };

export interface SignalSender {
  readonly answeredBy?: string;
  readonly answeredBySession?: string;
  readonly answeredAt: string;
}

export interface RunParent {
  readonly runId: string;
  readonly wait: string;
}

export interface RunRow {
  readonly run_id: string;
  readonly workflow: string;
  readonly version: number | bigint;
  readonly engine_tag: string;
  readonly idempotency_key: string;
  readonly title: string;
  readonly status: WorkflowRunStatus;
  readonly detail: string | null;
  readonly result_json: string | null;
  readonly pauses: number | bigint;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
  readonly input_json: string | null;
  readonly parent_run_id: string | null;
  readonly parent_wait: string | null;
  readonly held: number | bigint;
  readonly tags_json: string;
  readonly subject_kind: string | null;
  readonly subject_key: string | null;
  readonly subject_url: string | null;
  readonly subject_json: string | null;
}

export interface StepRow {
  readonly name: string;
  readonly kind: WorkflowStep["kind"];
  readonly status: WorkflowStep["status"];
  readonly attempts: number | bigint;
  readonly detail: string | null;
  readonly thread_id: string | null;
  readonly environment_id: string | null;
  readonly turn_id: string | null;
  readonly result_json: string | null;
  readonly said: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly ahead: number | bigint | null;
}

export interface WaitRow {
  readonly run_id: string;
  readonly name: string;
  readonly workflow: string;
  readonly token: string;
  readonly key: string | null;
  readonly schema_json: string;
  readonly request_json: string | null;
  readonly deadline: string | null;
  readonly opened_at: string;
  readonly woke_json: string | null;
}

export interface RunSubjectInput {
  readonly kind: string;
  readonly key: string;
  readonly address: Schema.Json;
  readonly title: string;
  readonly url?: string | null;
}

export interface PlaceRow {
  readonly seq: number | bigint;
  readonly pool: string;
  readonly run_id: string;
  readonly name: string;
  readonly state: "queued" | "held" | "away" | "returning";
  readonly size: number | bigint;
}

const signalSenderSchema = Schema.Struct({
  answeredBy: Schema.optional(Schema.String),
  answeredBySession: Schema.optional(Schema.String),
  answeredAt: Schema.String,
});

const jsonString = Schema.fromJsonString(Schema.Json);
const senderJson = Schema.fromJsonString(signalSenderSchema);
const encodeSender = Schema.encodeSync(senderJson);
export const jsonText = Schema.encodeSync(jsonString);
export const jsonValue = Schema.decodeUnknownSync(jsonString);
export const jsonValueEffect = Schema.decodeUnknownEffect(jsonString);
export const subjectOf = Schema.decodeUnknownSync(Schema.fromJsonString(WorkflowRunSubject));

const textGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// A list shows a run's result as one line, so a larger one is sent as that line alone.
const LISTED_RESULT_BYTES = 2_000;
const LISTED_LINE_KEPT = 300;
const splitsSurrogatePair = (text: string, index: number): boolean => {
  if (index <= 0 || index >= text.length) return false;
  const previous = text.charCodeAt(index - 1);
  const next = text.charCodeAt(index);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
};
const cutGraphemes = (text: string, maxLength: number): string => {
  if (maxLength <= 0) return "";
  if (text.length <= maxLength) return text;
  let end = 0;
  for (const { index, segment } of textGraphemes.segment(text)) {
    if (index + segment.length > maxLength) break;
    end = index + segment.length;
  }
  if (end === 0) {
    end = splitsSurrogatePair(text, maxLength) ? maxLength - 1 : maxLength;
  }
  return text.slice(0, end);
};

export const detailCut = (text: string): string => cutGraphemes(text, 2_000);

const listedLine = (text: string, kept = LISTED_LINE_KEPT) => {
  const [firstLine = ""] = text.trim().split(/\r\n|\r|\n/, 1);
  const line = firstLine.trim();
  if (line.length <= kept) return line;
  // One short of `kept`, so the ellipsis keeps it within.
  const end = splitsSurrogatePair(line, kept - 1) ? kept - 2 : kept - 1;
  return `${line.slice(0, end)}…`;
};
const shortenResult = (result: Schema.Json): Schema.Json => {
  if (typeof result === "string") return listedLine(result);
  if (Array.isArray(result)) return listedLine(jsonText(result));
  if (result === null || typeof result !== "object") return result;
  const first = Object.entries(result)[0];
  if (first === undefined) return result;
  const [label, value] = first;
  const text = typeof value === "string" ? value : jsonText(value);
  // A list reads it as `label: value`; a label too long for that line is sent as the line alone.
  const room = LISTED_LINE_KEPT - label.length - 2;
  return /[\r\n]/.test(label) || room <= 0
    ? listedLine(`${label}: ${text}`)
    : { [label]: listedLine(text, room) };
};
const resultPreviewJson = (json: string | null) =>
  json === null || Buffer.byteLength(json) <= LISTED_RESULT_BYTES
    ? null
    : jsonText(shortenResult(jsonValue(json)));
const now = Effect.map(DateTime.now, DateTime.formatIso);
const addressText = (address: SignalAddress) =>
  jsonText(
    "runId" in address
      ? ["run", address.runId, address.wait]
      : ["channel", address.workflow, address.channel],
  );

export class WorkflowStore extends Context.Service<
  WorkflowStore,
  {
    readonly changes: PubSub.PubSub<string>;
    readonly runStarted: (input: {
      readonly runId: string;
      readonly workflow: string;
      readonly version: number;
      readonly engineTag: string;
      readonly idempotencyKey: string;
      readonly input: Schema.Json;
      readonly parent?: RunParent;
    }) => Effect.Effect<void>;
    readonly run: (runId: string) => Effect.Effect<RunRow | undefined>;
    readonly runByKey: (workflow: string, key: string) => Effect.Effect<RunRow | undefined>;
    readonly runs: (filter?: {
      readonly workflow?: string;
      readonly status?: WorkflowRunStatus;
      readonly tag?: string;
      readonly subject?: string;
      readonly before?: string;
      readonly limit?: number;
      readonly result?: "preview";
    }) => Effect.Effect<ReadonlyArray<RunRow>>;
    readonly children: (
      parentRunId: string,
      result?: "preview",
    ) => Effect.Effect<ReadonlyArray<RunRow>>;
    readonly unfinished: Effect.Effect<ReadonlyArray<RunRow>>;
    readonly step: (runId: string, name: string) => Effect.Effect<StepRow | undefined>;
    readonly steps: (runId: string) => Effect.Effect<ReadonlyArray<StepRow>>;
    readonly stepStarted: (
      runId: string,
      name: string,
      kind: WorkflowStep["kind"],
    ) => Effect.Effect<number>;
    readonly stepEnded: (
      runId: string,
      name: string,
      status: WorkflowStep["status"],
      detail: string | null,
      result?: Schema.Json,
    ) => Effect.Effect<void>;
    readonly stepThread: (
      runId: string,
      name: string,
      threadId: string,
      environmentId?: string | null,
      turnId?: string | null,
    ) => Effect.Effect<void>;
    readonly waitOpened: (input: {
      readonly runId: string;
      readonly name: string;
      readonly workflow: string;
      readonly channel?: string;
      readonly token: string;
      readonly schemaJson: string;
      readonly requestJson?: string;
      readonly deadline?: string;
    }) => Effect.Effect<void>;
    readonly wait: (runId: string, name: string) => Effect.Effect<WaitRow | undefined>;
    readonly waits: Effect.Effect<ReadonlyArray<WaitRow>>;
    readonly waitSignalled: (
      runId: string,
      name: string,
      woke: Schema.Json,
    ) => Effect.Effect<boolean>;
    readonly waitClosed: (runId: string, name: string) => Effect.Effect<void>;
    readonly runStatus: (
      runId: string,
      status: "running" | "waiting",
      detail: string | null,
    ) => Effect.Effect<void>;
    readonly runPaused: (runId: string, detail: string, held?: boolean) => Effect.Effect<void>;
    readonly runUnpaused: (runId: string) => Effect.Effect<boolean>;
    readonly runEnded: (
      runId: string,
      status: "completed" | "stopped" | "skipped" | "cancelled",
      detail: string | null,
      result: Schema.Json,
    ) => Effect.Effect<void>;
    readonly runTitle: (runId: string, title: string) => Effect.Effect<void>;
    readonly runTags: (runId: string, tags: ReadonlyArray<string>) => Effect.Effect<void>;
    readonly runSubject: (runId: string, subject: RunSubjectInput) => Effect.Effect<void>;
    readonly questions: Effect.Effect<ReadonlyArray<WorkflowQuestion>>;
    readonly counts: Effect.Effect<WorkflowCounts>;
    readonly mailPut: (input: {
      readonly signalId: string;
      readonly address: SignalAddress;
      readonly value: Schema.Json;
      readonly sender?: SignalSender;
      readonly expiresAt: string;
    }) => Effect.Effect<void>;
    readonly mailNext: (address: SignalAddress | ReadonlyArray<SignalAddress>) => Effect.Effect<
      | {
          readonly signalId: string;
          readonly value: Schema.Json;
          readonly sender?: SignalSender;
        }
      | undefined
    >;
    readonly mailDelete: (signalId: string) => Effect.Effect<void>;
    readonly signalSeen: (signalId: string) => Effect.Effect<boolean>;
    readonly placeAsked: (input: {
      readonly runId: string;
      readonly name: string;
      readonly pool: string;
      readonly size: number;
    }) => Effect.Effect<boolean>;
    readonly placeLeft: (runId: string, name: string) => Effect.Effect<void>;
    readonly placeState: (runId: string, name: string) => Effect.Effect<PlaceRow | undefined>;
  }
>()("t3/workflows/WorkflowStore") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<string>();
  const publish = (runId: string) => PubSub.publish(changes, runId).pipe(Effect.asVoid);
  const write = <A, E>(runId: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.orDie, Effect.andThen(publish(runId)), Effect.asVoid);
  const runColumns = sql`run_id, workflow, version, engine_tag, idempotency_key, title, status, detail, pauses, started_at, updated_at, ended_at, input_json, parent_run_id, parent_wait, held, tags_json, subject_kind, subject_key, subject_url, subject_json`;
  const summaryColumns = sql`${runColumns}, result_json`;
  const previewColumns = sql`${runColumns}, COALESCE(
    (SELECT preview_json FROM workflow_run_result_previews WHERE run_id = workflow_runs.run_id),
    result_json
  ) AS result_json`;
  // Fill in previews for older results as they are listed, so upgrading never scans the history.
  const cacheResultPreviews = Effect.fn("WorkflowStore.cacheResultPreviews")(function* (
    rows: ReadonlyArray<RunRow>,
  ) {
    const missing: Array<[runId: string, preview: string]> = [];
    const listed = rows.map((row) => {
      const preview = resultPreviewJson(row.result_json);
      if (preview === null) return row;
      missing.push([row.run_id, preview]);
      return { ...row, result_json: preview };
    });
    if (missing.length > 0) {
      yield* sql`
        INSERT INTO workflow_run_result_previews (run_id, preview_json)
        SELECT run.run_id, entry.value ->> 1
        FROM json_each(${jsonText(missing)}) AS entry
        JOIN workflow_runs AS run ON run.run_id = entry.value ->> 0
        WHERE run.ended_at IS NOT NULL
        ON CONFLICT (run_id) DO NOTHING
      `.pipe(Effect.orDie);
    }
    return listed;
  });
  const run = (runId: string) =>
    sql<RunRow>`SELECT * FROM workflow_runs WHERE run_id = ${runId}`.pipe(
      Effect.map((rows) => rows[0]),
      Effect.orDie,
    );
  const rowByWait = (runId: string, name: string) =>
    sql<WaitRow>`SELECT * FROM workflow_waits WHERE run_id = ${runId} AND name = ${name}`.pipe(
      Effect.map((rows) => rows[0]),
      Effect.orDie,
    );
  const waitRows = sql<WaitRow>`SELECT * FROM workflow_waits ORDER BY opened_at`.pipe(Effect.orDie);

  const allocate = (pool: string) =>
    Effect.gen(function* () {
      const places = yield* sql<PlaceRow>`
        SELECT * FROM workflow_pool_places WHERE pool = ${pool} AND state != 'away' ORDER BY seq
      `;
      let held = 0;
      let limit = Number.POSITIVE_INFINITY;
      let closed = false;
      for (const place of places) {
        const size = Number(place.size);
        limit = Math.min(limit, size);
        if (place.state === "held") held++;
        else if (place.state === "queued" || place.state === "returning") {
          if (!closed && held < limit) {
            yield* sql`UPDATE workflow_pool_places SET state = 'held' WHERE seq = ${place.seq}`;
            held++;
          } else {
            closed = true;
          }
        }
      }
    });

  return WorkflowStore.of({
    changes,
    run,
    runByKey: (workflow, key) =>
      sql<RunRow>`SELECT * FROM workflow_runs WHERE workflow = ${workflow} AND idempotency_key = ${key}`.pipe(
        Effect.map((rows) => rows[0]),
        Effect.orDie,
      ),
    runs: (filter) =>
      Effect.gen(function* () {
        const columns = filter?.result === "preview" ? previewColumns : summaryColumns;
        const skipFilter =
          filter?.status === "skipped"
            ? sql``
            : sql`AND NOT (status = 'skipped' AND parent_run_id IS NULL)`;
        const beforeFilter =
          filter?.before === undefined
            ? sql``
            : sql`AND (workflow_runs.started_at, workflow_runs.rowid) < (
                SELECT b.started_at, b.rowid FROM workflow_runs b WHERE b.run_id = ${filter.before}
              )`;
        const where = sql`
          WHERE (${filter?.workflow ?? null} IS NULL OR workflow = ${filter?.workflow ?? null})
            AND (${filter?.status ?? null} IS NULL OR status = ${filter?.status ?? null})
            AND (${filter?.tag ?? null} IS NULL OR EXISTS (
              SELECT 1 FROM json_each(workflow_runs.tags_json) WHERE value = ${filter?.tag ?? null}
            ))
            AND (
              ${filter?.subject ?? null} IS NULL
              OR subject_key = ${filter?.subject ?? null}
              OR subject_url = ${filter?.subject ?? null}
              OR run_id IN (
                SELECT run_id FROM workflow_run_references
                WHERE ${sql.in("kind", [WorkflowReferenceKind.issue, WorkflowReferenceKind.pullRequest])}
                  AND (key = ${filter?.subject ?? null} OR url = ${filter?.subject ?? null})
              )
            )
            ${skipFilter}
            ${beforeFilter}
        `;
        const rows = yield* sql<RunRow>`
          SELECT ${columns} FROM workflow_runs ${where}
          ORDER BY started_at DESC, rowid DESC LIMIT ${filter?.limit ?? 500}
        `.pipe(Effect.orDie);
        return filter?.result === "preview" ? yield* cacheResultPreviews(rows) : rows;
      }),
    children: (parentRunId, result) =>
      Effect.gen(function* () {
        const columns = result === "preview" ? previewColumns : summaryColumns;
        const rows = yield* sql<RunRow>`
          SELECT ${columns} FROM workflow_runs
          WHERE parent_run_id = ${parentRunId}
          ORDER BY started_at DESC, rowid DESC
        `.pipe(Effect.orDie);
        return result === "preview" ? yield* cacheResultPreviews(rows) : rows;
      }),
    unfinished:
      sql<RunRow>`SELECT * FROM workflow_runs WHERE ended_at IS NULL ORDER BY started_at`.pipe(
        Effect.orDie,
      ),
    step: (runId, name) =>
      sql<StepRow>`
        SELECT s.*, p.ahead FROM workflow_steps s
        LEFT JOIN (
          SELECT current.run_id, current.name,
            (SELECT COUNT(*) FROM workflow_pool_places before
             WHERE before.pool = current.pool AND before.state IN ('queued', 'returning') AND before.seq < current.seq) AS ahead
          FROM workflow_pool_places current WHERE current.state IN ('queued', 'returning')
        ) p ON p.run_id = s.run_id AND p.name = s.name
        WHERE s.run_id = ${runId} AND s.name = ${name}
      `.pipe(
        Effect.map((rows) => rows[0]),
        Effect.orDie,
      ),
    steps: (runId) =>
      sql<StepRow>`
        SELECT s.*, p.ahead FROM workflow_steps s
        LEFT JOIN (
          SELECT current.run_id, current.name,
            (SELECT COUNT(*) FROM workflow_pool_places before
             WHERE before.pool = current.pool AND before.state IN ('queued', 'returning') AND before.seq < current.seq) AS ahead
          FROM workflow_pool_places current WHERE current.state IN ('queued', 'returning')
        ) p ON p.run_id = s.run_id AND p.name = s.name
        WHERE s.run_id = ${runId} ORDER BY s.started_at, s.rowid
      `.pipe(Effect.orDie),
    stepStarted: (runId, name, kind) =>
      Effect.gen(function* () {
        const at = yield* now;
        const rows = yield* sql`
          INSERT INTO workflow_steps (run_id, name, kind, status, attempts, started_at)
          VALUES (${runId}, ${name}, ${kind}, 'running', 1, ${at})
          ON CONFLICT (run_id, name) DO UPDATE SET
            kind = excluded.kind, status = 'running', attempts = workflow_steps.attempts + 1,
            detail = NULL, ended_at = NULL
          RETURNING attempts
        `.pipe(Effect.orDie);
        yield* publish(runId);
        return Number(rows[0]?.attempts ?? 1);
      }),
    stepEnded: (runId, name, status, detail, result) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* write(
          runId,
          sql`
            UPDATE workflow_steps SET status = ${status}, detail = ${detail},
              result_json = ${result === undefined ? null : jsonText(result)}, ended_at = ${at}
            WHERE run_id = ${runId} AND name = ${name}
          `,
        );
      }),
    stepThread: (runId, name, threadId, environmentId, turnId) =>
      write(
        runId,
        sql`UPDATE workflow_steps SET thread_id = ${threadId}, environment_id = ${environmentId ?? null}, turn_id = ${turnId ?? null} WHERE run_id = ${runId} AND name = ${name}`,
      ),
    runStarted: (input) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* sql`
          INSERT INTO workflow_runs (
            run_id, workflow, version, engine_tag, idempotency_key, title, status, input_json,
            parent_run_id, parent_wait, started_at, updated_at
          ) VALUES (
            ${input.runId}, ${input.workflow}, ${input.version}, ${input.engineTag},
            ${input.idempotencyKey}, ${`${input.workflow} ${input.idempotencyKey}`}, 'running',
            ${jsonText(input.input)}, ${input.parent?.runId ?? null}, ${input.parent?.wait ?? null}, ${at}, ${at}
          ) ON CONFLICT DO NOTHING
        `.pipe(Effect.orDie);
        yield* publish(input.runId);
      }),
    runStatus: (runId, status, detail) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* write(
          runId,
          sql`UPDATE workflow_runs SET status = ${status}, detail = ${detail}, updated_at = ${at} WHERE run_id = ${runId} AND ended_at IS NULL AND status != 'paused'`,
        );
      }),
    runPaused: (runId, detail, held) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const rows = yield* sql`
              UPDATE workflow_runs SET status = 'paused', detail = ${detailCut(detail)},
                pauses = pauses + 1, held = ${held === undefined ? sql`held` : held ? 1 : 0}, updated_at = ${at}
              WHERE run_id = ${runId} AND ended_at IS NULL AND status != 'paused' RETURNING run_id
            `;
              if (rows.length > 0)
                yield* sql`UPDATE workflow_pool_places SET state = 'away' WHERE run_id = ${runId} AND state = 'held'`;
            }),
          )
          .pipe(Effect.orDie);
        yield* publish(runId);
      }),
    runUnpaused: (runId) =>
      Effect.gen(function* () {
        const at = yield* now;
        const rows =
          yield* sql`UPDATE workflow_runs SET status = 'running', detail = NULL, held = 0, updated_at = ${at} WHERE run_id = ${runId} AND ended_at IS NULL AND status = 'paused' RETURNING run_id`.pipe(
            Effect.orDie,
          );
        if (rows.length > 0) yield* publish(runId);
        return rows.length > 0;
      }),
    runEnded: (runId, status, detail, result) =>
      Effect.gen(function* () {
        const at = yield* now;
        const resultJson = jsonText(result);
        const preview = resultPreviewJson(resultJson);
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const rows = yield* sql`
                UPDATE workflow_runs SET status = ${status}, detail = ${detail}, result_json = ${resultJson}, pauses = 0, updated_at = ${at}, ended_at = ${at}
                WHERE run_id = ${runId} AND ended_at IS NULL
                RETURNING run_id
              `;
              if (rows.length > 0 && preview !== null) {
                yield* sql`
                  INSERT INTO workflow_run_result_previews (run_id, preview_json)
                  VALUES (${runId}, ${preview})
                  ON CONFLICT (run_id) DO UPDATE SET preview_json = excluded.preview_json
                `;
              }
              yield* sql`DELETE FROM workflow_waits WHERE run_id = ${runId}`;
              yield* sql`DELETE FROM workflow_pool_places WHERE run_id = ${runId}`;
            }),
          )
          .pipe(Effect.orDie);
        yield* publish(runId);
      }),
    runTitle: (runId, title) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* write(
          runId,
          sql`UPDATE workflow_runs SET title = ${cutGraphemes(title, 300)}, updated_at = ${at} WHERE run_id = ${runId}`,
        );
      }),
    runTags: (runId, tags) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* write(
          runId,
          sql`UPDATE workflow_runs SET tags_json = ${jsonText([...new Set(tags)])}, updated_at = ${at} WHERE run_id = ${runId}`,
        );
      }),
    runSubject: (runId, subject) =>
      Effect.gen(function* () {
        const value = yield* Schema.decodeUnknownEffect(WorkflowRunSubject)({
          kind: subject.kind,
          key: subject.key,
          address: subject.address,
          title: cutGraphemes(subject.title, 200),
          url: subject.url ?? null,
        }).pipe(Effect.orDie);
        const at = yield* now;
        yield* write(
          runId,
          sql`UPDATE workflow_runs SET subject_kind = ${value.kind}, subject_key = ${value.key}, subject_url = ${value.url}, subject_json = ${jsonText(value)}, updated_at = ${at} WHERE run_id = ${runId}`,
        );
      }),
    waitOpened: (input) =>
      Effect.gen(function* () {
        const at = yield* now;
        yield* sql`
          INSERT INTO workflow_waits (run_id, name, workflow, token, key, schema_json, request_json, deadline, opened_at)
          VALUES (${input.runId}, ${input.name}, ${input.workflow}, ${input.token}, ${input.channel ?? null}, ${input.schemaJson}, ${input.requestJson ?? null}, ${input.deadline ?? null}, ${at})
          ON CONFLICT (run_id, name) DO UPDATE SET token = excluded.token, schema_json = excluded.schema_json,
            request_json = excluded.request_json, deadline = COALESCE(workflow_waits.deadline, excluded.deadline)
        `.pipe(Effect.orDie);
        yield* publish(input.runId);
      }),
    wait: rowByWait,
    waits: waitRows,
    waitSignalled: (runId, name, woke) =>
      Effect.gen(function* () {
        const at = yield* now;
        const rows =
          yield* sql`UPDATE workflow_waits SET signalled_at = ${at}, woke_json = ${jsonText(woke)} WHERE run_id = ${runId} AND name = ${name} AND woke_json IS NULL RETURNING run_id`.pipe(
            Effect.orDie,
          );
        if (rows.length > 0) yield* publish(runId);
        return rows.length > 0;
      }),
    waitClosed: (runId, name) =>
      write(runId, sql`DELETE FROM workflow_waits WHERE run_id = ${runId} AND name = ${name}`),
    questions: Effect.gen(function* () {
      const rows = yield* sql<{
        readonly run_id: string;
        readonly name: string;
        readonly request_json: string;
        readonly opened_at: string;
        readonly kind: string | null;
        readonly thread_id: string | null;
        readonly environment_id: string | null;
      }>`
        SELECT w.run_id, w.name, w.request_json, w.opened_at,
          json_extract(w.request_json, '$.kind') AS kind,
          step.thread_id, step.environment_id
        FROM workflow_waits w
        JOIN workflow_runs r ON r.run_id = w.run_id
        LEFT JOIN workflow_steps AS step ON step.rowid = (
          SELECT rowid FROM workflow_steps
          WHERE run_id = w.run_id AND thread_id IS NOT NULL
          ORDER BY started_at DESC, rowid DESC LIMIT 1
        )
        WHERE w.request_json IS NOT NULL AND w.woke_json IS NULL AND r.ended_at IS NULL
        ORDER BY w.opened_at
      `.pipe(Effect.orDie);
      return rows.map((row) => ({
        runId: row.run_id,
        name: row.name,
        request: jsonValue(row.request_json),
        ...(row.kind === null ? {} : { kind: row.kind }),
        askedAt: row.opened_at,
        thread:
          row.thread_id === null
            ? null
            : { threadId: row.thread_id, environmentId: row.environment_id },
      }));
    }),
    counts: Effect.gen(function* () {
      const [row] = yield* sql<{
        readonly active: number;
        readonly total: number;
        readonly paused: number;
      }>`
        SELECT COUNT(*) AS total,
          SUM(CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused
        FROM workflow_runs
      `.pipe(Effect.orDie);
      const [questionRow] = yield* sql<{
        readonly count: number;
      }>`SELECT COUNT(*) AS count FROM workflow_waits w JOIN workflow_runs r ON r.run_id = w.run_id WHERE w.request_json IS NOT NULL AND w.woke_json IS NULL AND r.ended_at IS NULL`.pipe(
        Effect.orDie,
      );
      return {
        active: row?.active ?? 0,
        total: row?.total ?? 0,
        needsYou: (row?.paused ?? 0) + (questionRow?.count ?? 0),
      };
    }),
    mailPut: (input) =>
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO workflow_mail (signal_id, address, value_json, expires_at, sender_json)
          VALUES (${input.signalId}, ${addressText(input.address)}, ${jsonText(input.value)}, ${input.expiresAt}, ${input.sender === undefined ? null : encodeSender(input.sender)})
          ON CONFLICT (signal_id) DO NOTHING
        `.pipe(Effect.orDie);
      }),
    mailNext: (address) =>
      Effect.gen(function* () {
        const addresses: ReadonlyArray<SignalAddress> = Array.isArray(address)
          ? address
          : [address];
        if (addresses.length === 0) return undefined;
        const at = yield* now;
        const [row] = yield* sql<{
          readonly signal_id: string;
          readonly value_json: string;
          readonly sender_json: string | null;
        }>`
          SELECT signal_id, value_json, sender_json
          FROM workflow_mail
          WHERE ${sql.in("address", addresses.map(addressText))} AND expires_at > ${at}
          ORDER BY rowid
          LIMIT 1
        `.pipe(Effect.orDie);
        if (row === undefined) return undefined;
        const sender =
          row.sender_json === null
            ? undefined
            : yield* Schema.decodeUnknownEffect(senderJson)(row.sender_json).pipe(Effect.orDie);
        const value = yield* jsonValueEffect(row.value_json).pipe(Effect.orDie);
        return {
          signalId: row.signal_id,
          value,
          ...(sender === undefined
            ? {}
            : {
                sender: {
                  ...(sender.answeredBy === undefined ? {} : { answeredBy: sender.answeredBy }),
                  ...(sender.answeredBySession === undefined
                    ? {}
                    : { answeredBySession: sender.answeredBySession }),
                  answeredAt: sender.answeredAt,
                },
              }),
        };
      }),
    mailDelete: (signalId) =>
      Effect.gen(function* () {
        yield* sql`DELETE FROM workflow_mail WHERE signal_id = ${signalId}`.pipe(Effect.orDie);
      }),
    signalSeen: (signalId) =>
      sql`SELECT 1 FROM workflow_signals WHERE signal_id = ${signalId}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      ),
    placeAsked: (input) =>
      Effect.gen(function* () {
        const result = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO workflow_pool_places (pool, size, run_id, name, state) SELECT ${input.pool}, ${input.size}, ${input.runId}, ${input.name}, 'queued' WHERE EXISTS (SELECT 1 FROM workflow_runs WHERE run_id = ${input.runId} AND ended_at IS NULL) ON CONFLICT (run_id, name) DO UPDATE SET state = CASE WHEN workflow_pool_places.state = 'away' THEN 'returning' ELSE workflow_pool_places.state END`;
              yield* allocate(input.pool);
              const [own] = yield* sql<{
                readonly state: string;
              }>`SELECT state FROM workflow_pool_places WHERE run_id = ${input.runId} AND name = ${input.name}`;
              const held = yield* sql<{
                readonly run_id: string;
              }>`SELECT DISTINCT run_id FROM workflow_pool_places WHERE pool = ${input.pool} AND state = 'held'`;
              return { held: own?.state === "held", runIds: held.map((place) => place.run_id) };
            }),
          )
          .pipe(Effect.orDie);
        for (const runId of new Set([input.runId, ...result.runIds])) yield* publish(runId);
        return result.held;
      }),
    placeLeft: (runId, name) =>
      Effect.gen(function* () {
        const [row] = yield* sql<{
          readonly pool: string;
        }>`SELECT pool FROM workflow_pool_places WHERE run_id = ${runId} AND name = ${name}`.pipe(
          Effect.orDie,
        );
        if (row === undefined) return;
        const remaining = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`DELETE FROM workflow_pool_places WHERE run_id = ${runId} AND name = ${name}`;
              yield* allocate(row.pool);
              return yield* sql<{
                readonly run_id: string;
              }>`SELECT DISTINCT run_id FROM workflow_pool_places WHERE pool = ${row.pool} AND state = 'held'`;
            }),
          )
          .pipe(Effect.orDie);
        for (const changed of new Set([runId, ...remaining.map((place) => place.run_id)]))
          yield* publish(changed);
      }),
    placeState: (runId, name) =>
      sql<PlaceRow>`SELECT * FROM workflow_pool_places WHERE run_id = ${runId} AND name = ${name}`.pipe(
        Effect.map((rows) => rows[0]),
        Effect.orDie,
      ),
  });
});

export const layer = Layer.effect(WorkflowStore, make);
