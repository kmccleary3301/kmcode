import { ProjectId, TaskFolder, TaskFolderError, TaskFolderRepository } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

const TaskFolderRow = Schema.Struct({
  root: Schema.String,
  projectId: ProjectId,
  projectRoot: Schema.String,
  anchor: Schema.String,
  projectPath: Schema.String,
  projectIsWorktree: Schema.BooleanFromBit,
  repositories: Schema.fromJsonString(Schema.Array(TaskFolderRepository)),
});

type TaskFolderRow = typeof TaskFolderRow.Type;

/** Durable checkout metadata shared by threads that use the same worktree. */
export class TaskFolderStore extends Context.Service<
  TaskFolderStore,
  {
    readonly findContaining: (target: string) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    readonly put: (taskFolder: TaskFolder) => Effect.Effect<void, TaskFolderError>;
    readonly list: Effect.Effect<ReadonlyArray<TaskFolder>, TaskFolderError>;
    readonly remove: (root: string) => Effect.Effect<void, TaskFolderError>;
  }
>()("t3/workspace/TaskFolderStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const failed = (operation: TaskFolderError["operation"], cause: unknown) =>
    new TaskFolderError({ operation, detail: "Could not read task folders.", cause });

  const realLocation = (target: string): Effect.Effect<string> =>
    fileSystem.realPath(target).pipe(
      Effect.catch(() => {
        const parent = path.dirname(target);
        return parent === target
          ? Effect.succeed(target)
          : Effect.map(realLocation(parent), (real) => path.join(real, path.basename(target)));
      }),
    );

  const ancestors = (target: string) => {
    const result = [target];
    for (let parent = path.dirname(target); parent !== result.at(-1); parent = path.dirname(parent))
      result.push(parent);
    return result;
  };

  const selectColumns = sql`
    root,
    project_id AS "projectId",
    project_root AS "projectRoot",
    anchor,
    project_path AS "projectPath",
    project_is_worktree AS "projectIsWorktree",
    repositories_json AS "repositories"
  `;
  const findRows = SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: TaskFolderRow,
    execute: (candidates) => sql`
      SELECT ${selectColumns} FROM task_folders
      WHERE ${sql.in("root", candidates)} OR ${sql.in("real_root", candidates)}
      ORDER BY length(root) DESC
      LIMIT 1
    `,
  });
  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: TaskFolderRow,
    execute: () => sql`SELECT ${selectColumns} FROM task_folders ORDER BY root`,
  });

  // Every send looks a folder up; plain reads automatically use the reader pool instead of queuing
  // behind event commits. A lookup that finds one of our own writes queued runs inside a
  // transaction on the writer so it waits to see it. Relies on this store being the only writer of
  // task_folders, outside transactions.
  let pendingWrites = 0;
  const writing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => pendingWrites++),
      () => effect,
      () => Effect.sync(() => pendingWrites--),
    );

  const encodeRepositories = Schema.encodeEffect(
    Schema.fromJsonString(Schema.Array(TaskFolderRepository)),
  );

  const findContaining: TaskFolderStore["Service"]["findContaining"] = Effect.fn(
    "TaskFolderStore.findContaining",
  )(function* (target) {
    if (!path.isAbsolute(target)) return null;
    const named = path.resolve(target);
    const candidates = [
      ...new Set([...ancestors(named), ...ancestors(yield* realLocation(named))]),
    ];
    const query = findRows(candidates);
    const rows = yield* (pendingWrites === 0 ? query : sql.withTransaction(query)).pipe(
      Effect.mapError((cause) => failed("read", cause)),
    );
    return rows[0] ?? null;
  });

  const put: TaskFolderStore["Service"]["put"] = Effect.fn("TaskFolderStore.put")(
    function* (taskFolder) {
      const repositories = yield* encodeRepositories(taskFolder.repositories);
      const realRoot = yield* realLocation(taskFolder.root);
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
      INSERT INTO task_folders (
        root, real_root, project_id, project_root, anchor, project_path,
        project_is_worktree, repositories_json, created_at
      ) VALUES (
        ${taskFolder.root}, ${realRoot}, ${taskFolder.projectId}, ${taskFolder.projectRoot},
        ${taskFolder.anchor}, ${taskFolder.projectPath},
        ${taskFolder.projectIsWorktree ? 1 : 0}, ${repositories}, ${createdAt}
      )
      ON CONFLICT (root) DO UPDATE SET
        real_root = excluded.real_root,
        project_id = excluded.project_id,
        project_root = excluded.project_root,
        anchor = excluded.anchor,
        project_path = excluded.project_path,
        project_is_worktree = excluded.project_is_worktree,
        repositories_json = excluded.repositories_json
    `;
    },
    Effect.mapError((cause) => failed("create", cause)),
    writing,
  );

  return TaskFolderStore.of({
    findContaining,
    list: listRows(undefined).pipe(Effect.mapError((cause) => failed("read", cause))),
    put,
    remove: Effect.fn("TaskFolderStore.remove")(function* (root) {
      yield* sql`DELETE FROM task_folders WHERE root = ${root}`.pipe(
        Effect.mapError((cause) => failed("remove", cause)),
      );
    }, writing),
  });
});

export const layer = Layer.effect(TaskFolderStore, make);
