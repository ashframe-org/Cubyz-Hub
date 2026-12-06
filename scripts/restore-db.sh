#!/bin/sh
# Restore the addons SQLite DB from a backup file. Companion to backup-db.sh
# (which only ever copies *out* — until this script existed there was no
# tested way back in).
#
# Usage: ./scripts/restore-db.sh <backup-file> [--yes]
#
# What it does, in order:
#   1. Verifies the backup is a real SQLite DB and passes integrity_check
#      (via a throwaway run of the app image, so no host tooling needed).
#   2. Safety-copies the CURRENT live DB to db-backups/pre-restore-<ts>.db
#      (manual prefix, never pruned by backup-db.sh).
#   3. Checkpoints + stops the container to quiesce writes.
#   4. Swaps the backup into place and DELETES the stale -wal/-shm files
#      (they belong to the old DB — leaving them would corrupt reads).
#   5. Restarts and smoke-checks /api/auth/status.
#
# Run from the repo root on the host that runs compose (braum).
set -eu

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DB_PATH="$APP_DIR/runtime/cubyzhub.db"
BACKUP_DIR="$APP_DIR/db-backups"
IMAGE="${RESTORE_IMAGE:-addons-addons}"

if [ "${1:-}" = "" ] || [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  echo "Usage: $0 <backup-file> [--yes]" >&2
  echo "Example: $0 db-backups/cubyzhub-20260918-pre-auth-hardening.db" >&2
  exit 1
fi

BACKUP="$1"
CONFIRM="${2:-}"

# Accept relative or absolute backup path.
case "$BACKUP" in
  /*) BACKUP_ABS="$BACKUP" ;;
  *) BACKUP_ABS="$APP_DIR/$BACKUP" ;;
esac

if [ ! -f "$BACKUP_ABS" ]; then
  echo "restore-db.sh: backup not found: $BACKUP_ABS" >&2
  exit 1
fi
if [ ! -f "$DB_PATH" ]; then
  echo "restore-db.sh: live DB not found at $DB_PATH, refusing (nothing to fall back to)" >&2
  exit 1
fi

echo "restore-db.sh: verifying backup integrity..."
CHECK_TMP="$(mktemp /tmp/restore-check-XXXXXX.db)"
cp "$BACKUP_ABS" "$CHECK_TMP"
# File header must be SQLite, then a full integrity_check inside the app image.
if ! head -c 16 "$CHECK_TMP" | grep -q "SQLite format 3"; then
  echo "restore-db.sh: not a SQLite file, aborting" >&2
  rm -f "$CHECK_TMP"
  exit 1
fi
CHECK_OUT="$(docker run --rm -v "$CHECK_TMP:/tmp/check.db" "$IMAGE" \
  node --input-type=module -e "
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
const db = await open({ filename: '/tmp/check.db', driver: sqlite3.Database });
const row = await db.get('PRAGMA integrity_check;');
console.log(row.integrity_check);
await db.close();
" 2>/dev/null || echo "CHECK_FAILED")"
rm -f "$CHECK_TMP"
if [ "$CHECK_OUT" != "ok" ]; then
  echo "restore-db.sh: integrity_check failed (got: $CHECK_OUT), aborting" >&2
  exit 1
fi
echo "restore-db.sh: backup verified (integrity_check ok)"

if [ "$CONFIRM" != "--yes" ]; then
  echo "This will REPLACE the live DB with: $BACKUP_ABS" >&2
  printf "Type YES to continue: " >&2
  read -r ANSWER
  if [ "$ANSWER" != "YES" ]; then
    echo "restore-db.sh: aborted" >&2
    exit 1
  fi
fi

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
SAFETY="$BACKUP_DIR/cubyzhub-$TIMESTAMP-pre-restore.db"
mkdir -p "$BACKUP_DIR"

echo "restore-db.sh: checkpointing live DB..."
CONTAINER="$(docker compose --project-directory "$APP_DIR" ps -q addons 2>/dev/null || true)"
if [ -n "$CONTAINER" ]; then
  docker exec "$CONTAINER" node --input-type=module -e "
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
const db = await open({ filename: process.env.DB_PATH || '/app/runtime/cubyzhub.db', driver: sqlite3.Database });
await db.exec('PRAGMA wal_checkpoint(FULL);');
await db.close();
" 2>/dev/null || true
fi

echo "restore-db.sh: safety copy of live DB -> $SAFETY"
cp "$DB_PATH" "$SAFETY"

echo "restore-db.sh: stopping container..."
docker compose --project-directory "$APP_DIR" stop addons

cp "$BACKUP_ABS" "$DB_PATH"
# Stale WAL/SHM belong to the OLD database — must not survive the swap.
rm -f "$DB_PATH-wal" "$DB_PATH-shm"

echo "restore-db.sh: starting container..."
docker compose --project-directory "$APP_DIR" start addons
sleep 8

if curl -sf http://127.0.0.1:3000/api/auth/status >/dev/null; then
  echo "restore-db.sh: done, site responds. Live DB replaced; previous live DB kept at $SAFETY"
else
  echo "restore-db.sh: WARNING - site did not respond after restart. Previous live DB is at $SAFETY" >&2
  exit 1
fi
