import * as Scheduler from "../scheduling/Scheduler.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import { threadLaunchResult } from "./ScheduledTaskService.testFixtures.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

it.effect("rejects a stale form save after deletion while preserving explicit-id creates", () =>
  Effect.gen(function* () {
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Scheduler.layer,
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const input = yield* decodeUpsertInput({
        id: "scheduled-task:edit-after-delete",
        title: "Review",
        prompt: "Review the open pull requests.",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: "project-stale-schedule",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const created = yield* service.upsert(input);
      const edit = yield* decodeUpsertInput({ ...input, requireExisting: true, title: "Edited" });
      expect((yield* service.upsert(edit)).task.title).toBe("Edited");
      yield* service.delete({ id: created.task.id });

      const failure = yield* service.upsert(edit).pipe(Effect.flip);
      expect(failure.message).toBe("Schedule task not found.");
      expect((yield* service.list()).tasks).toEqual([]);

      expect((yield* service.upsert(input)).task.id).toBe(created.task.id);
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("preserves a due run when a save only pads the scheduled hour", () =>
  Effect.gen(function* () {
    const dueAt = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    yield* TestClock.setTime(DateTime.toEpochMillis(dueAt) - 1_000);

    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Scheduler.layer,
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const input = yield* decodeUpsertInput({
        commandId: "schedule-time-format",
        title: "Morning review",
        prompt: "Review the open pull requests.",
        enabled: true,
        schedule: { type: "fixed_time", timeOfDay: "9:00" },
        projectId: "project-schedule-time-format",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        creationSource: "mcp",
      });
      const created = yield* service.upsert(input);
      const expectedDueAt = DateTime.formatIso(DateTime.toUtc(dueAt));
      expect(created.task.nextRunAt).toBe(expectedDueAt);

      // Cross the due time before the scheduler's first five-second tick.
      yield* TestClock.setTime(DateTime.toEpochMillis(dueAt) + 1_000);
      const update = yield* decodeUpsertInput({
        ...input,
        id: created.task.id,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
      });
      const updated = yield* service.upsert(update);
      expect(updated.task.nextRunAt).toBe(expectedDueAt);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expectedDueAt);

      const rescheduled = yield* service.upsert({
        ...update,
        schedule: { type: "fixed_time", timeOfDay: "09:30" },
      });
      expect(rescheduled.task.nextRunAt).toBe(
        DateTime.formatIso(DateTime.toUtc(DateTime.add(dueAt, { minutes: 30 }))),
      );
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("routes bound scheduled runs through automatic thread admission", () =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ThreadManagementService.ThreadManagementSendInput | null>(null);
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Scheduler.layer,
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        sendToThread: (input) => Ref.set(sent, input).pipe(Effect.as({} as never)),
      }),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeUpsertInput({
          id: "scheduled-task:bound-auto",
          title: "Bound automation",
          prompt: "Review the latest changes.",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: "project-scheduled-auto",
          threadId: "thread-scheduled-auto",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        }),
      );

      yield* service.runNow({ id: task.id });

      const sentInput = yield* Ref.get(sent);
      expect(sentInput).toMatchObject({
        mode: "auto",
        scheduledTaskId: task.id,
        text: "Review the latest changes.",
      });
      // Bound schedules must not pass their snapshotted modelSelection, or they
      // would revert threads whose model was switched after the task was created.
      expect(sentInput?.modelSelection).toBeUndefined();
      expect("modelSelection" in (sentInput ?? {})).toBe(false);
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("passes the configured modelSelection when launching unbound tasks", () =>
  Effect.gen(function* () {
    const launched = yield* Ref.make<ThreadLaunchService.ThreadLaunchInput | null>(null);
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Scheduler.layer,
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) => Ref.set(launched, input).pipe(Effect.as(threadLaunchResult)),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeUpsertInput({
          id: "scheduled-task:unbound-model",
          title: "Unbound automation",
          prompt: "Audit the repository.",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: "project-scheduled-unbound",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );

      yield* service.runNow({ id: task.id });

      expect((yield* Ref.get(launched))?.modelSelection).toEqual({
        instanceId: "codex",
        model: "gpt-5.4",
      });
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "idle polls still wake for tasks saved later, recorded due times, and beside far-future tasks",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
      const launched = yield* Deferred.make<string>();
      const layerDependencies = Layer.mergeAll(
        NodeCrypto.layer,
        Scheduler.layer,
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) =>
            Deferred.succeed(launched, input.title).pipe(
              Effect.as({ threadId: "thread-idle-poll", resumed: false } as never),
            ),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("6 seconds");
        yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Far future",
            prompt: "Review the open pull requests.",
            enabled: true,
            schedule: { type: "interval", everyMs: 3e14 },
            projectId: "project-idle-poll",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        const created = yield* service.upsert(
          yield* decodeUpsertInput({
            title: "Idle poll",
            prompt: "Review the open pull requests.",
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId: "project-idle-poll",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        yield* TestClock.adjust("6 seconds");
        yield* TestClock.adjust("60 seconds");
        expect(yield* Deferred.await(launched)).toBe(created.task.title);
      }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("records direct ThreadLaunchError string causes such as a missing project", () =>
  Effect.gen(function* () {
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Scheduler.layer,
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) =>
          Effect.fail(
            new ThreadLaunchService.ThreadLaunchError({
              operation: "resolve-project",
              commandId: input.commandId,
              projectId: input.projectId,
              cause: "Project no longer exists.",
            }),
          ),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeUpsertInput({
          title: "Missing project",
          prompt: "Check repo",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: "project-gone",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      const ran = yield* service.runNow({ id: task.id });
      expect(ran.task.lastRunStatus).toBe("failed");
      expect(ran.task.lastRunError).toBe("Project no longer exists.");
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("does not fire the same fixed-time slot again when the clock steps back mid-run", () =>
  Effect.gen(function* () {
    const slot = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    const slotMs = DateTime.toEpochMillis(slot);
    yield* TestClock.setTime(slotMs - 1_000);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const launches = yield* Ref.make(0);
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.mock(Scheduler.Scheduler)({
        register: <E, R>(_name: string, effect: Effect.Effect<void, E, R>) =>
          Effect.context<R>().pipe(
            Effect.flatMap((context) =>
              Ref.set(runDueWork, effect.pipe(Effect.provideContext(context), Effect.ignore)),
            ),
          ),
      }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: () =>
          Effect.gen(function* () {
            yield* Ref.update(launches, (n) => n + 1);
            // Wall clock steps back before dispatch finishes.
            yield* TestClock.setTime(slotMs - 30_000);
            return { threadId: "thread-clock-rollback", resumed: false } as never;
          }),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decodeUpsertInput({
          title: "Daily rollback",
          prompt: "Check repo",
          enabled: true,
          schedule: { type: "fixed_time", timeOfDay: "09:00" },
          projectId: "project-rollback",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      yield* TestClock.setTime(slotMs + 100);
      yield* Effect.flatten(Ref.get(runDueWork));
      // Clock ticks forward across the same 09:00 slot again.
      yield* TestClock.setTime(slotMs + 500);
      yield* Effect.flatten(Ref.get(runDueWork));
      expect(yield* Ref.get(launches)).toBe(1);
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("runs an on-time fixed-time slot after missing earlier days of downtime", () =>
  Effect.gen(function* () {
    const slot = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    const slotMs = DateTime.toEpochMillis(slot);
    yield* TestClock.setTime(slotMs - 1_000);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const launches = yield* Ref.make(0);
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.mock(Scheduler.Scheduler)({
        register: <E, R>(_name: string, effect: Effect.Effect<void, E, R>) =>
          Effect.context<R>().pipe(
            Effect.flatMap((context) =>
              Ref.set(runDueWork, effect.pipe(Effect.provideContext(context), Effect.ignore)),
            ),
          ),
      }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: () =>
          Ref.update(launches, (n) => n + 1).pipe(
            Effect.as({ threadId: "thread-downtime", resumed: false } as never),
          ),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decodeUpsertInput({
          title: "Daily downtime",
          prompt: "Check repo",
          enabled: true,
          schedule: { type: "fixed_time", timeOfDay: "09:00" },
          projectId: "project-downtime",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      // Server was off for 2 days and wakes 2 minutes past day 3's 09:00 slot.
      const laterSlotMs = DateTime.toEpochMillis(DateTime.add(slot, { days: 2 }));
      yield* TestClock.setTime(laterSlotMs + 2 * 60_000);
      yield* Effect.flatten(Ref.get(runDueWork));
      expect(yield* Ref.get(launches)).toBe(1);
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("retries an interrupted fixed-time slot when no dispatch receipt was committed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    const slotMs = DateTime.toEpochMillis(slot);
    const slotIso = DateTime.formatIso(DateTime.toUtc(slot));
    const startedIso = DateTime.formatIso(DateTime.toUtc(DateTime.add(slot, { seconds: 10 })));
    // Server restarts 30 seconds after the slot (still within the 10-minute grace window).
    yield* TestClock.setTime(slotMs + 30_000);
    yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
      task_id: "scheduled-task:interrupted-fixed",
      title: "Interrupted",
      prompt: "Run",
      enabled: 1,
      schedule_json: JSON.stringify({ type: "fixed_time", timeOfDay: "09:00" }),
      project_id: "project-interrupted",
      thread_id: null,
      workspace_strategy_json: JSON.stringify({ type: "root" }),
      model_selection_json: JSON.stringify({ instanceId: "codex", model: "gpt-5.4" }),
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_by: "user",
      creation_source: "web",
      created_at: slotIso,
      updated_at: startedIso,
      next_run_at: slotIso,
      last_run_at: startedIso,
      last_run_status: "running",
      last_run_error: null,
      run_count: 0,
    })}`;
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const [task] = (yield* service.list()).tasks;
      expect(task?.nextRunAt).toBe(slotIso);
      expect(task?.runCount).toBe(0);
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "resumes watching a pending scheduled run outcome after restart and clears held warnings",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-07-01T09:00:00.000Z";
      yield* TestClock.setTime(Date.parse(now));
      const done = yield* Deferred.make<void>();
      yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
        task_id: "scheduled-task:pending-outcome",
        title: "Resume outcome",
        prompt: "Run",
        enabled: 1,
        schedule_json: JSON.stringify({ type: "interval", everyMs: 60_000 }),
        project_id: "project-outcome",
        thread_id: "thread-outcome",
        workspace_strategy_json: JSON.stringify({ type: "root" }),
        model_selection_json: JSON.stringify({ instanceId: "codex", model: "gpt-5.4" }),
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_by: "user",
        creation_source: "web",
        created_at: now,
        updated_at: now,
        next_run_at: "2026-07-01T09:01:00.000Z",
        last_run_at: now,
        last_run_status: "failed",
        last_run_error:
          "A previous occurrence is held in the thread queue. Resume or remove it to run this task again.",
        run_count: 1,
        pending_outcome_thread_id: "thread-outcome",
        pending_outcome_message_id: "msg-outcome",
      })}`;
      const layerDependencies = Layer.mergeAll(
        NodeCrypto.layer,
        Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed({ projectId: "project-outcome" } as never),
          getProjectThreadRecords: () =>
            Effect.succeed({
              runs: [{ id: "run-outcome", userMessageId: "msg-outcome", status: "running" }],
            } as never),
          waitForThread: () =>
            Deferred.await(done).pipe(
              Effect.as({ run: { id: "run-outcome", status: "completed" } } as never),
            ),
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* Deferred.succeed(done, undefined);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const [task] = (yield* service.list()).tasks;
        expect(task?.lastRunStatus).toBe("succeeded");
        expect(task?.lastRunError).toBeNull();
        const rows = yield* sql<{ pending_outcome_message_id: string | null }>`
        SELECT pending_outcome_message_id FROM scheduled_tasks WHERE task_id = 'scheduled-task:pending-outcome'
      `;
        expect(rows[0]?.pending_outcome_message_id).toBeNull();
      }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("skips a scheduled run while a previous occurrence awaits background work", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const sends = yield* Ref.make(0);
    const layerDependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.mock(Scheduler.Scheduler)({
        register: <E, R>(_name: string, effect: Effect.Effect<void, E, R>) =>
          Effect.context<R>().pipe(
            Effect.flatMap((context) =>
              Ref.set(runDueWork, effect.pipe(Effect.provideContext(context), Effect.ignore)),
            ),
          ),
      }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: (_threadId, fields) => {
          if ((fields as ReadonlyArray<string>).includes("messages")) {
            return Effect.succeed({
              messages: [{ id: "msg-prev", scheduledTaskId: "scheduled-task:bg-wait" }],
            } as never);
          }
          return Effect.succeed({
            runs: [
              {
                id: "run-prev",
                providerThreadId: "provider-thread-prev",
                userMessageId: "msg-prev",
                status: "completed",
              },
            ],
            providerThreads: [
              {
                id: "provider-thread-prev",
                pendingBackgroundTasks: [
                  {
                    taskId: "bg-1",
                    kind: "subagent",
                  },
                ],
              },
            ],
          } as never);
        },
        sendToThread: () => Ref.update(sends, (n) => n + 1).pipe(Effect.as({} as never)),
      }),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(
        yield* decodeUpsertInput({
          id: "scheduled-task:bg-wait",
          title: "Background wait",
          prompt: "Check repo",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: "project-bg-wait",
          threadId: "thread-bg-wait",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      yield* TestClock.setTime(startMs + 60_000);
      yield* Effect.flatten(Ref.get(runDueWork));
      expect(yield* Ref.get(sends)).toBe(0);
    }).pipe(Effect.provide(ScheduledTaskService.layer.pipe(Layer.provide(layerDependencies))));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
