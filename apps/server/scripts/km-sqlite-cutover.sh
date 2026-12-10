#!/usr/bin/env bash
# Phase B offline SQLite cutover script for KM-DISK-2184 (Operator Decisions 2187 & 2223).
#
# Sequence:
#   1. Stop check (systemctl + fuser on DB, -wal, -shm, and .t3-state-directory-lock.sqlite)
#   2. Read-only preflight metrics, free-space precheck, and pre-vacuum row counts
#   3. Acquire exclusive .t3-state-directory-lock.sqlite lock (held until EXIT)
#   4. PRAGMA wal_checkpoint(TRUNCATE) (verify busy=0) + re-check space & row counts
#   5. SQLITE_TMPDIR=<tmpdir> PRAGMA auto_vacuum = INCREMENTAL; VACUUM INTO '<db>.compact'
#   6. PRAGMA integrity_check + PRAGMA auto_vacuum = 2 on '<db>.compact'
#   7. SQLITE_TMPDIR=<tmpdir> rebuildMessageSearch (FTS5 rebuild + integrity-check) BEFORE restart
#   8. Row-count parity verification
#   9. Pre-swap re-verification (lock holder alive + systemctl + fuser)
#  10. Signal-safe atomic swap keeping '<db>.old' (0600) and removing stale -wal/-shm
#
# Post-verification archive (--archive-old):
#   zstd -3 -T4 '<db>.old' -> '<db>.old.zst', verify with 'zstd -t', then remove '<db>.old'.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REBUILD_SCRIPT="${SCRIPT_DIR}/km-rebuild-message-search.ts"
LIVE_DEFAULT_DB="/home/kyle/.t3/userdata/statev2.sqlite"

DB_PATH="$LIVE_DEFAULT_DB"
TMPDIR_PATH="/var/tmp"
MIN_HEADROOM_GIB=15
DRY_RUN=0
ARCHIVE_OLD=0

PARITY_TABLES=(
  "orchestration_v2_projection_threads"
  "orchestration_v2_projection_messages"
  "orchestration_v2_projection_turn_items"
  "orchestration_v2_projection_nodes"
  "orchestration_v2_projection_runs"
  "orchestration_events"
)

usage() {
  cat <<'EOF'
Usage:
  km-sqlite-cutover.sh [options]

Options:
  --db <path>               SQLite DB path (default: /home/kyle/.t3/userdata/statev2.sqlite)
  --tmpdir <dir>            SQLITE_TMPDIR for VACUUM INTO and FTS5 rebuild (default: /var/tmp)
  --min-headroom-gib <N>    Minimum free headroom in GiB on DB filesystem (default: 15)
  --dry-run                 Run read-only preflight checks (-readonly) without mutating the DB
  --archive-old             Compress <db>.old with zstd -3 -T4, verify, and remove <db>.old
  -h, --help                Show this help
EOF
}

log() {
  printf '[km-sqlite-cutover] %s\n' "$*"
}

die() {
  printf '[km-sqlite-cutover] ERROR: %s\n' "$*" >&2
  exit 1
}

