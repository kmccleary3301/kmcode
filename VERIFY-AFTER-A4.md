# Verification Queue After A4-END (`KM-DISK-2184` / Decisions 2187 & 2213)

All code, tests, scripts, and runbook changes for Decisions 2187 / 2213 are committed on branch `km/disk-2184` (branched from `km/perf-1209` at `45474e0de0`).

**Do NOT run any command below until the operator posts `A4-END`.**
**Do NOT deploy, stop `km-code.service`, or touch `/home/kyle/.t3/userdata/statev2.sqlite` (Kyle-only).**

## 1. Server Typecheck

Verify zero `error TS` and zero new `@effect/language-service` warnings in touched files:

```bash
pnpm --dir apps/server run typecheck
```

## 2. Targeted Vitest Suites (All 14 Touched Test Files)

Covers Tier 1 event-log pruning + watermark resync, Tier 2 fork-safe hard purge + tombstones, legacy v1 re-import guard, runtime layer, provider switch, and `sqliteStateMaintenance` ENOSPC precheck + `VACUUM INTO` + FTS5 rebuild:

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

Never run against `/home/kyle/.t3/userdata/statev2.sqlite`. Run only against an ephemeral tiny fixture DB in `/tmp`:

```bash
bash -n apps/server/scripts/km-sqlite-cutover.sh
```

```bash
bash -euo pipefail -c '
TMPDIR_FIX="$(mktemp -d /tmp/km-cutover-e2e-XXXXXX)"
trap "rm -rf \"$TMPDIR_FIX\"" EXIT
DB="$TMPDIR_FIX/statev2.sqlite"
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

[[ "$(sqlite3 "$DB" "SELECT count(*) FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH '\''needle_cutover_e2e_token_2184'\'';")" == "0" ]]
apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --tmpdir "$TMP_WORK" --min-headroom-gib 1 --dry-run
[[ ! -e "${DB}.old" ]]

apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --tmpdir "$TMP_WORK" --min-headroom-gib 1
[[ "$(sqlite3 "$DB" "PRAGMA integrity_check;")" == "ok" ]]
[[ "$(sqlite3 "$DB" "PRAGMA auto_vacuum;")" == "2" ]]
[[ "$(sqlite3 "$DB" "SELECT m.message_id FROM orchestration_v2_message_search s JOIN orchestration_v2_projection_messages m ON m.rowid = s.rowid WHERE orchestration_v2_message_search MATCH '\''needle_cutover_e2e_token_2184'\'';")" == "m:keep" ]]
[[ "$(sqlite3 "$DB" "INSERT INTO orchestration_v2_message_search(orchestration_v2_message_search) VALUES('\''integrity-check'\''); SELECT '\''ok'\'';")" == "ok" ]]
[[ "$(stat -c %a "$DB")" == "600" ]]
[[ "$(stat -c %a "${DB}.old")" == "600" ]]

apps/server/scripts/km-sqlite-cutover.sh --db "$DB" --archive-old
[[ ! -e "${DB}.old" ]]
[[ -f "${DB}.old.zst" ]]
[[ "$(stat -c %a "${DB}.old.zst")" == "600" ]]
zstd -t "${DB}.old.zst"
'
```

## 4. Diff Hygiene & Clean-Tree Check

```bash
git status --short
git diff km/perf-1209..HEAD -- '*.ts' '*.tsx' | rg '^\+' | rg -v '^\+\+\+' | rg -n -P ':\s*any\b|\bas\s+(?!const\b)|@ts-ignore|@ts-expect-error|[a-zA-Z0-9_\)\]]!\.' | rg -v 'import \* as ' || echo "CLEAN"
```
