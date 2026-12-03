// @effect-diagnostics nodeBuiltinImport:off -- node:sqlite edits the native session log.
import * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";

import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const CHECKPOINT_STEP_TYPE = 23;
const RUNNING_STEP_STATUS = 2;
const NATIVE_SESSION_ID = /^[\w-]+$/;

/**
 * Only the process that starts a context checkpoint can finish it. If that process dies first,
 * the step stays running and Antigravity 1.3 fails every later prompt in the conversation with
 * "could not find doneCh for checkpoint" (google-antigravity/antigravity-cli#997). Deleting the
 * step lets the next process fall back to the last finished checkpoint and write a new one.
 * Call only before spawning the process that loads the session, while no process holds it.
 */
export const removeOrphanedAntigravityCheckpoints = Effect.fn(
  "removeOrphanedAntigravityCheckpoints",
)(
  function* (profileDirectory: string, sessionId: string) {
    if (!NATIVE_SESSION_ID.test(sessionId)) return 0;
    const removed = yield* Effect.tryPromise(async () => {
      const root = await antigravityProfileRoot(profileDirectory);
      if (root === undefined) return 0;
      const file = await antigravityManagedPath(
        root,
        ["antigravity-acp", "conversations", `${sessionId}.db`],
        "file",
      );
      if (file === undefined) return 0;
      const database = new NodeSqlite.DatabaseSync(file.path);
      try {
        database.exec("PRAGMA busy_timeout = 1000");
        const hasSteps =
          database
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'")
            .get() !== undefined;
        if (!hasSteps) return 0;
        const result = database
          .prepare("DELETE FROM steps WHERE step_type = ? AND status = ?")
          .run(CHECKPOINT_STEP_TYPE, RUNNING_STEP_STATUS);
        return Number(result.changes);
      } finally {
        database.close();
      }
    });
    if (removed > 0) {
      yield* Effect.logWarning("Removed an orphaned Antigravity checkpoint before resuming.", {
        sessionId,
        removed,
      });
    }
    return removed;
  },
  Effect.catch(() =>
    Effect.logWarning("Could not check the Antigravity session for orphaned checkpoints.").pipe(
      Effect.as(0),
    ),
  ),
);