format_bytes() {
  local bytes="$1"
  awk -v b="$bytes" 'BEGIN {
    if (b >= 1073741824) printf "%.2f GiB", b / 1073741824;
    else if (b >= 1048576) printf "%.1f MiB", b / 1048576;
    else printf "%.0f KiB", (b + 1023) / 1024;
  }'
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command '$1' is not installed."
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --db)
      [[ $# -ge 2 ]] || die "--db requires a path argument"
      DB_PATH="$2"
      shift 2
      ;;
    --tmpdir)
      [[ $# -ge 2 ]] || die "--tmpdir requires a directory argument"
      TMPDIR_PATH="$2"
      shift 2
      ;;
    --min-headroom-gib)
      [[ $# -ge 2 ]] || die "--min-headroom-gib requires a non-negative integer"
      MIN_HEADROOM_GIB="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --archive-old)
      ARCHIVE_OLD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown argument: $1"
      ;;
  esac
done

[[ "$MIN_HEADROOM_GIB" =~ ^[0-9]+$ ]] || die "--min-headroom-gib must be a non-negative integer"
[[ "$DB_PATH" != *"'"* ]] || die "--db path cannot contain single quotes"

OLD_PATH="${DB_PATH}.old"
ARCHIVE_PATH="${OLD_PATH}.zst"
COMPACT_PATH="${DB_PATH}.compact"

if [[ "$ARCHIVE_OLD" -eq 1 ]]; then
  require_cmd zstd
  require_cmd fuser
  require_cmd stat
  [[ -f "$OLD_PATH" ]] || die "Expected backup '${OLD_PATH}' does not exist."
  [[ ! -e "$ARCHIVE_PATH" ]] || die "Archive '${ARCHIVE_PATH}' already exists; refusing to overwrite."
  if fuser "$OLD_PATH" >/dev/null 2>&1; then
    fuser -v "$OLD_PATH" >&2 || true
    die "'${OLD_PATH}' is currently open by another process."
  fi
  old_bytes="$(stat -c %s "$OLD_PATH")"
  log "Compressing '${OLD_PATH}' ($(format_bytes "$old_bytes")) -> '${ARCHIVE_PATH}' with zstd -3 -T4..."
  if [[ "$DRY_RUN" -eq 1 ]]; then
    log "[dry-run] Would run: zstd -3 -T4 -o '${ARCHIVE_PATH}' '${OLD_PATH}' && zstd -t '${ARCHIVE_PATH}' && rm -f '${OLD_PATH}'"
    exit 0
  fi
  zstd -3 -T4 -o "$ARCHIVE_PATH" "$OLD_PATH"
  chmod 0600 "$ARCHIVE_PATH"
  log "Verifying archive integrity with zstd -t..."
  if ! zstd -t "$ARCHIVE_PATH"; then
    rm -f "$ARCHIVE_PATH"
    die "zstd integrity verification failed; kept '${OLD_PATH}' untouched."
  fi
  archive_bytes="$(stat -c %s "$ARCHIVE_PATH")"
  rm -f "$OLD_PATH"
  log "Archived '${OLD_PATH}' ($(format_bytes "$old_bytes")) -> '${ARCHIVE_PATH}' ($(format_bytes "$archive_bytes")) and removed '${OLD_PATH}'."
  exit 0
fi

require_cmd sqlite3
require_cmd fuser
require_cmd node
require_cmd stat
require_cmd df

[[ -f "$DB_PATH" ]] || die "Database not found: '${DB_PATH}'"
[[ -d "$TMPDIR_PATH" && -w "$TMPDIR_PATH" ]] || die "Temp directory is not writable: '${TMPDIR_PATH}'"
[[ -f "$REBUILD_SCRIPT" ]] || die "FTS5 rebuild helper not found: '${REBUILD_SCRIPT}'"
[[ ! -e "$OLD_PATH" ]] || die "'${OLD_PATH}' already exists; archive or remove it before running cutover."
[[ ! -e "$COMPACT_PATH" ]] || die "'${COMPACT_PATH}' already exists; inspect and remove stale file first."

DB_REALPATH="$(realpath "$DB_PATH")"
DB_DIR="$(dirname -- "$DB_REALPATH")"
LOCK_PATH="${DB_DIR}/.t3-state-directory-lock.sqlite"

check_no_active_service() {
  if [[ "$DB_REALPATH" == "$(realpath -m "$LIVE_DEFAULT_DB")" ]] && command -v systemctl >/dev/null 2>&1; then
    if systemctl --user is-active --quiet km-code.service 2>/dev/null; then
      die "km-code.service is still active. Stop it first: systemctl --user stop km-code.service"
    fi
  fi
}

check_fuser_clean() {
  local allow_lock_pid="${1:-}"
  local candidate pids pid
  for candidate in "$DB_PATH" "${DB_PATH}-wal" "${DB_PATH}-shm"; do
    if [[ -e "$candidate" ]] && fuser "$candidate" >/dev/null 2>&1; then
      fuser -v "$candidate" >&2 || true
      die "File '${candidate}' is still open by a running process. Stop all KM Code processes before cutover."
    fi
  done

  for candidate in "$LOCK_PATH" "${LOCK_PATH}-journal" "${LOCK_PATH}-wal" "${LOCK_PATH}-shm"; do
    if [[ -e "$candidate" ]] && fuser "$candidate" >/dev/null 2>&1; then
      if [[ -z "$allow_lock_pid" ]]; then
        fuser -v "$candidate" >&2 || true
        die "Lock file '${candidate}' is still open by a running process. Stop all KM Code processes before cutover."
      fi
      pids="$(fuser "$candidate" 2>/dev/null || true)"
      for pid in $pids; do
        if [[ "$pid" != "$allow_lock_pid" ]]; then
          fuser -v "$candidate" >&2 || true
          die "Lock file '${candidate}' is open by unexpected PID ${pid} (expected only lock holder ${allow_lock_pid})."
        fi
      done
    fi
  done
}

# 1. Stop check: ensure no process holds DB, -wal, -shm, or .t3-state-directory-lock.sqlite.
check_no_active_service
check_fuser_clean ""
log "Stop check passed: no processes hold '${DB_PATH}' (-wal/-shm) or '${LOCK_PATH}'."

read_db_metrics() {
  local raw
  raw="$(sqlite3 -readonly -cmd ".timeout 5000" "$DB_PATH" "PRAGMA page_count; PRAGMA freelist_count; PRAGMA page_size; PRAGMA auto_vacuum;")"
  mapfile -t lines <<< "$raw"
  PAGE_COUNT="${lines[0]:-0}"
  FREELIST_COUNT="${lines[1]:-0}"
  PAGE_SIZE="${lines[2]:-0}"
  AUTO_VACUUM="${lines[3]:-0}"
  LIVE_BYTES="$(( (PAGE_COUNT - FREELIST_COUNT) * PAGE_SIZE ))"
  if [[ "$LIVE_BYTES" -lt 0 ]]; then LIVE_BYTES=0; fi
}

check_free_space() {
  local copy_bytes headroom_bytes db_free tmp_free db_dev tmp_dev needed
  copy_bytes="$(( (LIVE_BYTES * 115 + 99) / 100 ))"
  headroom_bytes="$(( MIN_HEADROOM_GIB * 1073741824 ))"
  db_free="$(df -B1 --output=avail "$DB_DIR" | tail -n 1 | tr -d '[:space:]')"
  tmp_free="$(df -B1 --output=avail "$TMPDIR_PATH" | tail -n 1 | tr -d '[:space:]')"
  db_dev="$(stat -c %d "$DB_DIR")"
  tmp_dev="$(stat -c %d "$TMPDIR_PATH")"

  log "DB metrics: file=$(format_bytes "$(stat -c %s "$DB_PATH")"), live=$(format_bytes "$LIVE_BYTES"), freelist=${FREELIST_COUNT} pages, auto_vacuum=${AUTO_VACUUM}"
  log "Free space: db_dir(${DB_DIR})=$(format_bytes "$db_free"), tmpdir(${TMPDIR_PATH})=$(format_bytes "$tmp_free")"

  if [[ "$db_dev" == "$tmp_dev" ]]; then
    needed="$(( 2 * copy_bytes + headroom_bytes ))"
    if [[ "$db_free" -lt "$needed" ]]; then
      die "Insufficient space on '${DB_DIR}' (same FS as '${TMPDIR_PATH}'): need $(format_bytes "$needed"), have $(format_bytes "$db_free")."
    fi
  else
    needed="$(( copy_bytes + headroom_bytes ))"
    if [[ "$db_free" -lt "$needed" ]]; then
      die "Insufficient space on '${DB_DIR}': need $(format_bytes "$needed"), have $(format_bytes "$db_free")."
    fi
    if [[ "$tmp_free" -lt "$copy_bytes" ]]; then
      die "Insufficient space on SQLITE_TMPDIR '${TMPDIR_PATH}': need $(format_bytes "$copy_bytes"), have $(format_bytes "$tmp_free")."
    fi
  fi
}

declare -A PRE_COUNTS
capture_parity_counts() {
  local db="$1"
  local -n target_map="$2"
  local existing table count
  existing="$(sqlite3 -readonly -cmd ".timeout 5000" "$db" "SELECT name FROM sqlite_master WHERE type = 'table';")"
  for table in "${PARITY_TABLES[@]}"; do
    if grep -qx "$table" <<< "$existing"; then
      count="$(sqlite3 -readonly -cmd ".timeout 5000" "$db" "SELECT COUNT(*) FROM \"${table}\";")"
      target_map["$table"]="$count"
    fi
  done
}

read_db_metrics
check_free_space
capture_parity_counts "$DB_PATH" PRE_COUNTS
for table in "${PARITY_TABLES[@]}"; do
  if [[ -n "${PRE_COUNTS[$table]+x}" ]]; then
    log "Pre-vacuum row count: ${table}=${PRE_COUNTS[$table]}"
  fi
done

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "[dry-run] All preflight checks PASSED. No files were modified."
  exit 0
fi

LOCK_PID=""
LOCK_IN_FD=""
LOCK_OUT_FD=""
SWAPPED=0
SWAP_STARTED=0

release_state_lock() {
  if [[ -n "$LOCK_IN_FD" ]]; then
    eval "exec ${LOCK_IN_FD}>&-" 2>/dev/null || true
    LOCK_IN_FD=""
  fi
  if [[ -n "$LOCK_OUT_FD" ]]; then
    eval "exec ${LOCK_OUT_FD}<&-" 2>/dev/null || true
    LOCK_OUT_FD=""
  fi
  if [[ -n "$LOCK_PID" ]]; then
    kill "$LOCK_PID" 2>/dev/null || true
    wait "$LOCK_PID" 2>/dev/null || true
    LOCK_PID=""
  fi
}

acquire_state_lock() {
  local lock_status=""
  coproc LOCK_PROC {
    exec node --input-type=commonjs -e '
      const { DatabaseSync } = require("node:sqlite");
      const lockPath = process.argv[1];
      const db = new DatabaseSync(lockPath);
      try {
        db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
      } catch (err) {
        try { db.close(); } catch {}
        process.stderr.write((err && err.message ? err.message : String(err)) + "\n");
        process.exit(1);
      }
      process.stdout.write("KM_LOCK_ACQUIRED\n");
      process.stdin.resume();
      const shutdown = () => {
        try { db.close(); } catch {}
        process.exit(0);
      };
      // Ignore SIGINT so Ctrl-C during a critical swap window cannot drop the lock
      // before cleanup_on_exit completes rollback and explicitly releases it.
      process.on("SIGINT", () => {});
      process.stdin.on("end", shutdown);
      process.stdin.on("close", shutdown);
      process.on("SIGTERM", shutdown);
    ' "$LOCK_PATH"
  }
  LOCK_PID="${LOCK_PROC_PID}"
  LOCK_OUT_FD="${LOCK_PROC[0]}"
  LOCK_IN_FD="${LOCK_PROC[1]}"

  if ! IFS= read -r -t 10 lock_status <&"$LOCK_OUT_FD"; then
    release_state_lock
    die "Failed to acquire exclusive state directory lock '${LOCK_PATH}'; another KM Code process may be using it."
  fi
  if [[ "$lock_status" != "KM_LOCK_ACQUIRED" ]]; then
    release_state_lock
    die "Unexpected response acquiring state directory lock '${LOCK_PATH}': '${lock_status}'."
  fi
  chmod 0600 "$LOCK_PATH" 2>/dev/null || true
  log "Acquired exclusive state directory lock '${LOCK_PATH}' (holder PID ${LOCK_PID})."
}

cleanup_on_exit() {
  local exit_code=$?
  trap - EXIT
  # Never leave DB_PATH missing if anything failed or was interrupted mid-swap.
  if [[ "$SWAPPED" -eq 0 && ! -e "$DB_PATH" && -e "$OLD_PATH" ]]; then
    log "Restoring '${OLD_PATH}' -> '${DB_PATH}' after interrupted swap..."
    if mv -- "$OLD_PATH" "$DB_PATH"; then
      log "Original DB restored to '${DB_PATH}'."
    else
      log "WARNING: Could not restore '${OLD_PATH}' -> '${DB_PATH}'; preserving '${COMPACT_PATH}'."
    fi
  fi
  # Remove partial .compact only if failure happened BEFORE swap started.
  # Once swap starts, .compact is validated and must not be deleted on an incomplete swap.
  if [[ "$SWAPPED" -eq 0 && "$SWAP_STARTED" -eq 0 && -e "$COMPACT_PATH" ]]; then
    rm -f "$COMPACT_PATH" "${COMPACT_PATH}-wal" "${COMPACT_PATH}-shm"
  fi
  release_state_lock
  exit "$exit_code"
}
trap 'exit 130' INT
trap 'exit 143' TERM
trap cleanup_on_exit EXIT

# 2. Acquire exclusive .t3-state-directory-lock.sqlite for the entire cutover.
acquire_state_lock

# 3. WAL checkpoint (TRUNCATE) and verify busy=0.
log "Running PRAGMA wal_checkpoint(TRUNCATE)..."
checkpoint_out="$(sqlite3 -cmd ".timeout 5000" "$DB_PATH" "PRAGMA wal_checkpoint(TRUNCATE);")"
checkpoint_busy="${checkpoint_out%%|*}"
[[ "$checkpoint_busy" == "0" ]] || die "PRAGMA wal_checkpoint(TRUNCATE) returned busy=${checkpoint_busy} (${checkpoint_out})."
log "WAL checkpoint complete (${checkpoint_out})."

# Re-check space after checkpoint folded WAL pages into main DB.
read_db_metrics
check_free_space
BYTES_BEFORE="$(stat -c %s "$DB_PATH")"

# Re-capture pre-vacuum row counts post-checkpoint to be exact.
PRE_COUNTS=()
capture_parity_counts "$DB_PATH" PRE_COUNTS

# 4. VACUUM INTO with auto_vacuum=INCREMENTAL and SQLITE_TMPDIR.
log "Running VACUUM INTO '${COMPACT_PATH}' with auto_vacuum=INCREMENTAL and SQLITE_TMPDIR='${TMPDIR_PATH}'..."
SQLITE_TMPDIR="$TMPDIR_PATH" sqlite3 -cmd ".timeout 5000" "$DB_PATH" \
  "PRAGMA auto_vacuum = INCREMENTAL; VACUUM INTO '${COMPACT_PATH}';"

# 5. Integrity check + auto_vacuum verification on compacted DB.
log "Verifying PRAGMA integrity_check and PRAGMA auto_vacuum on '${COMPACT_PATH}'..."
ic_result="$(sqlite3 -readonly "$COMPACT_PATH" "PRAGMA integrity_check;")"
[[ "$ic_result" == "ok" ]] || die "integrity_check failed on '${COMPACT_PATH}': ${ic_result}"
av_result="$(sqlite3 -readonly "$COMPACT_PATH" "PRAGMA auto_vacuum;")"
[[ "$av_result" == "2" ]] || die "Expected auto_vacuum=2 on '${COMPACT_PATH}', got '${av_result}'"
log "Compacted DB passed integrity_check=ok and auto_vacuum=2 (INCREMENTAL)."

# 6. Rebuild FTS5 message search index BEFORE any restart (honoring SQLITE_TMPDIR).
log "Rebuilding FTS5 orchestration_v2_message_search via km-rebuild-message-search.ts (SQLITE_TMPDIR='${TMPDIR_PATH}')..."
SQLITE_TMPDIR="$TMPDIR_PATH" node "$REBUILD_SCRIPT" --db "$COMPACT_PATH"

# 7. Row-count parity check.
declare -A POST_COUNTS
capture_parity_counts "$COMPACT_PATH" POST_COUNTS
for table in "${PARITY_TABLES[@]}"; do
  if [[ -n "${PRE_COUNTS[$table]+x}" ]]; then
    pre="${PRE_COUNTS[$table]}"
    post="${POST_COUNTS[$table]:-MISSING}"
    if [[ "$pre" != "$post" ]]; then
      die "Row-count parity mismatch on '${table}': before=${pre}, after=${post}"
    fi
    log "Parity verified: ${table}=${post}"
  fi
done

# 8. Re-verify exclusive lock + stop check immediately before swap.
if [[ -z "$LOCK_PID" ]] || ! kill -0 "$LOCK_PID" 2>/dev/null; then
  die "Exclusive state directory lock holder (PID ${LOCK_PID:-none}) is no longer running; aborting before swap."
fi
check_no_active_service
check_fuser_clean "$LOCK_PID"
log "Pre-swap re-verification passed (lock holder PID ${LOCK_PID} active; no other processes hold DB or lock)."

# 9. Signal-safe atomic swap keeping statev2.sqlite.old (0600).
# chmod COMPACT_PATH before the two-rename window and chmod OLD_PATH after SWAPPED=1
# so nothing executes between the two mv renames.
chmod 0600 "$COMPACT_PATH"
log "Swapping '${DB_PATH}' -> '${OLD_PATH}' and '${COMPACT_PATH}' -> '${DB_PATH}'..."
trap '' INT TERM
SWAP_STARTED=1
if ! mv -- "$DB_PATH" "$OLD_PATH"; then
  trap 'exit 130' INT
  trap 'exit 143' TERM
  die "Failed to move '${DB_PATH}' -> '${OLD_PATH}'; original DB untouched and '${COMPACT_PATH}' preserved."
fi
if ! mv -- "$COMPACT_PATH" "$DB_PATH"; then
  log "Swap failed; rolling back '${OLD_PATH}' -> '${DB_PATH}'..."
  if mv -- "$OLD_PATH" "$DB_PATH"; then
    trap 'exit 130' INT
    trap 'exit 143' TERM
    die "Atomic swap failed; original DB restored and validated '${COMPACT_PATH}' preserved."
  else
    trap 'exit 130' INT
    trap 'exit 143' TERM
    die "CRITICAL: Swap AND rollback failed; original DB remains at '${OLD_PATH}' and validated copy at '${COMPACT_PATH}'."
  fi
fi
SWAPPED=1
trap 'exit 130' INT
trap 'exit 143' TERM

chmod 0600 "$OLD_PATH" || true
rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"

BYTES_AFTER="$(stat -c %s "$DB_PATH")"
SAVED_BYTES="$(( BYTES_BEFORE - BYTES_AFTER ))"
log "Cutover COMPLETE!"
log "  Before: $(format_bytes "$BYTES_BEFORE") (kept at ${OLD_PATH})"
log "  After:  $(format_bytes "$BYTES_AFTER") (${DB_PATH}, auto_vacuum=INCREMENTAL)"
log "  Delta:  $(format_bytes "$SAVED_BYTES")"
log ""
log "Next steps:"
log "  1. Start service: systemctl --user start km-code.service"
log "  2. Smoke test Home, thread load, FTS message search, and a new turn."
log "  3. Archive & remove .old: $0 --db '${DB_PATH}' --archive-old"
