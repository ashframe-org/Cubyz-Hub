#!/bin/sh
# Daily automated backup of the addons SQLite DB + user files, run via cron.
# Keeps the most recent 14 daily backups and prunes anything older - this is
# the safety net that didn't exist before (the only backups that previously
# existed were ones made manually before risky schema changes).
#
# A DB-only restore onto a mismatched set of files causes mass dangling
# refs (avatars/icons pointing at files that no longer exist), so the
# uploads/avatars/banners/data directories are archived alongside the DB.
# Set BACKUP_OFFSITE_DIR to also copy each backup to a second location.
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="${BACKUP_APP_DIR:-$(dirname "$SCRIPT_DIR")}"
DB_PATH="$APP_DIR/runtime/cubyzhub.db"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/db-backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
IMAGE="${BACKUP_IMAGE:-addons-addons}"
OFFSITE_DIR="${BACKUP_OFFSITE_DIR:-}"

if [ ! -f "$DB_PATH" ]; then
  echo "backup-db.sh: DB not found at $DB_PATH, skipping" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

# Resolve the running container from compose rather than hardcoding the
# generated name, so this survives project renames / multiple replicas.
CONTAINER="$(docker compose --project-directory "$APP_DIR" ps -q addons 2>/dev/null || true)"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$BACKUP_DIR/cubyzhub-$TIMESTAMP-daily.db"
FILES_DEST="$BACKUP_DIR/files-$TIMESTAMP-daily.tar.gz"

# sqlite3's own backup path (via the CLI) would be the ideal way to copy a
# live DB without risking a torn read mid-write, but the host doesn't have
# the sqlite3 CLI installed - only the Node driver, inside the container.
# `cp` on a WAL-mode DB is safe in practice as long as the WAL file is
# checkpointed first, so force one before copying. --input-type=module is
# needed since the app's package.json sets "type": "module".
if [ -n "$CONTAINER" ]; then
  docker exec "$CONTAINER" node --input-type=module -e "
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
const db = await open({ filename: process.env.DB_PATH || '/app/runtime/cubyzhub.db', driver: sqlite3.Database });
await db.exec('PRAGMA wal_checkpoint(FULL);');
await db.close();
" 2>/dev/null || true
fi

cp "$DB_PATH" "$DEST"

# Verify the copy is a usable DB before pruning anything: a silent torn
# copy is worse than no backup because it looks like one.
CHECK_OUT="$(docker run --rm -v "$DEST:/tmp/check.db" "$IMAGE" \
  node --input-type=module -e "
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
const db = await open({ filename: '/tmp/check.db', driver: sqlite3.Database });
const row = await db.get('PRAGMA integrity_check;');
console.log(row.integrity_check);
await db.close();
" 2>/dev/null || echo "CHECK_FAILED")"
if [ "$CHECK_OUT" != "ok" ]; then
  echo "backup-db.sh: integrity_check failed on $DEST (got: $CHECK_OUT)" >&2
  exit 1
fi

# User files that the DB references. creator-data is static game data, not
# user content, so it is deliberately excluded (it is rebuilt/deployed
# separately and would dwarf every daily archive).
FILE_DIRS=""
for d in uploads avatars banners data; do
  [ -d "$APP_DIR/runtime/$d" ] && FILE_DIRS="$FILE_DIRS $d"
done
if [ -n "$FILE_DIRS" ]; then
  # shellcheck disable=SC2086
  tar -czf "$FILES_DEST" -C "$APP_DIR/runtime" $FILE_DIRS
else
  echo "backup-db.sh: no user-data directories found, DB-only backup" >&2
  FILES_DEST=""
fi

# Optional offsite/second copy. Silent no-op if unset, so single-host
# setups keep working.
if [ -n "$OFFSITE_DIR" ] && [ -d "$OFFSITE_DIR" ]; then
  cp "$DEST" "$OFFSITE_DIR/"
  [ -n "$FILES_DEST" ] && cp "$FILES_DEST" "$OFFSITE_DIR/"
  echo "backup-db.sh: copied to offsite $OFFSITE_DIR"
fi

# Prune backups older than KEEP_DAYS, but only ones this script made
# (the "-daily" suffix) - manual pre-change backups from other workflows
# are left alone indefinitely.
find "$BACKUP_DIR" -name '*-daily.db' -mtime "+$KEEP_DAYS" -delete
find "$BACKUP_DIR" -name 'files-*-daily.tar.gz' -mtime "+$KEEP_DAYS" -delete

echo "backup-db.sh: wrote $DEST${FILES_DEST:+ and $FILES_DEST}"
