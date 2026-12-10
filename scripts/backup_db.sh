#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/lims}"
DB_NAME="${DB_NAME:-lims_db}"
DB_USER="${DB_USER:-lims}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"

mkdir -p "$BACKUP_DIR"
OUT_FILE="$BACKUP_DIR/lims_${TIMESTAMP}.sql.gz"

pg_dump -U "$DB_USER" -h "${DB_HOST:-localhost}" "$DB_NAME" | gzip > "$OUT_FILE"
echo "Backup written to: $OUT_FILE"
