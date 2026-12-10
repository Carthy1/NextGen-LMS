#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <path-to-backup.sql.gz>"
  exit 1
fi

BACKUP_FILE="$1"
DB_NAME="${DB_NAME:-lims_db}"
DB_USER="${DB_USER:-lims}"

gunzip -c "$BACKUP_FILE" | psql -U "$DB_USER" -h "${DB_HOST:-localhost}" "$DB_NAME"
echo "Restore completed from: $BACKUP_FILE"
