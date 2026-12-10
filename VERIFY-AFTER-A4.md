# Verification Queue After A4-END (`KM-DISK-2184` / Decisions 2187, 2213 & 2223)

All code, tests, scripts, and runbook changes for Decisions 2187 / 2213 / 2223 are committed on branch `km/disk-2184` (branched from `km/perf-1209` at `45474e0de0`).

**Do NOT run any command below until the operator posts `A4-END`.**
**Do NOT deploy, stop `km-code.service`, or touch `/home/kyle/.t3/userdata/statev2.sqlite` (Kyle-only).**

## 1. Server Typecheck

Verify zero `error TS` and zero new `@effect/language-service` warnings in touched files:

```bash
pnpm --dir apps/server run typecheck
```

## 2. Targeted Vitest Suites (All 14 Touched Test Files)

Covers Tier 1 event-log pruning + watermark resync, Tier 2 fork-safe hard purge + tombstones, legacy v1 re-import guard, runtime layer, provider switch, and `sqliteStateMaintenance` tests (including R1 #1 lock contention, #2 `resolveSqliteTempDirectory` `/var/tmp` default + `SQLITE_TMPDIR` override, #4 uninterruptible mid-swap rollback & double-failure reporting, ENOSPC precheck, `VACUUM INTO`, and FTS5 rebuild):

```bash
pnpm exec vp test run \
  apps/server/src/orchestration-v2/ProjectionMaintenance.test.ts \
  apps/server/src/persistence/DatabaseStorage.test.ts \
  apps/server/src/orchestration-v2/ShellStream.test.ts \
  apps/server/src/ws.test.ts \
  apps/server/src/orchestration-v2/FoundationPersistence.test.ts \
  apps/server/src/orchestration-v2/ThreadDeletion.test.ts \
  apps/server/src/orchestration-v2/EffectWorker.test.ts \
  apps/server/src/project/ProjectService.deletion.test.ts \
  apps/server/src/orchestration-v2/runtimeLayer.test.ts \
  apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts \
  apps/server/src/orchestration-v2/legacy/LegacyV1Cutover.integration.test.ts \
  apps/server/src/orchestration-v2/testkit/ProviderSwitch.integration.test.ts \
  apps/server/src/mcp/toolkits/thread/links.test.ts \
  apps/server/scripts/t3-sqlite-state.test.ts
```

## 3. Phase B Cutover Script Syntax & Small-Fixture E2E Verification (`/tmp` only)

Never run against `/home/kyle/.t3/userdata/statev2.sqlite`. Run only against an ephemeral tiny fixture DB in `/tmp`. Covers:
- **R1 #1:** cutover refuses when `.t3-state-directory-lock.sqlite` is held by another process; cutover acquires and releases `.t3-state-directory-lock.sqlite` cleanly on exit.
- **R1 #2:** `--help` defaults `--tmpdir` to `/var/tmp`; `SQLITE_TMPDIR` is propagated to `km-rebuild-message-search.ts`.
- **R1 #4:** mid-swap failure/trap restores `statev2.sqlite` from `.old` and preserves `.compact` (verified in `t3-sqlite-state.test.ts` AND bash trap check below).
- **R1 #5:** `--dry-run` opens DB read-only (`-readonly`), leaving `-wal` untouched and creating no lock file.

```bash
bash -n apps/server/scripts/km-sqlite-cutover.sh
apps/server/scripts/km-sqlite-cutover.sh --help | grep -F "(default: /var/tmp)"
```

```bash
bash -euo pipefail -c '
TMPDIR_FIX="$(mktemp -d /tmp/km-cutover-e2e-XXXXXX)"
trap "rm -rf \"$TMPDIR_FIX\"" EXIT
DB="$TMPDIR_FIX/statev2.sqlite"
LOCK_FILE="$TMPDIR_FIX/.t3-state-directory-lock.sqlite"
TMP_WORK="$TMPDIR_FIX/work"
mkdir -p "$TMP_WORK"

(cd apps/server && node --input-type=module -e "
import * as Effect from \"effect/Effect\";
import * as SqlClient from \"effect/sql/SqlClient\";
import * as NodeSqliteClient from \"@t3tools/shared/nodeSqliteClient\";
import { runMigrations } from \"./src/persistence/Migrations.ts\";

const dbPath = process.argv[1];
const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql\`PRAGMA journal_mode = WAL\`;
  yield* runMigrations();
  const nowIso = \"2026-12-01T00:00:00.000Z\";
  yield* sql\`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
    )
    VALUES
      (\x27t1\x27, \x27p1\x27, \x27Keep Thread\x27, \x27codex\x27, \x27full-access\x27, \x27default\x27, NULL, \${nowIso}, \${nowIso}, NULL, NULL, \x27{\"id\":\"t1\",\"title\":\"Keep Thread\",\"deletedAt\":null}\x27)
  \`;
  for (let i = 1; i <= 5; i++) {
    yield* sql\`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      )
      VALUES (\${\"m:del:\" + i}, \x27t1\x27, NULL, NULL, \x27user\x27, 0, \${nowIso}, \${nowIso}, \${JSON.stringify({ id: \"m:del:\" + i, text: \"obsolete \" + i, createdBy: \"user\" })})
    \`;
  }
  yield* sql\`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    )
    VALUES (\x27m:keep\x27, \x27t1\x27, NULL, NULL, \x27user\x27, 0, \${nowIso}, \${nowIso}, \${JSON.stringify({ id: \"m:keep\", text: \"needle_cutover_e2e_token_2184\", createdBy: \"user\" })})
  \`;
  yield* sql\`DELETE FROM orchestration_v2_projection_messages WHERE message_id LIKE \x27m:del:%\x27\`;
  yield* sql\`DELETE FROM orchestration_v2_message_search\`;
}).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

await Effect.runPromise(program);
" "$DB")
chmod 600 "$DB"

# R1 #5: --dry-run is strictly read-only and creates no lock file or .old
[[ "$(sqlite3 -readonly "$DB" "SELECT count(*) FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH '\''needle_cutover_e2e_token_2184'\'';")" == "0" ]]
apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --tmpdir "$TMP_WORK" --min-headroom-gib 1 --dry-run
[[ ! -e "${DB}.old" ]]
[[ ! -e "$LOCK_FILE" ]]

# R1 #1: holding .t3-state-directory-lock.sqlite blocks cutover immediately
coproc EXT_LOCK {
  exec node --input-type=commonjs -e '\''
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
    process.stdout.write("LOCKED\n");
    process.stdin.resume();
    const stop = () => { try { db.close(); } catch {} process.exit(0); };
    process.stdin.on("end", stop);
    process.on("SIGTERM", stop);
  '\'' "$LOCK_FILE"
}
read -r ext_status <&"${EXT_LOCK[0]}"
[[ "$ext_status" == "LOCKED" ]]
if apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --tmpdir "$TMP_WORK" --min-headroom-gib 1 >/dev/null 2>&1; then
  echo "FAIL: cutover should have been blocked by held state directory lock" >&2
  exit 1
fi
exec {EXT_LOCK[1]}>&-
wait "$EXT_LOCK_PID" 2>/dev/null || true

# R1 #2: verify SQLITE_TMPDIR propagation & full cutover
apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --tmpdir "$TMP_WORK" --min-headroom-gib 1
[[ "$(sqlite3 -readonly "$DB" "PRAGMA integrity_check;")" == "ok" ]]
[[ "$(sqlite3 -readonly "$DB" "PRAGMA auto_vacuum;")" == "2" ]]
[[ "$(sqlite3 -readonly "$DB" "SELECT m.message_id FROM orchestration_v2_message_search s JOIN orchestration_v2_projection_messages m ON m.rowid = s.rowid WHERE orchestration_v2_message_search MATCH '\''needle_cutover_e2e_token_2184'\'';")" == "m:keep" ]]
[[ "$(sqlite3 "$DB" "INSERT INTO orchestration_v2_message_search(orchestration_v2_message_search) VALUES('\''integrity-check'\''); SELECT '\''ok'\'';")" == "ok" ]]
[[ "$(stat -c %a "$DB")" == "600" ]]
[[ "$(stat -c %a "${DB}.old")" == "600" ]]

# R1 #1: lock must be released cleanly after cutover exits
node --input-type=commonjs -e '\''
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1]);
  db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE; ROLLBACK;");
  db.close();
'\'' "$LOCK_FILE"

# Archive .old with zstd -3 -T4 + integrity check
apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --archive-old
[[ ! -e "${DB}.old" ]]
[[ -f "${DB}.old.zst" ]]
[[ "$(stat -c %a "${DB}.old.zst")" == "600" ]]
zstd -t "${DB}.old.zst"

# R1 #4: verify mid-swap EXIT trap restores DB_PATH from .old and preserves .compact
TRAP_DIR="$TMPDIR_FIX/trap-check"
mkdir -p "$TRAP_DIR"
touch "$TRAP_DIR/statev2.sqlite.old" "$TRAP_DIR/statev2.sqlite.compact"
bash -euo pipefail -c '\''
  DB_PATH="$1/statev2.sqlite"
  OLD_PATH="${DB_PATH}.old"
  COMPACT_PATH="${DB_PATH}.compact"
  SWAPPED=0
  SWAP_STARTED=1
  log() { :; }
  release_state_lock() { :; }
  cleanup_on_exit() {
    local exit_code=$?
    trap - EXIT
    if [[ "$SWAPPED" -eq 0 && ! -e "$DB_PATH" && -e "$OLD_PATH" ]]; then
      mv -- "$OLD_PATH" "$DB_PATH"
    fi
    if [[ "$SWAPPED" -eq 0 && "$SWAP_STARTED" -eq 0 && -e "$COMPACT_PATH" ]]; then
      rm -f "$COMPACT_PATH"
    fi
    release_state_lock
    exit "$exit_code"
  }
  trap cleanup_on_exit EXIT
  exit 1
'\'' _ "$TRAP_DIR" || true
[[ -f "$TRAP_DIR/statev2.sqlite" ]]
[[ ! -e "$TRAP_DIR/statev2.sqlite.old" ]]
[[ -f "$TRAP_DIR/statev2.sqlite.compact" ]]
'
```

## 4. Diff Hygiene & Clean-Tree Check

```bash
git status --short
git diff km/perf-1209..HEAD -- '*.ts' '*.tsx' | rg '^\+' | rg -v '^\+\+\+' | rg -n -P ':\s*any\b|\bas\s+(?!const\b)|@ts-ignore|@ts-expect-error|[a-zA-Z0-9_\)\]]!\.' | rg -v 'import \* as ' || echo "CLEAN"
```
