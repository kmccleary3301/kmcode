# KM-DISK-2184 Runbook: SQLite Disk Reclamation & Phase B Cutover

Operator runbook for reclaiming disk space from `/home/kyle/.t3/userdata/statev2.sqlite` and enabling ongoing `auto_vacuum = INCREMENTAL` + background pruning/purging (Operator Decisions 2187 & 2223).

## 1. Go / No-Go Pre-Flight Checks

Confirm all of the following before starting Phase B:

- **Phase A deployed & ≥24 h Tier 1 prune completed (DO NOT run Phase B right after Pass 1):**
  - On first deploy to a DB without `event-log-prune-mark`, Pass 1 (~1 min after startup) only sets `event-log-prune-mark = head`, purges Tier 2 deleted threads, and writes `/home/kyle/.t3/userdata/compacted-at-v2` — it **skips** pruning v2 `orchestration_events` and does **not** write `event-log-pruned-through`.
  - Wait at least **24 hours** after `event-log-prune-mark.updated_at` so the next 6 h pass (typically 24–30 h post-deploy) actually prunes v2 `orchestration_events` and advances `event-log-pruned-through`.
  - Verify `event-log-pruned-through` exists with `last_sequence > 0`:
    ```bash
    sqlite3 -readonly /home/kyle/.t3/userdata/statev2.sqlite \
      "SELECT projection_name, last_sequence, updated_at FROM orchestration_v2_projection_metadata WHERE projection_name IN ('event-log-prune-mark','event-log-pruned-through');"
    ```
  - Confirm `/home/kyle/.t3/userdata/compacted-at-v2` timestamp is at or after `event-log-pruned-through.updated_at`, and check freelist reclamation potential:
    ```bash
    sqlite3 -readonly /home/kyle/.t3/userdata/statev2.sqlite \
      "PRAGMA page_count; PRAGMA freelist_count; PRAGMA page_size;"
    ```
- **Disk headroom:** `df -h /home/kyle/.t3/userdata /var/tmp` shows at least `live_bytes * 2.3 + 15 GiB` free on `/` (because `/var/tmp` and `/home/kyle/.t3/userdata` share NVMe `/`). **Do not use `/tmp`** on this host — `/tmp` is a 45 GiB RAM-backed `tmpfs` and will abort or spill tens of GiB into RAM. (If using a separate non-tmpfs `--tmpdir` mount, require `live_bytes * 1.15 + 15 GiB` on `/` and `live_bytes * 1.15` on `--tmpdir`.)
- **Tools present:** `which sqlite3 fuser zstd node` all resolve.
- **No prior `.old` / `.compact` leftover:** `ls -la /home/kyle/.t3/userdata/statev2.sqlite*` shows no stale `.old` or `.compact`.

## 2. Phase B Cutover Procedure (Offline, Kyle-Only)

1. **Stop the service:**
   ```bash
   systemctl --user stop km-code.service
   ```
2. **Verify no open handles & run strictly read-only (`-readonly`) dry-run precheck:**
   ```bash
   fuser /home/kyle/.t3/userdata/statev2.sqlite* /home/kyle/.t3/userdata/.t3-state-directory-lock.sqlite* || true
   apps/server/scripts/km-sqlite-cutover.sh --dry-run
   ```
   Confirm `All preflight checks PASSED` and review the printed `live` size, free space, and pre-vacuum row counts.
3. **Run the cutover:**
   ```bash
   apps/server/scripts/km-sqlite-cutover.sh \
     --db /home/kyle/.t3/userdata/statev2.sqlite \
     --tmpdir /var/tmp \
     --min-headroom-gib 15
   ```
   The script performs, in order:
   1. Stop check (`systemctl` + `fuser` on DB, `-wal`, `-shm`, and `.t3-state-directory-lock.sqlite`).
   2. Acquires the exclusive `.t3-state-directory-lock.sqlite` lock (`PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;`) and holds it until `EXIT` so no KM Code process can start mid-cutover.
   3. `PRAGMA wal_checkpoint(TRUNCATE)` (verifies `busy=0`) + post-checkpoint free-space precheck.
   4. `SQLITE_TMPDIR=/var/tmp` `PRAGMA auto_vacuum = INCREMENTAL; VACUUM INTO 'statev2.sqlite.compact'`.
   5. `PRAGMA integrity_check` (`= ok`) and `PRAGMA auto_vacuum` (`= 2`).
   6. `SQLITE_TMPDIR=/var/tmp` `rebuildMessageSearch` (`apps/server/scripts/km-rebuild-message-search.ts`) + FTS5 `integrity-check` **before any restart**.
   7. Row-count parity check across all orchestration v2 tables + `orchestration_events`.
   8. Pre-swap re-verification (lock holder still alive + `systemctl` + `fuser`).
   9. Signal-safe atomic swap (`statev2.sqlite` -> `statev2.sqlite.old`, `statev2.sqlite.compact` -> `statev2.sqlite`, then `chmod 0600` on `.old` and remove stale `-wal`/`-shm`).
4. **Start the service & smoke test:**
   ```bash
   systemctl --user start km-code.service
   systemctl --user status km-code.service
   ```
   Verify in KM Code UI:
   - Home loads with expected threads and projects.
   - Opening an existing thread renders messages cleanly.
   - **FTS message search** returns expected hits on historical threads.
   - Sending a new prompt succeeds and persists.
5. **Compress `.old` backup and reclaim disk space (only after smoke tests pass):**
   ```bash
   apps/server/scripts/km-sqlite-cutover.sh \
     --db /home/kyle/.t3/userdata/statev2.sqlite \
     --archive-old
   ```
   This runs `zstd -3 -T4 -o statev2.sqlite.old.zst statev2.sqlite.old`, verifies with `zstd -t`, sets `0600`, and only then removes `statev2.sqlite.old`.

## 3. Rollback

- **Failure before atomic swap:** The script's `EXIT` trap removes incomplete `statev2.sqlite.compact` and releases `.t3-state-directory-lock.sqlite`; `statev2.sqlite` is untouched. Simply run `systemctl --user start km-code.service`.
- **Failure / interruption mid-swap:** The script blocks `SIGINT`/`SIGTERM` across the two renames; if rename #2 fails, it restores `statev2.sqlite.old` -> `statev2.sqlite` automatically and preserves the validated `statev2.sqlite.compact` so neither copy is lost.
- **After atomic swap (before `--archive-old`):**
  ```bash
  systemctl --user stop km-code.service
  mv /home/kyle/.t3/userdata/statev2.sqlite /home/kyle/.t3/userdata/statev2.sqlite.failed
  mv /home/kyle/.t3/userdata/statev2.sqlite.old /home/kyle/.t3/userdata/statev2.sqlite
  rm -f /home/kyle/.t3/userdata/statev2.sqlite-wal /home/kyle/.t3/userdata/statev2.sqlite-shm
  systemctl --user start km-code.service
  ```
- **After `--archive-old`:** Stop service, `zstd -d /home/kyle/.t3/userdata/statev2.sqlite.old.zst -o /home/kyle/.t3/userdata/statev2.sqlite.restored`, swap into place, remove `-wal`/`-shm`, and start service.

## 4. Deferred / Not Approved Now (Tier 3 Options)

Not built or enabled under Decision 2187 (listed here only as separate later options if lossless pruning + deleted-thread purging + incremental vacuum ever prove insufficient):

- Lossy tool-output trimming on historical `turn_items` (destroys recorded command/tool output).
- Reasoning / thinking payload truncation or caps.
- Live ingest size caps on incoming provider events.
