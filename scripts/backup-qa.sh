#!/usr/bin/env bash
set -euo pipefail
# Set PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSFILE securely before launch.
: "${PGHOST:?Set PGHOST}"
: "${PGUSER:?Set PGUSER}"
: "${PGDATABASE:?Set PGDATABASE}"
[ "$PGDATABASE" = brief_qa ] || { echo 'Only brief_qa is permitted'; exit 1; }
export PGSSLMODE=require
umask 077
mkdir -p backups
file="backups/brief_qa_$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --no-password --format=custom --no-owner --file="$file.partial"
pg_restore --list "$file.partial" >/dev/null
mv "$file.partial" "$file"
sha256sum "$file" > "$file.sha256"
printf '%s\n' "$file"
