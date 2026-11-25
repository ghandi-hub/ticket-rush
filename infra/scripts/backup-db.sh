#!/usr/bin/env bash
# Nightly PostgreSQL backup for TicketRush (docs/18 §5.2).
#
# Cron (host, user with docker access):
#   0 2 * * * /path/to/ticketrush/infra/scripts/backup-db.sh >> /var/log/ticketrush-backup.log 2>&1
#
# Keeps 14 days of compressed dumps. Restore with:
#   docker exec -i ticketrush-postgres pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists < dump
set -euo pipefail

CONTAINER="${TICKETRUSH_PG_CONTAINER:-ticketrush-postgres}"
BACKUP_DIR="${TICKETRUSH_BACKUP_DIR:-/var/backups/ticketrush}"
RETENTION_DAYS="${TICKETRUSH_BACKUP_RETENTION_DAYS:-14}"

read_env() {
  # Read a Postgres credential from the container environment so the host
  # never needs a copy of the database password.
  docker exec "$CONTAINER" printenv "$1"
}

POSTGRES_USER="$(read_env POSTGRES_USER)"
POSTGRES_DB="$(read_env POSTGRES_DB)"

if [[ -z "${POSTGRES_USER}" || -z "${POSTGRES_DB}" ]]; then
  echo "[backup-db] cannot read POSTGRES_USER/POSTGRES_DB from $CONTAINER" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/pg_${STAMP}.dump"
TMP="$OUT.part"

echo "[backup-db] dumping $POSTGRES_DB from $CONTAINER -> $OUT"
if docker exec "$CONTAINER" pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > "$TMP"; then
  mv "$TMP" "$OUT"
  echo "[backup-db] ok ($(du -h "$OUT" | cut -f1))"
else
  rm -f "$TMP"
  echo "[backup-db] pg_dump failed" >&2
  exit 1
fi

# A dump that cannot be listed is not a usable backup.
if ! docker exec -i "$CONTAINER" pg_restore -l < "$OUT" > /dev/null; then
  echo "[backup-db] dump verification failed: $OUT" >&2
  exit 1
fi

find "$BACKUP_DIR" -name 'pg_*.dump' -type f -mtime "+${RETENTION_DAYS}" -print -delete
echo "[backup-db] done; retention ${RETENTION_DAYS}d"
